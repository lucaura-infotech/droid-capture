// A scripted stand-in for adb. State lives in FAKE_ADB_DIR: scenario.json, device files in fs/,
// and one marker file per running screenrecord in proc/. Like the real screenrecord, it writes the
// MP4 index only on SIGINT/SIGHUP or at the time limit; killing it any other way leaves a broken file.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const root = process.env.FAKE_ADB_DIR;
const scenario = JSON.parse(fs.readFileSync(path.join(root, 'scenario.json'), 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, 'calls.log'), `${JSON.stringify(args)}\n`);

const remote = (file) => path.join(root, 'fs', file.replace(/\//g, '_'));
const proc = (pid) => path.join(root, 'proc', String(pid));
const out = (text) => fs.writeSync(1, text);
const die = (text, code = 1) => { fs.writeSync(2, `${text}\n`); process.exit(code); };

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const result = Buffer.alloc(body.length + 8);
  result.writeUInt32BE(data.length, 0);
  body.copy(result, 4);
  result.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : 0, body.length + 4);
  return result;
}
function png(width = 270, height = 600) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = y * (width * 3 + 1) + 1 + x * 3;
      rows[o] = (x * 255) / width; rows[o + 1] = (y * 255) / height; rows[o + 2] = 160;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const box = (type, size) => { const b = Buffer.alloc(size + 8); b.writeUInt32BE(size + 8, 0); b.write(type, 4, 'latin1'); return b; };

if (args[0] === 'version') {
  out(scenario.version ?? 'Android Debug Bridge version 1.0.41\nVersion 37.0.0-14910828\nInstalled as adb\n');
} else if (args[0] === 'devices') {
  out(`List of devices attached\n${(scenario.devices ?? ['SERIAL1 device usb:1-1 product:panther model:Pixel_7 device:panther transport_id:1']).join('\n')}\n\n`);
} else if (args[0] === 'mdns') {
  out('List of discovered mdns services\nadb-ABC-xyz\t_adb-tls-connect._tcp\t192.168.1.20:41234\n');
} else if (args[0] === '-s') {
  onDevice(args[1], args.slice(2));
} else {
  die(`unexpected: ${args.join(' ')}`);
}

function onDevice(id, [command, ...rest]) {
  if (scenario.gone) die(`error: device '${id}' not found`);
  if (command === 'exec-out') return screencap();
  if (command === 'pull') {
    if (scenario.pull === 'fail') die(`adb: error: failed to copy '${rest[0]}'`);
    if (!fs.existsSync(remote(rest[0]))) die(`adb: error: failed to stat remote object '${rest[0]}': No such file or directory`);
    fs.copyFileSync(remote(rest[0]), rest[1]);
    return out('1 file pulled\n');
  }
  if (command !== 'shell') die(`unexpected device command ${command}`);
  const script = rest[0];
  let match;
  if (script.startsWith('getprop')) return out(`14\nGoogle\nPixel 7\n${scenario.hardwareSerial ?? 'HW1'}\n`);
  if ((match = /exec screenrecord --bit-rate (\d+) --time-limit (\d+) (\S+)$/.exec(script))) return record(match[3]);
  if ((match = /^kill -2 (\d+)$/.exec(script))) {
    if (!fs.existsSync(proc(match[1]))) die('kill: No such process');
    return fs.writeFileSync(proc(match[1]), 'INT');
  }
  if ((match = /^stat -c %s (\S+)$/.exec(script))) {
    return fs.existsSync(remote(match[1])) ? out(`${fs.statSync(remote(match[1])).size}\n`) : die('stat: No such file or directory');
  }
  if ((match = /^ls (\S+)$/.exec(script))) return fs.existsSync(remote(match[1])) ? out(match[1]) : die('ls: No such file or directory');
  if ((match = /^rm -f (\S+)$/.exec(script))) return fs.rmSync(remote(match[1]), { force: true });
  if ((match = /\/proc\/(\d+)\/cmdline/.exec(script))) {
    if (!fs.existsSync(proc(match[1]))) return;
    fs.writeFileSync(proc(match[1]), 'INT');
    const timer = setInterval(() => { if (!fs.existsSync(proc(match[1]))) clearInterval(timer); }, 10);
    return;
  }
  die(`unexpected script: ${script}`);
}

function screencap() {
  const image = png();
  switch (scenario.screencap) {
    case 'warning': return process.stdout.write(Buffer.concat([Buffer.from('[Warning] Multiple displays were found\n'), image]));
    case 'truncated': return process.stdout.write(image.subarray(0, image.length - 30));
    case 'empty': return;
    case 'disconnect': die('error: closed');
    // falls through is impossible: die() exits
    default: return process.stdout.write(image);
  }
}

function record(target) {
  out(`DROIDCAPTURE_PID=${process.pid}\n`);
  if (scenario.record === 'encoder-error') die('ERROR: unable to configure video/avc codec', 1);
  if (scenario.record === 'sdcard-denied' && target.startsWith('/sdcard')) die(`Unable to open '${target}': Permission denied`, 1);
  fs.writeFileSync(proc(process.pid), target);
  fs.writeFileSync(remote(target), Buffer.concat([box('ftyp', 16), box('mdat', 200)]));
  const finish = (finalized) => {
    if (finalized) fs.appendFileSync(remote(target), box('moov', 100));
    fs.rmSync(proc(process.pid), { force: true });
    process.exit(0);
  };
  if (scenario.recordMs) setTimeout(() => finish(true), scenario.recordMs);
  if (scenario.dropMs) setTimeout(() => process.exit(255), scenario.dropMs);
  setInterval(() => {
    if (fs.readFileSync(proc(process.pid), 'utf8') === 'INT') {
      if (scenario.record === 'hang') return;
      setTimeout(() => finish(scenario.record !== 'unplayable'), 60); // Finalizing takes a moment.
    }
  }, 10);
}

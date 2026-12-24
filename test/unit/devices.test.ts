import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdbManager, isValidDeviceId } from '../../src/adb/adbManager';
import { adbMissingMessage, locateAdb, type LocatorEnvironment } from '../../src/adb/adbLocator';
import { assertUsable, parseDevices, resolveSelection } from '../../src/adb/deviceDetector';
import { getConnectionType, parseMdnsServices } from '../../src/adb/wirelessService';
import { createHarness } from '../helpers/harness';

const OUTPUT = `* daemon not running; starting now at tcp:5037
* daemon started successfully
List of devices attached
28161FDH2000AB         device usb:1-2 product:panther model:Pixel_7 device:panther transport_id:3
192.168.1.20:41234     device product:a52 model:SM_A525F device:a52 transport_id:4
adb-ABC-xyz (2)._adb-tls-connect._tcp device product:x model:Foo device:x transport_id:5
R58M12345              unauthorized usb:1-3 transport_id:6\r
R58M99999              offline transport_id:7
ZY22                   no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html] usb:1-4 transport_id:8
REC1                   recovery transport_id:9
emulator-5554          device product:sdk model:sdk_gphone device:emu transport_id:10

`;

test('parses every device state and leaves out emulators', () => {
  const devices = parseDevices(OUTPUT);
  assert.deepEqual(devices.map((d) => [d.id, d.status, d.connection]), [
    ['28161FDH2000AB', 'connected', 'usb'],
    ['192.168.1.20:41234', 'connected', 'wifi'],
    ['adb-ABC-xyz (2)._adb-tls-connect._tcp', 'connected', 'wifi'],
    ['R58M12345', 'unauthorized', 'usb'],
    ['R58M99999', 'offline', 'usb'],
    ['ZY22', 'noPermissions', 'usb'],
    ['REC1', 'unavailable', 'usb'],
  ]);
  assert.equal(devices[0]?.model, 'Pixel 7');
  assert.equal(devices[1]?.transportId, '4');
  assert.deepEqual(parseDevices('List of devices attached\n\n'), []);
});

test('tells wireless from USB connections', () => {
  assert.equal(getConnectionType('[fe80::1%wlan0]:5555'), 'wifi');
  assert.equal(getConnectionType('phone.local:5555'), 'wifi');
  assert.equal(getConnectionType('HT4CJ0203660'), 'usb');
  assert.equal(parseMdnsServices('List\nadb-A-b\t_adb-tls-connect._tcp\t10.0.0.5:4000\n').get('adb-A-b'), '10.0.0.5:4000');
});

test('selects a device only when it is unambiguous', () => {
  const [pixel, samsung, , unauthorized] = parseDevices(OUTPUT);
  assert.ok(pixel && samsung && unauthorized);
  assert.equal(resolveSelection([pixel, samsung], undefined), undefined);
  assert.equal(resolveSelection([pixel, samsung], samsung.id), samsung);
  assert.equal(resolveSelection([pixel, unauthorized], undefined), pixel);
  assert.equal(resolveSelection([pixel, unauthorized], unauthorized.id), unauthorized, 'an explicit choice wins');
  assert.equal(resolveSelection([pixel], 'gone'), pixel);
  assert.equal(resolveSelection([unauthorized], undefined), unauthorized);
  assert.equal(resolveSelection([], 'gone'), undefined);
});

test('explains why a device cannot be used', () => {
  const devices = parseDevices(OUTPUT);
  const codes = devices.map((device) => {
    try { assertUsable(device); return 'ok'; } catch (error) { return (error as { code: string }).code; }
  });
  assert.deepEqual(codes, ['ok', 'ok', 'ok', 'DEVICE_UNAUTHORIZED', 'DEVICE_OFFLINE', 'DEVICE_NO_PERMISSIONS', 'DEVICE_OFFLINE']);
});

test('rejects device IDs that could be read as options or shell syntax', () => {
  for (const id of ['-s', '', 'a;reboot', 'a$(x)', 'a\nb', 'a|b', 'x'.repeat(300)]) {
    assert.equal(isValidDeviceId(id), false, id);
  }
  for (const id of ['28161FDH', '192.168.1.2:5555', '[fe80::1]:5555', 'adb-A-b (2)._adb-tls-connect._tcp']) {
    assert.equal(isValidDeviceId(id), true, id);
  }
});

test('detects devices with details, address and selection, and notices a disconnect', async () => {
  const h = await createHarness({ devices: ['SERIAL1 device usb:1-1 model:Pixel_7 transport_id:1', 'adb-ABC-xyz._adb-tls-connect._tcp device model:Pixel_7 transport_id:2'] });
  try {
    await h.detector.refresh();
    const { devices, adbVersion } = h.detector.state;
    assert.equal(adbVersion, '37.0.0');
    assert.deepEqual([devices[0]?.name, devices[0]?.androidVersion, devices[1]?.address], ['Google Pixel 7', '14', '192.168.1.20:41234']);
    assert.equal(h.detector.selected?.id, undefined);
    h.detector.select('SERIAL1');
    assert.equal(h.detector.selected?.id, 'SERIAL1');
    assert.throws(() => h.detector.select('nope'), { code: 'NO_DEVICE' });
    let changes = 0;
    h.detector.on('change', () => changes++);
    await h.detector.refresh();
    assert.equal(changes, 0, 'an unchanged list is not reported');
    await h.setScenario({ devices: [] });
    await h.detector.refresh();
    assert.equal(changes, 1);
    assert.equal(h.detector.selected?.id, undefined);
  } finally {
    await h.dispose();
  }
});

const environment = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv, ...files: string[]): LocatorEnvironment => ({
  platform, env, home: platform === 'win32' ? 'C:\\Users\\me' : '/home/me', isFile: async (file) => files.includes(file),
});

test('locates ADB on each platform', async () => {
  assert.equal(await locateAdb('adb', environment('linux', { PATH: '.:/a:/b' }, 'adb', '/b/adb')), '/b/adb');
  assert.equal(await locateAdb('adb', environment('win32', { Path: 'C:\\x;"C:\\pt"' }, 'C:\\pt\\adb.exe')), 'C:\\pt\\adb.exe');
  assert.equal(await locateAdb('adb', environment('darwin', {}, '/home/me/Library/Android/sdk/platform-tools/adb')), '/home/me/Library/Android/sdk/platform-tools/adb');
  assert.equal(await locateAdb('adb', environment('linux', { ANDROID_HOME: '/sdk' }, '/sdk/platform-tools/adb')), '/sdk/platform-tools/adb');
  assert.equal(await locateAdb('~/pt', environment('linux', {}, '/home/me/pt/adb')), '/home/me/pt/adb');
  await assert.rejects(locateAdb('adb', environment('linux', { PATH: '/a' })), { code: 'ADB_NOT_FOUND' });
  await assert.rejects(locateAdb('./adb', environment('linux', {}, './adb')), { code: 'ADB_NOT_FOUND' });
  await assert.rejects(locateAdb('C:\\adb.bat', environment('win32', {}, 'C:\\adb.bat')), { code: 'ADB_NOT_FOUND' });
});

test('explains how to install ADB on each platform', () => {
  assert.match(adbMissingMessage('win32'), /winget install Google\.PlatformTools/);
  assert.match(adbMissingMessage('darwin'), /brew install/);
  assert.match(adbMissingMessage('linux'), /apt install adb/);
  assert.doesNotMatch(adbMissingMessage('freebsd'), /Quick install/);
});

test('reports a missing or wrong executable, and times out', async () => {
  const logger = { info() {}, warn() {}, error() {} };
  const missing = new AdbManager({ getConfiguredPath: () => 'adb', logger, locate: async () => 'Z:/no/such/adb' });
  await assert.rejects(missing.getVersion(), { code: 'ADB_NOT_FOUND' });
  const h = await createHarness({ version: 'v24.0.0' });
  try {
    await assert.rejects(h.adb.getVersion(), { code: 'ADB_NOT_FOUND' });
    await assert.rejects(h.adb.run(['-s', 'SERIAL1', 'shell', 'echo DROIDCAPTURE_PID=$$; exec screenrecord --bit-rate 1 --time-limit 1 /sdcard/x.mp4'], { timeoutMs: 400 }), { code: 'ADB_TIMEOUT' });
  } finally {
    await h.dispose();
  }
});

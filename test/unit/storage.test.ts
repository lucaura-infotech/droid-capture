import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, test } from 'node:test';
import { CaptureStorage } from '../../src/services/captureStorage';
import { clipboardCommands } from '../../src/services/clipboardService';
import { parseWebviewMessage } from '../../src/providers/webviewMessages';
import { classifyAdbOutput, DroidCaptureError, toDroidCaptureError } from '../../src/utils/errorHandler';
import { parseWindowsDownloads, parseXdgDownloads } from '../../src/utils/downloadsFolder';
import { captureFileName, extractPng, formatBytes, formatDuration, parseCaptureDate, resolveCaptureFolder } from '../../src/utils/fileUtils';
import { createHarness, DEVICE, type Harness } from '../helpers/harness';

const DATE = new Date(2026, 11, 23, 13, 45, 20);
const PNG_SIGNATURE = '89504e470d0a1a0a';
let h: Harness;
before(async () => { h = await createHarness(); });
after(() => h.dispose());

test('names captures by local time', () => {
  assert.equal(captureFileName('Screenshot', 'png', DATE), 'Screenshot_2026-12-23_13-45-20.png');
  assert.equal(captureFileName('Recording', 'mp4', DATE, 2), 'Recording_2026-12-23_13-45-20_2.mp4');
  assert.deepEqual(parseCaptureDate('Recording_2026-12-23_13-45-20_2.mp4'), DATE);
  assert.equal(parseCaptureDate('holiday.png'), undefined);
  assert.equal(formatDuration(125_900), '02:05');
  assert.equal(formatBytes(1536), '1.5 KB');
});

test('never reuses a name, even for simultaneous captures', async () => {
  const paths = await Promise.all(Array.from({ length: 8 }, (_, i) => h.storage.saveBuffer('Screenshot', 'png', DATE, Buffer.from(`image ${i}`))));
  assert.equal(new Set(paths).size, 8);
  const contents = await Promise.all(paths.map((file) => fs.readFile(file, 'utf8')));
  assert.deepEqual(contents, Array.from({ length: 8 }, (_, i) => `image ${i}`));
});

test('resolves the capture folder', async () => {
  const workspaceRoot = path.resolve('/work/app');
  const downloads = path.join(h.root, 'My Downloads');
  const resolve = (setting: string, root: string | undefined = workspaceRoot) => resolveCaptureFolder(setting, { workspaceRoot: root, downloads });
  assert.equal(resolve(''), path.join(downloads, 'DroidCapture'));
  assert.equal(resolve(path.resolve('/elsewhere')), path.resolve('/elsewhere'));
  assert.equal(resolve('~/Pictures'), path.join(os.homedir(), 'Pictures'));
  assert.equal(resolve('docs/shots'), path.join(workspaceRoot, 'docs', 'shots'));
  assert.equal(resolve('..captures'), path.join(workspaceRoot, '..captures'));
  for (const bad of ['..', '../x', 'a/../../b', 'a\0b']) {
    assert.throws(() => resolve(bad), { code: 'INVALID_FOLDER' }, bad);
  }
  assert.throws(() => resolveCaptureFolder('captures', { workspaceRoot: undefined, downloads }), { code: 'NO_WORKSPACE' });

  // The default needs no open project, and is created on first use.
  const storage = new CaptureStorage({ getWorkspaceRoot: () => undefined, getFolderSetting: () => '', downloads });
  const saved = await storage.saveBuffer('Screenshot', 'png', DATE, Buffer.from('x'));
  assert.equal(path.dirname(saved), path.join(downloads, 'DroidCapture'));
});

test('finds a moved Downloads folder', () => {
  const reg = (value: string) => `\r\nHKEY_CURRENT_USER\\...\r\n    {374DE290-123F-4565-9164-39C4925E467B}    REG_EXPAND_SZ    ${value}\r\n\r\n`;
  assert.equal(parseWindowsDownloads(reg('%USERPROFILE%\\Downloads'), { USERPROFILE: 'C:\\Users\\me' }), 'C:\\Users\\me\\Downloads');
  assert.equal(parseWindowsDownloads(reg('D:\\My Files'), {}), 'D:\\My Files');
  assert.equal(parseWindowsDownloads(reg('%NOPE%\\x'), {}), undefined);
  assert.equal(parseXdgDownloads('XDG_DOWNLOAD_DIR="$HOME/Téléchargements"\n', '/home/me'), '/home/me/Téléchargements');
  assert.equal(parseXdgDownloads('# none', '/home/me'), undefined);
});

test('refuses a folder that links out of the workspace, or is a file', async () => {
  const outside = path.join(h.root, 'outside');
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(h.workspace, 'link'), 'junction');
  const at = (folder: string) => new CaptureStorage({ getWorkspaceRoot: () => h.workspace, getFolderSetting: () => folder, downloads: h.root });
  await assert.rejects(at('link/new').ensureFolder(), { code: 'INVALID_FOLDER' });
  assert.deepEqual(await fs.readdir(outside), []);
  await fs.writeFile(path.join(h.workspace, 'file'), '');
  await assert.rejects(at('file').ensureFolder(), { code: 'INVALID_FOLDER' });
});

test('detects insufficient disk space', async () => {
  await h.storage.assertFreeSpace(1);
  await assert.rejects(h.storage.assertFreeSpace(Number.MAX_SAFE_INTEGER), { code: 'DISK_FULL' });
});

test('saves a valid screenshot, tolerating a warning ahead of the image', async () => {
  for (const screencap of ['ok', 'warning']) {
    await h.setScenario({ screencap });
    const file = await h.screenshots.capture(DEVICE);
    const data = await fs.readFile(file);
    assert.equal(path.dirname(file), h.captures);
    assert.equal(data.subarray(0, 8).toString('hex'), PNG_SIGNATURE);
    assert.deepEqual(extractPng(data), data);
  }
});

test('leaves nothing behind when a screenshot fails', async () => {
  const before = await fs.readdir(h.captures);
  for (const [scenario, code] of [
    [{ screencap: 'truncated' }, 'SCREENSHOT_FAILED'], [{ screencap: 'empty' }, 'SCREENSHOT_FAILED'],
    [{ screencap: 'disconnect' }, 'DEVICE_DISCONNECTED'], [{ gone: true }, 'DEVICE_DISCONNECTED'],
  ] as const) {
    await h.setScenario(scenario);
    await assert.rejects(h.screenshots.capture(DEVICE), { code });
  }
  await assert.rejects(h.screenshots.capture({ ...DEVICE, status: 'unauthorized' }), { code: 'DEVICE_UNAUTHORIZED' });
  assert.deepEqual(await fs.readdir(h.captures), before);
});

test('lists history newest first and ignores other files', async () => {
  const other = await createHarness();
  try {
    assert.deepEqual(await other.history.list(), [], 'a missing folder is an empty history');
    await fs.mkdir(path.join(other.captures, 'folder.png'), { recursive: true });
    const write = (name: string, content = 'data') => fs.writeFile(path.join(other.captures, name), content);
    await Promise.all([
      write('Screenshot_2026-12-23_10-00-00.png'), write('Recording_2026-12-23_11-00-00.mp4', '123456'), write('Screenshot_2026-12-23_10-00-00_2.png'),
      write('notes.txt'), write('holiday.png'), write('Recording_2026-12-23_12-00-00.mp4', ''), write('Recording_2026-12-23_12-00-00.mp4.part'),
    ]);
    const list = await other.history.list();
    assert.deepEqual(list.map((entry) => entry.name), [
      'Recording_2026-12-23_11-00-00.mp4', 'Screenshot_2026-12-23_10-00-00_2.png', 'Screenshot_2026-12-23_10-00-00.png',
    ]);
    assert.deepEqual([list[0]?.kind, list[0]?.size], ['recording', 6]);
    await assert.rejects(other.history.find('../secret.png'), { code: 'CAPTURE_NOT_FOUND' });
  } finally {
    await other.dispose();
  }
});

test('turns ADB and file system failures into actionable errors', () => {
  const cases: [string, string | undefined][] = [
    ["error: device 'X' not found", 'DEVICE_DISCONNECTED'], ['error: device offline', 'DEVICE_OFFLINE'],
    ['error: device unauthorized.\nThis adb server\'s $ADB_VENDOR_KEYS is not set', 'DEVICE_UNAUTHORIZED'],
    ['error: insufficient permissions for device', 'DEVICE_NO_PERMISSIONS'], ['write failed: No space left on device', 'DISK_FULL'],
    ['error: cannot connect to daemon', 'ADB_FAILED'], ['something else', undefined],
  ];
  for (const [output, code] of cases) {
    assert.equal(classifyAdbOutput(output)?.code, code, output);
  }
  assert.equal(toDroidCaptureError(Object.assign(new Error(), { code: 'ENOSPC' })).code, 'DISK_FULL');
  assert.equal(toDroidCaptureError(Object.assign(new Error(), { code: 'EACCES' })).code, 'PERMISSION_DENIED');
  const unexpected = toDroidCaptureError(new TypeError('x is undefined'));
  assert.ok(unexpected instanceof DroidCaptureError && !unexpected.message.includes('undefined') && unexpected.detail?.includes('x is undefined'));
});

test('accepts only known webview messages', () => {
  assert.deepEqual(parseWebviewMessage({ type: 'takeScreenshot', extra: 1 }), { type: 'takeScreenshot' });
  assert.deepEqual(parseWebviewMessage({ type: 'deleteCapture', name: 'a.png' }), { type: 'deleteCapture', name: 'a.png' });
  for (const bad of [null, 'ready', {}, { type: 'exec' }, { type: 'toString' }, { type: 'selectDevice' }, { type: 'openCapture', name: '../a.png' }, { type: 'deleteCapture', name: 'c:\\a.png' }]) {
    assert.equal(parseWebviewMessage(bad), undefined);
  }
});

test('never puts the image path into a clipboard script', () => {
  const file = "/w/it's $(x).png";
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    for (const { args } of clipboardCommands(platform, file, {})) {
      assert.ok(args.every((argument) => argument === file || !argument.includes(file)));
    }
  }
});

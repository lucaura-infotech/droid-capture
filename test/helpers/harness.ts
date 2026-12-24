import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AdbManager } from '../../src/adb/adbManager';
import { DeviceDetector } from '../../src/adb/deviceDetector';
import { RecordingService, type RecordingSaved } from '../../src/adb/recordingService';
import { ScreenshotService } from '../../src/adb/screenshotService';
import type { Device } from '../../src/models/device';
import { CaptureStorage } from '../../src/services/captureStorage';
import { HistoryService } from '../../src/services/historyService';
import { PendingRecordings } from '../../src/services/pendingRecordings';
import type { DroidCaptureError, Logger } from '../../src/utils/errorHandler';

export const FAKE_ADB = path.join(__dirname, '..', '..', '..', 'test', 'helpers', 'fakeAdb.js');

export const DEVICE: Device = {
  id: 'SERIAL1', name: 'Pixel 7', status: 'connected', rawState: 'device', connection: 'usb', hardwareSerial: 'HW1',
};

/** Real services on a temporary workspace, talking to the scripted ADB through real processes and pipes. */
export async function createHarness(scenario: Record<string, unknown> = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidcapture-'));
  const workspace = path.join(root, 'workspace');
  const adbDir = path.join(root, 'adb');
  await Promise.all([workspace, path.join(adbDir, 'fs'), path.join(adbDir, 'proc')].map((dir) => fs.mkdir(dir, { recursive: true })));
  const setScenario = (value: Record<string, unknown>): Promise<void> => fs.writeFile(path.join(adbDir, 'scenario.json'), JSON.stringify(value));
  await setScenario(scenario);

  const logs: string[] = [];
  const log = (message: string): void => { logs.push(message); };
  const logger: Logger = { info: log, warn: log, error: log };
  const adb = new AdbManager({
    getConfiguredPath: () => 'adb',
    logger,
    locate: async () => FAKE_ADB,
    spawn: (file, args, options) => spawn(process.execPath, [file, ...args], { ...options, env: { ...process.env, FAKE_ADB_DIR: adbDir } }),
  });
  const storage = new CaptureStorage({ getWorkspaceRoot: () => workspace, getFolderSetting: () => 'captures', downloads: path.join(root, 'downloads') });
  const pending = new PendingRecordings(path.join(root, 'pending'), logger);
  const recordings = new RecordingService(adb, storage, pending, logger, { settleMs: 250, startMs: 8_000, finalizeMs: 1_500 });
  const saved: RecordingSaved[] = [];
  const failed: DroidCaptureError[] = [];
  const phases: string[] = [];
  recordings.on('saved', (result) => saved.push(result));
  recordings.on('failed', (error) => failed.push(error));
  recordings.on('change', () => phases.push(recordings.phase));

  return {
    root, workspace, captures: path.join(workspace, 'captures'), logs, logger, adb, storage, pending, recordings, saved, failed, phases, setScenario,
    history: new HistoryService(storage),
    screenshots: new ScreenshotService(adb, storage),
    detector: new DeviceDetector(adb, logger, undefined),
    remoteFiles: () => fs.readdir(path.join(adbDir, 'fs')),
    calls: async (): Promise<string[][]> => (await fs.readFile(path.join(adbDir, 'calls.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as string[]),
    dispose: async (): Promise<void> => {
      adb.dispose();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;

export async function waitUntil(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for a condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

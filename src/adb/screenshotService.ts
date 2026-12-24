import type { AdbDevice } from '../models/device';
import type { CaptureStorage } from '../services/captureStorage';
import { classifyAdbOutput, DroidCaptureError } from '../utils/errorHandler';
import { extractPng } from '../utils/fileUtils';
import type { AdbManager } from './adbManager';
import { assertUsable } from './deviceDetector';

const SCREENSHOT_TIMEOUT_MS = 30_000;

export class ScreenshotService {
  constructor(private readonly adb: AdbManager, private readonly storage: CaptureStorage) {}

  /** Captures the screen and returns the path of the saved PNG. */
  async capture(device: AdbDevice): Promise<string> {
    assertUsable(device);
    await this.storage.ensureFolder(); // Fail before touching the device.
    const capturedAt = new Date();
    // exec-out gives the raw bytes; `adb shell` may translate line endings and corrupt the image.
    const { stdout, stderr, code } = await this.adb.runOnDevice(device.id, ['exec-out', 'screencap', '-p'], { timeoutMs: SCREENSHOT_TIMEOUT_MS });
    const png = extractPng(stdout);
    if (!png) {
      const output = `${stderr}\n${stdout.subarray(0, 1000).toString('utf8')}`.trim();
      throw classifyAdbOutput(output) ?? new DroidCaptureError(
        'SCREENSHOT_FAILED',
        'The device did not return a complete screenshot. Unlock the phone and try again. Some apps block screenshots of secure screens.',
        `exit code ${code}, ${stdout.length} bytes. ${output}`,
      );
    }
    return this.storage.saveBuffer('Screenshot', 'png', capturedAt, png);
  }
}

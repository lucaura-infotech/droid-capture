import type { Logger } from '../utils/errorHandler';
import type { AdbManager } from '../adb/adbManager';
import type { DeviceDetector } from '../adb/deviceDetector';
import type { RecordingService } from '../adb/recordingService';
import type { ScreenshotService } from '../adb/screenshotService';
import type { CaptureStorage } from '../services/captureStorage';
import type { HistoryService } from '../services/historyService';
import type { PendingRecordings } from '../services/pendingRecordings';
import type { Notifier } from '../services/notifier';
import type { Settings } from '../services/settings';

/** The services that commands work with. Assembled once in extension.ts. */
export interface CommandContext {
  readonly logger: Logger;
  readonly adb: AdbManager;
  readonly detector: DeviceDetector;
  readonly screenshots: ScreenshotService;
  readonly recordings: RecordingService;
  readonly pending: PendingRecordings;
  readonly storage: CaptureStorage;
  readonly history: HistoryService;
  readonly notifier: Notifier;
  readonly settings: Settings;
  /** Re-renders the sidebar. */
  updateDashboard(): void;
  refreshHistory(): Promise<void>;
}

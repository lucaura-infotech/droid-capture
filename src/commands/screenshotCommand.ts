import type { CommandContext } from './context';
import { requireDevice } from './deviceCommand';

export class ScreenshotCommand {
  private running = false;

  constructor(private readonly context: CommandContext) {}

  get isRunning(): boolean {
    return this.running;
  }

  async execute(): Promise<void> {
    if (this.running) {
      return; // A second click while the first capture is running.
    }
    this.setRunning(true);
    try {
      this.context.storage.getFolder(); // Report an unusable folder before asking for a device.
      const device = await requireDevice(this.context);
      if (device) {
        const saved = await this.context.screenshots.capture(device);
        await this.context.refreshHistory();
        this.context.notifier.captureSaved('screenshot', saved);
      }
    } finally {
      this.setRunning(false);
    }
  }

  private setRunning(running: boolean): void {
    this.running = running;
    this.context.updateDashboard();
  }
}

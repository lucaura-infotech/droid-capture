import * as vscode from 'vscode';
import type { Device } from '../models/device';
import type { PendingRecording } from '../services/pendingRecordings';
import type { CommandContext } from './context';
import { requireDevice } from './deviceCommand';

export async function startRecording(context: CommandContext): Promise<void> {
  context.storage.getFolder();
  const device = await requireDevice(context);
  if (device) {
    await context.recordings.start(device, context.settings.bitRate);
    context.notifier.setNotice(undefined);
  }
}

/** The result is reported through the recording service's events. */
export async function stopRecording({ recordings }: CommandContext): Promise<void> {
  await recordings.stop();
}

/** Offers to save recordings that a disconnect, crash or window reload left on a phone. */
export class RecordingRecovery {
  /** Each is offered once per session, until its device reconnects. */
  private readonly offered = new Set<string>();
  private checking = false;

  constructor(private readonly context: CommandContext) {}

  async check(devices: readonly Device[]): Promise<void> {
    if (this.checking) {
      return;
    }
    this.checking = true;
    try {
      for (const record of await this.context.pending.listOrphans(this.context.recordings.activeToken)) {
        const device = devices.find((candidate) => candidate.status === 'connected' && matches(record, candidate));
        if (!device) {
          this.offered.delete(record.token);
        } else if (!this.offered.has(record.token)) {
          this.offered.add(record.token);
          void this.context.notifier.run(() => this.offer(record, device));
        }
      }
    } finally {
      this.checking = false;
    }
  }

  private async offer(record: PendingRecording, device: Device): Promise<void> {
    const { recordings, notifier, refreshHistory } = this.context;
    const choice = await vscode.window.showWarningMessage(
      `An unfinished recording from ${new Date(record.startedAt).toLocaleString()} is still on ${device.name}.`,
      'Recover', 'Delete from Phone',
    );
    if (choice === 'Recover') {
      const saved = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Recovering recording…' },
        () => recordings.recover(record, device.id),
      );
      await refreshHistory();
      notifier.captureSaved('recording', saved.path);
    } else if (choice === 'Delete from Phone') {
      await recordings.discard(record, device.id);
    }
  }
}

/** Wireless IDs change with every connection, so the hardware serial is compared when both are known. */
function matches(record: PendingRecording, device: Device): boolean {
  return record.hardwareSerial && device.hardwareSerial
    ? record.hardwareSerial === device.hardwareSerial
    : record.deviceId === device.id;
}

import * as path from 'node:path';
import * as vscode from 'vscode';
import type { DashboardNotice } from '../models/dashboard';
import { describeForLog, toDroidCaptureError, type DroidCaptureError, type Logger } from '../utils/errorHandler';
import { copyImageToClipboard } from './clipboardService';

export const PLATFORM_TOOLS_URL = 'https://developer.android.com/tools/releases/platform-tools';

/** The same wording VS Code uses for this action on each platform. */
export const REVEAL_LABEL = process.platform === 'win32' ? 'Reveal in File Explorer'
  : process.platform === 'darwin' ? 'Reveal in Finder' : 'Open Containing Folder';

/** Reports results as notifications, and keeps the latest one for the sidebar. */
export class Notifier {
  notice?: DashboardNotice;

  constructor(private readonly logger: Logger, private readonly onNoticeChanged: () => void) {}

  setNotice(notice: DashboardNotice | undefined): void {
    this.notice = notice;
    this.onNoticeChanged();
  }

  captureSaved(kind: 'screenshot' | 'recording', filePath: string, note = ''): void {
    const name = path.basename(filePath);
    this.logger.info(`Saved ${filePath}`);
    this.setNotice({ kind: 'success', message: `Saved ${name}` });
    const actions = ['Open', REVEAL_LABEL, ...(kind === 'screenshot' ? ['Copy'] : [])];
    void this.run(async () => {
      const choice = await vscode.window.showInformationMessage(`${kind === 'screenshot' ? 'Screenshot' : 'Recording'} saved: ${name}${note}`, ...actions);
      if (choice === 'Open') {
        await this.openCapture(filePath);
      } else if (choice === REVEAL_LABEL) {
        await this.revealCapture(filePath);
      } else if (choice === 'Copy') {
        await this.copyCapture(filePath);
      }
    });
  }

  async openCapture(filePath: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath));
  }

  async revealCapture(filePath: string): Promise<void> {
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(filePath));
  }

  async copyCapture(filePath: string): Promise<void> {
    await copyImageToClipboard(filePath);
    vscode.window.setStatusBarMessage('$(check) Screenshot copied to the clipboard', 4_000);
  }

  /** Logs the error and shows it with the actions that help to fix it. */
  error(error: unknown): void {
    const known = toDroidCaptureError(error);
    this.logger.error(describeForLog(known));
    this.setNotice({ kind: 'error', message: known.message });
    const actions = actionsFor(known);
    void this.run(async () => {
      const choice = await vscode.window.showErrorMessage(`DroidCapture: ${known.message}`, ...actions.map((action) => action.title));
      await actions.find((action) => action.title === choice)?.run();
    });
  }

  /** Runs an action started from the UI; whatever goes wrong is reported, never lost. */
  async run(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.error(error);
    }
  }
}

interface ErrorAction { title: string; run(): Promise<void> }

function actionsFor(error: DroidCaptureError): ErrorAction[] {
  const command = (title: string, id: string, ...args: unknown[]): ErrorAction => ({
    title, run: async () => { await vscode.commands.executeCommand(id, ...args); },
  });
  const log = command('Show Log', 'droidCapture.showLog');
  switch (error.code) {
    case 'ADB_NOT_FOUND':
      return [
        { title: 'Install Guide', run: async () => { await vscode.env.openExternal(vscode.Uri.parse(PLATFORM_TOOLS_URL)); } },
        command('Set ADB Path', 'workbench.action.openSettings', 'droidCapture.adbPath'),
      ];
    case 'NO_WORKSPACE':
      return [command('Open Folder', 'workbench.action.files.openFolder')];
    case 'INVALID_FOLDER':
      return [command('Open Settings', 'workbench.action.openSettings', 'droidCapture.captureFolder')];
    case 'NO_DEVICE':
    case 'DEVICE_UNAUTHORIZED':
    case 'DEVICE_OFFLINE':
    case 'DEVICE_NO_PERMISSIONS':
    case 'DEVICE_DISCONNECTED':
      return [command('Refresh Devices', 'droidCapture.refreshDevices'), log];
    default:
      return [log];
  }
}

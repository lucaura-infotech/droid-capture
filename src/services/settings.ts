import * as vscode from 'vscode';
import { MAX_BIT_RATE, MIN_BIT_RATE } from '../adb/recordingService';
import { DEFAULT_FOLDER_NAME, formatBitRate } from '../utils/fileUtils';

const SECTION = 'droidCapture';

/** Typed access to the settings, and the prompts that edit them from the sidebar. */
export class Settings {
  get adbPath(): string { return this.read('adbPath', 'adb'); }
  get captureFolder(): string { return this.read('captureFolder', ''); }
  get bitRate(): number { return this.read('recordingBitRate', 8_000_000); }

  /** Relative capture folders use the first folder of a multi-root workspace. */
  get workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.find((folder) => folder.uri.scheme === 'file')?.uri.fsPath;
  }

  /** How the sidebar shows the capture folder. */
  get captureFolderLabel(): string {
    return this.captureFolder.trim() || `Downloads/${DEFAULT_FOLDER_NAME}`;
  }

  async editCaptureFolder(currentFolder: string | undefined): Promise<void> {
    const downloads = { label: `$(desktop-download) Downloads/${DEFAULT_FOLDER_NAME}`, description: 'Default' };
    const browse = { label: '$(folder-opened) Choose a folder…' };
    const project = { label: '$(root-folder) "captures" folder in the open project' };
    const choice = await vscode.window.showQuickPick([downloads, browse, project], { title: `Save captures to (currently ${this.captureFolderLabel})` });
    if (choice === downloads) {
      await this.write('captureFolder', undefined, vscode.ConfigurationTarget.Global);
    } else if (choice === project) {
      await this.write('captureFolder', 'captures', vscode.ConfigurationTarget.Global);
    } else if (choice === browse) {
      const [folder] = await vscode.window.showOpenDialog({
        title: 'Choose where to save captures', openLabel: 'Save Captures Here', canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
        defaultUri: currentFolder ? vscode.Uri.file(currentFolder) : undefined,
      }) ?? [];
      if (folder) {
        await this.write('captureFolder', folder.fsPath, vscode.ConfigurationTarget.Global);
      }
    }
  }

  async editAdbPath(): Promise<void> {
    const automatic = { label: '$(search) Find ADB automatically', description: 'PATH, ANDROID_HOME, then the default SDK folder' };
    const browse = { label: '$(folder-opened) Choose the ADB executable…', description: this.adbPath === 'adb' ? undefined : this.adbPath };
    const choice = await vscode.window.showQuickPick([automatic, browse], { title: 'ADB executable' });
    if (choice === automatic) {
      await this.write('adbPath', undefined, vscode.ConfigurationTarget.Global);
    } else if (choice === browse) {
      const [file] = await vscode.window.showOpenDialog({ title: 'Choose the ADB executable', canSelectMany: false }) ?? [];
      if (file) {
        await this.write('adbPath', file.fsPath, vscode.ConfigurationTarget.Global);
      }
    }
  }

  async editBitRate(): Promise<void> {
    const presets = [
      { bitRate: 4_000_000, description: 'Small files' },
      { bitRate: 8_000_000, description: 'Default' },
      { bitRate: 12_000_000, description: 'High quality' },
      { bitRate: 20_000_000, description: 'Very high quality, large files' },
    ].map((preset) => ({ ...preset, label: formatBitRate(preset.bitRate), picked: preset.bitRate === this.bitRate }));
    const choice = await vscode.window.showQuickPick<vscode.QuickPickItem & { bitRate?: number }>(
      [...presets, { label: 'Custom…' }],
      { title: `Video bitrate (currently ${formatBitRate(this.bitRate)})` },
    );
    let bitRate = choice?.bitRate;
    if (choice && bitRate === undefined) {
      const input = await vscode.window.showInputBox({
        title: 'Video bitrate',
        prompt: 'Bits per second',
        value: String(this.bitRate),
        validateInput: (text) => /^\d+$/.test(text) && Number(text) >= MIN_BIT_RATE && Number(text) <= MAX_BIT_RATE
          ? undefined
          : `Enter a whole number between ${MIN_BIT_RATE} and ${MAX_BIT_RATE}.`,
      });
      bitRate = input === undefined ? undefined : Number(input);
    }
    if (bitRate !== undefined) {
      await this.write('recordingBitRate', bitRate, vscode.ConfigurationTarget.Global);
    }
  }

  private read<T>(key: string, fallback: T): T {
    const value = vscode.workspace.getConfiguration(SECTION).get<unknown>(key);
    return typeof value === typeof fallback ? value as T : fallback;
  }

  /** A workspace value would hide a user value, so an existing workspace value is what gets edited. */
  private async write(key: string, value: unknown, target: vscode.ConfigurationTarget): Promise<void> {
    const configuration = vscode.workspace.getConfiguration(SECTION);
    const hasWorkspaceValue = configuration.inspect(key)?.workspaceValue !== undefined;
    if (value === undefined && hasWorkspaceValue) {
      await configuration.update(key, undefined, vscode.ConfigurationTarget.Workspace); // Back to the default everywhere.
      await configuration.update(key, undefined, target);
      return;
    }
    await configuration.update(key, value, hasWorkspaceValue ? vscode.ConfigurationTarget.Workspace : target);
  }
}

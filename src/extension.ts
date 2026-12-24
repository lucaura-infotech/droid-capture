import { spawn } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AdbManager, type AdbManagerOptions } from './adb/adbManager';
import { DeviceDetector } from './adb/deviceDetector';
import { MAX_DURATION_SECONDS, RecordingService } from './adb/recordingService';
import { ScreenshotService } from './adb/screenshotService';
import type { CommandContext } from './commands/context';
import { connectWirelessly } from './commands/wirelessCommand';
import { pickDevice, refreshDevices, STATUS_LABELS } from './commands/deviceCommand';
import { openCapturesFolder, runCaptureAction } from './commands/historyCommand';
import { RecordingRecovery, startRecording, stopRecording } from './commands/recordingCommand';
import { ScreenshotCommand } from './commands/screenshotCommand';
import type { DashboardState } from './models/dashboard';
import { DashboardProvider } from './providers/dashboardProvider';
import type { WebviewMessage } from './providers/webviewMessages';
import { CaptureStorage } from './services/captureStorage';
import { HistoryService, type CaptureEntry } from './services/historyService';
import { Notifier, PLATFORM_TOOLS_URL, REVEAL_LABEL } from './services/notifier';
import { PendingRecordings } from './services/pendingRecordings';
import { Settings } from './services/settings';
import { describeForLog, toDroidCaptureError, type Logger } from './utils/errorHandler';
import { getDownloadsFolder } from './utils/downloadsFolder';
import { formatBitRate, formatBytes, formatDuration, isWorkspaceRelative } from './utils/fileUtils';

const SELECTED_DEVICE_KEY = 'selectedDeviceId';
const MAX_HISTORY_ITEMS = 100;

let shutdown: (() => Promise<void>) | undefined;

export async function activate(extension: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('DroidCapture', { log: true });
  const logger: Logger = output;
  const settings = new Settings();
  const adb = new AdbManager({ getConfiguredPath: () => settings.adbPath, logger, ...testAdb(extension) });
  const detector = new DeviceDetector(adb, logger, extension.workspaceState.get<string>(SELECTED_DEVICE_KEY));
  const storage = new CaptureStorage({ getWorkspaceRoot: () => settings.workspaceRoot, getFolderSetting: () => settings.captureFolder, downloads: await getDownloadsFolder() });
  const history = new HistoryService(storage);
  const pending = new PendingRecordings(path.join(extension.globalStorageUri.fsPath, 'pending-recordings'), logger);
  const recordings = new RecordingService(adb, storage, pending, logger);

  let captures: CaptureEntry[] = [];
  let historyLoading = true;
  let historyError: string | undefined;
  let refreshing = false;
  let viewVisible = false;

  /** The capture folder is inside the project, but no project is open. */
  const needsWorkspace = (): boolean => !settings.workspaceRoot && isWorkspaceRelative(settings.captureFolder);
  const currentFolder = (): string | undefined => {
    try {
      return storage.getFolder();
    } catch {
      return undefined; // The history section already explains what is wrong with the setting.
    }
  };
  const updateDashboard = (): void => dashboard.update();
  const refreshHistory = async (): Promise<void> => {
    try {
      captures = needsWorkspace() ? [] : await history.list();
      historyError = undefined;
    } catch (error) {
      logger.error(`Could not read the history: ${describeForLog(error)}`);
      captures = [];
      historyError = toDroidCaptureError(error).message;
    }
    historyLoading = false;
    updateDashboard();
  };

  const notifier = new Notifier(logger, updateDashboard);
  const context: CommandContext = {
    logger, adb, detector, recordings, pending, storage, history, notifier, settings, updateDashboard, refreshHistory,
    screenshots: new ScreenshotService(adb, storage),
  };
  const screenshot = new ScreenshotCommand(context);
  const recovery = new RecordingRecovery(context);

  const getState = (): DashboardState => ({
    adb: { version: detector.state.adbVersion, missing: detector.state.error?.code === 'ADB_NOT_FOUND', error: detector.state.error?.message },
    loadingDevices: detector.state.loading,
    refreshing,
    devices: detector.state.devices.map((device) => ({
      id: device.id, name: device.name, status: device.status, statusLabel: STATUS_LABELS[device.status],
      connection: device.connection, androidVersion: device.androidVersion, address: device.address,
    })),
    selectedId: detector.selected?.id,
    capturingScreenshot: screenshot.isRunning,
    recording: {
      phase: recordings.phase, elapsedMs: recordings.elapsedMs, limitMs: MAX_DURATION_SECONDS * 1000, deviceName: recordings.device?.name,
    },
    history: {
      items: captures.slice(0, MAX_HISTORY_ITEMS).map((capture) => ({
        name: capture.name, kind: capture.kind, sizeLabel: formatBytes(capture.size),
        capturedLabel: capture.capturedAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
      })),
      total: captures.length, loading: historyLoading, error: historyError,
    },
    needsWorkspace: needsWorkspace(),
    notice: notifier.notice,
    settings: { captureFolder: settings.captureFolderLabel, adbPath: settings.adbPath, bitRateLabel: formatBitRate(settings.bitRate) },
    revealLabel: REVEAL_LABEL,
  });

  const commands: Record<string, () => Promise<unknown>> = {
    'droidCapture.refreshDevices': async () => {
      refreshing = true;
      updateDashboard();
      try {
        await refreshDevices(context);
      } finally {
        refreshing = false;
        updateDashboard();
      }
    },
    'droidCapture.selectDevice': async () => {
      await detector.refresh();
      await pickDevice(context);
    },
    'droidCapture.connectWireless': () => connectWirelessly(context),
    'droidCapture.takeScreenshot': () => screenshot.execute(),
    'droidCapture.startRecording': () => startRecording(context),
    'droidCapture.stopRecording': () => stopRecording(context),
    'droidCapture.openCapturesFolder': () => openCapturesFolder(context),
    'droidCapture.openSettings': async () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extension.extension.id}`),
    'droidCapture.showLog': async () => output.show(true),
  };
  const runCommand = (id: string): Promise<void> => notifier.run(async () => { await commands[id]?.(); });

  const handleMessage = async (message: WebviewMessage): Promise<void> => {
    switch (message.type) {
      case 'ready': return updateDashboard();
      case 'refreshDevices':
      case 'connectWireless':
      case 'takeScreenshot':
      case 'startRecording':
      case 'stopRecording':
      case 'openCapturesFolder':
      case 'openSettings':
      case 'showLog': return runCommand(`droidCapture.${message.type}`);
      case 'selectDevice': return notifier.run(async () => detector.select(message.id));
      case 'refreshHistory': return refreshHistory();
      case 'openWorkspace': return notifier.run(async () => { await vscode.commands.executeCommand('workbench.action.files.openFolder'); });
      case 'installGuide': return notifier.run(async () => { await vscode.env.openExternal(vscode.Uri.parse(PLATFORM_TOOLS_URL)); });
      case 'dismissNotice': return notifier.setNotice(undefined);
      case 'editCaptureFolder': return notifier.run(() => settings.editCaptureFolder(currentFolder()));
      case 'editAdbPath': return notifier.run(() => settings.editAdbPath());
      case 'editBitRate': return notifier.run(() => settings.editBitRate());
      case 'openCapture':
      case 'revealCapture':
      case 'copyCapture':
      case 'deleteCapture': return notifier.run(() => runCaptureAction(context, message.type, message.name));
    }
  };

  /** Devices are only polled while someone is looking, or while a disconnect would matter. */
  const updatePolling = (): void => detector.setPolling(viewVisible || recordings.phase !== 'idle');
  const dashboard = new DashboardProvider(extension.extensionUri, {
    getState,
    handleMessage,
    onVisibilityChanged: (visible) => {
      viewVisible = visible;
      updatePolling();
      if (visible) {
        void refreshHistory();
      }
    },
  }, logger);

  const statusBar = vscode.window.createStatusBarItem('droidCapture.recording', vscode.StatusBarAlignment.Left, 100);
  statusBar.name = 'DroidCapture Recording';
  let statusTimer: NodeJS.Timeout | undefined;
  const updateStatusBar = (): void => {
    const { phase } = recordings;
    if (phase === 'recording') {
      statusBar.text = `$(record) ${formatDuration(recordings.elapsedMs)}`;
      statusBar.tooltip = `Recording ${recordings.device?.name ?? 'device'}. Click to stop.`;
      statusBar.command = 'droidCapture.stopRecording';
      statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      statusTimer ??= setInterval(updateStatusBar, 500);
    } else {
      clearInterval(statusTimer);
      statusTimer = undefined;
      statusBar.text = `$(sync~spin) ${phase === 'starting' ? 'Starting recording…' : 'Saving recording…'}`;
      statusBar.tooltip = undefined;
      statusBar.command = undefined;
      statusBar.backgroundColor = undefined;
    }
    if (phase === 'idle') {
      statusBar.hide();
    } else {
      statusBar.show();
    }
  };

  const checkRecovery = (): void => {
    recovery.check(detector.state.devices).catch((error: unknown) => logger.error(`Could not check for unfinished recordings: ${describeForLog(error)}`));
  };

  detector.on('change', () => {
    const recordingId = recordings.device?.id;
    if (recordingId && !detector.state.error && !detector.state.devices.some((device) => device.id === recordingId && device.status === 'connected')) {
      recordings.notifyDeviceLost();
    }
    void extension.workspaceState.update(SELECTED_DEVICE_KEY, detector.selected?.id ?? extension.workspaceState.get(SELECTED_DEVICE_KEY));
    updateDashboard();
    checkRecovery();
  });
  recordings.on('change', () => {
    void vscode.commands.executeCommand('setContext', 'droidCapture.recordingActive', recordings.phase === 'recording');
    updateStatusBar();
    updatePolling();
    updateDashboard();
  });
  recordings.on('saved', ({ path: filePath, reachedLimit }) => {
    void refreshHistory();
    notifier.captureSaved('recording', filePath, reachedLimit ? '. It stopped at Android\'s 3-minute limit.' : '');
  });
  recordings.on('failed', (error) => {
    void refreshHistory();
    notifier.error(error);
    checkRecovery();
  });

  let watcher: vscode.FileSystemWatcher | undefined;
  let watchTimer: NodeJS.Timeout | undefined;
  const watchCaptures = (): void => {
    watcher?.dispose();
    watcher = undefined;
    try {
      const pattern = new vscode.RelativePattern(vscode.Uri.file(storage.getFolder()), '*.{png,mp4}');
      watcher = vscode.workspace.createFileSystemWatcher(pattern);
      const changed = (): void => {
        clearTimeout(watchTimer);
        watchTimer = setTimeout(() => void refreshHistory(), 200);
      };
      watcher.onDidCreate(changed);
      watcher.onDidChange(changed);
      watcher.onDidDelete(changed);
    } catch (error) {
      logger.info(`Not watching the captures folder: ${toDroidCaptureError(error).message}`);
    }
  };

  extension.subscriptions.push(
    output, statusBar,
    vscode.window.registerWebviewViewProvider(DashboardProvider.viewId, dashboard),
    ...Object.keys(commands).map((id) => vscode.commands.registerCommand(id, () => runCommand(id))),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('droidCapture.adbPath')) {
        detector.resetAdb();
        void detector.refresh();
      }
      if (event.affectsConfiguration('droidCapture.captureFolder')) {
        watchCaptures();
        void refreshHistory();
      }
      if (event.affectsConfiguration('droidCapture')) {
        updateDashboard();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      watchCaptures();
      void refreshHistory();
    }),
    { dispose: () => { watcher?.dispose(); clearTimeout(watchTimer); clearInterval(statusTimer); } },
  );

  shutdown = async () => {
    detector.dispose();
    await recordings.shutdown();
    adb.dispose();
  };

  watchCaptures();
  void refreshHistory();
  // Starting ADB for everyone who has the extension installed would be intrusive, so at startup
  // it is only contacted when an unfinished recording is waiting on a phone.
  void notifier.run(async () => {
    if ((await pending.listOrphans(undefined)).length > 0) {
      await detector.refresh();
    }
  });
}

/** VS Code waits a few seconds for this, which is enough to let the phone finalize a recording. */
export async function deactivate(): Promise<void> {
  await shutdown?.();
}

/** Integration tests substitute a scripted ADB. Ignored unless VS Code itself runs in test mode. */
function testAdb(extension: vscode.ExtensionContext): Partial<AdbManagerOptions> {
  const script = process.env['DROIDCAPTURE_FAKE_ADB'];
  if (extension.extensionMode !== vscode.ExtensionMode.Test || !script) {
    return {};
  }
  return {
    locate: async () => script,
    spawn: (file, args, options) => spawn(process.execPath, [file, ...args], { ...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }),
  };
}

import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CommandContext } from '../../src/commands/context';
import { runCaptureAction } from '../../src/commands/historyCommand';
import { CaptureStorage } from '../../src/services/captureStorage';
import { HistoryService } from '../../src/services/historyService';
import { extractPng, isFinalizedMp4 } from '../../src/utils/fileUtils';

const COMMANDS = ['refreshDevices', 'selectDevice', 'takeScreenshot', 'startRecording', 'stopRecording', 'openCapturesFolder', 'openSettings', 'showLog'];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Called by VS Code inside the extension host. */
export async function run(): Promise<void> {
  const extension = vscode.extensions.all.find((candidate) => candidate.packageJSON.name === 'droidcapture');
  assert.ok(extension);
  await extension.activate();
  const registered = await vscode.commands.getCommands(true);
  for (const id of COMMANDS) {
    assert.ok(registered.includes(`droidCapture.${id}`), id);
  }
  console.log('ok: activates and registers its commands');

  const configuration = vscode.workspace.getConfiguration('droidCapture');
  assert.deepEqual([configuration.get('adbPath'), configuration.get('captureFolder'), configuration.get('recordingBitRate')], ['adb', '', 8_000_000]);
  console.log('ok: settings have their defaults');

  const defaults = (await vscode.workspace.openTextDocument(vscode.Uri.parse('vscode://defaultsettings/keybindings.json'))).getText();
  for (const { key } of extension.packageJSON.contributes.keybindings as { key: string }[]) {
    const owners = [...defaults.matchAll(/"key": "([^"]+)",\s*"command": "([^"]+)"/g)].filter((match) => match[1] === key).map((match) => match[2]);
    assert.ok(owners.length > 0 && owners.every((command) => command?.startsWith('droidCapture.')), `${key}: ${owners.join(', ')}`);
  }
  console.log('ok: keyboard shortcuts do not collide with built-in ones');

  await vscode.commands.executeCommand('droidCapture.dashboard.focus');
  await vscode.commands.executeCommand('droidCapture.refreshDevices');
  // Never the real Downloads folder: a full path outside the workspace, in the temporary user settings.
  const captures = path.join(vscode.workspace.workspaceFolders![0]!.uri.fsPath, '..', 'my captures');
  await configuration.update('captureFolder', captures, vscode.ConfigurationTarget.Global);

  await vscode.commands.executeCommand('droidCapture.takeScreenshot');
  const [screenshot] = await fs.readdir(captures);
  assert.match(screenshot ?? '', /^Screenshot_.*\.png$/);
  assert.ok(extractPng(await fs.readFile(path.join(captures, screenshot!))));
  console.log('ok: Take Screenshot saves a PNG');

  await vscode.commands.executeCommand('droidCapture.startRecording');
  await sleep(1_200);
  await vscode.commands.executeCommand('droidCapture.stopRecording');
  const recording = (await fs.readdir(captures)).find((name) => name.endsWith('.mp4'));
  assert.match(recording ?? '', /^Recording_/);
  assert.ok(await isFinalizedMp4(path.join(captures, recording!)));
  console.log('ok: Start and Stop Recording save an MP4');

  // VS Code refuses modal dialogs in test mode, so the confirmation is answered by a stub.
  const storage = new CaptureStorage({ getWorkspaceRoot: () => undefined, getFolderSetting: () => captures, downloads: captures });
  const context = { history: new HistoryService(storage), notifier: {}, refreshHistory: async () => {} } as unknown as CommandContext;
  const original = vscode.window.showWarningMessage;
  const answer = (value: string | undefined): void => { vscode.window.showWarningMessage = (async () => value) as unknown as typeof original; };
  try {
    answer(undefined);
    await runCaptureAction(context, 'deleteCapture', screenshot!);
    assert.ok((await fs.readdir(captures)).includes(screenshot!), 'cancelling keeps the file');
    answer('Delete');
    await runCaptureAction(context, 'deleteCapture', screenshot!);
    assert.deepEqual(await fs.readdir(captures), [recording]);
  } finally {
    vscode.window.showWarningMessage = original;
  }
  console.log('ok: Delete asks first and removes only the chosen file');
}

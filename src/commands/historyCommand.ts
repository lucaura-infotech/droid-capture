import * as vscode from 'vscode';
import type { CaptureMessageType } from '../providers/webviewMessages';
import type { CommandContext } from './context';

export async function openCapturesFolder({ storage }: CommandContext): Promise<void> {
  await vscode.env.openExternal(vscode.Uri.file(await storage.ensureFolder()));
}

/** Runs a history action on a capture, identified by file name and checked against the folder. */
export async function runCaptureAction(context: CommandContext, action: CaptureMessageType, name: string): Promise<void> {
  const { history, notifier, refreshHistory } = context;
  let capture;
  try {
    capture = await history.find(name);
  } catch (error) {
    await refreshHistory();
    throw error;
  }
  switch (action) {
    case 'openCapture': return notifier.openCapture(capture.path);
    case 'revealCapture': return notifier.revealCapture(capture.path);
    case 'copyCapture': return notifier.copyCapture(capture.path);
    case 'deleteCapture': {
      const choice = await vscode.window.showWarningMessage(`Delete ${capture.name}?`, { modal: true, detail: 'The file will be moved to the trash where that is supported.' }, 'Delete');
      if (choice === 'Delete') {
        await deleteFile(vscode.Uri.file(capture.path));
        if (notifier.notice?.message.includes(capture.name)) {
          notifier.setNotice(undefined);
        }
        await refreshHistory();
      }
    }
  }
}

async function deleteFile(uri: vscode.Uri): Promise<void> {
  try {
    await vscode.workspace.fs.delete(uri, { useTrash: true });
  } catch {
    // Network drives and some Linux setups have no trash. Ask before deleting for good.
    const choice = await vscode.window.showWarningMessage('The file could not be moved to the trash. Delete it permanently?', { modal: true }, 'Delete Permanently');
    if (choice) {
      await vscode.workspace.fs.delete(uri, { useTrash: false });
    }
  }
}

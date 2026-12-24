import * as vscode from 'vscode';
import { connectDevice, pairDevice, validateHost, validatePairingCode, validatePort } from '../adb/wirelessPairing';
import type { CommandContext } from './context';

const TITLE = 'Connect phone with Wi-Fi';

/**
 * Walks through Wireless debugging: pair once with the pairing code, then connect.
 * Returns without doing anything when the user dismisses a question.
 */
export async function connectWirelessly({ adb, detector, notifier, logger }: CommandContext): Promise<void> {
  const ask = (step: number, prompt: string, placeholder: string, validateInput: (value: string) => string | undefined, password = false) =>
    vscode.window.showInputBox({ title: `${TITLE} (${step}/4)`, prompt, placeHolder: placeholder, password, ignoreFocusOut: true, validateInput });

  const host = await ask(1, 'IP address of the phone. On the phone: Developer options > Wireless debugging.', '192.168.1.20', validateHost);
  if (host === undefined) {
    return;
  }

  const pairPort = await ask(2, 'Pairing port. Tap "Pair device with pairing code" on the phone and enter the port shown there.', '37123', validatePort);
  if (pairPort === undefined) {
    return;
  }

  const code = await ask(3, 'The 6-digit pairing code shown on the same phone screen.', '123456', validatePairingCode, true);
  if (code === undefined) {
    return;
  }

  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Pairing with the phone…' }, () =>
    pairDevice(adb, host, pairPort, code));
  logger.info(`Paired with ${host}:${pairPort}`);

  const confirmed = await vscode.window.showInformationMessage(
    'Paired. Now close the pairing screen on the phone. Back on the main Wireless debugging screen, note the port next to "IP address & Port". It is a different number.',
    { modal: true },
    'Continue',
  );
  if (confirmed !== 'Continue') {
    return;
  }

  const connectPort = await ask(4, 'Connection port from the main Wireless debugging screen (not the pairing port).', '41234', validatePort);
  if (connectPort === undefined) {
    return;
  }

  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Connecting to the phone…' }, () =>
    connectDevice(adb, host, connectPort));
  logger.info(`Connected to ${host}:${connectPort}`);
  detector.resetAdb();
  await detector.refresh();
  notifier.setNotice(undefined);
  void vscode.window.showInformationMessage('Phone connected. You can now take a screenshot or start recording.');
}

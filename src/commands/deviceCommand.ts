import * as vscode from 'vscode';
import { assertUsable } from '../adb/deviceDetector';
import type { Device, DeviceStatus } from '../models/device';
import { DroidCaptureError } from '../utils/errorHandler';
import type { CommandContext } from './context';

export const STATUS_LABELS: Record<DeviceStatus, string> = {
  connected: 'Connected',
  unauthorized: 'Unauthorized',
  offline: 'Offline',
  noPermissions: 'No permission',
  unavailable: 'Unavailable',
};

export async function refreshDevices({ detector, notifier }: CommandContext): Promise<void> {
  detector.resetAdb();
  await detector.refresh();
  if (detector.state.error) {
    throw detector.state.error;
  }
  if (notifier.notice?.kind === 'error') {
    notifier.setNotice(undefined);
  }
}

/** Shows a picker. Returns undefined when it is dismissed. */
export async function pickDevice({ detector }: CommandContext): Promise<Device | undefined> {
  const { devices } = detector.state;
  if (devices.length === 0) {
    throw noDeviceError();
  }
  const choice = await vscode.window.showQuickPick(
    devices.map((device) => ({
      label: `$(device-mobile) ${device.name}`,
      description: `${device.connection === 'wifi' ? 'Wi-Fi' : 'USB'} · ${STATUS_LABELS[device.status]}`,
      detail: device.id,
      device,
    })),
    { title: 'Select the Android device to capture', matchOnDetail: true },
  );
  if (choice) {
    detector.select(choice.device.id);
  }
  return choice?.device;
}

/**
 * Returns the device to capture from, based on a fresh device list, asking when there are several.
 * Returns undefined when the user dismisses the question.
 */
export async function requireDevice(context: CommandContext): Promise<Device | undefined> {
  const { detector } = context;
  await detector.refresh();
  if (detector.state.error) {
    throw detector.state.error;
  }
  if (detector.state.devices.length === 0) {
    throw noDeviceError();
  }
  const device = detector.selected ?? await pickDevice(context);
  if (device) {
    assertUsable(device);
  }
  return device;
}

function noDeviceError(): DroidCaptureError {
  return new DroidCaptureError('NO_DEVICE', 'No Android device is connected. Connect a phone with USB debugging or Wireless debugging enabled.');
}

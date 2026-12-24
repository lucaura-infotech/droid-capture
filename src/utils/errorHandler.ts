export type ErrorCode =
  | 'ADB_NOT_FOUND'
  | 'ADB_FAILED'
  | 'ADB_TIMEOUT'
  | 'NO_DEVICE'
  | 'DEVICE_SELECTION_REQUIRED'
  | 'DEVICE_UNAUTHORIZED'
  | 'DEVICE_OFFLINE'
  | 'DEVICE_NO_PERMISSIONS'
  | 'DEVICE_DISCONNECTED'
  | 'INVALID_DEVICE_ID'
  | 'SCREENSHOT_FAILED'
  | 'RECORDING_BUSY'
  | 'RECORDING_START_FAILED'
  | 'RECORDING_INVALID'
  | 'TRANSFER_FAILED'
  | 'NO_WORKSPACE'
  | 'INVALID_FOLDER'
  | 'DISK_FULL'
  | 'PERMISSION_DENIED'
  | 'CLIPBOARD_FAILED'
  | 'CAPTURE_NOT_FOUND'
  | 'UNEXPECTED';

/** An error whose message is safe and useful to show to the user. `detail` only goes to the log. */
export class DroidCaptureError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'DroidCaptureError';
  }
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

const DEVICE_MESSAGES = {
  DEVICE_UNAUTHORIZED: 'This device has not authorized this computer. Unlock the phone and accept the "Allow USB debugging?" prompt.',
  DEVICE_OFFLINE: 'The device is offline. Reconnect the cable, or turn Wireless debugging off and on, then refresh.',
  DEVICE_NO_PERMISSIONS: 'This computer is not allowed to access the USB device. On Linux, install the Android udev rules and reconnect the phone.',
  DEVICE_DISCONNECTED: 'The device disconnected. Reconnect it and try again.',
} as const;

export type DeviceErrorCode = keyof typeof DEVICE_MESSAGES;

export function deviceError(code: DeviceErrorCode, detail?: string): DroidCaptureError {
  return new DroidCaptureError(code, DEVICE_MESSAGES[code], detail);
}

/** Codes that mean the device itself could not be reached. */
export function isDeviceUnreachable(error: unknown): boolean {
  return error instanceof DroidCaptureError &&
    ['DEVICE_DISCONNECTED', 'DEVICE_OFFLINE', 'DEVICE_UNAUTHORIZED', 'DEVICE_NO_PERMISSIONS', 'ADB_TIMEOUT'].includes(error.code);
}

/** Turns ADB's output into an actionable error, or undefined when it matches nothing known. */
export function classifyAdbOutput(output: string): DroidCaptureError | undefined {
  const detail = output.trim();
  if (/device unauthorized|device still authorizing/i.test(output)) {
    return deviceError('DEVICE_UNAUTHORIZED', detail);
  }
  if (/insufficient permissions for device|no permissions/i.test(output)) {
    return deviceError('DEVICE_NO_PERMISSIONS', detail);
  }
  if (/device offline/i.test(output)) {
    return deviceError('DEVICE_OFFLINE', detail);
  }
  if (/device '.*' not found|device not found|no devices\/emulators found|error: closed|protocol fault|connection reset|device disconnected/i.test(output)) {
    return deviceError('DEVICE_DISCONNECTED', detail);
  }
  if (/cannot connect to daemon|failed to start daemon|failed to check server version/i.test(output)) {
    return new DroidCaptureError(
      'ADB_FAILED',
      'The ADB server could not be started. Run "adb kill-server" in a terminal, then refresh.',
      detail,
    );
  }
  if (/no space left/i.test(output)) {
    return new DroidCaptureError('DISK_FULL', 'There is not enough free storage to complete the capture.', detail);
  }
  return undefined;
}

/** Maps any thrown value to a DroidCaptureError, keeping the original text as detail. */
export function toDroidCaptureError(error: unknown): DroidCaptureError {
  if (error instanceof DroidCaptureError) {
    return error;
  }
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  switch ((error as NodeJS.ErrnoException | undefined)?.code) {
    case 'ENOSPC':
    case 'EDQUOT':
      return new DroidCaptureError('DISK_FULL', 'There is not enough free disk space on this computer to save the capture.', detail);
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return new DroidCaptureError('PERMISSION_DENIED', 'Permission denied while accessing the captures folder. Check the folder permissions, or choose another folder in settings.', detail);
    case 'ENOTDIR':
    case 'EEXIST':
      return new DroidCaptureError('INVALID_FOLDER', 'The capture folder path points to a file. Choose another folder in settings.', detail);
    default:
      return new DroidCaptureError('UNEXPECTED', 'Something went wrong. See the DroidCapture log for details.', detail);
  }
}

export function describeForLog(error: unknown): string {
  const known = toDroidCaptureError(error);
  return `[${known.code}] ${known.message}${known.detail ? `\n    ${known.detail.replace(/\r?\n/g, '\n    ')}` : ''}`;
}

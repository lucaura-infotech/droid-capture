import { DroidCaptureError } from '../utils/errorHandler';
import type { AdbManager } from './adbManager';

const HOST = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** Returns an error message, or undefined when the phone's IP address is usable. */
export function validateHost(value: string): string | undefined {
  const host = value.trim();
  if (!HOST.test(host) || host.split('.').some((part) => Number(part) > 255)) {
    return 'Enter the IP address shown on the phone, for example 192.168.1.20 (without the port).';
  }
  return undefined;
}

export function validatePort(value: string): string | undefined {
  const text = value.trim();
  if (!/^\d{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 65535) {
    return 'Enter the port number shown on the phone, for example 37123.';
  }
  return undefined;
}

export function validatePairingCode(value: string): string | undefined {
  return /^\d{6}$/.test(value.trim()) ? undefined : 'Enter the 6-digit pairing code shown on the phone.';
}

/** `adb pair` exits with 0 even when it fails, so the output has to be read. */
export function pairSucceeded(output: string): boolean {
  return /successfully paired/i.test(output);
}

export function connectSucceeded(output: string): boolean {
  return /\b(connected to|already connected to)\b/i.test(output) && !/failed|cannot|unable|refused/i.test(output);
}

const TIMEOUT_MS = 20_000;

/** Pairs this computer with a phone that is showing "Pair device with pairing code". */
export async function pairDevice(adb: AdbManager, host: string, port: string, code: string): Promise<void> {
  const result = await adb.run(['pair', `${host.trim()}:${port.trim()}`, code.trim()], { timeoutMs: TIMEOUT_MS });
  const output = `${result.stdout.toString('utf8')}\n${result.stderr}`.trim();
  if (!pairSucceeded(output)) {
    throw new DroidCaptureError(
      'ADB_FAILED',
      'Pairing failed. On the phone, close and reopen "Pair device with pairing code", then use the new IP address, port and code.',
      output,
    );
  }
}

/** Connects to the phone using the address on the main Wireless debugging screen. */
export async function connectDevice(adb: AdbManager, host: string, port: string): Promise<void> {
  const result = await adb.run(['connect', `${host.trim()}:${port.trim()}`], { timeoutMs: TIMEOUT_MS });
  const output = `${result.stdout.toString('utf8')}\n${result.stderr}`.trim();
  if (!connectSucceeded(output)) {
    throw new DroidCaptureError(
      'ADB_FAILED',
      'Could not connect. Check that Wireless debugging is on, that the phone and computer use the same Wi-Fi, and that the port is the one on the main Wireless debugging screen (not the pairing port).',
      output,
    );
  }
}

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DroidCaptureError } from './errorHandler';

export type CapturePrefix = 'Screenshot' | 'Recording';

const pad = (value: number): string => String(value).padStart(2, '0');

/** Local time as 2026-12-23_13-45-20. */
export function formatTimestamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

/** attempt 1 has no suffix; later attempts get _2, _3, and so on. */
export function captureFileName(prefix: CapturePrefix, extension: 'png' | 'mp4', date: Date, attempt = 1): string {
  return `${prefix}_${formatTimestamp(date)}${attempt > 1 ? `_${attempt}` : ''}.${extension}`;
}

export function parseCaptureDate(fileName: string): Date | undefined {
  const match = /^(?:Screenshot|Recording)_(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})(?:_\d+)?\.\w+$/.exec(fileName);
  if (!match) {
    return undefined;
  }
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const date = new Date(year, month - 1, day, hour, minute, second);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export const DEFAULT_FOLDER_NAME = 'DroidCapture';

export interface FolderContext {
  readonly workspaceRoot: string | undefined;
  readonly downloads: string;
}

/** True for settings such as "captures", which are relative to the workspace. */
export function isWorkspaceRelative(setting: string): boolean {
  const value = setting.trim();
  return value !== '' && !/^~(?:[\\/]|$)/.test(value) && !path.isAbsolute(value);
}

/**
 * Resolves the captureFolder setting: empty means Downloads/DroidCapture, absolute and "~" paths
 * are used as they are, and relative paths must stay inside the workspace.
 */
export function resolveCaptureFolder(setting: string, { workspaceRoot, downloads }: FolderContext): string {
  const value = setting.trim();
  if (value.includes('\0')) {
    throw new DroidCaptureError('INVALID_FOLDER', 'The capture folder setting is not valid. Choose another folder in settings.');
  }
  let resolved: string;
  if (value === '') {
    resolved = path.join(downloads, DEFAULT_FOLDER_NAME);
  } else if (isWorkspaceRelative(value)) {
    if (!workspaceRoot) {
      throw new DroidCaptureError('NO_WORKSPACE', 'The capture folder is set to a folder inside your project. Open a project, or choose another capture folder.');
    }
    resolved = path.resolve(workspaceRoot, value);
    if (!isInside(workspaceRoot, resolved)) {
      throw new DroidCaptureError('INVALID_FOLDER', 'A relative capture folder must stay inside the project. To save elsewhere, use a full path.', resolved);
    }
  } else {
    resolved = path.resolve(value.startsWith('~') ? path.join(os.homedir(), value.slice(1)) : value);
  }
  if (process.platform === 'win32' && /[<>:"|?*]/.test(resolved.slice(path.parse(resolved).root.length))) {
    throw new DroidCaptureError('INVALID_FOLDER', 'The capture folder contains characters that Windows does not allow.', resolved);
  }
  return resolved;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_END = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const MAX_PREAMBLE = 8192;

/**
 * Returns the complete PNG inside screencap's output, or undefined if there is none.
 * `exec-out` merges stderr into stdout, and devices with several displays print a warning
 * ahead of the image, so a short text preamble is tolerated.
 */
export function extractPng(output: Buffer): Buffer | undefined {
  const start = output.subarray(0, MAX_PREAMBLE + PNG_SIGNATURE.length).indexOf(PNG_SIGNATURE);
  if (start < 0) {
    return undefined;
  }
  const end = output.lastIndexOf(PNG_END);
  return end > start ? output.subarray(start, end + PNG_END.length) : undefined;
}

/**
 * Checks that an MP4 was finalized by walking its top-level boxes. screenrecord only writes the
 * `moov` index when it stops cleanly; without it no player can open the file.
 */
export async function isFinalizedMp4(filePath: string): Promise<boolean> {
  const handle = await fs.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(16);
    const seen = new Set<string>();
    let offset = 0;
    while (offset + 8 <= size) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) {
        return false;
      }
      let boxSize = header.readUInt32BE(0);
      if (boxSize === 1) {
        if (bytesRead < 16) {
          return false;
        }
        boxSize = Number(header.readBigUInt64BE(8));
      } else if (boxSize === 0) {
        boxSize = size - offset;
      }
      if (boxSize < 8 || offset + boxSize > size) {
        return false;
      }
      seen.add(header.toString('latin1', 4, 8));
      offset += boxSize;
    }
    return seen.has('ftyp') && seen.has('moov') && seen.has('mdat');
  } finally {
    await handle.close();
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

export function formatBitRate(bitsPerSecond: number): string {
  return `${Number((bitsPerSecond / 1_000_000).toFixed(1))} Mbps`;
}

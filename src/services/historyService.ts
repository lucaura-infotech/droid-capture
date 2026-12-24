import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { DroidCaptureError, toDroidCaptureError } from '../utils/errorHandler';
import { parseCaptureDate } from '../utils/fileUtils';
import type { CaptureStorage } from './captureStorage';

export interface CaptureEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: 'screenshot' | 'recording';
  readonly capturedAt: Date;
  readonly size: number;
}

/** Reads the history from the captures folder. The folder is the only source of truth. */
export class HistoryService {
  constructor(private readonly storage: CaptureStorage) {}

  /** Newest first. A folder that does not exist yet is an empty history. */
  async list(): Promise<CaptureEntry[]> {
    const folder = this.storage.getFolder();
    let names: string[];
    try {
      names = (await fs.readdir(folder, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw toDroidCaptureError(error);
    }
    const entries = await Promise.all(names.map((name) => this.read(folder, name)));
    return entries
      .filter((entry): entry is CaptureEntry => entry !== undefined)
      .sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime() || path.parse(b.name).name.localeCompare(path.parse(a.name).name, undefined, { numeric: true }));
  }

  /** Looks up a capture by file name. Only names that are actually in the history are accepted. */
  async find(name: string): Promise<CaptureEntry> {
    const entry = (await this.list()).find((candidate) => candidate.name === name);
    if (!entry) {
      throw new DroidCaptureError('CAPTURE_NOT_FOUND', 'That capture no longer exists. The history has been refreshed.', name);
    }
    return entry;
  }

  private async read(folder: string, name: string): Promise<CaptureEntry | undefined> {
    const extension = path.extname(name).toLowerCase();
    const capturedAt = parseCaptureDate(name);
    // The folder can be any folder, so files that DroidCapture did not create are left out.
    if (!capturedAt || (extension !== '.png' && extension !== '.mp4')) {
      return undefined;
    }
    const filePath = path.join(folder, name);
    try {
      const { size } = await fs.stat(filePath);
      if (size === 0) {
        return undefined; // A name reserved for a transfer that is still running.
      }
      return { name, path: filePath, kind: extension === '.png' ? 'screenshot' : 'recording', capturedAt, size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined; // Deleted between readdir and stat.
      }
      throw toDroidCaptureError(error);
    }
  }
}

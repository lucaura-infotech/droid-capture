import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { DroidCaptureError, toDroidCaptureError } from '../utils/errorHandler';
import { captureFileName, isInside, isWorkspaceRelative, resolveCaptureFolder, type CapturePrefix } from '../utils/fileUtils';

export interface CaptureStorageOptions {
  getWorkspaceRoot(): string | undefined;
  getFolderSetting(): string;
  /** The user's Downloads folder. */
  readonly downloads: string;
}

/** A file name held by an empty placeholder while the real content is transferred next to it. */
export interface Reservation {
  readonly finalPath: string;
  readonly temporaryPath: string;
  commit(): Promise<string>;
  discard(): Promise<void>;
}

const MAX_NAME_ATTEMPTS = 1000;

export class CaptureStorage {
  constructor(private readonly options: CaptureStorageOptions) {}

  /** The configured folder, which may not exist yet. */
  getFolder(): string {
    return resolveCaptureFolder(this.options.getFolderSetting(), { workspaceRoot: this.options.getWorkspaceRoot(), downloads: this.options.downloads });
  }

  async ensureFolder(): Promise<string> {
    const folder = this.getFolder();
    const root = isWorkspaceRelative(this.options.getFolderSetting()) ? this.options.getWorkspaceRoot() : undefined;
    try {
      // Check before creating, so mkdir cannot follow a link out of the workspace.
      if (root && !isInside(await fs.realpath(root), await realpathOfExistingPart(folder))) {
        throw new DroidCaptureError('INVALID_FOLDER', 'The capture folder links to a location outside the project. Choose another folder in settings.', folder);
      }
      await fs.mkdir(folder, { recursive: true });
    } catch (error) {
      throw toDroidCaptureError(error);
    }
    return folder;
  }

  async saveBuffer(prefix: CapturePrefix, extension: 'png' | 'mp4', date: Date, data: Buffer): Promise<string> {
    const reservation = await this.reserve(prefix, extension, date);
    try {
      await fs.writeFile(reservation.temporaryPath, data, { flag: 'wx' });
      return await reservation.commit();
    } catch (error) {
      await reservation.discard();
      throw toDroidCaptureError(error);
    }
  }

  /** Atomically claims a file name that does not exist yet, so nothing is ever overwritten. */
  async reserve(prefix: CapturePrefix, extension: 'png' | 'mp4', date: Date): Promise<Reservation> {
    const folder = await this.ensureFolder();
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
      const finalPath = path.join(folder, captureFileName(prefix, extension, date, attempt));
      try {
        await (await fs.open(finalPath, 'wx')).close();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          continue;
        }
        throw toDroidCaptureError(error);
      }
      const temporaryPath = `${finalPath}.part`;
      return {
        finalPath,
        temporaryPath,
        commit: async () => {
          await fs.rename(temporaryPath, finalPath); // Replaces only our own placeholder.
          return finalPath;
        },
        discard: async () => {
          await fs.rm(temporaryPath, { force: true });
          await fs.rm(finalPath, { force: true });
        },
      };
    }
    throw new DroidCaptureError('UNEXPECTED', 'Could not find a free file name in the captures folder.', folder);
  }

  async assertFreeSpace(requiredBytes: number): Promise<void> {
    const folder = await this.ensureFolder();
    const { bavail, bsize } = await fs.statfs(folder);
    if (bavail * bsize < requiredBytes) {
      throw new DroidCaptureError(
        'DISK_FULL',
        'There is not enough free disk space on this computer to save the capture.',
        `${requiredBytes} bytes needed, ${bavail * bsize} available in ${folder}`,
      );
    }
  }
}

async function realpathOfExistingPart(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch (error) {
    const parent = path.dirname(target);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === target) {
      throw error;
    }
    return path.join(await realpathOfExistingPart(parent), path.basename(target));
  }
}

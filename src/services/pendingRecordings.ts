import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { describeForLog, type Logger } from '../utils/errorHandler';

/** A recording whose temporary file may still be on the phone. */
export interface PendingRecording {
  readonly token: string;
  readonly deviceId: string;
  readonly hardwareSerial?: string;
  readonly deviceName: string;
  readonly remotePath: string;
  readonly remotePid: number;
  readonly startedAt: number;
  /** The extension host that owns the recording. */
  readonly ownerPid: number;
}

/** Older than any recording can be, so the owner PID must have been reused by another program. */
const STALE_AFTER_MS = 30 * 60 * 1000;

export function isRemoteRecordingPath(value: unknown): value is string {
  return typeof value === 'string' && /^\/(?:sdcard|data\/local\/tmp)\/droidcapture_\d+_[0-9a-f]+\.mp4$/.test(value);
}

/**
 * Remembers unfinished recordings across crashes, reloads and disconnects. Each is its own file,
 * because several VS Code windows share this folder.
 */
export class PendingRecordings {
  constructor(private readonly folder: string, private readonly logger: Logger) {}

  async add(record: PendingRecording): Promise<void> {
    await fs.mkdir(this.folder, { recursive: true });
    await fs.writeFile(this.fileOf(record.token), JSON.stringify(record));
  }

  async remove(token: string): Promise<void> {
    await fs.rm(this.fileOf(token), { force: true });
  }

  /** Recordings that no running window is taking care of. */
  async listOrphans(activeToken: string | undefined, now = Date.now()): Promise<PendingRecording[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
    const orphans: PendingRecording[] = [];
    for (const name of names.filter((candidate) => candidate.endsWith('.json'))) {
      const record = await this.read(path.join(this.folder, name));
      if (!record || record.token === activeToken) {
        continue;
      }
      const ownedByOther = record.ownerPid !== process.pid && isProcessAlive(record.ownerPid);
      if (!ownedByOther || now - record.startedAt > STALE_AFTER_MS) {
        orphans.push(record);
      }
    }
    return orphans;
  }

  private async read(file: string): Promise<PendingRecording | undefined> {
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<PendingRecording>;
      if (typeof value.token === 'string' && path.basename(file) === `${value.token}.json` && typeof value.deviceId === 'string' &&
        typeof value.deviceName === 'string' && isRemoteRecordingPath(value.remotePath) &&
        Number.isSafeInteger(value.remotePid) && Number.isSafeInteger(value.startedAt) && Number.isSafeInteger(value.ownerPid)) {
        return value as PendingRecording;
      }
      this.logger.warn(`Ignoring malformed recording record ${file}`);
    } catch (error) {
      this.logger.warn(`Could not read ${file}: ${describeForLog(error)}`);
    }
    return undefined;
  }

  private fileOf(token: string): string {
    return path.join(this.folder, `${token}.json`);
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // Signal 0 only checks for existence.
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

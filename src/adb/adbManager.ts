import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { classifyAdbOutput, deviceError, DroidCaptureError, type Logger } from '../utils/errorHandler';
import { ADB_MISSING_MESSAGE, locateAdb } from './adbLocator';

export interface AdbResult {
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly code: number | null;
}

export interface RunOptions {
  timeoutMs?: number;
  /** Aborting means the device is gone; the run rejects with DEVICE_DISCONNECTED. */
  signal?: AbortSignal;
  /** Leave routine polling out of the log. */
  quiet?: boolean;
}

export type SpawnFunction = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface AdbManagerOptions {
  getConfiguredPath(): string;
  logger: Logger;
  /** Replaced in tests. */
  spawn?: SpawnFunction;
  locate?: (configured: string) => Promise<string>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
/** Exit normally precedes close. A daemon started by adb can hold the pipes open, so don't wait forever. */
const CLOSE_GRACE_MS = 2_000;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

/** ADB serials, host:port, bracketed IPv6 and mDNS names such as "adb-X-Y (2)._adb-tls-connect._tcp". */
export function isValidDeviceId(id: string): boolean {
  return /^[A-Za-z0-9[][A-Za-z0-9._:%()[\] -]{0,254}$/.test(id);
}

/** The only place that starts ADB processes. Arguments are always arrays; no local shell is involved. */
export class AdbManager {
  private readonly children = new Set<ChildProcess>();
  private readonly spawnFunction: SpawnFunction;
  private readonly locate: (configured: string) => Promise<string>;
  private disposed = false;

  constructor(private readonly options: AdbManagerOptions) {
    this.spawnFunction = options.spawn ?? spawn;
    this.locate = options.locate ?? locateAdb;
  }

  /** Verifies that ADB runs and returns its version. */
  async getVersion(): Promise<string> {
    const output = await this.runChecked(['version'], { quiet: true });
    const text = output.toString('utf8');
    const version = /^Version\s+([\w.]+)/m.exec(text)?.[1] ?? /version\s+([\d.]+)/i.exec(text)?.[1];
    if (!version) {
      throw new DroidCaptureError('ADB_NOT_FOUND', 'The configured ADB path does not point to Android Debug Bridge.', text.slice(0, 500));
    }
    return version;
  }

  /** Runs ADB to completion. A non-zero exit code is returned, not thrown. */
  async run(args: readonly string[], options: RunOptions = {}): Promise<AdbResult> {
    if (options.signal?.aborted) {
      throw deviceError('DEVICE_DISCONNECTED');
    }
    const child = await this.start(args, options.quiet ?? false);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise<AdbResult>((resolve, reject) => {
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let bytes = 0;
      let graceTimer: NodeJS.Timeout | undefined;

      const cleanUp = (): void => {
        clearTimeout(timer);
        clearTimeout(graceTimer);
        options.signal?.removeEventListener('abort', onAbort);
      };
      const fail = (error: DroidCaptureError): void => {
        cleanUp();
        child.kill();
        reject(error);
      };
      const succeed = (code: number | null): void => {
        cleanUp();
        const result = { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString('utf8'), code };
        if (code !== 0) {
          this.options.logger.warn(`adb ${args.join(' ')} exited with code ${code}: ${result.stderr.trim() || '(no error output)'}`);
        }
        resolve(result);
      };
      const onAbort = (): void => fail(deviceError('DEVICE_DISCONNECTED'));
      const timer = setTimeout(() => {
        fail(new DroidCaptureError(
          'ADB_TIMEOUT',
          'The device did not respond in time. Check the connection and that the phone is unlocked, then try again.',
          `adb ${args.join(' ')} timed out after ${timeoutMs} ms`,
        ));
      }, timeoutMs);

      options.signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout?.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT_BYTES) {
          fail(new DroidCaptureError('ADB_FAILED', 'ADB returned far more data than expected.', `adb ${args.join(' ')}`));
          return;
        }
        stdout.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.once('error', (error) => fail(this.spawnError(error)));
      child.once('exit', (code) => {
        graceTimer = setTimeout(() => succeed(code), CLOSE_GRACE_MS);
      });
      child.once('close', succeed);
    });
  }

  /** Runs ADB and throws a classified error unless it exits with 0. */
  async runChecked(args: readonly string[], options: RunOptions = {}): Promise<Buffer> {
    const { stdout, stderr, code } = await this.run(args, options);
    if (code !== 0) {
      const output = `${stderr}\n${stdout.subarray(0, 2000).toString('utf8')}`;
      throw classifyAdbOutput(output) ??
        new DroidCaptureError('ADB_FAILED', 'An ADB command failed. See the DroidCapture log for details.', output.trim());
    }
    return stdout;
  }

  runOnDevice(deviceId: string, args: readonly string[], options?: RunOptions): Promise<AdbResult> {
    return this.run(this.deviceArgs(deviceId, args), options);
  }

  runOnDeviceChecked(deviceId: string, args: readonly string[], options?: RunOptions): Promise<Buffer> {
    return this.runChecked(this.deviceArgs(deviceId, args), options);
  }

  /** Starts a long-running command. The caller owns the process and must handle its "error" event. */
  startOnDevice(deviceId: string, args: readonly string[]): Promise<ChildProcess> {
    return this.start(this.deviceArgs(deviceId, args), false);
  }

  spawnError(error: Error): DroidCaptureError {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') {
      return new DroidCaptureError('ADB_NOT_FOUND', ADB_MISSING_MESSAGE, error.message);
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return new DroidCaptureError('PERMISSION_DENIED', 'ADB exists but could not be run. Check that the file is executable.', error.message);
    }
    return new DroidCaptureError('ADB_FAILED', 'ADB could not be started. See the DroidCapture log for details.', error.message);
  }

  /** Kills every process this manager started. The shared ADB server is left running. */
  dispose(): void {
    this.disposed = true;
    for (const child of this.children) {
      child.kill();
    }
    this.children.clear();
  }

  private deviceArgs(deviceId: string, args: readonly string[]): string[] {
    if (!isValidDeviceId(deviceId)) {
      throw new DroidCaptureError('INVALID_DEVICE_ID', 'The selected device has an invalid ID. Refresh the device list and select it again.', deviceId);
    }
    return ['-s', deviceId, ...args];
  }

  private async start(args: readonly string[], quiet: boolean): Promise<ChildProcess> {
    const executable = await this.locate(this.options.getConfiguredPath());
    if (this.disposed) {
      throw new DroidCaptureError('ADB_FAILED', 'DroidCapture is shutting down.');
    }
    if (!quiet) {
      this.options.logger.info(`adb ${args.join(' ')}`);
    }
    let child: ChildProcess;
    try {
      child = this.spawnFunction(executable, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      throw this.spawnError(error as Error);
    }
    this.children.add(child);
    const forget = (): void => { this.children.delete(child); };
    child.once('exit', forget);
    child.once('error', forget);
    return child;
  }
}

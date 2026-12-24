import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import type { RecordingPhase } from '../models/dashboard';
import type { Device } from '../models/device';
import type { CaptureStorage } from '../services/captureStorage';
import type { PendingRecording, PendingRecordings } from '../services/pendingRecordings';
import {
  classifyAdbOutput, describeForLog, deviceError, DroidCaptureError, isDeviceUnreachable, toDroidCaptureError, type Logger,
} from '../utils/errorHandler';
import { isFinalizedMp4 } from '../utils/fileUtils';
import type { AdbManager } from './adbManager';
import { assertUsable } from './deviceDetector';

/** The longest recording that every Android version supports. */
export const MAX_DURATION_SECONDS = 180;
export const MIN_BIT_RATE = 100_000;
export const MAX_BIT_RATE = 200_000_000;

/** /sdcard is the documented location; the second is used where /sdcard is not writable by the shell. */
const REMOTE_FOLDERS = ['/sdcard', '/data/local/tmp'];
const PID_MARKER = /DROIDCAPTURE_PID=(\d+)/;

export interface RecordingTimings {
  /** How long the device may take to start screenrecord. */
  startMs: number;
  /** screenrecord reports a bad encoder or path right away; only a process that outlives this is recording. */
  settleMs: number;
  /** How long screenrecord may take to finalize the MP4 after SIGINT. */
  finalizeMs: number;
  transferMs: number;
}

const DEFAULT_TIMINGS: RecordingTimings = { startMs: 15_000, settleMs: 800, finalizeMs: 20_000, transferMs: 600_000 };

export interface RecordingSaved {
  readonly path: string;
  readonly reachedLimit: boolean;
}

interface ExitInfo { readonly code: number | null }
type FinishReason = 'user' | 'exit' | 'deviceLost';

interface Session {
  readonly record: PendingRecording;
  readonly device: Device;
  readonly child: ChildProcess;
  readonly exited: Promise<ExitInfo>;
  readonly output: () => string;
  /** Monotonic start, for the elapsed time. */
  readonly startedAt: number;
  readonly deviceLost: AbortController;
  completion?: Promise<void>;
}

interface RecordingEvents {
  change: [];
  saved: [RecordingSaved];
  failed: [DroidCaptureError];
}

const delay = (ms: number): Promise<undefined> => new Promise((resolve) => setTimeout(() => resolve(undefined), ms));

/**
 * Owns the single recording session: idle -> starting -> recording -> stopping -> saving -> idle.
 *
 * screenrecord writes the MP4 index only when it ends by itself or receives SIGINT. SIGTERM, or a
 * second SIGINT, leaves an unplayable file. So the remote shell prints its PID and then exec's
 * screenrecord, which keeps that PID, and stopping means exactly one `kill -2 <pid>` followed by
 * waiting for the process to exit before the file is pulled and checked.
 *
 * Every session ends with exactly one "saved" or "failed" event, whatever ended it.
 */
export class RecordingService extends EventEmitter<RecordingEvents> {
  private currentPhase: RecordingPhase = 'idle';
  private session?: Session;
  private readonly timings: RecordingTimings;

  constructor(
    private readonly adb: AdbManager,
    private readonly storage: CaptureStorage,
    private readonly pending: PendingRecordings,
    private readonly logger: Logger,
    timings: Partial<RecordingTimings> = {},
  ) {
    super();
    this.timings = { ...DEFAULT_TIMINGS, ...timings };
  }

  get phase(): RecordingPhase { return this.currentPhase; }
  get device(): Device | undefined { return this.session?.device; }
  get activeToken(): string | undefined { return this.session?.record.token; }
  get elapsedMs(): number { return this.session ? performance.now() - this.session.startedAt : 0; }

  /** Resolves once the device is really recording. */
  async start(device: Device, bitRate: number): Promise<void> {
    if (this.currentPhase !== 'idle') {
      throw new DroidCaptureError('RECORDING_BUSY', 'A recording is already in progress. Stop it before starting another.');
    }
    assertUsable(device);
    if (!Number.isSafeInteger(bitRate) || bitRate < MIN_BIT_RATE || bitRate > MAX_BIT_RATE) {
      throw new DroidCaptureError('RECORDING_START_FAILED', 'The recording bitrate must be a whole number between 100000 and 200000000. Correct it in settings.');
    }
    this.setPhase('starting');
    try {
      await this.storage.assertFreeSpace((bitRate / 8) * 10); // Room for at least ten seconds.
      this.session = await this.launch(device, bitRate);
    } catch (error) {
      this.setPhase('idle');
      throw toDroidCaptureError(error);
    }
    const session = this.session;
    this.setPhase('recording');
    void session.exited.then(() => this.finish(session, 'exit'));
  }

  /** Stops the recording and resolves when it has been saved or has failed. */
  async stop(): Promise<void> {
    if (!this.session) {
      throw new DroidCaptureError('RECORDING_BUSY', this.currentPhase === 'starting' ? 'The recording is still starting.' : 'No recording is in progress.');
    }
    await this.finish(this.session, 'user');
  }

  /** Call when the recording device is no longer listed as connected. */
  notifyDeviceLost(): void {
    if (this.session) {
      this.session.deviceLost.abort();
      void this.finish(this.session, 'deviceLost');
    }
  }

  /**
   * For extension shutdown, which allows only a few seconds: lets the phone finalize the file and
   * leaves the pending record in place, so the video can be recovered at the next start.
   */
  async shutdown(timeoutMs = 3_000): Promise<void> {
    const session = this.session;
    this.removeAllListeners();
    if (session && this.currentPhase === 'recording') {
      session.completion = Promise.resolve();
      try {
        await this.interrupt(session.record, timeoutMs);
        await Promise.race([session.exited, delay(timeoutMs)]);
      } catch (error) {
        this.logger.error(`Could not stop the recording during shutdown: ${describeForLog(error)}`);
      }
    }
  }

  /** Saves a recording left on the phone by an earlier session. */
  async recover(record: PendingRecording, deviceId: string): Promise<RecordingSaved> {
    const target = { ...record, deviceId };
    await this.stopOrphan(target);
    const exists = await this.adb.runOnDevice(deviceId, ['shell', `ls ${target.remotePath}`]);
    const output = `${exists.stderr}\n${exists.stdout.toString('utf8')}`;
    if (exists.code !== 0 || /no such file/i.test(output)) {
      const unreachable = classifyAdbOutput(output);
      if (unreachable) {
        throw unreachable;
      }
      await this.pending.remove(record.token);
      throw new DroidCaptureError('RECORDING_INVALID', 'The unfinished recording is no longer on the phone.', output.trim());
    }
    return { path: await this.retrieve(target), reachedLimit: false };
  }

  /** Deletes a recording left on the phone by an earlier session. */
  async discard(record: PendingRecording, deviceId: string): Promise<void> {
    const target = { ...record, deviceId };
    await this.stopOrphan(target);
    await this.adb.runOnDeviceChecked(deviceId, ['shell', `rm -f ${target.remotePath}`]);
    await this.pending.remove(record.token);
  }

  private async launch(device: Device, bitRate: number): Promise<Session> {
    let failure: DroidCaptureError | undefined;
    for (const folder of REMOTE_FOLDERS) {
      const token = `${Date.now()}_${randomBytes(4).toString('hex')}`;
      const remotePath = `${folder}/droidcapture_${token}.mp4`;
      try {
        return await this.launchAt(device, bitRate, token, remotePath);
      } catch (error) {
        failure = toDroidCaptureError(error);
        if (isDeviceUnreachable(failure)) {
          throw failure;
        }
        await this.removeRemote(device.id, remotePath);
        await this.pending.remove(token);
        if (!/unable to open|couldn't open|permission denied|read-only file system/i.test(failure.detail ?? '')) {
          throw failure;
        }
        this.logger.warn(`Cannot record to ${folder}: ${failure.detail}`);
      }
    }
    throw failure ?? new DroidCaptureError('RECORDING_START_FAILED', 'The recording could not be started.');
  }

  private async launchAt(device: Device, bitRate: number, token: string, remotePath: string): Promise<Session> {
    // Only a validated integer and a generated path are interpolated into the device's shell.
    const script = `echo DROIDCAPTURE_PID=$$; exec screenrecord --bit-rate ${bitRate} --time-limit ${MAX_DURATION_SECONDS} ${remotePath}`;
    const child = await this.adb.startOnDevice(device.id, ['shell', script]);
    let text = '';
    const exited = new Promise<ExitInfo>((resolve) => {
      child.once('error', (error) => {
        text += error.message;
        resolve({ code: -1 });
      });
      child.once('exit', (code) => resolve({ code }));
    });
    const pidSeen = new Promise<number>((resolve) => {
      const collect = (chunk: Buffer): void => {
        text = (text + chunk.toString('utf8')).slice(-8_000);
        const pid = PID_MARKER.exec(text)?.[1];
        if (pid) {
          resolve(Number(pid));
        }
      };
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
    });

    const pid = await Promise.race([pidSeen, exited.then(() => undefined), delay(this.timings.startMs)]);
    if (pid === undefined) {
      child.kill();
      await delay(50); // Let the last output arrive.
      throw startError(text);
    }
    const startedAt = performance.now();
    const record: PendingRecording = {
      token, remotePath, remotePid: pid, deviceId: device.id, hardwareSerial: device.hardwareSerial,
      deviceName: device.name, startedAt: Date.now(), ownerPid: process.pid,
    };
    try {
      await this.pending.add(record);
    } catch (error) {
      child.kill();
      throw error;
    }
    if (await Promise.race([exited, delay(this.timings.settleMs)])) {
      await delay(50);
      throw startError(text);
    }
    return { record, device, child, exited, startedAt, output: () => text, deviceLost: new AbortController() };
  }

  private finish(session: Session, reason: FinishReason): Promise<void> {
    session.completion ??= this.complete(session, reason);
    return session.completion;
  }

  private async complete(session: Session, reason: FinishReason): Promise<void> {
    let saved: RecordingSaved | undefined;
    let failure: DroidCaptureError | undefined;
    try {
      this.setPhase('stopping');
      await this.endRemoteProcess(session, reason);
      this.setPhase('saving');
      const reachedLimit = reason === 'exit' && performance.now() - session.startedAt >= (MAX_DURATION_SECONDS - 5) * 1000;
      saved = { path: await this.retrieve(session.record, session.deviceLost.signal), reachedLimit };
    } catch (error) {
      failure = toDroidCaptureError(error);
      if (isDeviceUnreachable(failure)) {
        failure = new DroidCaptureError(
          'DEVICE_DISCONNECTED',
          'The phone disconnected before the recording was saved. Reconnect it and DroidCapture will offer to recover the video.',
          failure.detail ?? failure.message,
        );
      }
    }
    session.child.kill(); // Has already exited, except after a timeout or a disconnect.
    this.session = undefined;
    this.setPhase('idle');
    if (saved) {
      this.emit('saved', saved);
    } else if (failure) {
      this.emit('failed', failure);
    }
  }

  private async endRemoteProcess(session: Session, reason: FinishReason): Promise<void> {
    if (reason === 'deviceLost') {
      throw deviceError('DEVICE_DISCONNECTED');
    }
    if (reason === 'user') {
      await this.interrupt(session.record, 10_000, session.deviceLost.signal);
      const aborted = new Promise<undefined>((resolve) => {
        session.deviceLost.signal.addEventListener('abort', () => resolve(undefined), { once: true });
      });
      if (!await Promise.race([session.exited, delay(this.timings.finalizeMs), aborted])) {
        if (session.deviceLost.signal.aborted) {
          throw deviceError('DEVICE_DISCONNECTED');
        }
        // Signalling again would kill it mid-write, and pulling now would copy half a file.
        throw new DroidCaptureError(
          'TRANSFER_FAILED',
          'The phone is taking too long to finish the video. It is still stored there, and DroidCapture will offer to recover it.',
          `screenrecord did not exit within ${this.timings.finalizeMs} ms of SIGINT`,
        );
      }
      return;
    }
    const { code } = await session.exited;
    this.logger.info(`screenrecord ended by itself with code ${code}. ${session.output().trim()}`);
    if (code !== 0) {
      // The connection may have dropped for a moment, with screenrecord still finalizing the file.
      await this.stopOrphan(session.record, session.deviceLost.signal);
    }
  }

  /** Sends one SIGINT. "No such process" only means that the recording had just ended. */
  private async interrupt(record: PendingRecording, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const { stdout, stderr, code } = await this.adb.runOnDevice(record.deviceId, ['shell', `kill -2 ${record.remotePid}`], { timeoutMs, signal });
    if (code !== 0) {
      const problem = classifyAdbOutput(`${stderr}\n${stdout.toString('utf8')}`);
      if (problem) {
        throw problem;
      }
    }
  }

  /**
   * Makes sure a detached recording has ended. The PID may have been reused, so it is matched with
   * the file name. Losing the connection sends SIGHUP, which already starts finalization, and a
   * second signal would abort that; so it waits first and only then sends SIGINT.
   */
  private async stopOrphan(record: PendingRecording, signal?: AbortSignal): Promise<void> {
    const fileName = record.remotePath.slice(record.remotePath.lastIndexOf('/') + 1);
    const isRunning = `grep -q ${fileName} /proc/${record.remotePid}/cmdline 2>/dev/null`;
    const waitFor = (seconds: number): string => `i=0; while [ $i -lt ${seconds} ] && ${isRunning}; do sleep 1; i=$((i+1)); done`;
    const script = `${waitFor(4)}; if ${isRunning}; then kill -2 ${record.remotePid}; ${waitFor(10)}; fi; true`;
    await this.adb.runOnDeviceChecked(record.deviceId, ['shell', script], { timeoutMs: 25_000, signal });
  }

  /** Pulls, checks and saves the MP4, then removes it from the phone. */
  private async retrieve(record: PendingRecording, signal?: AbortSignal): Promise<string> {
    const { deviceId, remotePath } = record;
    const sizeResult = await this.adb.runOnDevice(deviceId, ['shell', `stat -c %s ${remotePath}`], { signal });
    const remoteSize = Number.parseInt(sizeResult.stdout.toString('utf8'), 10);
    if (remoteSize > 0) {
      await this.storage.assertFreeSpace(remoteSize);
    }

    const target = await this.storage.reserve('Recording', 'mp4', new Date(record.startedAt));
    try {
      try {
        await this.adb.runOnDeviceChecked(deviceId, ['pull', remotePath, target.temporaryPath], { timeoutMs: this.timings.transferMs, signal });
        const localSize = (await fs.stat(target.temporaryPath)).size;
        if (remoteSize > 0 && localSize !== remoteSize) {
          throw new DroidCaptureError('TRANSFER_FAILED', 'The transfer was incomplete.', `${localSize} of ${remoteSize} bytes`);
        }
      } catch (error) {
        const known = toDroidCaptureError(error);
        if (isDeviceUnreachable(known) || known.code === 'DISK_FULL') {
          throw known;
        }
        // The pending record stays, so nothing is lost: the user is offered a recovery.
        throw new DroidCaptureError(
          'TRANSFER_FAILED',
          'The recording could not be copied from the phone. It is still stored there, and DroidCapture will offer to recover it.',
          known.detail ?? known.message,
        );
      }
      if (!await isFinalizedMp4(target.temporaryPath)) {
        await this.forget(record);
        throw new DroidCaptureError('RECORDING_INVALID', 'The phone did not produce a playable video. Record for at least a few seconds with the screen on, then try again.');
      }
      const saved = await target.commit();
      await this.forget(record);
      return saved;
    } catch (error) {
      await target.discard();
      throw error;
    }
  }

  /** The record is kept when the phone cannot be cleaned, so that it is retried later. */
  private async forget(record: PendingRecording): Promise<void> {
    if (await this.removeRemote(record.deviceId, record.remotePath)) {
      await this.pending.remove(record.token);
    }
  }

  /** A failed clean-up must not turn a saved recording into an error, so it is only logged. */
  private async removeRemote(deviceId: string, remotePath: string): Promise<boolean> {
    try {
      await this.adb.runOnDeviceChecked(deviceId, ['shell', `rm -f ${remotePath}`]);
      return true;
    } catch (error) {
      this.logger.error(`Could not delete ${remotePath} from the phone: ${describeForLog(error)}`);
      return false;
    }
  }

  private setPhase(phase: RecordingPhase): void {
    this.currentPhase = phase;
    this.logger.info(`Recording: ${phase}`);
    this.emit('change');
  }
}

function startError(output: string): DroidCaptureError {
  const text = output.replace(PID_MARKER, '').trim();
  return classifyAdbOutput(text) ?? new DroidCaptureError(
    'RECORDING_START_FAILED',
    'The phone could not start recording. Unlock the screen, close other screen recorders, or lower the bitrate, then try again.',
    text || 'screenrecord ended without any output',
  );
}

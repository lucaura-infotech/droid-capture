import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { RecordingService } from '../../src/adb/recordingService';
import { isFinalizedMp4 } from '../../src/utils/fileUtils';
import { createHarness, DEVICE, waitUntil, type Harness } from '../helpers/harness';

const BIT_RATE = 8_000_000;

function recordingTest(name: string, scenario: Record<string, unknown>, body: (h: Harness) => Promise<void>): void {
  test(name, async () => {
    const h = await createHarness(scenario);
    try {
      await body(h);
    } finally {
      await h.dispose();
    }
  });
}
const mp4s = async (h: Harness): Promise<string[]> => (await fs.readdir(h.captures).catch(() => [])).sort();

describe('recording', { concurrency: 6 }, () => {
  recordingTest('records, finalizes, saves and cleans up the phone', {}, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    assert.equal(h.recordings.phase, 'recording');
    await assert.rejects(h.recordings.start(DEVICE, BIT_RATE), { code: 'RECORDING_BUSY' });
    await Promise.all([h.recordings.stop(), h.recordings.stop()]); // A double click.
    assert.deepEqual(h.phases, ['starting', 'recording', 'stopping', 'saving', 'idle']);
    assert.equal(h.saved.length, 1);
    assert.equal(h.failed.length, 0);
    assert.ok(await isFinalizedMp4(h.saved[0]!.path));
    assert.match(path.basename(h.saved[0]!.path), /^Recording_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.mp4$/);
    assert.deepEqual(await mp4s(h), [path.basename(h.saved[0]!.path)]);
    assert.deepEqual(await h.remoteFiles(), []);
    assert.deepEqual(await h.pending.listOrphans(undefined), []);
    const calls = await h.calls();
    assert.equal(calls.filter((call) => call[3]?.startsWith('kill')).length, 1, 'a second SIGINT would corrupt the file');
    assert.ok(calls.some((call) => call[3]?.includes('--bit-rate 8000000 --time-limit 180 ')));
  });

  recordingTest('saves by itself when the time limit is reached', { recordMs: 600 }, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    await waitUntil(() => h.saved.length === 1);
    assert.equal(h.recordings.phase, 'idle');
    await assert.rejects(h.recordings.stop(), { code: 'RECORDING_BUSY' });
  });

  recordingTest('reports a start failure and allows another try', { record: 'encoder-error' }, async (h) => {
    await assert.rejects(h.recordings.start(DEVICE, BIT_RATE), (error: { code: string; detail: string }) =>
      error.code === 'RECORDING_START_FAILED' && error.detail.includes('unable to configure'));
    assert.equal(h.recordings.phase, 'idle');
    await h.setScenario({});
    await h.recordings.start(DEVICE, BIT_RATE);
    await h.recordings.stop();
    assert.equal(h.saved.length, 1);
  });

  recordingTest('falls back when /sdcard is not writable', { record: 'sdcard-denied' }, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    await h.recordings.stop();
    assert.equal(h.saved.length, 1);
    assert.ok((await h.calls()).some((call) => call[2] === 'pull' && call[3]?.startsWith('/data/local/tmp/')));
  });

  recordingTest('rejects unusable devices and bitrates', {}, async (h) => {
    await assert.rejects(h.recordings.start({ ...DEVICE, status: 'offline' }, BIT_RATE), { code: 'DEVICE_OFFLINE' });
    for (const bitRate of [0, 1.5, Number.NaN, 1e9]) {
      await assert.rejects(h.recordings.start(DEVICE, bitRate), { code: 'RECORDING_START_FAILED' });
    }
    assert.equal(h.recordings.phase, 'idle');
  });

  recordingTest('does not save an unplayable file', { record: 'unplayable' }, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    await h.recordings.stop();
    assert.equal(h.failed[0]?.code, 'RECORDING_INVALID');
    assert.deepEqual(await mp4s(h), []);
    assert.deepEqual(await h.remoteFiles(), []);
  });

  recordingTest('survives a disconnect and recovers the video later', {}, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    await h.setScenario({ gone: true });
    h.recordings.notifyDeviceLost();
    await waitUntil(() => h.failed.length === 1);
    assert.equal(h.failed[0]?.code, 'DEVICE_DISCONNECTED');
    assert.equal(h.recordings.phase, 'idle');
    const [orphan] = await h.pending.listOrphans(undefined);
    assert.ok(orphan);
    await assert.rejects(h.recordings.recover(orphan, 'SERIAL1'), { code: 'DEVICE_DISCONNECTED' });
    // The phone finalized the file when it lost the connection.
    const file = path.join(h.root, 'adb', 'fs', orphan.remotePath.replace(/\//g, '_'));
    await fs.appendFile(file, Buffer.from('000000086d6f6f76', 'hex'));
    await fs.rm(path.join(h.root, 'adb', 'proc', String(orphan.remotePid)), { force: true });
    await h.setScenario({});
    const { path: saved } = await h.recordings.recover(orphan, '192.168.1.20:4000');
    assert.ok(await isFinalizedMp4(saved));
    assert.deepEqual(await h.remoteFiles(), []);
    assert.deepEqual(await h.pending.listOrphans(undefined), []);
  });

  recordingTest('keeps the video on the phone when the transfer fails', { pull: 'fail' }, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    await h.recordings.stop();
    assert.equal(h.failed[0]?.code, 'TRANSFER_FAILED');
    assert.deepEqual(await mp4s(h), []);
    assert.equal((await h.remoteFiles()).length, 1);
    const [orphan] = await h.pending.listOrphans(undefined);
    assert.ok(orphan);
    await h.setScenario({});
    await h.recordings.discard(orphan, 'SERIAL1');
    assert.deepEqual(await h.remoteFiles(), []);
    assert.deepEqual(await h.pending.listOrphans(undefined), []);
  });

  recordingTest('does not copy a half-written file when the phone hangs', { record: 'hang' }, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    await h.recordings.stop();
    assert.equal(h.failed[0]?.code, 'TRANSFER_FAILED');
    assert.equal((await h.pending.listOrphans(undefined)).length, 1);
    assert.deepEqual(await mp4s(h), []);
  });

  recordingTest('lets the phone finalize on shutdown, for recovery at the next start', {}, async (h) => {
    await h.recordings.start(DEVICE, BIT_RATE);
    await h.recordings.shutdown();
    const [orphan] = await h.pending.listOrphans(undefined);
    assert.ok(orphan);
    const nextStart = new RecordingService(h.adb, h.storage, h.pending, h.logger);
    assert.ok(await isFinalizedMp4((await nextStart.recover(orphan, 'SERIAL1')).path));
  });

  recordingTest('leaves recordings of other running windows alone', {}, async (h) => {
    const record = {
      token: 't1', deviceId: 'SERIAL1', deviceName: 'Pixel', remotePath: '/sdcard/droidcapture_1_ab.mp4', remotePid: 1, startedAt: Date.now(), ownerPid: process.ppid,
    };
    await h.pending.add(record);
    await h.pending.add({ ...record, token: 'evil', remotePath: '/sdcard/x; reboot', ownerPid: process.pid });
    assert.deepEqual(await h.pending.listOrphans(undefined), []);
    assert.equal((await h.pending.listOrphans(undefined, Date.now() + 3_600_000)).length, 1);
  });
});

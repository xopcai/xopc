import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RollingFileStream } from '../streams.js';
import { compressLogFile, rotateLogs, runLogMaintenance } from '../rotation.js';

function writeChunk(stream: RollingFileStream, data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(data, (err) => (err ? reject(err) : resolve()));
  });
}

function endStream(stream: RollingFileStream): Promise<void> {
  return new Promise((resolve) => {
    stream.end(() => resolve());
  });
}

describe('RollingFileStream and streaming log rotation', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-log-rolling-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('rolls over to a new daily file when the UTC date changes', async () => {
    let currentTime = new Date('2026-12-28T23:59:58.000Z');
    const stream = new RollingFileStream({
      logDir: dir,
      type: 'app',
      maxBytes: 1024 * 1024,
      now: () => currentTime,
    });

    await writeChunk(stream, '{"msg":"day1"}\n');
    expect(stream.getActivePath()).toBe(join(dir, 'app-2026-12-28.log'));

    currentTime = new Date('2026-12-29T00:00:02.000Z');
    await writeChunk(stream, '{"msg":"day2"}\n');
    expect(stream.getActivePath()).toBe(join(dir, 'app-2026-12-29.log'));

    await endStream(stream);

    expect(readFileSync(join(dir, 'app-2026-12-28.log'), 'utf-8')).toBe('{"msg":"day1"}\n');
    expect(readFileSync(join(dir, 'app-2026-12-29.log'), 'utf-8')).toBe('{"msg":"day2"}\n');
  });

  it('rotates automatically when maxBytes is exceeded without dropping writes', async () => {
    const rotatedPaths: string[] = [];
    const fixedTime = new Date('2026-12-29T10:11:12.000Z');
    const stream = new RollingFileStream({
      logDir: dir,
      type: 'app',
      maxBytes: 64,
      now: () => fixedTime,
      onRotated: (p) => rotatedPaths.push(p),
    });

    const line1 = `${'a'.repeat(40)}\n`;
    const line2 = `${'b'.repeat(40)}\n`;
    await writeChunk(stream, line1);
    await writeChunk(stream, line2);
    await endStream(stream);

    expect(rotatedPaths).toHaveLength(1);
    expect(existsSync(rotatedPaths[0])).toBe(true);
    expect(readFileSync(rotatedPaths[0], 'utf-8')).toBe(line1);
    expect(readFileSync(join(dir, 'app-2026-12-29.log'), 'utf-8')).toBe(line2);

    const compressed = await compressLogFile(rotatedPaths[0]);
    expect(compressed).toBe(true);
    expect(existsSync(rotatedPaths[0])).toBe(false);
    expect(existsSync(`${rotatedPaths[0]}.gz`)).toBe(true);
    expect(gunzipSync(readFileSync(`${rotatedPaths[0]}.gz`)).toString('utf-8')).toBe(line1);
  });

  it('streams gzip rotation for oversized and rolled segments and cleans expired logs in runLogMaintenance', async () => {
    const rolledSegment = join(dir, 'app-2026-12-29.101112.log');
    writeFileSync(rolledSegment, '{"msg":"rolled"}\n', 'utf-8');

    const expiredFile = join(dir, 'app-2026-12-01.log');
    writeFileSync(expiredFile, '{"msg":"expired"}\n', 'utf-8');
    const oldDate = new Date(Date.now() - 15 * 86_400_000);
    utimesSync(expiredFile, oldDate, oldDate);

    const { rotation, cleanup } = await runLogMaintenance({ logDir: dir, keepDays: 7, maxFileSizeMB: 100 });
    expect(rotation.compressed).toBe(1);
    expect(cleanup.deleted).toBe(1);
    expect(existsSync(rolledSegment)).toBe(false);
    expect(existsSync(`${rolledSegment}.gz`)).toBe(true);
    expect(existsSync(expiredFile)).toBe(false);

    const remaining = readdirSync(dir);
    expect(remaining).toEqual(['app-2026-12-29.101112.log.gz']);
  });

  it('compresses closed files exceeding maxFileSizeMB via rotateLogs', async () => {
    const bigFile = join(dir, 'app-2026-12-28.log');
    writeFileSync(bigFile, 'x'.repeat(2048), 'utf-8');

    const res = await rotateLogs({ logDir: dir, maxFileSizeMB: 0.001 });
    expect(res.rotated).toBe(1);
    expect(res.compressed).toBe(1);
    expect(existsSync(bigFile)).toBe(false);
    expect(existsSync(`${bigFile}.gz`)).toBe(true);
  });
});

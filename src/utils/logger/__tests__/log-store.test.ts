import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  clearLogStoreCache,
  getFileLogStats,
  getLogErrorSummary,
  getLogModules,
  queryLogs,
} from '../log-store.js';

function makePinoLine(index: number, overrides: Record<string, unknown> = {}): string {
  const baseMs = Date.parse('2026-12-29T00:00:00.000Z') + index * 1000;
  return JSON.stringify({
    time: new Date(baseMs).toISOString(),
    level: 'info',
    msg: `message-${index}`,
    module: `Mod${index % 5}`,
    requestId: `req-${index}`,
    ...overrides,
  });
}

describe('log-store reverse reader, bounded sampling, and gzip streaming', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-log-store-'));
    clearLogStoreCache();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    clearLogStoreCache();
  });

  it('reads the newest tail entries accurately even when a single file exceeds 30,000 lines', async () => {
    const total = 30_500;
    const lines: string[] = [];
    for (let i = 0; i < total; i++) {
      lines.push(makePinoLine(i));
    }
    writeFileSync(join(dir, 'app-2026-12-29.log'), `${lines.join('\n')}\n`, 'utf-8');

    const latest = await queryLogs({ logDir: dir, limit: 20, offset: 0, order: 'desc' });
    expect(latest).toHaveLength(20);
    expect(latest[0].message).toBe(`message-${total - 1}`);
    expect(latest[19].message).toBe(`message-${total - 20}`);

    const page2 = await queryLogs({ logDir: dir, limit: 10, offset: 20, order: 'desc' });
    expect(page2).toHaveLength(10);
    expect(page2[0].message).toBe(`message-${total - 21}`);
    expect(page2[9].message).toBe(`message-${total - 30}`);
  });

  it('preserves multi-byte UTF-8 characters across 64 KiB reverse chunk boundaries', async () => {
    const lines: string[] = [];
    for (let i = 0; i < 600; i++) {
      lines.push(
        makePinoLine(i, {
          msg: `中文日志记录-${i}-🚀-${'甲乙丙丁戊己庚辛壬癸'.repeat(12)}`,
        }),
      );
    }
    const content = `${lines.join('\n')}\n`;
    expect(Buffer.byteLength(content, 'utf-8')).toBeGreaterThan(150 * 1024);
    writeFileSync(join(dir, 'app-2026-12-29.log'), content, 'utf-8');

    const result = await queryLogs({ logDir: dir, limit: 600, order: 'desc' });
    expect(result).toHaveLength(600);
    expect(result[0].message).toContain('中文日志记录-599-🚀-');
    expect(result[599].message).toContain('中文日志记录-0-🚀-');
  });

  it('streams compressed .log.gz files properly without joining lines', async () => {
    const gzLines = [
      makePinoLine(1, { msg: 'gz-entry-1', module: 'ArchiveMod' }),
      makePinoLine(2, { msg: 'gz-entry-2', module: 'ArchiveMod' }),
      makePinoLine(3, { msg: 'gz-entry-3', module: 'ArchiveMod' }),
    ];
    writeFileSync(
      join(dir, 'app-2026-12-20.log.gz'),
      gzipSync(Buffer.from(`${gzLines.join('\n')}\n`, 'utf-8')),
    );

    const results = await queryLogs({ logDir: dir, limit: 10, order: 'desc' });
    expect(results.map((r) => r.message)).toEqual(['gz-entry-3', 'gz-entry-2', 'gz-entry-1']);
  });

  it('routes error-only queries and error summary to error-*.log without double-counting', async () => {
    const errLine = makePinoLine(10, {
      level: 'error',
      msg: 'DB connection lost',
      module: 'Storage',
      phase: 'sqlite.open',
      err: { name: 'SqliteError', message: 'locked' },
    });
    const infoLines = Array.from({ length: 50 }, (_, i) => makePinoLine(i));
    writeFileSync(join(dir, 'app-2026-12-29.log'), `${[...infoLines, errLine].join('\n')}\n`, 'utf-8');
    writeFileSync(join(dir, 'error-2026-12-29.log'), `${errLine}\n`, 'utf-8');
    // Plain-text diagnostic files must be ignored
    writeFileSync(join(dir, 'gateway-process.log'), 'plain text line\n', 'utf-8');

    const errorsOnly = await queryLogs({ logDir: dir, levels: ['error', 'fatal'], limit: 10 });
    expect(errorsOnly).toHaveLength(1);
    expect(errorsOnly[0].message).toBe('DB connection lost');

    const summary = await getLogErrorSummary({ logDir: dir, limit: 10 });
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      errName: 'SqliteError',
      phase: 'sqlite.open',
      module: 'Storage',
      count: 1,
    });
  });

  it('strictly bounds getFileLogStats and getLogModules sampling per file', async () => {
    const lines: string[] = [];
    for (let i = 0; i < 3_000; i++) {
      lines.push(makePinoLine(i, { level: i % 2 === 0 ? 'info' : 'warn', module: `M${i}` }));
    }
    writeFileSync(join(dir, 'app-2026-12-29.log'), `${lines.join('\n')}\n`, 'utf-8');

    const stats = await getFileLogStats({ logDir: dir });
    const totalCounted = Object.values(stats.byLevel).reduce((sum, n) => sum + n, 0);
    expect(totalCounted).toBeLessThanOrEqual(1_000);
    expect(totalCounted).toBeGreaterThan(0);

    const modules = await getLogModules({ logDir: dir });
    expect(modules.length).toBeLessThanOrEqual(1_000);
    // Tail sampling must include the newest module names
    expect(modules).toContain('M2999');
  });

  it('includes multi-day log files whose mtime overlaps the requested from/to range', async () => {
    const filePath = join(dir, 'app-2026-12-27.log');
    const dec29Entry = JSON.stringify({
      time: '2026-12-29T10:30:00.000Z',
      level: 'info',
      msg: 'written-two-days-after-start',
      module: 'Gateway',
    });
    writeFileSync(filePath, `${dec29Entry}\n`, 'utf-8');
    const dec29Date = new Date('2026-12-29T10:30:00.000Z');
    utimesSync(filePath, dec29Date, dec29Date);

    const rows = await queryLogs({
      logDir: dir,
      from: '2026-12-29T08:00:00.000Z',
      to: '2026-12-29T12:00:00.000Z',
      limit: 10,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toBe('written-two-days-after-start');
  });

  it('returns early when AbortSignal is already aborted', async () => {
    writeFileSync(join(dir, 'app-2026-12-29.log'), `${makePinoLine(1)}\n`, 'utf-8');
    const controller = new AbortController();
    controller.abort();

    const rows = await queryLogs({ logDir: dir, signal: controller.signal });
    expect(rows).toEqual([]);
  });
});

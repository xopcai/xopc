import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { CLI_EXIT, isJsonOutputArgv, parseCliIntFlag, requireDestructiveConfirmation } from '../utils/agent-cli.js';
import { colors } from '../utils/colors.js';
import { formatDidYouMean, suggestClosest } from '../../utils/did-you-mean.js';
import { cleanOldLogs, rotateLogs } from '../../utils/logger/rotation.js';

describe('Agent CLI safety & contract guarantees', () => {
  const originalExitCode = process.exitCode;
  const originalNoColor = process.env.NO_COLOR;
  const originalForceColor = process.env.FORCE_COLOR;

  afterEach(() => {
    process.exitCode = originalExitCode;
    if (originalNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = originalNoColor;
    if (originalForceColor === undefined) delete process.env.FORCE_COLOR;
    else process.env.FORCE_COLOR = originalForceColor;
    vi.restoreAllMocks();
  });

  it('detects JSON output flags consistently and stops at -- separator', () => {
    expect(isJsonOutputArgv(['agents', 'list', '--json'])).toBe(true);
    expect(isJsonOutputArgv(['skills', 'test', '--format', 'json'])).toBe(true);
    expect(isJsonOutputArgv(['skills', 'test', '--format=json'])).toBe(true);
    expect(isJsonOutputArgv(['agents', 'list'])).toBe(false);
    expect(isJsonOutputArgv(['agent', '-m', '--', '--json'])).toBe(false);
  });

  it('rejects negative, float, and non-numeric CLI integer flags', () => {
    expect(parseCliIntFlag('-5', { name: '--days', min: 1 })).toMatchObject({ ok: false });
    expect(parseCliIntFlag('-1', { name: '--limit', min: 1 })).toMatchObject({ ok: false });
    expect(parseCliIntFlag('1.5', { name: '--limit', min: 1 })).toMatchObject({ ok: false });
    expect(parseCliIntFlag('abc', { name: '--limit', min: 1 })).toMatchObject({ ok: false });
    expect(parseCliIntFlag('20', { name: '--limit', min: 1, max: 100 })).toEqual({ ok: true, value: 20 });
  });

  it('rejects negative keepDays in cleanOldLogs without deleting files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-logs-negdays-'));
    try {
      const file = join(dir, 'app.log');
      writeFileSync(file, 'active log\n', 'utf8');
      const res = cleanOldLogs(-5, { logDir: dir });
      expect(res.deleted).toBe(0);
      expect(res.errors.length).toBeGreaterThan(0);
      expect(existsSync(file)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed on destructive confirmation in non-TTY without --yes', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const originalStdinTty = process.stdin.isTTY;
    const originalStdoutTty = process.stdout.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });

    try {
      const blocked = await requireDestructiveConfirmation({
        action: 'delete agent "demo" with --purge',
        message: 'Delete demo?',
        confirmed: false,
        json: true,
      });
      expect(blocked).toEqual({ confirmed: false, reason: 'non_interactive' });
      expect(process.exitCode).toBe(CLI_EXIT.INVALID_INPUT);
      const parsed = JSON.parse(String(errSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(parsed).toMatchObject({
        ok: false,
        code: 'CONFIRMATION_REQUIRED',
      });
      expect(String(parsed.error)).toContain('--yes');

      process.exitCode = 0;
      const allowed = await requireDestructiveConfirmation({
        action: 'delete agent "demo" with --purge',
        message: 'Delete demo?',
        confirmed: true,
        json: true,
      });
      expect(allowed).toEqual({ confirmed: true });
      expect(process.exitCode).toBe(0);
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: originalStdinTty, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: originalStdoutTty, configurable: true });
    }
  });

  it('strips ANSI escape codes when NO_COLOR is set', () => {
    process.env.NO_COLOR = '1';
    delete process.env.FORCE_COLOR;
    expect(colors.green('ok')).toBe('ok');
    expect(colors.red('err')).toBe('err');
  });

  it('cleanOldLogs --dry-run reports candidates without deleting files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-logs-dryrun-'));
    try {
      const oldFile = join(dir, 'app-old.log');
      writeFileSync(oldFile, 'old log line\n', 'utf8');
      const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
      utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

      const dryResult = cleanOldLogs(7, { dryRun: true, logDir: dir });
      expect(dryResult.dryRun).toBe(true);
      expect(dryResult.deleted).toBe(0);
      expect(dryResult.candidates).toEqual(['app-old.log']);
      expect(existsSync(oldFile)).toBe(true);

      const realResult = cleanOldLogs(7, { dryRun: false, logDir: dir });
      expect(realResult.deleted).toBe(1);
      expect(existsSync(oldFile)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rotateLogs --dry-run leaves files untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-rotate-dryrun-'));
    try {
      const file = join(dir, 'app.log');
      writeFileSync(file, 'small log\n', 'utf8');
      const result = await rotateLogs({ dryRun: true, logDir: dir });
      expect(result.dryRun).toBe(true);
      expect(result.rotated).toBe(0);
      expect(existsSync(file)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('suggests closest command names via Levenshtein distance and bounds oversized inputs', () => {
    expect(suggestClosest('lst', ['list', 'get', 'create', 'delete'])).toContain('list');
    expect(formatDidYouMean('creat', ['list', 'create', 'delete'])).toContain('Did you mean: create');
    expect(formatDidYouMean('zzzzzzzz', ['list', 'get'])).toBeUndefined();
    expect(suggestClosest('a'.repeat(200), ['list', 'get'])).toEqual([]);
  });
});

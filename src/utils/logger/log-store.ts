/**
 * Log Store - Enhanced File-based Log Storage
 *
 * Features:
 * - Fast reverse-chunk tail reading for newest-first queries (O(limit) on huge log files)
 * - Bounded scan budgets + AbortSignal cancellation to protect the event loop
 * - True streaming decompression for compressed (.gz) log files
 * - Smart file routing (error-* for error-only queries, app-* for general queries)
 * - Bounded tail sampling with short-TTL single-flight caching for stats/modules/summaries
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  createReadStream,
} from 'fs';
import { open } from 'fs/promises';
import { join } from 'path';
import { createInterface } from 'readline';
import { createGunzip } from 'zlib';
import { Readable } from 'stream';
import type { LogLevel, LogFileMeta, LogQuery, LogStats, LogEntry } from './types.js';
import { getLogDir } from './config.js';
import { logEntrySearchText, pinoRecordToLogEntry } from './pino-record.js';
import { getRuntimeLogStats } from './stats.js';

// ============================================
// Constants & Types
// ============================================

interface LogFileWithMtime extends LogFileMeta {
  mtimeMs: number;
  birthtimeMs: number;
}

interface TimedLogEntry {
  entry: LogEntry;
  tsMs: number;
}

interface ScanBudget {
  bytesScanned: number;
  linesScanned: number;
  maxBytes: number;
  maxLines: number;
  signal?: AbortSignal;
}

interface CompiledQuery {
  levelSet: Set<string> | null;
  fromMs: number | null;
  toMs: number | null;
  keyword: string | null;
  module?: string;
  extension?: string;
  service?: string;
  requestId?: string;
  conversationId?: string;
  transcriptId?: string;
  rawSubstrings: string[];
}

const REVERSE_CHUNK_BYTES = 64 * 1024;
const DEFAULT_MAX_SCAN_BYTES = 64 * 1024 * 1024; // 64 MiB safety cap per query
const DEFAULT_MAX_SCAN_LINES = 150_000;
const ERROR_SUMMARY_MAX_SCAN_BYTES = 16 * 1024 * 1024;
const ERROR_SUMMARY_MAX_SCAN_LINES = 50_000;
const STATS_SAMPLE_MAX_FILES = 5;
const STATS_SAMPLE_MAX_LINES_PER_FILE = 1_000;
const STATS_SAMPLE_MAX_BYTES_PER_FILE = 1024 * 1024; // 1 MiB per file
const GZ_REVERSE_BUFFER_CAP = 5_000;
const CLOCK_SKEW_GRACE_MS = 5_000;
const CACHE_TTL_MS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const VALID_LEVELS = new Set<string>(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
const DIAGNOSTIC_PROCESS_LOG_FILES = new Set([
  'gateway-process.log',
  'gateway-supervisor.log',
]);

// ============================================
// Short-TTL Single-Flight Cache
// ============================================

interface CacheEntry<T> {
  value?: T;
  expiresAt: number;
  inFlight?: Promise<T>;
}

const queryCache = new Map<string, CacheEntry<unknown>>();

async function withShortCache<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const existing = queryCache.get(key) as CacheEntry<T> | undefined;
  if (existing && existing.value !== undefined && existing.expiresAt > now) {
    return existing.value;
  }
  if (existing?.inFlight) {
    return existing.inFlight;
  }

  const inFlight = loader()
    .then((value) => {
      queryCache.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    })
    .catch((err) => {
      if (queryCache.get(key)?.inFlight === inFlight) {
        queryCache.delete(key);
      }
      throw err;
    });

  queryCache.set(key, { expiresAt: 0, inFlight });
  return inFlight;
}

/** Clear in-memory log query caches (used by tests or after log rotation/cleanup). */
export function clearLogStoreCache(): void {
  queryCache.clear();
}

// ============================================
// Configuration
// ============================================

const LOG_DIR = getLogDir();

function ensureLogDir(dir: string = getLogDir()): string {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

// ============================================
// File Management
// ============================================

function listLogFilesInternal(logDir?: string): LogFileWithMtime[] {
  const dir = ensureLogDir(logDir ?? getLogDir());

  const files: LogFileWithMtime[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.log') && !f.endsWith('.log.gz')) continue;
    const filePath = join(dir, f);
    let stats;
    try {
      stats = statSync(filePath);
    } catch {
      continue;
    }
    if (!stats.isFile()) continue;

    let type: LogFileMeta['type'] = 'app';
    if (f.includes('error')) type = 'error';
    else if (f.includes('audit')) type = 'audit';
    else if (f.includes('access')) type = 'access';

    files.push({
      name: f,
      path: filePath,
      size: stats.size,
      created: stats.birthtime.toISOString(),
      modified: stats.mtime.toISOString(),
      type,
      mtimeMs: stats.mtimeMs,
      birthtimeMs: stats.birthtimeMs,
    });
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files;
}

/**
 * Get all log files (including compressed)
 */
export function getLogFiles(logDir?: string): LogFileMeta[] {
  return listLogFilesInternal(logDir).map(({ mtimeMs: _m, birthtimeMs: _b, ...meta }) => meta);
}

/**
 * Get log file path for a specific date and type
 */
export function getLogPath(
  date: Date = new Date(),
  type: 'app' | 'error' | 'audit' | 'access' = 'app',
): string {
  const dir = ensureLogDir();
  const dateStr = date.toISOString().split('T')[0];
  return join(dir, `${type}-${dateStr}.log`);
}

function isDiagnosticProcessFile(name: string): boolean {
  return DIAGNOSTIC_PROCESS_LOG_FILES.has(name);
}

function isErrorOnlyLevels(levels?: LogLevel[]): boolean {
  if (!levels?.length) return false;
  return levels.every((lv) => lv === 'error' || lv === 'fatal');
}

/**
 * Select the minimal set of structured log files for a query to avoid
 * scanning diagnostic plain-text logs or double-counting app + error files.
 */
function selectStructuredLogFiles(
  allFiles: LogFileWithMtime[],
  options?: { preferErrorFiles?: boolean },
): LogFileWithMtime[] {
  const nonEmpty = allFiles.filter((f) => f.size > 0 && !isDiagnosticProcessFile(f.name));
  const errorFiles = nonEmpty.filter((f) => f.name.startsWith('error-'));
  const appFiles = nonEmpty.filter((f) => f.name.startsWith('app-'));

  if (options?.preferErrorFiles) {
    if (errorFiles.length > 0) return errorFiles;
    if (appFiles.length > 0) return appFiles;
    return nonEmpty;
  }

  if (appFiles.length > 0) return appFiles;
  const nonAuditNonError = nonEmpty.filter((f) => f.type !== 'audit' && !f.name.startsWith('error-'));
  if (nonAuditNonError.length > 0) return nonAuditNonError;
  return nonEmpty;
}

function parseBoundaryMs(raw: string | undefined, endOfDayIfDateOnly: boolean): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const base = new Date(`${trimmed}T${endOfDayIfDateOnly ? '23:59:59.999' : '00:00:00.000'}Z`).getTime();
    return Number.isFinite(base) ? base : null;
  }
  const ms = new Date(trimmed).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Filter candidate log files whose possible time range overlaps [fromMs, toMs].
 * Uses actual file mtime (handles multi-day long-running files) plus filename date / birthtime.
 */
function filterFilesForTimeRange(
  files: LogFileWithMtime[],
  fromMs: number | null,
  toMs: number | null,
): LogFileWithMtime[] {
  if (fromMs === null && toMs === null) return files;

  return files.filter((f) => {
    // File cannot contain records newer than its mtime (+ small clock grace)
    if (fromMs !== null && f.mtimeMs + CLOCK_SKEW_GRACE_MS < fromMs) {
      return false;
    }
    if (toMs !== null) {
      const match = f.name.match(/(\d{4}-\d{2}-\d{2})/);
      // Use a generous 1-day lower bound on filename date to account for timezone offsets.
      const nameStartMs = match ? new Date(`${match[1]}T00:00:00.000Z`).getTime() - DAY_MS : Number.POSITIVE_INFINITY;
      const earliestPossibleMs = Math.min(f.birthtimeMs, nameStartMs);
      if (Number.isFinite(earliestPossibleMs) && earliestPossibleMs > toMs + CLOCK_SKEW_GRACE_MS) {
        return false;
      }
    }
    return true;
  });
}

// ============================================
// Query Compilation & Fast Pre-filtering
// ============================================

function isSafeRawSubstring(value: string): boolean {
  return value.length > 0 && !value.includes('"') && !value.includes('\\') && !value.includes('\n');
}

function compileQuery(query: LogQuery): CompiledQuery {
  const rawSubstrings: string[] = [];
  for (const field of [
    query.requestId,
    query.conversationId,
    query.transcriptId,
    query.module,
    query.extension,
    query.service,
  ]) {
    if (field && isSafeRawSubstring(field)) {
      rawSubstrings.push(field);
    }
  }

  return {
    levelSet: query.levels?.length ? new Set(query.levels) : null,
    fromMs: parseBoundaryMs(query.from, false),
    toMs: parseBoundaryMs(query.to, true),
    keyword: query.q ? query.q.toLowerCase() : null,
    module: query.module,
    extension: query.extension,
    service: query.service,
    requestId: query.requestId,
    conversationId: query.conversationId,
    transcriptId: query.transcriptId,
    rawSubstrings,
  };
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function resolveRawLevel(raw: unknown): LogLevel {
  if (typeof raw !== 'string') return 'info';
  const lv = raw.toLowerCase();
  return VALID_LEVELS.has(lv) ? (lv as LogLevel) : 'info';
}

interface ParsedLineOutcome {
  matched?: TimedLogEntry;
  tsMs?: number;
}

/**
 * Parse a single JSON line with early exits before allocating full LogEntry objects.
 */
function parseAndMatchLine(line: string, compiled: CompiledQuery): ParsedLineOutcome {
  const trimmed = line.trim();
  if (!trimmed || trimmed.charCodeAt(0) !== 0x7b /* '{' */) return {};

  // Fast raw substring rejection before JSON.parse
  for (let i = 0; i < compiled.rawSubstrings.length; i++) {
    if (!trimmed.includes(compiled.rawSubstrings[i])) {
      return {};
    }
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return {};
  }

  if (!parsed || typeof parsed !== 'object') return {};

  const tsMs = parseTimestampMs(parsed.time);
  if (compiled.fromMs !== null && tsMs < compiled.fromMs) return { tsMs };
  if (compiled.toMs !== null && tsMs > compiled.toMs) return { tsMs };

  if (compiled.levelSet) {
    const lv = resolveRawLevel(parsed.level);
    if (!compiled.levelSet.has(lv)) return { tsMs };
  }

  if (compiled.module && parsed.module !== compiled.module) return { tsMs };
  if (compiled.extension && parsed.extension !== compiled.extension) return { tsMs };
  if (compiled.service && parsed.service !== compiled.service) return { tsMs };
  if (compiled.requestId && parsed.requestId !== compiled.requestId) return { tsMs };
  if (compiled.conversationId && parsed.conversationId !== compiled.conversationId) return { tsMs };
  if (compiled.transcriptId && parsed.transcriptId !== compiled.transcriptId) return { tsMs };

  const entry = pinoRecordToLogEntry(parsed);

  if (compiled.keyword && !logEntrySearchText(entry).includes(compiled.keyword)) {
    return { tsMs };
  }

  return { matched: { entry, tsMs }, tsMs };
}

// ============================================
// Streaming Readers (Forward & Reverse)
// ============================================

function isBudgetExhausted(budget?: ScanBudget): boolean {
  if (!budget) return false;
  if (budget.signal?.aborted) return true;
  return budget.bytesScanned >= budget.maxBytes || budget.linesScanned >= budget.maxLines;
}

/**
 * Stream lines backwards from EOF in 64 KiB chunks for uncompressed .log files.
 * Safe for multi-byte UTF-8 because 0x0a ('\n') never appears inside multi-byte sequences.
 */
async function* readLinesReverse(
  filePath: string,
  budget?: ScanBudget,
  perFileLimits?: { maxBytes?: number; maxLines?: number },
): AsyncGenerator<string> {
  if (!existsSync(filePath)) return;
  if (isBudgetExhausted(budget)) return;

  let fh;
  try {
    fh = await open(filePath, 'r');
  } catch {
    return;
  }

  try {
    const stat = await fh.stat();
    let pos = stat.size;
    if (pos === 0) return;

    const chunkBuf = Buffer.allocUnsafe(REVERSE_CHUNK_BYTES);
    let carry: Buffer = Buffer.alloc(0);
    let fileBytes = 0;
    let fileLines = 0;
    const maxFileBytes = perFileLimits?.maxBytes ?? Number.POSITIVE_INFINITY;
    const maxFileLines = perFileLimits?.maxLines ?? Number.POSITIVE_INFINITY;

    while (pos > 0) {
      if (isBudgetExhausted(budget)) return;
      if (fileBytes >= maxFileBytes || fileLines >= maxFileLines) return;

      const toRead = Math.min(REVERSE_CHUNK_BYTES, pos);
      pos -= toRead;

      const { bytesRead } = await fh.read(chunkBuf, 0, toRead, pos);
      if (bytesRead <= 0) break;

      fileBytes += bytesRead;
      if (budget) budget.bytesScanned += bytesRead;

      const combined = carry.length > 0
        ? Buffer.concat([chunkBuf.subarray(0, bytesRead), carry])
        : chunkBuf.subarray(0, bytesRead);

      let end = combined.length;
      while (end > 0) {
        const nlIdx = combined.lastIndexOf(0x0a, end - 1);
        if (nlIdx === -1) break;

        let lineEnd = end;
        if (lineEnd > nlIdx + 1 && combined[lineEnd - 1] === 0x0d) {
          lineEnd--;
        }
        if (lineEnd > nlIdx + 1) {
          const line = combined.subarray(nlIdx + 1, lineEnd).toString('utf-8');
          fileLines++;
          if (budget) budget.linesScanned++;
          yield line;
          if (isBudgetExhausted(budget) || fileLines >= maxFileLines) return;
        }
        end = nlIdx;
      }

      carry = end > 0 ? Buffer.from(combined.subarray(0, end)) : Buffer.alloc(0);
    }

    if (carry.length > 0 && !isBudgetExhausted(budget) && fileLines < maxFileLines) {
      let lineEnd = carry.length;
      if (carry[lineEnd - 1] === 0x0d) lineEnd--;
      if (lineEnd > 0) {
        fileLines++;
        if (budget) budget.linesScanned++;
        yield carry.subarray(0, lineEnd).toString('utf-8');
      }
    }
  } finally {
    await fh.close().catch(() => {});
  }
}

/**
 * Create a true streaming Readable for .log or .log.gz files.
 */
function createLineStream(filePath: string): { input: Readable; destroy: () => void } {
  const fileStream = createReadStream(filePath);
  if (filePath.endsWith('.gz')) {
    const gunzip = createGunzip();
    fileStream.on('error', (err) => gunzip.destroy(err));
    fileStream.pipe(gunzip);
    return {
      input: gunzip,
      destroy: () => {
        fileStream.destroy();
        gunzip.destroy();
      },
    };
  }
  return {
    input: fileStream,
    destroy: () => {
      fileStream.destroy();
    },
  };
}

/**
 * Stream lines forward from a .log or .log.gz file with budget + abort handling.
 */
async function* readLinesForward(
  filePath: string,
  budget?: ScanBudget,
  perFileLimits?: { maxBytes?: number; maxLines?: number },
): AsyncGenerator<string> {
  if (!existsSync(filePath)) return;
  if (isBudgetExhausted(budget)) return;

  const { input, destroy } = createLineStream(filePath);
  const rl = createInterface({ input, crlfDelay: Infinity });
  let fileBytes = 0;
  let fileLines = 0;
  const maxFileBytes = perFileLimits?.maxBytes ?? Number.POSITIVE_INFINITY;
  const maxFileLines = perFileLimits?.maxLines ?? Number.POSITIVE_INFINITY;

  try {
    for await (const line of rl) {
      if (isBudgetExhausted(budget)) return;
      if (fileBytes >= maxFileBytes || fileLines >= maxFileLines) return;

      const bytes = Buffer.byteLength(line, 'utf-8') + 1;
      fileBytes += bytes;
      fileLines++;
      if (budget) {
        budget.bytesScanned += bytes;
        budget.linesScanned++;
      }

      yield line;
    }
  } catch {
    // Ignore corrupt gzip / truncated stream errors on individual files
  } finally {
    rl.close();
    destroy();
  }
}

// ============================================
// Query API
// ============================================

function insertBoundedDesc(
  candidates: TimedLogEntry[],
  item: TimedLogEntry,
  targetCount: number,
): number | null {
  candidates.push(item);
  if (candidates.length >= targetCount * 2) {
    candidates.sort((a, b) => b.tsMs - a.tsMs);
    candidates.length = targetCount;
  }
  if (candidates.length >= targetCount) {
    if (candidates.length === targetCount) {
      candidates.sort((a, b) => b.tsMs - a.tsMs);
    }
    return candidates[targetCount - 1].tsMs;
  }
  return null;
}

function insertBoundedAsc(
  candidates: TimedLogEntry[],
  item: TimedLogEntry,
  targetCount: number,
): number | null {
  candidates.push(item);
  if (candidates.length >= targetCount * 2) {
    candidates.sort((a, b) => a.tsMs - b.tsMs);
    candidates.length = targetCount;
  }
  if (candidates.length >= targetCount) {
    if (candidates.length === targetCount) {
      candidates.sort((a, b) => a.tsMs - b.tsMs);
    }
    return candidates[targetCount - 1].tsMs;
  }
  return null;
}

/**
 * Query logs across multiple files with O(offset + limit) reverse tail reading for newest-first queries.
 */
export async function queryLogs(query: LogQuery = {}): Promise<LogEntry[]> {
  if (query.signal?.aborted) return [];

  const allFiles = listLogFilesInternal(query.logDir);
  const compiled = compileQuery(query);
  const preferErrorFiles = isErrorOnlyLevels(query.levels);
  const structuredFiles = selectStructuredLogFiles(allFiles, { preferErrorFiles });
  let relevantFiles = filterFilesForTimeRange(structuredFiles, compiled.fromMs, compiled.toMs);

  const order = query.order || 'desc';
  const offset = Math.max(0, query.offset || 0);
  const limit = Math.max(1, query.limit || 100);
  const targetCount = offset + limit;

  if (order === 'asc') {
    relevantFiles = [...relevantFiles].reverse();
  }

  const budget: ScanBudget = {
    bytesScanned: 0,
    linesScanned: 0,
    maxBytes: query.maxScanBytes ?? DEFAULT_MAX_SCAN_BYTES,
    maxLines: query.maxScanLines ?? DEFAULT_MAX_SCAN_LINES,
    signal: query.signal,
  };

  const candidates: TimedLogEntry[] = [];
  let cutoffTsMs: number | null = null;

  for (const file of relevantFiles) {
    if (isBudgetExhausted(budget)) break;

    // Early file pruning: for newest-first queries, if this file's mtime is older
    // than our targetCount-th newest match, no older file can enter the top set.
    if (order === 'desc' && cutoffTsMs !== null && file.mtimeMs + CLOCK_SKEW_GRACE_MS < cutoffTsMs) {
      break;
    }

    if (order === 'desc') {
      if (file.path.endsWith('.gz')) {
        // Stream .gz forward and retain only the tail matches in a bounded buffer
        const gzMatches: TimedLogEntry[] = [];
        for await (const line of readLinesForward(file.path, budget)) {
          const outcome = parseAndMatchLine(line, compiled);
          if (outcome.matched) {
            gzMatches.push(outcome.matched);
            if (gzMatches.length > Math.max(targetCount, GZ_REVERSE_BUFFER_CAP)) {
              gzMatches.shift();
            }
          }
        }
        for (let i = gzMatches.length - 1; i >= 0; i--) {
          const item = gzMatches[i];
          if (cutoffTsMs !== null && item.tsMs + CLOCK_SKEW_GRACE_MS < cutoffTsMs) break;
          cutoffTsMs = insertBoundedDesc(candidates, item, targetCount) ?? cutoffTsMs;
        }
      } else {
        for await (const line of readLinesReverse(file.path, budget)) {
          const outcome = parseAndMatchLine(line, compiled);
          if (outcome.tsMs !== undefined && outcome.tsMs > 0) {
            // Lines in an append-only log file are chronological; once we move past
            // the requested `from` boundary or below the top-K cutoff, stop reading this file.
            if (compiled.fromMs !== null && outcome.tsMs + 60_000 < compiled.fromMs) {
              break;
            }
            if (cutoffTsMs !== null && outcome.tsMs + CLOCK_SKEW_GRACE_MS < cutoffTsMs) {
              break;
            }
          }
          if (outcome.matched) {
            cutoffTsMs = insertBoundedDesc(candidates, outcome.matched, targetCount) ?? cutoffTsMs;
          }
        }
      }
    } else {
      for await (const line of readLinesForward(file.path, budget)) {
        const outcome = parseAndMatchLine(line, compiled);
        if (outcome.tsMs !== undefined && outcome.tsMs > 0) {
          if (compiled.toMs !== null && outcome.tsMs - 60_000 > compiled.toMs) {
            break;
          }
          if (cutoffTsMs !== null && outcome.tsMs - CLOCK_SKEW_GRACE_MS > cutoffTsMs) {
            break;
          }
        }
        if (outcome.matched) {
          cutoffTsMs = insertBoundedAsc(candidates, outcome.matched, targetCount) ?? cutoffTsMs;
        }
      }
    }
  }

  candidates.sort((a, b) => (order === 'desc' ? b.tsMs - a.tsMs : a.tsMs - b.tsMs));
  return candidates.slice(offset, offset + limit).map((item) => item.entry);
}

// ============================================
// Statistics (Bounded Tail Sampling + Cache)
// ============================================

async function sampleRecentAppEntries(
  logDir?: string,
  signal?: AbortSignal,
): Promise<{ modules: string[]; byLevel: Record<LogLevel, number> }> {
  const allFiles = listLogFilesInternal(logDir);
  const files = selectStructuredLogFiles(allFiles).slice(0, STATS_SAMPLE_MAX_FILES);

  const modules = new Set<string>();
  const byLevel: Record<LogLevel, number> = {
    trace: 0,
    debug: 0,
    info: 0,
    warn: 0,
    error: 0,
    fatal: 0,
    silent: 0,
  };

  // Merge currently tracked in-memory runtime modules when querying the active log dir
  if (!logDir) {
    const runtime = getRuntimeLogStats();
    for (const mod of Object.keys(runtime.byModule)) {
      if (mod) modules.add(mod);
    }
  }

  const budget: ScanBudget = {
    bytesScanned: 0,
    linesScanned: 0,
    maxBytes: STATS_SAMPLE_MAX_FILES * STATS_SAMPLE_MAX_BYTES_PER_FILE,
    maxLines: STATS_SAMPLE_MAX_FILES * STATS_SAMPLE_MAX_LINES_PER_FILE,
    signal,
  };

  for (const file of files) {
    if (isBudgetExhausted(budget)) break;
    const perFileLimits = {
      maxBytes: STATS_SAMPLE_MAX_BYTES_PER_FILE,
      maxLines: STATS_SAMPLE_MAX_LINES_PER_FILE,
    };
    const reader = file.path.endsWith('.gz')
      ? readLinesForward(file.path, budget, perFileLimits)
      : readLinesReverse(file.path, budget, perFileLimits);

    for await (const line of reader) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.charCodeAt(0) !== 0x7b) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      const lv = resolveRawLevel(parsed.level);
      byLevel[lv]++;
      if (typeof parsed.module === 'string' && parsed.module) {
        modules.add(parsed.module);
      }
    }
  }

  return {
    modules: Array.from(modules).filter(Boolean).sort(),
    byLevel,
  };
}

/**
 * Get available log modules (bounded tail sample of recent files + runtime modules).
 */
export async function getLogModules(options?: { logDir?: string; signal?: AbortSignal }): Promise<string[]> {
  if (options?.logDir) {
    const sample = await sampleRecentAppEntries(options.logDir, options.signal);
    return sample.modules;
  }
  const sample = await withShortCache('log-store:recent-sample', CACHE_TTL_MS, () =>
    sampleRecentAppEntries(undefined),
  );
  return sample.modules;
}

/**
 * Get log statistics by level (bounded tail sample from recent files).
 */
export async function getFileLogStats(options?: { logDir?: string; signal?: AbortSignal }): Promise<LogStats> {
  if (options?.logDir) {
    const sample = await sampleRecentAppEntries(options.logDir, options.signal);
    return { byLevel: sample.byLevel };
  }
  const sample = await withShortCache('log-store:recent-sample', CACHE_TTL_MS, () =>
    sampleRecentAppEntries(undefined),
  );
  return { byLevel: { ...sample.byLevel } };
}

// ============================================
// Error aggregation
// ============================================

export interface LogErrorSummaryItem {
  key: string;
  errName: string;
  phase?: string;
  module?: string;
  count: number;
  lastSeen: string;
  sampleMessage: string;
}

function entryMeta(entry: LogEntry): Record<string, unknown> | undefined {
  if (!entry.meta || typeof entry.meta !== 'object') return undefined;
  return entry.meta as Record<string, unknown>;
}

function extractErrName(entry: LogEntry): string {
  const meta = entryMeta(entry);
  const raw = entry.err ?? meta?.err;
  if (raw && typeof raw === 'object' && raw !== null) {
    const name = (raw as Record<string, unknown>).name;
    if (typeof name === 'string' && name.trim()) return name;
    const message = (raw as Record<string, unknown>).message;
    if (typeof message === 'string' && message.trim()) return message.slice(0, 120);
  }
  if (typeof entry.errorMessage === 'string' && entry.errorMessage.trim()) {
    return entry.errorMessage.slice(0, 120);
  }
  return entry.message?.slice(0, 120) || 'Error';
}

function summaryKey(entry: LogEntry): string {
  const errName = extractErrName(entry);
  const meta = entryMeta(entry);
  const phase =
    typeof entry.phase === 'string'
      ? entry.phase
      : typeof meta?.phase === 'string'
        ? meta.phase
        : '';
  const module = entry.module || '';
  return `${errName}::${phase}::${module}`;
}

async function computeLogErrorSummary(options?: {
  from?: string;
  to?: string;
  limit?: number;
  logDir?: string;
  signal?: AbortSignal;
}): Promise<LogErrorSummaryItem[]> {
  const limit = options?.limit ?? 20;
  const groups = new Map<string, LogErrorSummaryItem>();

  const entries = await queryLogs({
    levels: ['error', 'fatal'],
    from: options?.from,
    to: options?.to,
    limit: 2_000,
    order: 'desc',
    logDir: options?.logDir,
    signal: options?.signal,
    maxScanBytes: ERROR_SUMMARY_MAX_SCAN_BYTES,
    maxScanLines: ERROR_SUMMARY_MAX_SCAN_LINES,
  });

  for (const entry of entries) {
    const key = summaryKey(entry);
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      if (entry.timestamp > existing.lastSeen) {
        existing.lastSeen = entry.timestamp;
        existing.sampleMessage = entry.message;
      }
      continue;
    }
    groups.set(key, {
      key,
      errName: extractErrName(entry),
      phase:
        typeof entry.phase === 'string'
          ? entry.phase
          : typeof entryMeta(entry)?.phase === 'string'
            ? String(entryMeta(entry)?.phase)
            : undefined,
      module: entry.module,
      count: 1,
      lastSeen: entry.timestamp,
      sampleMessage: entry.message,
    });
  }

  return Array.from(groups.values())
    .sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, limit);
}

/**
 * Aggregate recent error/fatal logs by err name + phase + module.
 */
export async function getLogErrorSummary(options?: {
  from?: string;
  to?: string;
  limit?: number;
  logDir?: string;
  signal?: AbortSignal;
}): Promise<LogErrorSummaryItem[]> {
  if (options?.logDir) {
    return computeLogErrorSummary(options);
  }
  const cacheKey = `log-store:error-summary:${options?.from ?? ''}:${options?.to ?? ''}:${options?.limit ?? 20}`;
  return withShortCache(cacheKey, CACHE_TTL_MS, () =>
    computeLogErrorSummary({
      from: options?.from,
      to: options?.to,
      limit: options?.limit,
    }),
  );
}

// ============================================
// Log Levels
// ============================================

const LOG_LEVELS: LogLevel[] = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

/**
 * Get available log levels
 */
export function getLogLevels(): LogLevel[] {
  return [...LOG_LEVELS];
}

// ============================================
// Exports
// ============================================

export { LOG_DIR };
export type { LogEntry, LogQuery, LogFileMeta, LogStats } from './types.js';

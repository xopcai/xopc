/**
 * Log Streams
 * Output stream management (console, rolling file, rolling error file, live emit)
 */

import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, type WriteStream } from 'fs';
import path from 'path';
import { Writable } from 'stream';
import type { DestinationStream } from 'pino';
import type { LogLevel } from './types.js';
import { config, getLogDir } from './config.js';
import { emitLogEntry, hasSubscribers } from './log-stream.js';
import { pinoRecordToLogEntry } from './pino-record.js';

export type LogStreamType = 'app' | 'error' | 'audit' | 'access';

export interface RollingFileStreamOptions {
  logDir: string;
  type: LogStreamType;
  maxBytes: number;
  now?: () => Date;
  onRotated?: (rotatedPath: string) => void;
}

function formatUtcDate(date: Date): string {
  return date.toISOString().split('T')[0];
}

function formatRotationSuffix(date: Date): string {
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${hh}${mm}${ss}`;
}

/**
 * Writable stream that automatically rolls over on UTC date change and when
 * file size reaches `maxBytes`, without losing buffered writes or leaving
 * unlinked open file descriptors behind.
 */
export class RollingFileStream extends Writable {
  private readonly logDir: string;
  private readonly type: LogStreamType;
  private readonly maxBytes: number;
  private readonly nowFn: () => Date;
  private readonly onRotated?: (rotatedPath: string) => void;

  private currentDateStr: string;
  private currentPath: string;
  private currentBytes = 0;
  private inner: WriteStream | null = null;
  private rotationSeq = 0;

  constructor(options: RollingFileStreamOptions) {
    super();
    this.logDir = options.logDir;
    this.type = options.type;
    this.maxBytes = options.maxBytes;
    this.nowFn = options.now ?? (() => new Date());
    this.onRotated = options.onRotated;

    const now = this.nowFn();
    this.currentDateStr = formatUtcDate(now);
    this.currentPath = this.buildPath(this.currentDateStr);
    this.openInner(this.currentPath);
  }

  private buildPath(dateStr: string): string {
    return path.join(this.logDir, `${this.type}-${dateStr}.log`);
  }

  private buildRotatedPath(date: Date): string {
    const stamp = formatRotationSuffix(date);
    for (let attempt = 0; attempt < 1000; attempt++) {
      this.rotationSeq++;
      const seqSuffix = attempt === 0 ? '' : `-${this.rotationSeq}`;
      const candidate = path.join(
        this.logDir,
        `${this.type}-${this.currentDateStr}.${stamp}${seqSuffix}.log`,
      );
      if (!existsSync(candidate) && !existsSync(`${candidate}.gz`)) {
        return candidate;
      }
    }
    return path.join(this.logDir, `${this.type}-${this.currentDateStr}.${Date.now()}.log`);
  }

  private openInner(filePath: string): void {
    try {
      if (!existsSync(this.logDir)) {
        mkdirSync(this.logDir, { recursive: true });
      }
    } catch {
      // Directory check best-effort; createWriteStream error listener reports failures.
    }

    try {
      this.currentBytes = existsSync(filePath) ? statSync(filePath).size : 0;
    } catch {
      this.currentBytes = 0;
    }

    const stream = createWriteStream(filePath, { flags: 'a', encoding: 'utf-8' });
    stream.on('error', (err) => {
      process.stderr.write(`[Logger] File log stream error (${filePath}): ${err.message}\n`);
    });
    this.inner = stream;
    this.currentPath = filePath;
  }

  private closeInner(): Promise<void> {
    const stream = this.inner;
    this.inner = null;
    if (!stream) return Promise.resolve();
    return new Promise<void>((resolve) => {
      if (stream.writable && !stream.writableEnded) {
        stream.end(() => resolve());
      } else {
        resolve();
      }
    });
  }

  getActivePath(): string {
    return this.currentPath;
  }

  getCurrentBytes(): number {
    return this.currentBytes;
  }

  private async rolloverIfNeeded(incomingBytes: number): Promise<void> {
    const now = this.nowFn();
    const todayStr = formatUtcDate(now);

    if (todayStr !== this.currentDateStr) {
      await this.closeInner();
      this.currentDateStr = todayStr;
      this.openInner(this.buildPath(todayStr));
      return;
    }

    if (this.maxBytes > 0 && this.currentBytes > 0 && this.currentBytes + incomingBytes > this.maxBytes) {
      await this.rotateCurrentFile(now);
    }
  }

  async rotateIfOversized(): Promise<string | null> {
    if (this.maxBytes <= 0 || this.currentBytes < this.maxBytes) {
      return null;
    }
    return this.rotateCurrentFile(this.nowFn());
  }

  private async rotateCurrentFile(now: Date): Promise<string | null> {
    const oldPath = this.currentPath;
    await this.closeInner();

    let rotatedPath: string | null = null;
    if (existsSync(oldPath)) {
      const targetPath = this.buildRotatedPath(now);
      try {
        renameSync(oldPath, targetPath);
        rotatedPath = targetPath;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[Logger] Failed to rotate log file (${oldPath}): ${message}\n`);
      }
    }

    this.currentDateStr = formatUtcDate(now);
    this.openInner(this.buildPath(this.currentDateStr));

    if (rotatedPath && this.onRotated) {
      try {
        this.onRotated(rotatedPath);
      } catch {
        // Ignore post-rotation callback failures
      }
    }

    return rotatedPath;
  }

  override _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    const byteLen = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk, encoding);
    void this.rolloverIfNeeded(byteLen)
      .then(() => {
        if (!this.inner || !this.inner.writable) {
          this.openInner(this.buildPath(this.currentDateStr));
        }
        const target = this.inner;
        if (!target) {
          callback();
          return;
        }
        this.currentBytes += byteLen;
        if (!target.write(chunk, encoding)) {
          target.once('drain', () => callback());
        } else {
          callback();
        }
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[Logger] Rolling log write error: ${message}\n`);
        callback();
      });
  }

  override _final(callback: (error?: Error | null) => void): void {
    void this.closeInner()
      .then(() => callback())
      .catch(() => callback());
  }
}

// Store active rolling file stream references for rotation and shutdown cleanup
const fileStreams: RollingFileStream[] = [];

/**
 * Get log file path for a specific date and type
 */
export function getLogPath(type: LogStreamType = 'app', date: Date = new Date()): string {
  const dateStr = formatUtcDate(date);
  return path.join(getLogDir(), `${type}-${dateStr}.log`);
}

/**
 * Ensure log directory exists. Returns false when the directory cannot be created
 * so callers can degrade to console-only logging instead of crashing process startup.
 */
function ensureLogDir(): boolean {
  try {
    if (!existsSync(config.logDir)) {
      mkdirSync(config.logDir, { recursive: true });
    }
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[Logger] Failed to initialize log directory "${config.logDir}": ${message}\n`);
    return false;
  }
}

function scheduleRotatedFileCompression(rotatedPath: string): void {
  void import('./rotation.js')
    .then(({ compressLogFile }) => compressLogFile(rotatedPath))
    .catch(() => {
      /* background compression is best-effort */
    });
}

function createRollingStream(type: LogStreamType): RollingFileStream {
  const maxBytes = Math.max(0, config.maxFileSizeMB) * 1024 * 1024;
  return new RollingFileStream({
    logDir: getLogDir(),
    type,
    maxBytes,
    onRotated: scheduleRotatedFileCompression,
  });
}

/** Push parsed Pino lines to live realtime subscribers when any are connected. */
function createLiveEmitStream(): DestinationStream {
  return new Writable({
    write(chunk, _encoding, callback) {
      if (hasSubscribers()) {
        try {
          const parsed = JSON.parse(chunk.toString()) as Record<string, unknown>;
          emitLogEntry(pinoRecordToLogEntry(parsed));
        } catch {
          /* ignore non-JSON lines (e.g. pretty console) */
        }
      }
      callback();
    },
  }) as unknown as DestinationStream;
}

/**
 * Initialize and get all output streams
 */
export function initializeStreams(): Array<{ stream: DestinationStream | NodeJS.WriteStream; level: LogLevel }> {
  const streams: Array<{ stream: DestinationStream | NodeJS.WriteStream; level: LogLevel }> = [];

  streams.push({
    stream: createLiveEmitStream(),
    level: 'trace',
  });

  if (config.consoleOutput) {
    streams.push({
      stream: process.stdout as unknown as DestinationStream,
      level: config.level,
    });
  }

  const wantsFileStreams = config.fileOutput || config.errorFileOutput;
  if (wantsFileStreams && ensureLogDir()) {
    if (config.fileOutput) {
      try {
        const appStream = createRollingStream('app');
        fileStreams.push(appStream);
        streams.push({
          stream: appStream as unknown as DestinationStream,
          level: config.level,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[Logger] Failed to open app log file: ${message}\n`);
      }
    }

    if (config.errorFileOutput) {
      try {
        const errorStream = createRollingStream('error');
        fileStreams.push(errorStream);
        streams.push({
          stream: errorStream as unknown as DestinationStream,
          level: 'error',
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[Logger] Failed to open error log file: ${message}\n`);
      }
    }
  }

  return streams;
}

/**
 * Get all file streams for cleanup
 */
export function getFileStreams(): RollingFileStream[] {
  return fileStreams;
}

/**
 * Get absolute paths of log files currently held open by this process.
 */
export function getActiveLogFilePaths(): Set<string> {
  const paths = new Set<string>();
  for (const stream of fileStreams) {
    paths.add(path.resolve(stream.getActivePath()));
  }
  return paths;
}

/**
 * Ask active rolling file streams to rotate if they have reached max size.
 */
export async function rotateActiveFileStreams(): Promise<string[]> {
  const rotated: string[] = [];
  for (const stream of fileStreams) {
    const out = await stream.rotateIfOversized();
    if (out) rotated.push(out);
  }
  return rotated;
}

/**
 * Close all file streams gracefully
 */
export async function closeStreams(): Promise<void> {
  await Promise.all(
    fileStreams.map(
      (stream) =>
        new Promise<void>((resolve) => {
          if (stream.writable && !stream.writableEnded) {
            stream.end(() => resolve());
          } else {
            resolve();
          }
        }),
    ),
  );
  fileStreams.length = 0;
}

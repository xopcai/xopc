/**
 * Log Streams
 * Output stream management (console, file, error file)
 */

import { createWriteStream } from 'fs';
import { existsSync, mkdirSync } from 'fs';
import path from 'path';
import { Writable } from 'stream';
import type { DestinationStream } from 'pino';
import type { LogLevel } from './types.js';
import { config, getLogDir } from './config.js';
import { emitLogEntry, hasSubscribers } from './log-stream.js';
import { pinoRecordToLogEntry } from './pino-record.js';

// Store file stream references for later cleanup
const fileStreams: ReturnType<typeof createWriteStream>[] = [];

/**
 * Get log file path for a specific date and type
 */
export function getLogPath(type: 'app' | 'error' | 'audit' | 'access' = 'app', date: Date = new Date()): string {
  const dateStr = date.toISOString().split('T')[0];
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

/**
 * Create log stream
 */
function createLogStream(filePath: string): ReturnType<typeof createWriteStream> {
  const stream = createWriteStream(filePath, { flags: 'a', encoding: 'utf-8' });
  stream.on('error', (err) => {
    process.stderr.write(`[Logger] File log stream error (${filePath}): ${err.message}\n`);
  });
  return stream;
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
        const appStream = createLogStream(getLogPath('app'));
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
        const errorStream = createLogStream(getLogPath('error'));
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
export function getFileStreams(): ReturnType<typeof createWriteStream>[] {
  return fileStreams;
}

/**
 * Close all file streams gracefully
 */
export async function closeStreams(): Promise<void> {
  await Promise.all(
    fileStreams.map(
      (stream) =>
        new Promise<void>((resolve) => {
          if (stream.writable) {
            stream.end(() => resolve());
          } else {
            resolve();
          }
        }),
    ),
  );
  fileStreams.length = 0;
}

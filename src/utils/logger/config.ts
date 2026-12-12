/**
 * Logger Configuration
 * Centralized configuration loading from environment variables
 */

import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveStateDir } from '../../config/paths-state.js';
import type { LoggerConfig, LogLevel } from './types.js';

/**
 * Resolve the log directory without ever falling back to relative `.` (which breaks on Windows
 * when `HOME` is unset and `cwd` is non-writable, e.g. `C:\Windows\system32` on protocol launch).
 */
export function resolveLogDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.XOPC_LOG_DIR?.trim();
  if (explicit) {
    return explicit;
  }

  try {
    const stateDir = resolveStateDir(env);
    if (stateDir) {
      return path.join(stateDir, 'logs');
    }
  } catch {
    // Fall back to OS temp directory if home directory resolution fails.
  }

  return path.join(tmpdir(), 'xopc', 'logs');
}

const DEFAULT_CONFIG: Omit<LoggerConfig, 'logDir'> = {
  level: 'info',
  consoleOutput: true,
  fileOutput: true,
  errorFileOutput: true,
  retentionDays: 7,
  maxFileSizeMB: 100,
  prettyPrint: false,
};

/**
 * Load configuration from environment variables
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): LoggerConfig {
  const config: LoggerConfig = {
    ...DEFAULT_CONFIG,
    logDir: resolveLogDir(env),
  };

  // Log level
  if (env.XOPC_LOG_LEVEL) {
    config.level = env.XOPC_LOG_LEVEL.toLowerCase() as LogLevel;
  }

  // Output options
  if (env.XOPC_LOG_CONSOLE === 'false') {
    config.consoleOutput = false;
  }
  if (env.XOPC_LOG_FILE === 'false') {
    config.fileOutput = false;
  }

  // Retention
  if (env.XOPC_LOG_RETENTION_DAYS) {
    config.retentionDays = parseInt(env.XOPC_LOG_RETENTION_DAYS, 10);
  }

  // Pretty print for development
  if (env.NODE_ENV === 'development' || env.XOPC_PRETTY_LOGS === 'true') {
    config.prettyPrint = true;
  }

  return config;
}

// Singleton config instance
export const config = loadConfig();

/**
 * Get current log directory
 */
export function getLogDir(): string {
  return config.logDir;
}

/**
 * Get logger configuration
 */
export function getLoggerConfig(): Readonly<LoggerConfig> {
  return { ...config };
}

import { execFileSync } from 'node:child_process';
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';

import { windowsDatabaseOwners } from './windows-database-owners.js';

type BackupFileSyncOperations = {
  open(path: string, flags: string): number;
  fsync(fd: number): void;
  close(fd: number): void;
};

const backupFileSyncOperations: BackupFileSyncOperations = {
  open: openSync,
  fsync: fsyncSync,
  close: closeSync,
};

/** Windows requires write access on a file handle before FlushFileBuffers/fsync. */
export function flushBackupFile(
  backupPath: string,
  operations: BackupFileSyncOperations = backupFileSyncOperations,
): void {
  const fd = operations.open(backupPath, 'r+');
  try {
    operations.fsync(fd);
  } finally {
    operations.close(fd);
  }
}

function isSkippableProcError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'EACCES' || code === 'EPERM';
}

function databaseOwners(databasePath: string): string[] {
  if (process.platform === 'win32') return windowsDatabaseOwners(databasePath);
  if (process.platform === 'linux') {
    const paths = new Set([databasePath, `${databasePath}-wal`, `${databasePath}-shm`].map(path => resolve(path)));
    const owners: string[] = [];
    for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name) && name !== String(process.pid))) {
      try {
        // State files are private to this user; other users cannot open them.
        if (statSync(`/proc/${pid}`).uid !== process.getuid?.()) continue;
        for (const fd of readdirSync(`/proc/${pid}/fd`)) {
          try {
            if (paths.has(readlinkSync(`/proc/${pid}/fd/${fd}`))) { owners.push(pid); break; }
          } catch (error) {
            if (!isSkippableProcError(error)) throw error;
          }
        }
      } catch (error) {
        if (!isSkippableProcError(error)) throw error;
      }
    }
    return owners;
  }
  let owners: string;
  try {
    owners = execFileSync('lsof', ['-t', '--', databasePath, `${databasePath}-wal`, `${databasePath}-shm`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const result = error as { status?: number; stdout?: string };
    if (result.status !== 1) throw new Error('Cannot verify database owners before upgrade; lsof is required.', { cause: error });
    owners = String(result.stdout ?? '');
  }
  return [...new Set(owners.trim().split(/\s+/).filter(pid => pid && pid !== String(process.pid)))];
}

function isReadOnlyReplicatorProcess(pid: string): boolean {
  if (process.platform === 'linux') {
    try {
      return readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === 'litestream';
    } catch {
      return false;
    }
  }
  if (process.platform !== 'win32') {
    try {
      const comm = execFileSync('ps', ['-p', pid, '-o', 'comm='], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return basename(comm) === 'litestream';
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Filter database FD holders to only blocking writer processes.
 * Read-only WAL replicators such as `litestream` hold open FDs on `xopc.db`
 * continuously in Cloud Cell mode and must not block pre-upgrade `VACUUM INTO`.
 */
export function filterBlockingDatabaseOwners(
  owners: string[],
  isReplicator: (pid: string) => boolean = isReadOnlyReplicatorProcess,
): string[] {
  return owners.filter((pid) => !isReplicator(pid));
}

/** Backups require exclusive offline access to the database. */
export function assertDatabaseOffline(databasePath: string): void {
  const otherOwners = filterBlockingDatabaseOwners(databaseOwners(databasePath));
  if (otherOwners.length) throw new Error(`Stop other xopc database processes before backing up: ${otherOwners.join(', ')}`);
}

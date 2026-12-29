import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { requireNodeSqlite } from '../../../infra/node-sqlite.js';
import {
  assertDatabaseOffline,
  filterBlockingDatabaseOwners,
  flushBackupFile,
} from '../offline-access.js';

it('flushes the backup through a writable, non-truncating handle', () => {
  const operations = {
    open: vi.fn(() => 42),
    fsync: vi.fn(),
    close: vi.fn(),
  };

  flushBackupFile('xopc.db.test.bak', operations);

  expect(operations.open).toHaveBeenCalledWith('xopc.db.test.bak', 'r+');
  expect(operations.fsync).toHaveBeenCalledWith(42);
  expect(operations.close).toHaveBeenCalledWith(42);
});

it('closes the backup handle when flushing fails', () => {
  const operations = {
    open: vi.fn(() => 42),
    fsync: vi.fn(() => { throw new Error('flush failed'); }),
    close: vi.fn(),
  };

  expect(() => flushBackupFile('xopc.db.test.bak', operations)).toThrow('flush failed');
  expect(operations.close).toHaveBeenCalledWith(42);
});

it('ignores read-only litestream WAL replicator processes while still blocking other owners', () => {
  expect(
    filterBlockingDatabaseOwners(['612'], (pid) => pid === '612'),
  ).toEqual([]);
  expect(
    filterBlockingDatabaseOwners(['612', '1999'], (pid) => pid === '612'),
  ).toEqual(['1999']);
});

it('refuses offline backup while another process holds the database and succeeds after it exits', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xopc-backup-owner-'));
  const databasePath = join(directory, 'xopc.db');
  const { DatabaseSync } = requireNodeSqlite();
  const db = new DatabaseSync(databasePath);
  db.exec('CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES (\'preserved\')');
  const child = spawn(process.execPath, ['-e',
    "require('node:fs').openSync(process.env.XOPC_TEST_DATABASE, 'r'); process.stdin.resume(); process.stdout.write('ready');",
  ], { env: { ...process.env, XOPC_TEST_DATABASE: databasePath }, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  try {
    await Promise.race([once(child.stdout, 'data'), once(child, 'error').then(([error]) => { throw error; })]);
    expect(() => assertDatabaseOffline(databasePath)).toThrow('Stop other xopc database processes');
    expect(readdirSync(directory).some(name => name.endsWith('.bak'))).toBe(false);
    expect(db.prepare('SELECT value FROM sentinel').get()?.value).toBe('preserved');
    child.kill();
    await exited;
    expect(() => assertDatabaseOffline(databasePath)).not.toThrow();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 45_000);

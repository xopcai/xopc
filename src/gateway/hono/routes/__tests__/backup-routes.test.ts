import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { requireNodeSqlite } from '../../../../infra/node-sqlite.js';
import { verifyStateBackup } from '../../../../storage/backup/archive.js';
import type { GatewayPrincipal } from '../../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from '../deps.js';

const execFileAsync = promisify(execFile);

let testStateDir = '';
let currentPrincipal: GatewayPrincipal = { kind: 'owner', ownerId: 'owner-1' };

vi.mock('../../../../config/paths-state.js', () => ({
  resolveStateDir: () => testStateDir,
}));

vi.mock('../../../../config/paths.js', () => ({
  resolveConfigPath: () => join(testStateDir, 'xopc.json'),
}));

vi.mock('../../../security/gateway-principal.js', () => ({
  getGatewayPrincipal: () => currentPrincipal,
}));

describe('POST /api/backup/export', () => {
  beforeEach(async () => {
    currentPrincipal = { kind: 'owner', ownerId: 'owner-1' };
    testStateDir = await mkdtemp(join(tmpdir(), 'xopc-backup-route-test-'));

    const { DatabaseSync } = requireNodeSqlite();
    const db = new DatabaseSync(join(testStateDir, 'xopc.db'));
    db.exec('PRAGMA journal_mode=WAL;');
    db.exec('CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT);');
    db.exec("INSERT INTO schema_meta (key, value) VALUES ('schema_version', '336');");
    db.exec('CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);');
    db.exec("INSERT INTO notes (id, body) VALUES ('n1', 'hello cloud sovereignty');");
    // Keep DB intentionally open via a second handle during test? Close cleanly after creating WAL.
    db.close();

    await writeFile(join(testStateDir, 'xopc.json'), JSON.stringify({ gateway: { port: 18790 } }), 'utf8');
    await mkdir(join(testStateDir, 'workspace'), { recursive: true });
    await writeFile(join(testStateDir, 'workspace', 'memory.md'), '# My Memory\n', 'utf8');
    // Simulate live Chromium runtime dir + stale symlink that must be safely excluded online
    await mkdir(join(testStateDir, 'chrome-profiles', 'default'), { recursive: true });
    await symlink('stale-host-1234', join(testStateDir, 'chrome-profiles', 'default', 'SingletonLock'));
    await symlink('dangling-target', join(testStateDir, 'workspace', 'skip-link'));
  });

  afterEach(async () => {
    if (testStateDir) {
      await rm(testStateDir, { recursive: true, force: true });
    }
  });

  async function buildApp(): Promise<Hono> {
    const { registerBackupRoutes } = await import('../backup.js');
    const app = new Hono();
    const deps = {
      strictRateLimitMiddleware: async (_c, next) => next(),
    } as unknown as AuthenticatedRouteDeps;
    registerBackupRoutes(app, deps);
    return app;
  }

  it('rejects non-owner principals with 403 and short passphrases with 400', async () => {
    const app = await buildApp();
    currentPrincipal = { kind: 'device', deviceId: 'dev-1' } as unknown as GatewayPrincipal;
    const forbidden = await app.request('/api/backup/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'long-enough-passphrase' }),
    });
    expect(forbidden.status).toBe(403);

    currentPrincipal = { kind: 'owner', ownerId: 'owner-1' };
    const badReq = await app.request('/api/backup/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'short' }),
    });
    expect(badReq.status).toBe(400);
  });

  it('exports a live encrypted .tar.gz backup that passes verifyStateBackup', async () => {
    const app = await buildApp();
    const passphrase = 'sovereign-backup-passphrase-2026!';

    // Keep an active SQLite connection open to verify true online WAL snapshot export
    const { DatabaseSync } = requireNodeSqlite();
    const liveDb = new DatabaseSync(join(testStateDir, 'xopc.db'));
    liveDb.exec("INSERT INTO notes (id, body) VALUES ('n2', 'written while online');");

    const unpackDir = await mkdtemp(join(tmpdir(), 'xopc-backup-unpack-'));
    try {
      const res = await app.request('/api/backup/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/gzip');
      expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="xopc-backup-.*\.tar\.gz"/);
      expect(res.headers.get('x-xopc-backup-schema-version')).toBe('336');

      const tarBytes = Buffer.from(await res.arrayBuffer());
      const tarFile = join(unpackDir, 'export.tar.gz');
      await writeFile(tarFile, tarBytes);
      await execFileAsync('tar', ['-xzf', tarFile, '-C', unpackDir]);

      const entries = (await readdir(unpackDir)).filter((name) => name.startsWith('xopc-backup-'));
      expect(entries).toHaveLength(1);
      const archiveDir = join(unpackDir, entries[0]!);

      const manifest = await verifyStateBackup(archiveDir, passphrase);
      expect(manifest.schemaVersion).toBe(336);
      expect(manifest.entries.map((e) => e.path)).toEqual(
        expect.arrayContaining(['xopc.db', 'xopc.json', 'workspace/memory.md']),
      );
      expect(manifest.excluded).toEqual(
        expect.arrayContaining(['chrome-profiles', 'workspace/skip-link']),
      );

      // Verify stream cleanup released the single-flight lock for a subsequent export
      const res2 = await app.request('/api/backup/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      expect(res2.status).toBe(200);
      await res2.arrayBuffer();
    } finally {
      liveDb.close();
      await rm(unpackDir, { recursive: true, force: true });
    }
  });
});

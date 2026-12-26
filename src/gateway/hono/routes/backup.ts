import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import type { Hono } from 'hono';
import { z } from 'zod';

import { resolveConfigPath } from '../../../config/paths.js';
import { resolveStateDir } from '../../../config/paths-state.js';
import { createStateBackup } from '../../../storage/backup/archive.js';
import { createLogger } from '../../../utils/logger.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const execFileAsync = promisify(execFile);
const log = createLogger('Gateway:Backup');

const ExportBackupSchema = z.strictObject({
  passphrase: z.string().min(12, 'Passphrase must be at least 12 characters').max(256),
});

let activeBackupExports = 0;

export function registerBackupRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { strictRateLimitMiddleware } = deps;

  authenticated.post('/api/backup/export', strictRateLimitMiddleware, async (c) => {
    const principal = getGatewayPrincipal(c);
    if (principal?.kind !== 'owner') {
      return c.json({ ok: false, error: 'Owner access is required' }, 403);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = ExportBackupSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? 'Passphrase must be at least 12 characters',
        },
        400,
      );
    }

    if (activeBackupExports >= 1) {
      return c.json({ ok: false, error: 'A backup export is already in progress. Please wait.' }, 429);
    }

    activeBackupExports += 1;
    const scratch = await mkdtemp(join(tmpdir(), 'xopc-backup-export-'));
    let cleanedUp = false;
    const cleanupOnce = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      activeBackupExports = Math.max(0, activeBackupExports - 1);
      void rm(scratch, { recursive: true, force: true }).catch(() => {});
    };

    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const folderName = `xopc-backup-${stamp}`;
      const archiveDir = join(scratch, folderName);
      const tarPath = join(scratch, `${folderName}.tar.gz`);

      const manifest = await createStateBackup({
        stateDir: resolveStateDir(),
        output: archiveDir,
        passphrase: parsed.data.passphrase,
        configPath: resolveConfigPath(),
        allowOnline: true,
      });

      await execFileAsync('tar', ['-czf', tarPath, '-C', scratch, folderName], {
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
      });

      const tarStats = await stat(tarPath);
      log.info(
        {
          entries: manifest.entries.length,
          excluded: manifest.excluded.length,
          schemaVersion: manifest.schemaVersion,
          archiveBytes: tarStats.size,
        },
        'Exported online encrypted state backup',
      );

      // Stream archive from disk to avoid buffering large backups in V8 heap memory.
      const fileStream = createReadStream(tarPath);
      fileStream.once('close', cleanupOnce);
      fileStream.once('error', cleanupOnce);
      const webStream = Readable.toWeb(fileStream) as ReadableStream<Uint8Array>;

      return new Response(webStream, {
        status: 200,
        headers: {
          'Content-Type': 'application/gzip',
          'Content-Length': String(tarStats.size),
          'Content-Disposition': `attachment; filename="${folderName}.tar.gz"`,
          'Cache-Control': 'no-store',
          'X-Xopc-Backup-Entries': String(manifest.entries.length),
          'X-Xopc-Backup-Schema-Version': String(manifest.schemaVersion),
        },
      });
    } catch (err) {
      cleanupOnce();
      const em = err instanceof Error ? err.message : String(err);
      log.error({ err }, `Online encrypted backup export failed: ${em}`);
      return c.json({ ok: false, error: `Backup export failed: ${em}` }, 500);
    }
  });
}

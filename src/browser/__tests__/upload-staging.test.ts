import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BrowserControlResult, BrowserObservation } from '@xopcai/browser-control-contract';

import { BrowserConfigSchema } from '../../config/schema.js';
import type { BrowserDriver } from '../drivers/browser-driver.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { BrowserUploadStaging, isSensitiveUploadPath } from '../upload-staging.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function obs(url: string, revision = 1): BrowserObservation {
  return {
    sessionId: 'sess-1',
    tabId: 'tab-1',
    revision,
    documentId: `doc-${revision}`,
    url,
    title: url,
    nodes: [{ ref: 'xopc-e1', role: 'textbox', name: 'File', states: [] }],
    changes: { added: [], changed: [], removed: [] },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('BrowserUploadStaging & sensitive file guard', () => {
  it('blocks sensitive credential, key, and xopc config files', () => {
    expect(isSensitiveUploadPath('/repo/.env')).toContain('sensitive');
    expect(isSensitiveUploadPath('/repo/.env.production')).toContain('sensitive');
    expect(isSensitiveUploadPath('/repo/certs/private.pem')).toContain('sensitive');
    expect(isSensitiveUploadPath('/repo/certs/server.key')).toContain('sensitive');
    expect(isSensitiveUploadPath('/Users/alice/.ssh/id_rsa')).toContain('sensitive');
    expect(isSensitiveUploadPath('/Users/alice/.aws/credentials')).toContain('sensitive');
    expect(isSensitiveUploadPath('/Users/alice/.xopc/xopc.json')).toContain('sensitive');
    expect(isSensitiveUploadPath('/Users/alice/.xopc/xopc.db')).toContain('sensitive');
    expect(isSensitiveUploadPath('/repo/.git/config')).toContain('sensitive');

    expect(isSensitiveUploadPath('/repo/docs/report.pdf')).toBeNull();
    expect(isSensitiveUploadPath('/repo/assets/logo.png')).toBeNull();
  });

  it('stages authorized files, enforces staging boundary, and wipes uploads on cross-origin navigation', async () => {
    const workspace = makeTempDir('xopc-ws-');
    const stagingBase = makeTempDir('xopc-stage-');
    const staging = new BrowserUploadStaging(stagingBase);

    const safeFile = join(workspace, 'report.txt');
    const envFile = join(workspace, '.env');
    writeFileSync(safeFile, 'quarterly report');
    writeFileSync(envFile, 'API_KEY=secret');

    expect(() => staging.stageFile('task-1', envFile, [workspace])).toThrow(/sensitive/i);
    const stagedPath = staging.stageFile('task-1', safeFile, [workspace]);
    expect(existsSync(stagedPath)).toBe(true);
    expect(staging.isPathInTaskUploads('task-1', stagedPath)).toBe(true);

    const perform = vi.fn(async (): Promise<BrowserControlResult> => ({
      ok: true,
      receipt: { action: 'upload', risk: 'sensitive', durationMs: 1, verified: true, observation: obs('https://site-a.example.com') },
    }));
    const navigate = vi.fn(async (_sid: string, input: { url: string }): Promise<BrowserControlResult> => ({
      ok: true,
      receipt: { action: 'navigate', risk: 'read', durationMs: 1, verified: true, observation: obs(input.url) },
    }));
    const driver: BrowserDriver = {
      kind: 'playwright',
      connect: vi.fn(),
      disconnect: vi.fn(),
      createSession: vi.fn(),
      closeSession: vi.fn(),
      navigate: navigate as BrowserDriver['navigate'],
      observe: vi.fn(async () => obs('https://site-a.example.com')),
      perform: perform as BrowserDriver['perform'],
      tabs: vi.fn(),
    };

    const browser = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      security: { uploads: 'allow' },
    });

    const runtime = new BrowserRuntime({
      getConfig: () => browser,
      createDriver: async () => driver,
      allowedUploadRoots: [workspace],
      uploadStaging: staging,
      requireStagedUploads: true,
    });

    await runtime.execute('task-1', { action: 'navigate', url: 'https://site-a.example.com' });

    // Sensitive file is always blocked.
    const blockedEnv = await runtime.execute('task-1', { action: 'upload', revision: 1, ref: 'xopc-e1', paths: [envFile] });
    expect(blockedEnv).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

    // Unstaged workspace file is blocked when requireStagedUploads is true.
    const blockedWorkspace = await runtime.execute('task-1', { action: 'upload', revision: 1, ref: 'xopc-e1', paths: [safeFile] });
    expect(blockedWorkspace).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

    // Explicitly staged file succeeds.
    const allowedStaged = await runtime.execute('task-1', { action: 'upload', revision: 1, ref: 'xopc-e1', paths: [stagedPath] });
    expect(allowedStaged.ok).toBe(true);

    // Navigating to a different origin automatically wipes staged uploads.
    await runtime.execute('task-1', { action: 'navigate', url: 'https://site-b.example.com' });
    expect(existsSync(stagedPath)).toBe(false);

    // Host facts recorded both origins and blocked upload attempts.
    const facts = runtime.getHostFacts('task-1')!;
    expect(facts.visitedOrigins).toEqual(['https://site-a.example.com', 'https://site-b.example.com']);
    expect(facts.blockedEvents.length).toBeGreaterThanOrEqual(2);
  });
});

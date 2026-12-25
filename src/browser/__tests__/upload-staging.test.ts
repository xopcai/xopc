import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { BrowserUploadStaging, isSensitiveUploadPath } from '../upload-staging.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

  it('stages authorized files, enforces staging boundary, and wipes uploads cleanly', () => {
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

    staging.clearTaskUploads('task-1');
    expect(existsSync(stagedPath)).toBe(false);
  });
});

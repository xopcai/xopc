import { describe, it, expect } from 'vitest';
import { sanitizeEnvVars, prepareSafeToolEnv } from '../sanitize-env-vars.js';

describe('sanitizeEnvVars', () => {
  it('blocks known API key env vars', () => {
    const r = sanitizeEnvVars({
      OPENAI_API_KEY: 'sk-123456789012345678901234567890',
      HOME: '/home/u',
      PATH: '/usr/bin',
    });
    expect(r.blocked).toContain('OPENAI_API_KEY');
    expect(r.safe.HOME).toBe('/home/u');
    expect(r.safe.PATH).toBe('/usr/bin');
  });

  it('allows explicitly listed vars even when blocked by pattern', () => {
    const r = sanitizeEnvVars(
      { OPENAI_API_KEY: 'secret', OTHER: 'ok' },
      { allowedVars: ['OPENAI_API_KEY'] },
    );
    expect(r.blocked).toHaveLength(0);
    expect(r.safe.OPENAI_API_KEY).toBe('secret');
  });

  it('warns on long base64-like values', () => {
    const longB64 = 'A'.repeat(90);
    const r = sanitizeEnvVars({ SOME_VAR: longB64 });
    expect(r.warnings.length).toBeGreaterThan(0);
    expect(r.safe.SOME_VAR).toBeUndefined();
  });
});

describe('prepareSafeToolEnv', () => {
  it('returns safe env without leaking secrets', () => {
    const env = prepareSafeToolEnv({
      OPENAI_API_KEY: 'sk-123456789012345678901234567890',
      HOME: '/tmp/h',
    });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.HOME).toBe('/tmp/h');
  });
});

it('rejects startup injection and malformed explicitly allowed values', () => {
  const env = prepareSafeToolEnv({ NODE_OPTIONS: '--require /tmp/inject.js', BASH_ENV: '/tmp/inject.sh', HOME: '/tmp/invalid\0', CUSTOM_TOKEN: 'bad\0' },
    { allowedVars: ['NODE_OPTIONS', 'BASH_ENV', 'HOME', 'CUSTOM_TOKEN'] });
  expect(env).toEqual({ HOME: '/tmp' });
});

it('preserves explicitly allowed credential data while still validating its structure', () => {
  const token = 'A'.repeat(100);
  expect(prepareSafeToolEnv({ CUSTOM_TOKEN: token }, { allowedVars: ['CUSTOM_TOKEN'] }).CUSTOM_TOKEN).toBe(token);
});

it('strips Cloud Cell, Litestream, Fly, and TURN credentials from tool subprocesses', () => {
  const r = sanitizeEnvVars({
    LITESTREAM_S3_BUCKET: 'xopc-cell-backups',
    LITESTREAM_ACCESS_KEY_ID: 'tid_abc123',
    LITESTREAM_SECRET_ACCESS_KEY: 'tsec_xyz789',
    RESTIC_REPOSITORY: 's3:https://fly.storage.tigris.dev/xopc-cell-backups/cells-state/ws_1',
    RESTIC_PASSWORD: 'super-secret-restic-pass',
    RESTIC_CACHE_DIR: '/tmp/restic-cache',
    XOPC_STATE_SYNC_S3_BUCKET: 'xopc-cell-backups',
    XOPC_STATE_SYNC_PASSWORD: 'tenant-sync-password',
    XOPC_STATE_SYNC_S3_ENDPOINT: 'https://fly.storage.tigris.dev',
    XOPC_CLOUD_CONTROL_TOKEN: 'ctrl-secret',
    XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM: 'pem-key',
    XOPC_CLOUD_TENANT_ID: 'ws_personal_1',
    XOPC_BROWSER_PREVIEW_TURN_SECRET: 'turn-secret',
    XOPC_BROWSER_PREVIEW_TURN_URLS: 'turns:relay.xopc.ai:5349',
    CLOUD_CELL_LITESTREAM_ENDPOINT: 'https://fly.storage.tigris.dev',
    FLY_MACHINE_ID: 'mach-123',
    AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
    AWS_BEARER_TOKEN_BEDROCK: 'bedrock-bearer-secret',
    PATH: '/usr/bin',
  });
  expect(r.safe).toEqual({ PATH: '/usr/bin' });
  expect(r.blocked).toEqual(expect.arrayContaining([
    'LITESTREAM_S3_BUCKET',
    'LITESTREAM_ACCESS_KEY_ID',
    'LITESTREAM_SECRET_ACCESS_KEY',
    'RESTIC_REPOSITORY',
    'RESTIC_PASSWORD',
    'RESTIC_CACHE_DIR',
    'XOPC_STATE_SYNC_S3_BUCKET',
    'XOPC_STATE_SYNC_PASSWORD',
    'XOPC_STATE_SYNC_S3_ENDPOINT',
    'XOPC_CLOUD_CONTROL_TOKEN',
    'XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM',
    'XOPC_CLOUD_TENANT_ID',
    'XOPC_BROWSER_PREVIEW_TURN_SECRET',
    'XOPC_BROWSER_PREVIEW_TURN_URLS',
    'CLOUD_CELL_LITESTREAM_ENDPOINT',
    'FLY_MACHINE_ID',
    'AWS_ACCESS_KEY_ID',
    'AWS_BEARER_TOKEN_BEDROCK',
  ]));
});

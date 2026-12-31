import { afterEach, describe, expect, it } from 'vitest';

import { testApiKeyResolution } from '../resolve-config-value.js';

describe('testApiKeyResolution', () => {
  const originalCloudCell = process.env.XOPC_CLOUD_CELL;
  const originalTestKey = process.env.OPENAI_API_KEY;
  const originalSecretEnv = process.env.XOPC_TEST_PRIVATE_SECRET;

  afterEach(() => {
    if (originalCloudCell === undefined) delete process.env.XOPC_CLOUD_CELL;
    else process.env.XOPC_CLOUD_CELL = originalCloudCell;

    if (originalTestKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalTestKey;

    if (originalSecretEnv === undefined) delete process.env.XOPC_TEST_PRIVATE_SECRET;
    else process.env.XOPC_TEST_PRIVATE_SECRET = originalSecretEnv;
  });

  it('never returns plaintext env values and enforces allowedEnvVars', () => {
    process.env.OPENAI_API_KEY = 'sk-super-secret-value-123456';
    process.env.XOPC_TEST_PRIVATE_SECRET = 'do-not-leak-me';

    const allowed = new Set(['OPENAI_API_KEY']);
    const ok = testApiKeyResolution('OPENAI_API_KEY', { allowedEnvVars: allowed });
    expect(ok).toEqual({ type: 'env', configured: true });
    expect(JSON.stringify(ok)).not.toContain('sk-super-secret-value-123456');

    const blocked = testApiKeyResolution('XOPC_TEST_PRIVATE_SECRET', { allowedEnvVars: allowed });
    expect(blocked.type).toBe('env');
    expect(blocked.configured).toBe(false);
    expect(blocked.error).toMatch(/not an allowed/i);
    expect(JSON.stringify(blocked)).not.toContain('do-not-leak-me');
  });

  it('blocks newline command injection and disables ! commands in Cloud Cell mode', () => {
    const injected = testApiKeyResolution('!op read op://vault/item\nid');
    expect(injected.type).toBe('command');
    expect(injected.configured).toBe(false);
    expect(injected.error).toMatch(/dangerous characters/i);

    process.env.XOPC_CLOUD_CELL = 'true';
    const cloudBlocked = testApiKeyResolution('!op read op://vault/item');
    expect(cloudBlocked.type).toBe('command');
    expect(cloudBlocked.configured).toBe(false);
    expect(cloudBlocked.error).toMatch(/disabled in XOPC Cloud/i);
  });
});

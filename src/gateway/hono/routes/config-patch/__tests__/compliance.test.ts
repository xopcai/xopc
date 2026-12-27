import { afterEach, describe, expect, it } from 'vitest';

import { COMPLIANCE_LOCKED_ENV, COMPLIANCE_PROFILE_ENV } from '../../../../../compliance/profiles.js';
import { ConfigSchema } from '../../../../../config/schema.js';
import { applyMiscPatch } from '../misc.js';

describe('applyMiscPatch compliance settings', () => {
  const originalProfileEnv = process.env[COMPLIANCE_PROFILE_ENV];
  const originalLockedEnv = process.env[COMPLIANCE_LOCKED_ENV];

  afterEach(() => {
    if (originalProfileEnv === undefined) delete process.env[COMPLIANCE_PROFILE_ENV];
    else process.env[COMPLIANCE_PROFILE_ENV] = originalProfileEnv;
    if (originalLockedEnv === undefined) delete process.env[COMPLIANCE_LOCKED_ENV];
    else process.env[COMPLIANCE_LOCKED_ENV] = originalLockedEnv;
  });

  it('updates compliance profile, identity, and overrides', async () => {
    delete process.env[COMPLIANCE_PROFILE_ENV];
    delete process.env[COMPLIANCE_LOCKED_ENV];
    const config = ConfigSchema.parse({});
    const result = await applyMiscPatch(config, {
      compliance: {
        profile: 'cn-gb45438',
        identity: { contentProducer: 'xopc-cn' },
        overrides: { share: { unmodifiedExportImplicitMetadata: false } },
      },
    });
    expect(result.ok).toBe(true);
    expect(config.compliance).toEqual({
      profile: 'cn-gb45438',
      identity: { contentProducer: 'xopc-cn' },
      overrides: { share: { unmodifiedExportImplicitMetadata: false } },
    });
  });

  it('rejects non-object and invalid compliance patches', async () => {
    delete process.env[COMPLIANCE_PROFILE_ENV];
    delete process.env[COMPLIANCE_LOCKED_ENV];
    await expect(applyMiscPatch(ConfigSchema.parse({}), { compliance: 'cn-gb45438' })).resolves.toMatchObject({
      ok: false,
      status: 400,
    });
    await expect(
      applyMiscPatch(ConfigSchema.parse({}), { compliance: { profile: 'unknown-region' } }),
    ).resolves.toMatchObject({ ok: false, status: 400 });
  });

  it('returns 403 when compliance profile is locked by env', async () => {
    process.env[COMPLIANCE_PROFILE_ENV] = 'cn-gb45438';
    process.env[COMPLIANCE_LOCKED_ENV] = '1';
    const result = await applyMiscPatch(ConfigSchema.parse({}), {
      compliance: { profile: 'off' },
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
  });
});

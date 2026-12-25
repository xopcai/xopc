import { describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../../../../config/schema.js';
import { applyMiscPatch } from '../misc.js';

describe('applyMiscPatch user context settings', () => {
  it('updates active extraction and privacy settings without restoring retired maintenance', async () => {
    const config = ConfigSchema.parse({});
    const result = await applyMiscPatch(config, {
      userContext: {
        userModel: {
          sensitiveWritePolicy: 'deny',
          showMemoryReferences: false,
          extraction: { maxDurationMs: 45_000 },
        },
      },
    });
    expect(result.ok).toBe(true);
    expect(config.userContext.userModel).not.toHaveProperty('maintenance');
    expect(config.userContext.userModel).toMatchObject({
      sensitiveWritePolicy: 'deny',
      showMemoryReferences: false,
      extraction: { maxDurationMs: 45_000 },
    });
  });

  it('rejects invalid and removed settings', async () => {
    await expect(applyMiscPatch(ConfigSchema.parse({}), {
      userContext: { userModel: { maintenance: { dailyTime: '02:30' } } },
    })).resolves.toMatchObject({ ok: false });
    await expect(applyMiscPatch(ConfigSchema.parse({}), {
      userContext: { userModel: { extraction: { maxDurationMs: -1 } } },
    })).resolves.toMatchObject({ ok: false });
    await expect(applyMiscPatch(ConfigSchema.parse({}), {
      userContext: { homeIntelligence: { enabled: false } },
    })).resolves.toMatchObject({ ok: false });
    await expect(applyMiscPatch(ConfigSchema.parse({}), {
      userContext: { dreaming: { mode: 'review' } },
    })).resolves.toMatchObject({ ok: false });
  });
});

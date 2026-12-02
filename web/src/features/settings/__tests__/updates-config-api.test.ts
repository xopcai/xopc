import { describe, expect, it } from 'vitest';

import { normalizeUpdateSettingsFromConfig } from '../updates-config-api';

describe('normalizeUpdateSettingsFromConfig', () => {
  it('maps channel and auto-update fields from config', () => {
    const state = normalizeUpdateSettingsFromConfig({
      update: {
        channel: 'beta',
        checkOnStart: false,
        auto: {
          enabled: true,
          stableDelayHours: 10,
          stableJitterHours: 4,
          betaCheckIntervalHours: 3,
        },
      },
    });
    expect(state).toEqual({
      channel: 'beta',
      checkOnStart: false,
      autoEnabled: true,
      stableDelayHours: 10,
      stableJitterHours: 4,
      betaCheckIntervalHours: 3,
    });
  });

  it('uses safe defaults when update fields are missing', () => {
    expect(normalizeUpdateSettingsFromConfig({})).toEqual({
      channel: 'stable',
      checkOnStart: true,
      autoEnabled: false,
      stableDelayHours: 6,
      stableJitterHours: 12,
      betaCheckIntervalHours: 1,
    });
  });
});

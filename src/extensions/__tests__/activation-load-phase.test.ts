import { describe, expect, it } from 'vitest';

import { ActivationPlanner } from '../activation-planner.js';
import { ManifestRegistry } from '../manifest-registry.js';
import { areExtensionsGloballyDisabled } from '../discover-extensions.js';

describe('Activation load phase', () => {
  const registry = ManifestRegistry.fromDiscovered([
    {
      id: 'eager',
      path: '/eager',
      source: 'bundled',
      manifest: { id: 'eager', name: 'Eager', enabledByDefault: true },
    },
    {
      id: 'lazy',
      path: '/lazy',
      source: 'bundled',
      manifest: {
        id: 'lazy',
        name: 'Lazy',
        enabledByDefault: true,
        activation: { onStartup: false },
      },
    },
  ]);

  it('splits startup vs deferred activated extensions', () => {
    const planner = new ActivationPlanner(registry);
    const activated = planner.getActivatedIds({ env: {} });
    expect(activated).toContain('eager');
    expect(activated).toContain('lazy');

    expect(planner.filterActivatedIdsByLoadPhase(activated, 'startup')).toEqual(['eager']);
    expect(planner.filterActivatedIdsByLoadPhase(activated, 'deferred')).toEqual(['lazy']);
  });

  it('detects globally disabled extensions config', () => {
    expect(areExtensionsGloballyDisabled({ extensions: { enabled: false } })).toBe(true);
    expect(areExtensionsGloballyDisabled({ extensions: { enabled: ['telegram'] } })).toBe(false);
  });

  it('defers unconfigured channel-contribution extensions until post-readiness while keeping configured channels at startup', () => {
    const channelRegistry = ManifestRegistry.fromDiscovered([
      {
        id: 'telegram',
        path: '/telegram',
        source: 'bundled',
        manifest: {
          id: 'telegram',
          name: 'Telegram',
          activation: { onChannels: ['telegram'] },
          channelContributions: { telegram: { label: 'Telegram' } },
        },
      },
      {
        id: 'slack',
        path: '/slack',
        source: 'bundled',
        manifest: {
          id: 'slack',
          name: 'Slack',
          channelContributions: { slack: { label: 'Slack' } },
        },
      },
    ]);
    const planner = new ActivationPlanner(channelRegistry);

    const noneConfigured = planner.plan({ env: {}, configuredChannelIds: [] });
    const noneIds = noneConfigured.filter((d) => d.activated).map((d) => d.extensionId);
    expect(planner.filterActivatedIdsByLoadPhase(noneIds, 'startup', noneConfigured)).toEqual([]);
    expect(planner.filterActivatedIdsByLoadPhase(noneIds, 'deferred', noneConfigured)).toEqual(['telegram', 'slack']);

    const slackConfigured = planner.plan({ env: {}, configuredChannelIds: ['slack'] });
    const slackIds = slackConfigured.filter((d) => d.activated).map((d) => d.extensionId);
    expect(planner.filterActivatedIdsByLoadPhase(slackIds, 'startup', slackConfigured)).toEqual(['slack']);
    expect(planner.filterActivatedIdsByLoadPhase(slackIds, 'deferred', slackConfigured)).toEqual(['telegram']);
  });
});

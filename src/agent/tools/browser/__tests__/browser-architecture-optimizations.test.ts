import { describe, expect, it, vi } from 'vitest';

import { buildSubagentSystemPrompt } from '../../../prompt/subagent-context.js';
import { resolveBrowserRuntimeProfile } from '../../../../browser/runtime/browser-profile.js';
import type { BrowserRuntime } from '../../../../browser/runtime/browser-runtime.js';
import { browserDelegateContext } from '../../../../browser/subagent-registry.js';
import { createBrowserUseTool } from '../tool/browser-use-tool.js';
import { buildBrowserUseSchema, decodeBrowserUseInput, getAllowedBrowserActions } from '../tool/schemas.js';

describe('browser_use dynamic capability schema & unified actions', () => {
  it('uses compact enums while still rejecting unsupported values in the action decoder', () => {
    const { properties } = buildBrowserUseSchema({ profile: resolveBrowserRuntimeProfile({ driverKind: 'playwright' }), compact: true });
    expect(properties.visual).toMatchObject({ type: 'string', enum: ['never', 'auto', 'always'] });
    expect(properties.direction).toMatchObject({ type: 'string', enum: ['back', 'forward', 'reload'] });
    expect(properties.condition).toMatchObject({ type: 'string', enum: ['page_idle', 'text', 'visible', 'hidden'] });
    expect(properties.operation).toMatchObject({ type: 'string', enum: ['list', 'create', 'activate', 'close', 'get', 'save', 'run', 'delete'] });
    expect(properties.steps).toMatchObject({
      items: { properties: { action: { type: 'string', enum: ['click', 'hover', 'fill', 'select', 'press', 'scroll'] } } },
    });
    expect(decodeBrowserUseInput({ action: 'observe', visual: 'sometimes' })).toBeNull();
    expect(decodeBrowserUseInput({ action: 'history', direction: 'sideways' })).toBeNull();
    expect(decodeBrowserUseInput({ action: 'tabs', operation: 'delete' })).toBeNull();
    expect(decodeBrowserUseInput({ action: 'sequence', revision: 2, steps: [{ action: 'close' }] })).toBeNull();
    expect(decodeBrowserUseInput({ action: 'history', direction: 'reload' })).toEqual({ action: 'history', direction: 'reload' });
  });

  it('prunes actions and exclusive parameters according to driver profile', () => {
    const embeddedReadOnly = resolveBrowserRuntimeProfile({
      target: { kind: 'embedded_tab', grantId: 'g-1' },
      embeddedMode: 'read',
      embeddedOrigin: 'https://docs.example',
    });
    const embeddedActions = getAllowedBrowserActions({ profile: embeddedReadOnly, compact: true });
    expect(embeddedActions).toEqual(['observe', 'request_user', 'close']);

    const embeddedSchema = buildBrowserUseSchema({ profile: embeddedReadOnly, compact: true, omitBrowserTarget: true });
    expect(embeddedSchema.properties.action).toMatchObject({ type: 'string', enum: embeddedActions });
    const embeddedKeys = Object.keys(embeddedSchema.properties);
    expect(embeddedKeys).toContain('action');
    expect(embeddedKeys).toContain('sessionId');
    expect(embeddedKeys).toContain('reason');
    expect(embeddedKeys).not.toContain('visual');
    expect(embeddedKeys).not.toContain('code');
    expect(embeddedKeys).not.toContain('urlIncludes');
    expect(embeddedKeys).not.toContain('paths');
    expect(embeddedKeys).not.toContain('browserTarget');

    const remoteDevice = resolveBrowserRuntimeProfile({
      activityDriver: 'device',
      supportsUserTakeover: false,
    });
    const remoteActions = getAllowedBrowserActions({ profile: remoteDevice, compact: true });
    expect(remoteActions).not.toContain('network');
    expect(remoteActions).not.toContain('run_script');
    expect(remoteActions).not.toContain('request_user');
    expect(remoteActions).not.toContain('upload');
    expect(remoteActions).not.toContain('click_visual');
    expect(remoteActions).toContain('click');
    expect(remoteActions).toContain('tabs');

    const fullPlaywright = resolveBrowserRuntimeProfile({ driverKind: 'playwright' });
    const compactActions = getAllowedBrowserActions({ profile: fullPlaywright, compact: true });
    expect(compactActions).not.toContain('click_at');
    expect(compactActions).not.toContain('click_visual');
    expect(compactActions).not.toContain('hover_at');
    expect(compactActions).not.toContain('hover_visual');
    expect(compactActions).not.toContain('drag_visual');
    expect(compactActions).not.toContain('playbook');
    expect(compactActions).not.toContain('workflow');
    expect(compactActions).toContain('click');
    expect(compactActions).toContain('hover');
    expect(compactActions).toContain('drag');
    expect(compactActions).toContain('visual_read');
    expect(compactActions).toContain('run_script');
    expect(compactActions).toContain('network');
  });

  it('routes unified click/hover/drag with target or x/y to visual grounding or coordinate fallback', async () => {
    const execute = vi.fn().mockResolvedValue({
      ok: true,
      receipt: { action: 'click_at', risk: 'draft', durationMs: 3, verified: true },
    });
    const executeClickVisual = vi.fn().mockResolvedValue({
      ok: true,
      receipt: { action: 'click_at', risk: 'draft', durationMs: 5, verified: true },
    });
    const executeHoverVisual = vi.fn().mockResolvedValue({
      ok: true,
      receipt: { action: 'hover_at', risk: 'read', durationMs: 4, verified: true },
    });
    const executeDragVisual = vi.fn().mockResolvedValue({
      ok: true,
      receipt: { action: 'drag', risk: 'draft', durationMs: 6, verified: true },
    });

    const tool = createBrowserUseTool({
      getRuntime: () => ({
        execute,
        executeClickVisual,
        executeHoverVisual,
        executeDragVisual,
      } as unknown as BrowserRuntime),
      getTaskId: () => 'task-unified',
    });

    await tool.execute('c1', { action: 'click', target: 'Blue submit icon', zoom: true }, undefined as never, undefined as never);
    expect(executeClickVisual).toHaveBeenCalledWith('task-unified', expect.objectContaining({
      target: 'Blue submit icon',
      zoom: true,
    }), undefined);

    await tool.execute('c2', { action: 'click', x: 140, y: 220 }, undefined as never, undefined as never);
    expect(execute).toHaveBeenCalledWith('task-unified', { action: 'click_at', x: 140, y: 220 }, undefined);

    await tool.execute('c3', { action: 'hover', target: 'Profile avatar' }, undefined as never, undefined as never);
    expect(executeHoverVisual).toHaveBeenCalledWith('task-unified', expect.objectContaining({
      target: 'Profile avatar',
    }), undefined);

    await tool.execute('c4', { action: 'hover', x: 30, y: 40 }, undefined as never, undefined as never);
    expect(execute).toHaveBeenCalledWith('task-unified', { action: 'hover_at', x: 30, y: 40 }, undefined);

    await tool.execute('c5', { action: 'drag', fromTarget: 'Price slider thumb', deltaX: 80 }, undefined as never, undefined as never);
    expect(executeDragVisual).toHaveBeenCalledWith('task-unified', expect.objectContaining({
      fromTarget: 'Price slider thumb',
      deltaX: 80,
    }), undefined);
  });

  it('auto-attaches SoM visual="always" on observe and interactive navigate for vision-capable models', async () => {
    const execute = vi.fn().mockResolvedValue({
      ok: true,
      receipt: { action: 'observe', risk: 'read', durationMs: 2, verified: true },
    });
    const playwrightProfile = resolveBrowserRuntimeProfile({ driverKind: 'playwright' });
    const runtime = {
      execute,
      describeProfile: () => playwrightProfile,
      getNativeSomMode: () => 'auto' as const,
    } as unknown as BrowserRuntime;

    const tool = createBrowserUseTool({
      getRuntime: () => runtime,
      getTaskId: () => 'task-som',
      getModelSupportsVision: () => true,
    });

    await tool.execute('s1', { action: 'observe' }, undefined as never, undefined as never);
    expect(execute).toHaveBeenLastCalledWith('task-som', { action: 'observe', visual: 'always' }, undefined);

    await tool.execute('s2', { action: 'navigate', url: 'https://example.com' }, undefined as never, undefined as never);
    expect(execute).toHaveBeenLastCalledWith('task-som', { action: 'navigate', url: 'https://example.com', visual: 'always' }, undefined);

    // Explicit visual="never" is respected.
    await tool.execute('s3', { action: 'observe', visual: 'never' }, undefined as never, undefined as never);
    expect(execute).toHaveBeenLastCalledWith('task-som', { action: 'observe', visual: 'never' }, undefined);

    // Text-only navigate with maxChars skips automatic SoM screenshot.
    await tool.execute('s4', { action: 'navigate', url: 'https://example.com/doc', maxChars: 2000 }, undefined as never, undefined as never);
    expect(execute).toHaveBeenLastCalledWith('task-som', { action: 'navigate', url: 'https://example.com/doc', maxChars: 2000 }, undefined);

    // Delegate context supportsVision=false overrides parent vision flag.
    await browserDelegateContext.run({ resumeId: 'r-1', supportsVision: false }, () =>
      tool.execute('s5', { action: 'observe' }, undefined as never, undefined as never));
    expect(execute).toHaveBeenLastCalledWith('task-som', { action: 'observe' }, undefined);
  });

  it('skips native SoM when driver has no_screenshots constraint or nativeSom is never', async () => {
    const execute = vi.fn().mockResolvedValue({
      ok: true,
      receipt: { action: 'observe', risk: 'read', durationMs: 2, verified: true },
    });
    const embeddedProfile = resolveBrowserRuntimeProfile({
      target: { kind: 'embedded_tab', grantId: 'g-1' },
      embeddedOrigin: 'https://example.com',
    });
    const tool = createBrowserUseTool({
      getRuntime: () => ({
        execute,
        describeProfile: () => embeddedProfile,
        getNativeSomMode: () => 'auto' as const,
      } as unknown as BrowserRuntime),
      getTaskId: () => 'task-embedded',
      getModelSupportsVision: () => true,
    });

    await tool.execute('e1', { action: 'observe' }, undefined as never, undefined as never);
    expect(execute).toHaveBeenLastCalledWith('task-embedded', { action: 'observe' }, undefined);
  });

  it('tailors browser subagent system prompt for native single-turn SoM vision models', () => {
    const prompt = buildSubagentSystemPrompt({
      goal: 'Pick June 15 on the flight calendar',
      mode: 'browser',
      browserProfile: resolveBrowserRuntimeProfile({ driverKind: 'playwright' }),
      modelSupportsVision: true,
    });
    expect(prompt).toContain('Set-of-Mark numbered badges');
    expect(prompt).toContain('Act in 1 turn');
  });
});

import { describe, expect, it, vi } from 'vitest';
import type {
  BrowserControlResult,
  BrowserObservation,
  ManagedDataChannelServerMessage,
} from '@xopcai/browser-control-contract';

import {
  classifyGroundedPointRisk,
  evaluateCheckedClick,
  type PointTargetInspection,
} from '../drivers/point-guard.js';
import type { BrowserDriver, BrowserOverlayStatus, ManagedBrowserLiveHandle } from '../drivers/browser-driver.js';
import { ManagedBrowserLiveRuntime } from '../managed-live-runtime.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { BrowserConfigSchema } from '../../config/schema.js';

function makeObs(overrides?: Partial<BrowserObservation>): BrowserObservation {
  return {
    sessionId: 'sess-1',
    tabId: 'tab-1',
    documentId: 'doc-1',
    revision: 1,
    url: 'https://example.com/app',
    title: 'Example App',
    nodes: [],
    changes: { added: [], removed: [], changed: [] },
    visual: { mimeType: 'image/jpeg', data: 'ZmFrZQ==', width: 1280, height: 720 },
    viewport: { width: 1280, height: 720 },
    ...overrides,
  };
}

describe('point-guard: grounded risk classification & checked click', () => {
  it('upgrades claimed draft risk to destructive/sensitive based on real DOM element at (x, y)', () => {
    expect(
      classifyGroundedPointRisk('draft', {
        found: true,
        tag: 'button',
        role: 'button',
        name: 'Delete account',
        isInteractive: true,
      }),
    ).toBe('destructive');

    expect(
      classifyGroundedPointRisk('draft', {
        found: true,
        tag: 'input',
        role: 'textbox',
        inputType: 'password',
        isInteractive: true,
        isSensitive: true,
      }),
    ).toBe('sensitive');

    // Fail-closed on unlabelled submit button inside a form
    expect(
      classifyGroundedPointRisk('draft', {
        found: true,
        tag: 'button',
        role: 'button',
        isInteractive: true,
        isSubmit: true,
      }),
    ).toBe('external_effect');

    // Read-only Search submit button stays draft
    expect(
      classifyGroundedPointRisk('draft', {
        found: true,
        tag: 'button',
        role: 'button',
        name: 'Search',
        isInteractive: true,
        isSubmit: true,
      }),
    ).toBe('draft');
  });

  it('refuses once on clear semantic mismatch, reports nearby match, and allows deliberate 2nd attempt', () => {
    const inspection: PointTargetInspection = {
      found: true,
      tag: 'button',
      role: 'button',
      name: 'Cancel subscription',
      isInteractive: true,
      rect: { x: 100, y: 200, width: 120, height: 36 },
      nearbyMatch: { name: 'Export CSV', role: 'button', cx: 260, cy: 218, distancePx: 100 },
    };

    const first = evaluateCheckedClick({
      targetDescription: 'Export CSV button',
      inspection,
      x: 160,
      y: 218,
      risk: 'destructive',
      now: 10_000,
    });
    expect(first.decision).toBe('refuse_mismatch');
    if (first.decision === 'refuse_mismatch') {
      expect(first.message).toContain('Cancel subscription');
      expect(first.message).toContain('Export CSV');
    }

    const second = evaluateCheckedClick({
      targetDescription: 'Export CSV button',
      inspection,
      x: 164,
      y: 220,
      risk: 'destructive',
      documentId: 'doc-1',
      lastRefusedSpot: { x: 160, y: 218, actualLabel: 'button "Cancel subscription"', documentId: 'doc-1', at: 10_000 },
      now: 15_000,
    });
    expect(second.decision).toBe('allow');
    if (second.decision === 'allow') {
      expect(second.overrideRepeat).toBe(true);
    }

    // Navigating to a different document must NOT inherit the prior refusal override.
    const differentDoc = evaluateCheckedClick({
      targetDescription: 'Export CSV button',
      inspection,
      x: 164,
      y: 220,
      risk: 'destructive',
      documentId: 'doc-2',
      lastRefusedSpot: { x: 160, y: 218, actualLabel: 'button "Cancel subscription"', documentId: 'doc-1', at: 10_000 },
      now: 15_000,
    });
    expect(differentDoc.decision).toBe('refuse_mismatch');

    // Never snap to a nearby consequential/destructive control even within 24px.
    const noConsequentialSnap = evaluateCheckedClick({
      targetDescription: 'Save button',
      inspection: {
        found: true,
        tag: 'button',
        role: 'button',
        name: 'Back',
        isInteractive: true,
        rect: { x: 100, y: 100, width: 60, height: 30 },
        nearbyMatch: { name: 'Save changes', role: 'button', cx: 120, cy: 115, distancePx: 14 },
      },
      x: 112,
      y: 115,
      risk: 'draft',
    });
    expect(noConsequentialSnap.decision).toBe('refuse_mismatch');
  });

  it('snaps compact matching non-destructive targets to center within 24px, but never shifts destructive targets', () => {
    const safeSnap = evaluateCheckedClick({
      targetDescription: '保存草稿按钮',
      inspection: {
        found: true,
        tag: 'button',
        role: 'button',
        name: '保存草稿',
        isInteractive: true,
        rect: { x: 100, y: 100, width: 80, height: 32 },
      },
      x: 126,
      y: 112,
      risk: 'draft',
    });
    expect(safeSnap).toMatchObject({ decision: 'allow', x: 140, y: 116, snapped: true });

    const noDestructiveSnap = evaluateCheckedClick({
      targetDescription: 'Delete item',
      inspection: {
        found: true,
        tag: 'button',
        role: 'button',
        name: 'Delete item',
        isInteractive: true,
        rect: { x: 100, y: 100, width: 80, height: 32 },
      },
      x: 126,
      y: 112,
      risk: 'destructive',
    });
    expect(noDestructiveSnap).toMatchObject({ decision: 'allow', x: 126, y: 112 });
    expect('snapped' in noDestructiveSnap && noDestructiveSnap.snapped).toBeFalsy();
  });
});

describe('BrowserRuntime Checked Click & Grounded Risk integration', () => {
  function createFixture(inspectPointImpl: NonNullable<BrowserDriver['inspectPoint']>) {
    const perform = vi.fn(async (sessionId: string, _input: unknown): Promise<BrowserControlResult> => ({
      ok: true,
      receipt: { action: 'click_at', risk: 'draft', durationMs: 10, verified: true, observation: makeObs({ sessionId, revision: 2 }) },
    }));
    const driver: BrowserDriver = {
      kind: 'playwright',
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      createSession: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      navigate: vi.fn(async (sessionId: string) => ({
        ok: true,
        receipt: { action: 'navigate', risk: 'read', durationMs: 5, verified: true, observation: makeObs({ sessionId }) },
      })),
      observe: vi.fn(async (sessionId: string) => makeObs({ sessionId })),
      perform,
      tabs: vi.fn(async () => ({ ok: true, receipt: { action: 'tabs', risk: 'read', durationMs: 5, verified: true } })),
      inspectPoint: vi.fn(inspectPointImpl),
    };
    const visualGrounder = vi.fn(async () => ({ found: true, x: 320, y: 440, confidence: 0.95 }));
    const config = BrowserConfigSchema.parse({
      enabled: true,
      security: {
        consequentialActions: 'ask',
      },
    });
    const runtime = new BrowserRuntime({
      getConfig: () => config,
      createDriver: async () => driver,
      visualGrounder,
    });
    return { runtime, driver, perform };
  }

  it('blocks click_visual when model claims a harmless label but inspectPoint reveals a destructive button', async () => {
    const { runtime, perform } = createFixture(async () => ({
      found: true,
      tag: 'button',
      role: 'button',
      name: 'Delete account',
      isInteractive: true,
      rect: { x: 280, y: 420, width: 120, height: 40 },
    }));

    const res = await runtime.executeClickVisual('task-1', { target: 'bottom red button' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('POLICY_REQUIRES_USER');
      expect(res.error.message).toContain('Delete account');
    }
    expect(perform).not.toHaveBeenCalled();
  });

  it('refuses once on semantic mismatch in click_visual, then allows deliberate repeat on same spot', async () => {
    const { runtime, perform } = createFixture(async () => ({
      found: true,
      tag: 'button',
      role: 'button',
      name: 'Filter results',
      isInteractive: true,
      rect: { x: 280, y: 420, width: 120, height: 40 },
    }));

    const first = await runtime.executeClickVisual('task-2', { target: 'Download report' });
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.code).toBe('EXPECTATION_FAILED');
      expect(first.error.message).toContain('Filter results');
    }
    expect(perform).not.toHaveBeenCalled();

    const second = await runtime.executeClickVisual('task-2', { target: 'Download report' });
    expect(second.ok).toBe(true);
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it('upgrades raw click_at risk via inspectPoint when landing on a sensitive or destructive control', async () => {
    const { runtime, perform } = createFixture(async () => ({
      found: true,
      tag: 'input',
      role: 'textbox',
      inputType: 'password',
      isInteractive: true,
      isSensitive: true,
      rect: { x: 200, y: 300, width: 180, height: 36 },
    }));

    const res = await runtime.execute('task-3', { action: 'click_at', x: 240, y: 318 });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('POLICY_REQUIRES_USER');
      expect(res.error.message).toContain('sensitive');
    }
    expect(perform).not.toHaveBeenCalled();
  });
});

describe('ManagedBrowserLiveRuntime overlay telemetry streaming', () => {
  it('normalizes driver overlay updates, broadcasts over WebRTC DataChannel, and clears on takeover', async () => {
    let overlayListener: ((status: BrowserOverlayStatus) => void) | undefined;
    const sentControl: ManagedDataChannelServerMessage[] = [];
    const handle: ManagedBrowserLiveHandle = {
      sessionId: 'sess-overlay',
      getViewport: () => ({ width: 1000, height: 500, version: 1, preset: 'desktop' }),
      getUrl: () => 'https://example.com',
      getTitle: async () => 'Example',
      startScreencast: async () => async () => {},
      dispatchInput: async () => {},
      invalidateRefs: () => {},
      subscribeOverlay: (listener) => {
        overlayListener = listener;
        return () => { overlayListener = undefined; };
      },
      createWebRtcPublisher: async () => ({
        handleSignal: async () => {},
        pushFrame: () => {},
        setQuality: () => {},
        setPrivacyPaused: () => {},
        sendControl: (msg) => { sentControl.push(msg); },
        close: async () => {},
      }),
    };

    const live = new ManagedBrowserLiveRuntime({
      isRunActive: () => true,
      getActiveRunId: () => 'run-1',
      waitForIdle: async () => {},
      pinSession: () => {},
      unpinSession: () => {},
      resumeBrowserAssistance: () => {},
    });

    try {
      live.setSource('conv-1', {
        browserSessionId: 'sess-overlay',
        handle,
        url: 'https://example.com',
        title: 'Example',
      });
      await live.openWebRtcViewer('conv-1', 'req-1', {
        peerId: 'peer-1',
        actor: { actorKey: 'actor-1', principalId: 'p-1', deviceName: 'Web' },
        isActive: () => true,
        send: () => {},
      });

      overlayListener?.({
        phase: 'acting',
        label: 'Clicking...',
        x: 250,
        y: 125,
        targetRect: { x: 200, y: 100, width: 100, height: 50 },
        ripple: true,
      });

      const overlayMsg = sentControl.find((m) => m.type === 'overlay');
      expect(overlayMsg).toEqual({
        type: 'overlay',
        overlay: {
          phase: 'acting',
          label: 'Clicking...',
          x: 0.25,
          y: 0.25,
          targetRect: { x: 0.2, y: 0.2, width: 0.1, height: 0.1 },
          ripple: true,
          seq: 1,
        },
      });
      expect(live.status('conv-1', 'actor-1')?.overlay).toEqual(
        overlayMsg && overlayMsg.type === 'overlay' ? overlayMsg.overlay : undefined,
      );

      // Taking over clears live overlay and broadcasts idle to viewers.
      await live.takeover('conv-1', { actorKey: 'actor-1', principalId: 'p-1', deviceName: 'Web' });
      expect(live.status('conv-1', 'actor-1')?.overlay).toBeUndefined();
      const idleMsg = [...sentControl].reverse().find((m) => m.type === 'overlay');
      expect(idleMsg).toMatchObject({ type: 'overlay', overlay: { phase: 'idle' } });
    } finally {
      live.close();
    }
  });
});

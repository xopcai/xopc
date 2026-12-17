import { describe, expect, it, vi } from 'vitest';

import { BrowserConfigSchema } from '../../config/schema/browser.js';
import { ExtensionDriver } from '../drivers/extension-driver.js';
import { BrowserScriptRepl } from '../repl/browser-script-repl.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import type { BrowserDriver, BrowserOverlayStatus } from '../drivers/browser-driver.js';

describe('Phase 3: Browser subagent config, thinking overlay lifecycle & visual fallback', () => {
  it('parses browser.subagent defaults and explicit fast vision model override', () => {
    const defaults = BrowserConfigSchema.parse({});
    expect(defaults.subagent).toEqual({
      model: 'inherit',
      thinkingOverlay: true,
      preferBatchScript: true,
    });

    const custom = BrowserConfigSchema.parse({
      subagent: {
        model: 'google/gemini-2.5-flash',
        thinkingOverlay: true,
        preferBatchScript: true,
      },
    });
    expect(custom.subagent.model).toBe('google/gemini-2.5-flash');
  });

  it('forwards setOverlayStatus through BrowserRuntime to active driver and respects thinkingOverlay toggle', async () => {
    const overlayCalls: Array<{ sessionId: string; status: BrowserOverlayStatus }> = [];
    const mockDriver: BrowserDriver = {
      kind: 'desktop',
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      createSession: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      navigate: vi.fn(async (sessionId) => ({
        ok: true,
        receipt: {
          action: 'navigate',
          risk: 'read',
          durationMs: 10,
          verified: true,
          observation: {
            sessionId,
            tabId: 'tab-1',
            revision: 1,
            documentId: 'doc-1',
            url: 'https://github.com/xopcai/xopc/issues/48',
            title: 'Issue #48',
            nodes: [],
            changes: { added: [], changed: [], removed: [] },
          },
        },
      })),
      observe: vi.fn(),
      perform: vi.fn(),
      tabs: vi.fn(),
      setOverlayStatus: vi.fn(async (sessionId, status) => {
        overlayCalls.push({ sessionId, status });
      }),
    };

    let thinkingEnabled = true;
    const runtime = new BrowserRuntime({
      getConfig: () => BrowserConfigSchema.parse({ subagent: { thinkingOverlay: thinkingEnabled } }),
      createDriver: async () => mockDriver,
    });

    await runtime.execute('task-1', { action: 'navigate', url: 'https://github.com/xopcai/xopc/issues/48' });
    await runtime.setOverlayStatus('task-1', { phase: 'thinking', label: 'Thinking...' });
    expect(overlayCalls).toHaveLength(1);
    expect(overlayCalls[0]?.status).toEqual({ phase: 'thinking', label: 'Thinking...' });

    thinkingEnabled = false;
    await runtime.setOverlayStatus('task-1', { phase: 'thinking', label: 'Suppressed' });
    expect(overlayCalls).toHaveLength(1);

    // Clearing to idle always succeeds even if thinkingOverlay is disabled.
    await runtime.setOverlayStatus('task-1', { phase: 'idle' });
    expect(overlayCalls).toHaveLength(2);
    expect(overlayCalls[1]?.status).toEqual({ phase: 'idle' });
  });

  it('forwards setOverlayStatus to Chrome Extension via set_status action', async () => {
    const send = vi.fn(async () => ({
      id: '1',
      connectionId: 'conn-1',
      result: { ok: true as const, receipt: { action: 'set_status' as const, risk: 'read' as const, durationMs: 2, verified: true } },
    }));
    const driver = new ExtensionDriver(
      { start: async () => {}, waitForConnection: async () => {}, send },
      5_000,
      true,
      async () => {},
    );

    await driver.setOverlayStatus('sess-ext', { phase: 'thinking', label: 'Thinking...' });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'set_status',
        sessionId: 'sess-ext',
        phase: 'thinking',
        label: 'Thinking...',
      }),
      5_000,
      true,
      undefined,
    );
  });

  it('auto-recovers a DOM TARGET_NOT_FOUND click in BrowserScriptRepl via visual grounding', async () => {
    const repl = new BrowserScriptRepl();
    const clickVisualSpy = vi.fn(async () => ({
      ok: true as const,
      receipt: {
        action: 'click_at' as const,
        risk: 'draft' as const,
        durationMs: 25,
        verified: true,
        observation: {
          sessionId: 's1',
          tabId: 't1',
          revision: 2,
          documentId: 'doc-1',
          url: 'https://github.com/xopcai/xopc/issues/48',
          title: 'Issue #48',
          nodes: [],
          changes: { added: [], changed: [], removed: [] },
        },
      },
    }));

    const outcome = await repl.run({
      taskKey: 'task-visual-fallback',
      sessionId: 's1',
      input: {
        action: 'run_script',
        code: 'await browser.click("e1"); return { clicked: true };',
      },
      initialObservation: {
        sessionId: 's1',
        tabId: 't1',
        revision: 1,
        documentId: 'doc-1',
        url: 'https://github.com/xopcai/xopc/issues/48',
        title: 'Issue #48',
        nodes: [{ ref: 'xopc-e1', role: 'button', name: 'Comment', states: [] }],
        changes: { added: [], changed: [], removed: [] },
      },
      executeStep: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'TARGET_NOT_FOUND' as const, message: 'Target xopc-e1 was not found.' },
      })),
      executeClickVisual: clickVisualSpy,
    });

    expect(outcome.result.ok).toBe(true);
    expect(clickVisualSpy).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'button "Comment"', sessionId: 's1' }),
      undefined,
    );
  });
});

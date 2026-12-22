import { buildAgentOverlayDockRectsScript } from '@xopcai/browser-control-contract';
import { describe, expect, it, vi } from 'vitest';

import { ElectronManagedBrowserExecutor } from '../managed-executor.js';

describe('ElectronManagedBrowserExecutor overlay helpers', () => {
  it('skips overlay injection on empty URL and caches dock rects on committed pages', async () => {
    let url = '';
    const calls: string[] = [];
    const wc = {
      isDestroyed: () => false,
      getURL: () => url,
      executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: Array<{ code: string }>) => {
        if (code === buildAgentOverlayDockRectsScript()) {
          calls.push('dock-rects');
          return { takeover: { x: 10, y: 10, width: 80, height: 28 } };
        }
        calls.push('overlay');
        return undefined;
      }),
      debugger: { isAttached: () => false },
    } as unknown as Electron.WebContents;

    const executor = new ElectronManagedBrowserExecutor();
    await executor.updateFloatingPill(wc, 'Running');
    expect(calls).toEqual([]);

    url = 'https://example.com/';
    await executor.updateFloatingPill(wc, 'Running');
    expect(calls).toEqual(['overlay', 'dock-rects']);
    expect(executor.getOverlayDockRects(wc)?.takeover).toMatchObject({ x: 10, y: 10 });

    await executor.updateFloatingPill(wc, null);
    expect(executor.getOverlayDockRects(wc)).toBeUndefined();
  });

  it('clears cached dock rects and detaches debugger listeners cleanly on detachSession', async () => {
    const removeListener = vi.fn();
    const wc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com/',
      executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: Array<{ code: string }>) => {
        if (code === buildAgentOverlayDockRectsScript()) {
          return { stop: { x: 20, y: 20, width: 60, height: 28 } };
        }
        return undefined;
      }),
      debugger: {
        isAttached: () => false,
        removeListener,
      },
    } as unknown as Electron.WebContents;

    const executor = new ElectronManagedBrowserExecutor();
    await executor.updateFloatingPill(wc, 'Acting');
    expect(executor.getOverlayDockRects(wc)?.stop).toBeDefined();

    await executor.detachSession(wc);
    expect(executor.getOverlayDockRects(wc)).toBeUndefined();
  });
});

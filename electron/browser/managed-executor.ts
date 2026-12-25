import {
  AGENT_OVERLAY_STOP_BINDING,
  AGENT_OVERLAY_TAKEOVER_BINDING,
  buildAgentOverlayDockRectsScript,
  buildAgentOverlayScript,
  type AgentOverlayState,
  type AgentOverlayTargetRect,
} from '@xopcai/browser-control-contract';

export const EMBEDDED_ISOLATED_WORLD_ID = 999;
const XOPC_OVERLAY_WORLD_NAME = 'xopc-overlay-world';

/**
 * Electron managed WebContents overlay helper for calm in-page status rendering
 * and dock hit-test controls.
 *
 * Page automation, URL/SSRF/payment security policies, screencast streaming,
 * viewport emulation, and interactive input all run through
 * `ElectronManagedCdpBridge` + Gateway's unified Guarded Playwright stack.
 */
export class ElectronManagedBrowserExecutor {
  private onOverlayStop?: (wc: Electron.WebContents) => void;
  private onOverlayTakeover?: (wc: Electron.WebContents) => void;
  private readonly overlayBindings = new WeakMap<Electron.WebContents, {
    listener: (_event: Electron.Event, method: string, params: unknown) => void;
    onDetach: () => void;
  }>();
  private readonly overlayDockRects = new WeakMap<
    Electron.WebContents,
    { takeover?: AgentOverlayTargetRect; stop?: AgentOverlayTargetRect }
  >();
  private readonly isolatedWorlds = new WeakMap<Electron.WebContents, { contextId: number; url: string }>();

  clearTab(_tabId: string): void {
    // Retained for host lifecycle symmetry; WeakMap entries GC with WebContents.
  }

  async detachSession(wc: Electron.WebContents): Promise<void> {
    const binding = this.overlayBindings.get(wc);
    this.overlayBindings.delete(wc);
    this.overlayDockRects.delete(wc);
    this.isolatedWorlds.delete(wc);

    if (wc.isDestroyed()) return;
    const dbg = wc.debugger;
    if (!dbg) return;
    if (binding && typeof dbg.removeListener === 'function') {
      dbg.removeListener('message', binding.listener);
      dbg.removeListener('detach', binding.onDetach);
    }
  }

  private async runIsolated<T>(wc: Electron.WebContents, code: string, userGesture = false): Promise<T> {
    if (wc.isDestroyed()) throw new Error('Browser tab is destroyed');
    const mainFrame = wc.mainFrame as unknown as {
      executeJavaScriptInIsolatedWorld?: (worldId: number, scripts: Array<{ code: string }>, userGesture?: boolean) => Promise<T>;
    } | null;
    if (typeof mainFrame?.executeJavaScriptInIsolatedWorld === 'function') {
      return await mainFrame.executeJavaScriptInIsolatedWorld(EMBEDDED_ISOLATED_WORLD_ID, [{ code }], userGesture);
    }
    if (typeof wc.executeJavaScriptInIsolatedWorld === 'function') {
      return await wc.executeJavaScriptInIsolatedWorld(EMBEDDED_ISOLATED_WORLD_ID, [{ code }], userGesture) as T;
    }
    return await wc.executeJavaScript(code, userGesture) as T;
  }

  setOverlayStopHandler(handler: ((wc: Electron.WebContents) => void) | undefined): void {
    this.onOverlayStop = handler;
  }

  setOverlayTakeoverHandler(handler: ((wc: Electron.WebContents) => void) | undefined): void {
    this.onOverlayTakeover = handler;
  }

  getOverlayDockRects(wc: Electron.WebContents): { takeover?: AgentOverlayTargetRect; stop?: AgentOverlayTargetRect } | undefined {
    return this.overlayDockRects.get(wc);
  }

  private async ensureOverlayBindings(wc: Electron.WebContents): Promise<void> {
    if (wc.isDestroyed() || this.overlayBindings.has(wc)) return;
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.isAttached !== 'function' || !dbg.isAttached() || typeof dbg.sendCommand !== 'function') {
      return;
    }
    await dbg.sendCommand('Runtime.enable').catch(() => {});
    await dbg.sendCommand('Runtime.addBinding', {
      name: AGENT_OVERLAY_STOP_BINDING,
      executionContextName: XOPC_OVERLAY_WORLD_NAME,
    }).catch(() => {});
    await dbg.sendCommand('Runtime.addBinding', {
      name: AGENT_OVERLAY_TAKEOVER_BINDING,
      executionContextName: XOPC_OVERLAY_WORLD_NAME,
    }).catch(() => {});
    const listener = (_event: Electron.Event, method: string, params: unknown) => {
      if (method !== 'Runtime.bindingCalled') return;
      const p = params as { name?: string };
      if (p.name === AGENT_OVERLAY_STOP_BINDING) {
        this.onOverlayStop?.(wc);
      } else if (p.name === AGENT_OVERLAY_TAKEOVER_BINDING) {
        this.onOverlayTakeover?.(wc);
      }
    };
    const onDetach = () => {
      this.overlayBindings.delete(wc);
      this.isolatedWorlds.delete(wc);
    };
    dbg.on('message', listener);
    dbg.on('detach', onDetach);
    this.overlayBindings.set(wc, { listener, onDetach });
  }

  private async resolveOverlayContextId(wc: Electron.WebContents, dbg: Electron.Debugger): Promise<number | undefined> {
    const currentUrl = wc.getURL();
    const cached = this.isolatedWorlds.get(wc);
    if (cached && cached.url === currentUrl) {
      return cached.contextId;
    }
    const tree = await dbg.sendCommand('Page.getFrameTree') as { frameTree?: { frame?: { id?: string } } } | null;
    const frameId = tree?.frameTree?.frame?.id;
    if (!frameId) return undefined;
    const world = await dbg.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: XOPC_OVERLAY_WORLD_NAME,
      grantUniveralAccess: true,
    }) as { executionContextId?: number } | null;
    if (typeof world?.executionContextId !== 'number') return undefined;
    this.isolatedWorlds.set(wc, { contextId: world.executionContextId, url: currentUrl });
    return world.executionContextId;
  }

  private async runInOverlayWorld<T>(wc: Electron.WebContents, code: string): Promise<T | undefined> {
    if (wc.isDestroyed()) return undefined;
    const dbg = wc.debugger;
    if (dbg && typeof dbg.isAttached === 'function' && dbg.isAttached() && typeof dbg.sendCommand === 'function') {
      try {
        await this.ensureOverlayBindings(wc);
        const contextId = await this.resolveOverlayContextId(wc, dbg);
        if (typeof contextId === 'number') {
          try {
            const evalRes = await dbg.sendCommand('Runtime.evaluate', {
              contextId,
              expression: code,
              returnByValue: true,
            }) as { result?: { value?: T } } | null;
            return evalRes?.result?.value;
          } catch {
            // Cached executionContextId may be stale after an in-place/same-URL reload; recreate once.
            this.isolatedWorlds.delete(wc);
            const refreshedId = await this.resolveOverlayContextId(wc, dbg);
            if (typeof refreshedId === 'number') {
              const evalRes = await dbg.sendCommand('Runtime.evaluate', {
                contextId: refreshedId,
                expression: code,
                returnByValue: true,
              }) as { result?: { value?: T } } | null;
              return evalRes?.result?.value;
            }
          }
        }
      } catch {
        this.isolatedWorlds.delete(wc);
        // Fall back to Electron isolated world when CDP frame tree or isolated world creation is unavailable.
      }
    }
    return await this.runIsolated<T>(wc, code).catch(() => undefined);
  }

  async updateAgentOverlay(wc: Electron.WebContents, state: AgentOverlayState): Promise<void> {
    if (wc.isDestroyed() || !wc.getURL()) return;
    await this.runInOverlayWorld(wc, buildAgentOverlayScript(state)).catch(() => {});
    if (state.phase === 'idle' || (!state.showStop && !state.showTakeover)) {
      this.overlayDockRects.delete(wc);
      return;
    }
    const rects = await this.runInOverlayWorld<{ takeover?: AgentOverlayTargetRect; stop?: AgentOverlayTargetRect } | null>(
      wc,
      buildAgentOverlayDockRectsScript(),
    ).catch(() => null);
    if (rects && (rects.takeover || rects.stop)) {
      this.overlayDockRects.set(wc, rects);
    }
  }

  async updateFloatingPill(wc: Electron.WebContents, label: string | null): Promise<void> {
    if (wc.isDestroyed() || !wc.getURL()) return;
    if (!label) {
      await this.updateAgentOverlay(wc, { phase: 'idle' });
      return;
    }
    await this.updateAgentOverlay(wc, {
      phase: 'acting',
      label,
      showStop: true,
      showTakeover: true,
    });
  }
}

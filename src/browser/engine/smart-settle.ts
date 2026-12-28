import type { Page, Request } from 'playwright-core';

const MAX_TRACKED_REQUEST_AGE_MS = 5_000;
const SETTLED_RESOURCE_TYPES = new Set(['xhr', 'fetch', 'document']);

interface PageInflightState {
  requests: Map<Request, number>;
  waiters: Set<() => void>;
}

/**
 * Tracks active short-lived XHR/Fetch/Document requests per Playwright `Page`
 * while ignoring WebSockets, EventSources, media, and long-polling requests so
 * `waitForSettled` never hangs on live streams or telemetry beacons.
 */
export class PageInflightTracker {
  private readonly pages = new WeakMap<Page, PageInflightState>();

  attach(page: Page): void {
    if (this.pages.has(page)) return;
    const state: PageInflightState = {
      requests: new Map(),
      waiters: new Set(),
    };
    this.pages.set(page, state);

    const notify = () => {
      if (this.activeCount(state) === 0) {
        for (const wake of [...state.waiters]) {
          state.waiters.delete(wake);
          wake();
        }
      }
    };

    page.on('request', (req) => {
      if (!SETTLED_RESOURCE_TYPES.has(req.resourceType())) return;
      state.requests.set(req, Date.now());
    });
    page.on('requestfinished', (req) => {
      if (state.requests.delete(req)) notify();
    });
    page.on('requestfailed', (req) => {
      if (state.requests.delete(req)) notify();
    });
    page.on('close', () => {
      state.requests.clear();
      notify();
    });
  }

  inflightCount(page: Page): number {
    const state = this.pages.get(page);
    if (!state) return 0;
    return this.activeCount(state);
  }

  async waitForNetworkQuiescence(page: Page, timeoutMs: number): Promise<number> {
    const state = this.pages.get(page);
    if (!state) return 0;
    const initial = this.activeCount(state);
    if (initial === 0 || timeoutMs <= 0) return initial;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(staleSweep);
        state.waiters.delete(finish);
        resolve();
      };
      state.waiters.add(finish);
      const staleSweep = setInterval(() => {
        if (this.activeCount(state) === 0) finish();
      }, 150);
      const timer = setTimeout(finish, timeoutMs);
    });

    return this.activeCount(state);
  }

  private activeCount(state: PageInflightState): number {
    const now = Date.now();
    let count = 0;
    for (const [req, startedAt] of state.requests.entries()) {
      if (now - startedAt > MAX_TRACKED_REQUEST_AGE_MS) {
        state.requests.delete(req);
      } else {
        count += 1;
      }
    }
    return count;
  }
}

export interface WaitForSettledOptions {
  /** Quiet window without DOM mutations (default 250ms, clamped to 50..2000ms). */
  quietMs?: number;
  /** Maximum total wait duration (default 5000ms, clamped to 100..15000ms). */
  timeoutMs?: number;
}

export interface WaitForSettledResult {
  settled: boolean;
  waitedMs: number;
  remainingInflight: number;
}

/**
 * Smart settle combining short-lived XHR/Fetch quiescence, DOM MutationObserver
 * stability, and a paint frame (`requestAnimationFrame`). Never throws on timeout.
 */
export async function waitForPageSettled(
  page: Page,
  tracker: PageInflightTracker,
  options: WaitForSettledOptions = {},
): Promise<WaitForSettledResult> {
  const startedAt = Date.now();
  const quietMs = Math.max(50, Math.min(2_000, Number(options.quietMs ?? 250)));
  const timeoutMs = Math.max(100, Math.min(15_000, Number(options.timeoutMs ?? 5_000)));
  const deadline = startedAt + timeoutMs;

  const remainingForNet = Math.max(0, deadline - Date.now());
  const remainingInflight = await tracker.waitForNetworkQuiescence(page, Math.min(remainingForNet, Math.max(300, timeoutMs - quietMs)));

  const remainingForDom = Math.max(0, deadline - Date.now());
  if (remainingForDom <= 0 || page.isClosed()) {
    return {
      settled: remainingInflight === 0,
      waitedMs: Date.now() - startedAt,
      remainingInflight,
    };
  }

  let domSettled = false;
  try {
    domSettled = await page.evaluate(
      ({ quiet, maxWait }: { quiet: number; maxWait: number }) =>
        new Promise<boolean>((resolve) => {
          type GlobalDom = {
            document?: { documentElement?: unknown; hidden?: boolean };
            MutationObserver?: new (cb: () => void) => {
              observe: (target: unknown, opts: Record<string, unknown>) => void;
              disconnect: () => void;
            };
            requestAnimationFrame?: (cb: () => void) => number;
            cancelAnimationFrame?: (id: number) => void;
          };
          const g = globalThis as unknown as GlobalDom;
          const root = g.document?.documentElement;
          const ObserverCtor = g.MutationObserver;
          if (!root || !ObserverCtor) {
            setTimeout(() => resolve(true), Math.min(quiet, maxWait));
            return;
          }

          let finished = false;
          let quietTimer: ReturnType<typeof setTimeout> | undefined;
          let rafId: number | undefined;
          const cancelPendingRaf = () => {
            if (rafId !== undefined) {
              g.cancelAnimationFrame?.(rafId);
              rafId = undefined;
            }
          };
          const observer = new ObserverCtor(() => {
            if (finished) return;
            cancelPendingRaf();
            if (quietTimer) clearTimeout(quietTimer);
            quietTimer = setTimeout(onQuiet, quiet);
          });

          const finish = (ok: boolean) => {
            if (finished) return;
            finished = true;
            cancelPendingRaf();
            if (quietTimer) clearTimeout(quietTimer);
            clearTimeout(hardTimer);
            observer.disconnect();
            resolve(ok);
          };

          const onQuiet = () => {
            // Chromium pauses `requestAnimationFrame` in minimized/background windows (`document.hidden`),
            // so skip rAF when hidden to avoid stalling until `hardTimer`.
            if (!g.document?.hidden && typeof g.requestAnimationFrame === 'function') {
              rafId = g.requestAnimationFrame(() => {
                rafId = undefined;
                finish(true);
              });
            } else {
              finish(true);
            }
          };

          observer.observe(root, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['class', 'hidden', 'disabled', 'aria-busy', 'aria-expanded', 'aria-hidden', 'open'],
          });
          quietTimer = setTimeout(onQuiet, Math.min(quiet, maxWait));
          const hardTimer = setTimeout(() => finish(false), maxWait);
        }),
      { quiet: quietMs, maxWait: remainingForDom },
    );
  } catch {
    // Page navigated mid-evaluate; wait briefly for domcontentloaded if time remains.
    const left = Math.max(0, deadline - Date.now());
    if (left > 50) {
      await page.waitForLoadState('domcontentloaded', { timeout: left }).catch(() => {});
    }
    domSettled = tracker.inflightCount(page) === 0;
  }

  // Re-check for debounced/effect-triggered network requests started while DOM was settling.
  if (domSettled && tracker.inflightCount(page) > 0) {
    const extraNetworkBudget = Math.max(0, deadline - Date.now());
    if (extraNetworkBudget > 50) {
      await tracker.waitForNetworkQuiescence(page, extraNetworkBudget);
    }
  }

  const finalInflight = tracker.inflightCount(page);
  return {
    settled: domSettled && finalInflight === 0,
    waitedMs: Date.now() - startedAt,
    remainingInflight: finalInflight,
  };
}

import type { BrowserExpectation } from '@xopcai/browser-control-contract';

export const EXPECTATION_SETTLE_MS = 1_000;

export function hasPageCondition(expect?: BrowserExpectation): expect is BrowserExpectation {
  return Boolean(expect && (expect.textIncludes || expect.titleIncludes || expect.urlIncludes || (expect.ref && expect.state)));
}

// Capture only the matching text, atomically with observation. A plain status <div> can
// be absent from both the interactive nodes and the bounded viewport excerpt.
export function withExpectedText(observeScript: string, text?: string): string {
  if (!text || text.length > 512) return observeScript;
  return `((observation, needle) => {
    if (observation.textExcerpt?.includes(needle) || observation.nodes?.some(n => n.name.includes(needle))) return observation;
    const body = document.body;
    const rendered = body?.getClientRects().length ? body.innerText : '';
    const index = rendered.indexOf(needle);
    if (index >= 0) {
      const match = rendered.slice(index, index + needle.length);
      observation.textExcerpt = (match + '\\n' + (observation.textExcerpt || '')).trimEnd().slice(0, 4000);
    }
    return observation;
  })(${observeScript}, ${JSON.stringify(text)})`;
}

type PageCondition = BrowserExpectation | 'hydration';

// Keep probes read-only. A wake-up is a hint to take the authoritative, redacted observation.
function conditionScript(condition: PageCondition, timeoutMs: number): string {
  return `(() => {
    const expected = ${JSON.stringify(condition)};
    const matches = () => {
      if (expected === 'hydration') {
        return (document.body?.innerText?.trim().length ?? 0) >= 20
          || Boolean(document.querySelector('a[href], button, input, textarea, select, [role="button"]'));
      }
      if (expected.urlIncludes && !location.href.includes(expected.urlIncludes)) return false;
      if (expected.titleIncludes && !document.title.includes(expected.titleIncludes)) return false;
      if (expected.textIncludes && !document.body?.innerText.includes(expected.textIncludes)) return false;
      if (expected.ref && expected.state) {
        const ref = /^e[0-9]+$/.test(expected.ref) ? 'xopc-' + expected.ref : expected.ref;
        const el = globalThis.__xopcEmbeddedRefMap?.get(ref)?.deref()
          ?? globalThis.__xopcRefMap?.get(ref)?.deref()
          ?? document.querySelector('[data-xopc-ref="' + CSS.escape(ref) + '"]');
        const rect = el?.getBoundingClientRect();
        const style = el && getComputedStyle(el);
        const visible = Boolean(el?.isConnected && rect?.width && rect.height
          && style.visibility !== 'hidden' && style.opacity !== '0' && el.getAttribute('aria-hidden') !== 'true');
        if (visible !== (expected.state === 'visible')) return false;
      }
      return true;
    };
    if (matches()) return true;
    return new Promise(resolve => {
      const events = ['hashchange', 'popstate', 'input', 'change', 'transitionend', 'animationend', 'load'];
      const finish = result => {
        clearTimeout(timer);
        observer.disconnect();
        for (const event of events) removeEventListener(event, check, true);
        globalThis.navigation?.removeEventListener('currententrychange', check);
        removeEventListener('pagehide', onHide);
        resolve(result);
      };
      const check = () => { if (matches()) finish(true); };
      const onHide = () => finish('navigation');
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => finish(matches()), ${timeoutMs});
      observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open'] });
      for (const event of events) addEventListener(event, check, true);
      globalThis.navigation?.addEventListener('currententrychange', check);
      addEventListener('pagehide', onHide);
    });
  })()`;
}

/** Bound both foreground and throttled background documents, including across a navigation. */
export async function waitForPageCondition(
  evaluate: (script: string) => Promise<unknown>,
  condition: PageCondition,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  const deadline = Date.now() + timeoutMs;
  let onAbort!: () => void;
  const expired = new Promise<false>(resolve => { onAbort = () => resolve(false); });
  const timer = setTimeout(onAbort, timeoutMs);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const result = await Promise.race([
        expired,
        evaluate(conditionScript(condition, remaining)).catch((error: unknown) =>
          /Execution context was destroyed|Cannot find context|Frame was detached|navigation/i.test(String(error))
            ? 'navigation' : false),
      ]);
      signal?.throwIfAborted();
      if (result !== 'navigation') return result === true;
    }
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

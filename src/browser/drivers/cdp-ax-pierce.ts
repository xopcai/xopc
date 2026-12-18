import { setTimeout as delay } from 'node:timers/promises';
import {
  extractPiercedAxNodes,
  indexCdpDomTree,
  isPiercableIframeUrl,
  quadToBounds,
  type BrowserNode,
  type CdpAxNode,
  type CdpDomNode,
} from '@xopcai/browser-control-contract';
import type { BrowserContext, CDPSession, Frame, Page } from 'playwright-core';

import type { BrowserPrimitiveInput } from './browser-driver.js';

export interface CdpPiercedTarget {
  cdp: CDPSession;
  backendNodeId: number;
  frameOffset: { x: number; y: number };
  frameUrl: string;
}

export interface CdpPierceObserveParams {
  context: BrowserContext;
  page: Page;
  mainCdp?: CDPSession;
  frameCdpCache: WeakMap<Frame, CDPSession>;
  maxAdditionalNodes: number;
  validateNavigationUrl?: (url: string) => { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string } | null;
  /** Skip full main-frame `DOM.getDocument({ depth: -1, pierce: true })` when this document was already verified to have no closed shadow roots. */
  skipClosedShadowScan?: boolean;
}

export interface CdpPierceObserveResult {
  nodes: BrowserNode[];
  targets: Map<string, CdpPiercedTarget>;
  mainCdp?: CDPSession;
  confirmedNoClosedShadow?: boolean;
}

const MAX_PIERCED_IFRAMES = 6;
const MAX_BOUNDS_ENRICH = 30;

function parseOrigin(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin;
  } catch {
    // Ignore non-HTTP URLs.
  }
  return undefined;
}

async function computeFrameViewportOffset(frame: Frame): Promise<{ x: number; y: number; visible: boolean }> {
  let x = 0;
  let y = 0;
  let current: Frame | null = frame;
  let depth = 0;
  while (current && depth < 5) {
    const parent = current.parentFrame();
    if (!parent) break;
    try {
      const el = await current.frameElement();
      const box = await el.boundingBox();
      if (!box || box.width < 10 || box.height < 10) {
        return { x: 0, y: 0, visible: false };
      }
      x += box.x;
      y += box.y;
    } catch {
      return { x: 0, y: 0, visible: false };
    }
    current = parent;
    depth += 1;
  }
  return { x, y, visible: true };
}

async function enrichBounds(
  cdp: CDPSession,
  items: Array<{ node: BrowserNode; backendNodeId: number }>,
  offset: { x: number; y: number },
): Promise<void> {
  const slice = items.slice(0, MAX_BOUNDS_ENRICH);
  await Promise.allSettled(slice.map(async ({ node, backendNodeId }) => {
    const box = await cdp.send('DOM.getBoxModel', { backendNodeId }).catch(() => null) as {
      model?: { border?: number[]; content?: number[] };
    } | null;
    const b = quadToBounds(box?.model?.border ?? box?.model?.content, offset);
    if (b) {
      node.bounds = { x: b.x, y: b.y, width: b.width, height: b.height };
    }
  }));
}

/**
 * Use native CDP `DOM.getDocument({ depth: -1, pierce: true })` + `Accessibility.getFullAXTree()`
 * to pierce Closed Shadow DOM roots (main frame) and Cross-Origin Out-of-Process Iframes (OOPIFs).
 */
export async function observePiercedCdpNodes(params: CdpPierceObserveParams): Promise<CdpPierceObserveResult> {
  const nodes: BrowserNode[] = [];
  const targets = new Map<string, CdpPiercedTarget>();
  if (params.maxAdditionalNodes <= 0 || typeof params.context.newCDPSession !== 'function') {
    return { nodes, targets, mainCdp: params.mainCdp };
  }

  let mainCdp = params.mainCdp;
  let mainDomIndex: ReturnType<typeof indexCdpDomTree> | undefined;
  let mainFrameTreeByUrl: Map<string, string> | undefined;
  let nextRefIndex = 1;
  let confirmedNoClosedShadow = false;
  const pageUrl = params.page.url();
  const mainOrigin = parseOrigin(pageUrl);

  // 1. Main frame: detect and pierce Closed Shadow DOM roots via CDP (skipped when cached clean for this document).
  if (mainOrigin && !params.skipClosedShadowScan) {
    try {
      if (!mainCdp) {
        mainCdp = await params.context.newCDPSession(params.page);
      }
      const docRes = await mainCdp.send('DOM.getDocument', { depth: -1, pierce: true }) as { root?: CdpDomNode };
      mainDomIndex = indexCdpDomTree(docRes?.root, pageUrl);
      if (mainDomIndex.closedShadowBackendIds.size === 0) {
        confirmedNoClosedShadow = true;
      } else {
        const axRes = await mainCdp.send('Accessibility.getFullAXTree') as { nodes?: CdpAxNode[] };
        const pierced = extractPiercedAxNodes({
          axNodes: axRes?.nodes ?? [],
          domIndex: mainDomIndex,
          onlyUnstamped: true,
          onlyClosedShadow: true,
          startRefIndex: nextRefIndex,
          maxNodes: params.maxAdditionalNodes,
        });
        if (pierced.length > 0) {
          await enrichBounds(mainCdp, pierced, { x: 0, y: 0 });
          for (const item of pierced) {
            nodes.push(item.node);
            targets.set(item.node.ref, {
              cdp: mainCdp,
              backendNodeId: item.backendNodeId,
              frameOffset: { x: 0, y: 0 },
              frameUrl: pageUrl,
            });
            nextRefIndex += 1;
          }
        }
      }
    } catch {
      // Non-fatal: reset stale CDP handle so next observe can re-attach cleanly.
      mainCdp = undefined;
    }
  }

  // 2. Cross-origin child iframes (both OOPIFs and in-process cross-origin frames): pierce via CDP AXTree.
  if (typeof params.page.frames === 'function' && nodes.length < params.maxAdditionalNodes) {
    const childFrames = params.page.frames().filter((f) => f !== params.page.mainFrame?.());
    let inspectedFrames = 0;
    for (const frame of childFrames) {
      if (inspectedFrames >= MAX_PIERCED_IFRAMES || nodes.length >= params.maxAdditionalNodes) break;
      const frameUrl = frame.url();
      if (!isPiercableIframeUrl(frameUrl)) continue;
      const frameOrigin = parseOrigin(frameUrl);
      // Same-origin iframes are already traversed by OBSERVE_PAGE_FN (+ main-frame closed-shadow pass above).
      if (frameOrigin && mainOrigin && frameOrigin === mainOrigin) continue;
      // Enforce URL/SSRF/denylist policy before piercing any cross-origin iframe.
      if (params.validateNavigationUrl?.(frameUrl)) continue;

      const offset = await computeFrameViewportOffset(frame);
      if (!offset.visible) continue;
      inspectedFrames += 1;

      const frameHost = (() => {
        try { return new URL(frameUrl).hostname; } catch { return 'iframe'; }
      })();
      const remaining = params.maxAdditionalNodes - nodes.length;

      // Try dedicated OOPIF CDP session first; if the frame shares the parent renderer process,
      // fall back cleanly to `mainCdp.send('Accessibility.getFullAXTree', { frameId })`.
      let frameCdp: CDPSession | undefined = params.frameCdpCache.get(frame);
      let isDedicatedOopif = Boolean(frameCdp);
      if (!frameCdp) {
        try {
          frameCdp = await params.context.newCDPSession(frame);
          params.frameCdpCache.set(frame, frameCdp);
          isDedicatedOopif = true;
        } catch {
          isDedicatedOopif = false;
        }
      }

      if (isDedicatedOopif && frameCdp) {
        try {
          const [docRes, axRes] = await Promise.all([
            frameCdp.send('DOM.getDocument', { depth: -1, pierce: true }) as Promise<{ root?: CdpDomNode }>,
            frameCdp.send('Accessibility.getFullAXTree') as Promise<{ nodes?: CdpAxNode[] }>,
          ]);
          const domIndex = indexCdpDomTree(docRes?.root, frameUrl);
          const pierced = extractPiercedAxNodes({
            axNodes: axRes?.nodes ?? [],
            domIndex,
            onlyUnstamped: false,
            frameTag: frameHost,
            startRefIndex: nextRefIndex,
            maxNodes: remaining,
          });
          if (pierced.length > 0) {
            await enrichBounds(frameCdp, pierced, offset);
            for (const item of pierced) {
              nodes.push(item.node);
              targets.set(item.node.ref, {
                cdp: frameCdp,
                backendNodeId: item.backendNodeId,
                frameOffset: { x: offset.x, y: offset.y },
                frameUrl,
              });
              nextRefIndex += 1;
            }
          }
          continue;
        } catch {
          params.frameCdpCache.delete(frame);
        }
      }

      // In-process cross-origin frame fallback via parent CDP session + frameId.
      if (mainCdp) {
        try {
          if (!mainFrameTreeByUrl) {
            mainFrameTreeByUrl = new Map<string, string>();
            const treeRes = await mainCdp.send('Page.getFrameTree') as {
              frameTree?: { frame?: { id?: string; url?: string }; childFrames?: unknown[] };
            };
            const walk = (node: { frame?: { id?: string; url?: string }; childFrames?: unknown[] } | undefined) => {
              if (!node) return;
              if (node.frame?.id && node.frame?.url) {
                mainFrameTreeByUrl!.set(node.frame.url, node.frame.id);
              }
              if (Array.isArray(node.childFrames)) {
                for (const child of node.childFrames) {
                  walk(child as { frame?: { id?: string; url?: string }; childFrames?: unknown[] });
                }
              }
            };
            walk(treeRes?.frameTree);
          }
          const frameId = mainFrameTreeByUrl.get(frameUrl);
          if (!frameId) continue;
          const axRes = await mainCdp.send('Accessibility.getFullAXTree', { frameId }) as { nodes?: CdpAxNode[] };
          const domIndex = mainDomIndex ?? indexCdpDomTree(undefined, frameUrl);
          const pierced = extractPiercedAxNodes({
            axNodes: axRes?.nodes ?? [],
            domIndex,
            onlyUnstamped: false,
            frameTag: frameHost,
            startRefIndex: nextRefIndex,
            maxNodes: remaining,
          });
          if (pierced.length > 0) {
            // Note: on mainCdp, DOM.getBoxModel already returns top-level viewport coordinates!
            await enrichBounds(mainCdp, pierced, { x: 0, y: 0 });
            for (const item of pierced) {
              nodes.push(item.node);
              targets.set(item.node.ref, {
                cdp: mainCdp,
                backendNodeId: item.backendNodeId,
                frameOffset: { x: 0, y: 0 },
                frameUrl,
              });
              nextRefIndex += 1;
            }
          }
        } catch {
          // Ignore transient detached frame errors.
        }
      }
    }
  }

  return { nodes, targets, mainCdp, confirmedNoClosedShadow };
}

export function normalizeAxRef(rawRef: string): string {
  const trimmed = rawRef.trim();
  if (/^ax\d+$/i.test(trimmed)) return `xopc-${trimmed.toLowerCase()}`;
  return trimmed;
}

async function resolveObjectId(target: CdpPiercedTarget): Promise<string> {
  const resolved = await target.cdp.send('DOM.resolveNode', { backendNodeId: target.backendNodeId }) as {
    object?: { objectId?: string };
  };
  const objectId = resolved?.object?.objectId;
  if (!objectId) throw new Error('Pierced CDP element is no longer attached to the document.');
  return objectId;
}

async function getViewportCenter(target: CdpPiercedTarget): Promise<{ cx: number; cy: number } | undefined> {
  const box = await target.cdp.send('DOM.getBoxModel', { backendNodeId: target.backendNodeId }).catch(() => null) as {
    model?: { border?: number[]; content?: number[] };
  } | null;
  const bounds = quadToBounds(box?.model?.border ?? box?.model?.content, target.frameOffset);
  return bounds ? { cx: bounds.cx, cy: bounds.cy } : undefined;
}

/**
 * Execute a semantic browser action directly against a CDP-pierced element
 * (inside a Closed Shadow DOM or Cross-Origin OOPIF).
 */
export async function performCdpPiercedAction(
  page: Page,
  target: CdpPiercedTarget,
  input: BrowserPrimitiveInput,
  actionTimeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const { cdp, backendNodeId } = target;

  switch (input.action) {
    case 'click': {
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      const center = await getViewportCenter(target);
      if (center) {
        await page.mouse.click(center.cx, center.cy);
        return;
      }
      const objectId = await resolveObjectId(target);
      await cdp.send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: 'function() { this.scrollIntoView?.({ block: "center", inline: "center" }); this.click?.(); }',
      });
      return;
    }

    case 'hover': {
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      const center = await getViewportCenter(target);
      if (!center) throw new Error('Pierced element has no visible bounding box for hover.');
      await page.mouse.move(center.cx, center.cy);
      return;
    }

    case 'fill': {
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      await cdp.send('DOM.focus', { backendNodeId }).catch(() => {});
      const objectId = await resolveObjectId(target);
      await cdp.send('Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: input.value }],
        functionDeclaration: `function(val) {
          this.focus?.();
          const tag = (this.tagName || '').toUpperCase();
          if (tag === 'INPUT' || tag === 'TEXTAREA') {
            const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(this, val);
            else this.value = val;
            this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          } else if (this.isContentEditable) {
            this.textContent = val;
            this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          } else {
            throw new Error('Target pierced element is not editable.');
          }
        }`,
      });
      if (input.submit) {
        await page.keyboard.press('Enter');
      }
      return;
    }

    case 'select': {
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      const objectId = await resolveObjectId(target);
      const res = await cdp.send('Runtime.callFunctionOn', {
        objectId,
        returnByValue: true,
        arguments: [{ value: input.value }],
        functionDeclaration: `function(val) {
          const tag = (this.tagName || '').toUpperCase();
          if (tag === 'SELECT') {
            const needle = String(val).trim().toLowerCase();
            const opts = Array.from(this.options || []);
            const match = opts.find(o => o.value === val || (o.textContent || '').trim() === val)
              || opts.find(o => o.value.toLowerCase() === needle || (o.textContent || '').trim().toLowerCase() === needle)
              || opts.find(o => (o.textContent || '').toLowerCase().includes(needle) || o.value.toLowerCase().includes(needle));
            if (!match) return { ok: false, error: 'No matching <option> found for "' + val + '".' };
            this.value = match.value;
            this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
            return { ok: true };
          }
          this.click?.();
          return { ok: true };
        }`,
      }) as { result?: { value?: { ok?: boolean; error?: string } } };
      if (res?.result?.value?.ok === false) {
        throw new Error(res.result.value.error || 'Failed to select option on pierced element.');
      }
      return;
    }

    case 'check': {
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
      const objectId = await resolveObjectId(target);
      await cdp.send('Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: input.checked }],
        functionDeclaration: `function(desired) {
          const current = typeof this.checked === 'boolean'
            ? this.checked
            : this.getAttribute?.('aria-checked') === 'true';
          if (current !== Boolean(desired)) {
            this.click?.();
          }
        }`,
      });
      return;
    }

    case 'press': {
      await cdp.send('DOM.focus', { backendNodeId }).catch(() => {});
      await page.keyboard.press(input.key);
      return;
    }

    case 'scroll': {
      const dy = Number.isFinite(input.deltaY) ? input.deltaY : 0;
      const objectId = await resolveObjectId(target);
      await cdp.send('Runtime.callFunctionOn', {
        objectId,
        arguments: [{ value: dy }],
        functionDeclaration: 'function(dy) { this.scrollBy?.({ top: dy }); }',
      });
      return;
    }

    case 'wait': {
      const timeout = input.timeoutMs ?? actionTimeoutMs;
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (signal?.aborted) throw new Error('Operation was aborted');
        const center = await getViewportCenter(target);
        const visible = Boolean(center);
        if ((input.condition === 'visible' && visible) || (input.condition === 'hidden' && !visible)) {
          return;
        }
        await delay(100, undefined, { signal });
      }
      throw new Error(`Timed out waiting for pierced element to become ${input.condition}.`);
    }

    case 'upload': {
      await cdp.send('DOM.setFileInputFiles', { backendNodeId, files: input.paths });
      return;
    }

    default:
      throw new Error(`Action "${input.action}" is not supported on CDP-pierced targets.`);
  }
}

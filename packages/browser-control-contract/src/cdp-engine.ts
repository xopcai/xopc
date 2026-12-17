/**
 * Shared transport-agnostic CDP 1.3 browser automation engine.
 *
 * Works identically over Electron `WebContents.debugger` and Chrome Extension
 * `chrome.debugger` so both targets share Shadow DOM / iframe AX-tree piercing,
 * reliable real-input text entry (`Input.insertText`), smooth drags,
 * file-chooser interception, and clean Set-of-Marks (SoM) screenshots.
 */

import { buildAgentOverlayVisibilityScript } from './agent-overlay.js';
import {
  extractPiercedAxNodes,
  indexCdpDomTree,
  quadToBounds,
  type CdpAxNode,
  type CdpDomNode,
} from './ax-tree.js';
import type { BrowserNode } from './index.js';

export interface CdpTransport {
  send<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  onEvent?(handler: (method: string, params: unknown, sessionId?: string) => void): () => void;
}

export interface CdpPiercedTarget {
  sessionId?: string;
  backendNodeId: number;
  frameUrl: string;
}

export interface CdpSomMark {
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const SPECIAL_KEY_MAP: Record<string, { key: string; code: string; windowsVirtualKeyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
};

/** Dispatch a mouse move via CDP `Input.dispatchMouseEvent`. */
export async function cdpDispatchMouseMove(
  transport: CdpTransport,
  x: number,
  y: number,
  sessionId?: string,
): Promise<void> {
  await transport.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
  }, sessionId);
}

/** Dispatch a real left (or right/middle) mouse click via CDP `Input.dispatchMouseEvent`. */
export async function cdpDispatchMouseClick(
  transport: CdpTransport,
  x: number,
  y: number,
  options?: { button?: 'left' | 'right' | 'middle'; clickCount?: number; sessionId?: string },
): Promise<void> {
  const px = Math.max(0, Math.round(x));
  const py = Math.max(0, Math.round(y));
  const button = options?.button ?? 'left';
  const clickCount = options?.clickCount ?? 1;
  const buttons = button === 'left' ? 1 : button === 'right' ? 2 : 4;
  await transport.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py }, options?.sessionId);
  await transport.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button, buttons, clickCount }, options?.sessionId);
  await transport.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button, buttons: 0, clickCount }, options?.sessionId);
}

/** Dispatch a smooth multi-step drag gesture via CDP `Input.dispatchMouseEvent`. */
export async function cdpDispatchDrag(
  transport: CdpTransport,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  options?: { steps?: number; sessionId?: string },
): Promise<void> {
  const steps = Math.max(2, Math.min(30, Math.round(options?.steps ?? 10)));
  const sx = Math.max(0, Math.round(fromX));
  const sy = Math.max(0, Math.round(fromY));
  const ex = Math.max(0, Math.round(toX));
  const ey = Math.max(0, Math.round(toY));

  await transport.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy }, options?.sessionId);
  await transport.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', buttons: 1, clickCount: 1 }, options?.sessionId);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const cx = Math.round(sx + (ex - sx) * t);
    const cy = Math.round(sy + (ey - sy) * t);
    await transport.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'left', buttons: 1 }, options?.sessionId);
  }
  await transport.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y: ey, button: 'left', buttons: 0, clickCount: 1 }, options?.sessionId);
}

/** Dispatch a keyboard press (supports modifier combos like `Control+a`, `Meta+a`, `Shift+Tab`). */
export async function cdpPressKey(
  transport: CdpTransport,
  keyCombo: string,
  sessionId?: string,
): Promise<void> {
  const parts = keyCombo.split('+').map((p) => p.trim()).filter(Boolean);
  const rawKey = parts.pop() || keyCombo;
  let modifiers = 0;
  for (const mod of parts) {
    const lower = mod.toLowerCase();
    if (lower === 'alt' || lower === 'option') modifiers |= 1;
    else if (lower === 'control' || lower === 'ctrl') modifiers |= 2;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') modifiers |= 4;
    else if (lower === 'shift') modifiers |= 8;
  }

  const mapped = SPECIAL_KEY_MAP[rawKey];
  const key = mapped?.key ?? rawKey;
  const code = mapped?.code ?? (rawKey.length === 1 && /[a-z]/i.test(rawKey) ? `Key${rawKey.toUpperCase()}` : undefined);
  const windowsVirtualKeyCode = mapped?.windowsVirtualKeyCode
    ?? (rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : undefined);
  const text = modifiers === 0 ? (mapped?.text ?? (rawKey.length === 1 ? rawKey : undefined)) : undefined;

  await transport.send('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    key,
    ...(code ? { code } : {}),
    ...(windowsVirtualKeyCode !== undefined ? { windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode } : {}),
    ...(modifiers ? { modifiers } : {}),
    ...(text ? { text, unmodifiedText: text } : {}),
  }, sessionId);

  if (rawKey === 'Enter' && modifiers === 0) {
    await transport.send('Input.dispatchKeyEvent', {
      type: 'char',
      key: 'Enter',
      text: '\r',
      unmodifiedText: '\r',
      windowsVirtualKeyCode: 13,
    }, sessionId);
  }

  await transport.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    ...(code ? { code } : {}),
    ...(windowsVirtualKeyCode !== undefined ? { windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode } : {}),
    ...(modifiers ? { modifiers } : {}),
  }, sessionId);
}

function detectMacPlatform(): boolean {
  if (typeof navigator !== 'undefined') {
    const nav = navigator as { platform?: string; userAgent?: string; userAgentData?: { platform?: string } };
    const hint = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
    if (hint) return /mac|iphone|ipad|ipod/i.test(hint);
  }
  if (typeof process !== 'undefined' && typeof process.platform === 'string') {
    return process.platform === 'darwin';
  }
  return false;
}

/**
 * Fill text into an already-focused input, textarea, contenteditable, or modern
 * rich editor (CodeMirror, Slate, ProseMirror, Lexical, GitHub Markdown) using
 * genuine CDP input commands (`Input.insertText`).
 */
export async function cdpFillFocusedElement(
  transport: CdpTransport,
  text: string,
  options?: { clearFirst?: boolean; submit?: boolean; isMac?: boolean; sessionId?: string },
): Promise<void> {
  const clearFirst = options?.clearFirst !== false;
  if (clearFirst) {
    const isMac = options?.isMac ?? detectMacPlatform();
    await cdpPressKey(transport, isMac ? 'Meta+a' : 'Control+a', options?.sessionId).catch(() => {});
    await cdpPressKey(transport, 'Backspace', options?.sessionId).catch(() => {});
  }
  if (text.length > 0) {
    await transport.send('Input.insertText', { text }, options?.sessionId);
  }
  if (options?.submit) {
    await cdpPressKey(transport, 'Enter', options?.sessionId);
  }
}

/**
 * Pierce Shadow DOM (open + closed) and same-document iframes via CDP
 * `DOM.getDocument({ pierce: true })` + `Accessibility.getFullAXTree` + `DOM.getBoxModel`.
 */
export async function cdpObservePiercedAxNodes(
  transport: CdpTransport,
  options: {
    baseUrl: string;
    maxNodes: number;
    startRefIndex?: number;
    onlyUnstamped?: boolean;
    onlyClosedShadow?: boolean;
    frameTag?: string;
    sessionId?: string;
    offset?: { x: number; y: number };
  },
): Promise<{ nodes: BrowserNode[]; targets: Map<string, CdpPiercedTarget> }> {
  const nodes: BrowserNode[] = [];
  const targets = new Map<string, CdpPiercedTarget>();
  if (options.maxNodes <= 0) return { nodes, targets };

  const [docRes, axRes] = await Promise.all([
    transport.send<{ root?: CdpDomNode }>('DOM.getDocument', { depth: -1, pierce: true }, options.sessionId).catch(() => null),
    transport.send<{ nodes?: CdpAxNode[] }>('Accessibility.getFullAXTree', {}, options.sessionId).catch(() => null),
  ]);
  const axNodes = axRes?.nodes;
  if (!axNodes?.length) return { nodes, targets };

  const domIndex = indexCdpDomTree(docRes?.root, options.baseUrl);
  const candidates = extractPiercedAxNodes({
    axNodes,
    domIndex,
    frameTag: options.frameTag,
    onlyUnstamped: options.onlyUnstamped ?? true,
    onlyClosedShadow: options.onlyClosedShadow,
    startRefIndex: options.startRefIndex ?? 1,
    maxNodes: options.maxNodes,
  });

  for (const candidate of candidates) {
    const box = await transport
      .send<{ model?: { border?: number[]; content?: number[] } }>(
        'DOM.getBoxModel',
        { backendNodeId: candidate.backendNodeId },
        options.sessionId,
      )
      .catch(() => null);
    const bounds = quadToBounds(box?.model?.border ?? box?.model?.content, options.offset);
    if (bounds) {
      candidate.node.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    }
    nodes.push(candidate.node);
    targets.set(candidate.node.ref, {
      sessionId: options.sessionId,
      backendNodeId: candidate.backendNodeId,
      frameUrl: options.baseUrl,
    });
  }

  return { nodes, targets };
}

/**
 * Resolve bounding center for a CDP `backendNodeId` after scrolling it into view.
 */
export async function cdpResolveBackendNodeCenter(
  transport: CdpTransport,
  backendNodeId: number,
  sessionId?: string,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  await transport.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, sessionId).catch(() => {});
  const box = await transport
    .send<{ model?: { border?: number[]; content?: number[] } }>('DOM.getBoxModel', { backendNodeId }, sessionId)
    .catch(() => null);
  const bounds = quadToBounds(box?.model?.border ?? box?.model?.content);
  if (!bounds) return null;
  return { x: bounds.cx, y: bounds.cy, width: bounds.width, height: bounds.height };
}

/**
 * Intercept native file chooser dialogs via CDP `Page.setInterceptFileChooserDialog`
 * so uploading to hidden `<input type="file">` triggers (such as drag-and-drop buttons
 * on GitHub/Slack/Notion) works reliably without needing the raw `<input>` ref.
 */
export async function cdpUploadViaFileChooser(
  transport: CdpTransport,
  triggerClick: () => Promise<void>,
  files: string[],
  timeoutMs = 8_000,
): Promise<{ ok: boolean; error?: string }> {
  if (!transport.onEvent) {
    return { ok: false, error: 'CDP event subscription is unavailable for file chooser interception.' };
  }
  await transport.send('Page.setInterceptFileChooserDialog', { enabled: true });
  let unsubscribe: (() => void) | undefined;
  try {
    const chooserPromise = new Promise<{ backendNodeId?: number; frameId?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe?.();
        reject(new Error('Timed out waiting for file chooser dialog.'));
      }, timeoutMs);
      unsubscribe = transport.onEvent!((method, params) => {
        if (method !== 'Page.fileChooserOpened') return;
        clearTimeout(timer);
        unsubscribe?.();
        resolve((params ?? {}) as { backendNodeId?: number; frameId?: string });
      });
    });

    await triggerClick();
    const opened = await chooserPromise;
    if (typeof opened.backendNodeId !== 'number') {
      return { ok: false, error: 'File chooser event did not include a backendNodeId.' };
    }
    await transport.send('DOM.setFileInputFiles', {
      backendNodeId: opened.backendNodeId,
      files,
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    unsubscribe?.();
    await transport.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
  }
}

/**
 * Shared Set-of-Marks (SoM) overlay script so vision models receive crisp red
 * numbered element boxes in both Electron and Chrome Extension drivers.
 */
export function buildSomOverlayScript(show: boolean, marks: CdpSomMark[] = []): string {
  return `(() => {
  const id = 'xopc-som-overlay';
  const existing = document.getElementById(id);
  if (existing) existing.remove();
  if (!${show}) return true;
  const marks = ${JSON.stringify(marks)};
  const container = document.createElement('div');
  container.id = id;
  container.setAttribute('aria-hidden', 'true');
  container.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;';
  if (marks.length > 0) {
    for (const m of marks) {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;box-sizing:border-box;border:1.5px solid rgba(220,38,38,0.85);border-radius:3px;left:' + m.x + 'px;top:' + m.y + 'px;width:' + m.w + 'px;height:' + m.h + 'px;';
      const badge = document.createElement('span');
      badge.textContent = m.label;
      badge.style.cssText = 'position:absolute;left:-1px;top:-1px;background:#dc2626;color:#fff;font:700 10px/12px ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 3px;border-radius:2px;white-space:nowrap;';
      box.appendChild(badge);
      container.appendChild(box);
    }
  } else {
    const nodes = document.querySelectorAll('[data-xopc-ref]');
    for (const el of nodes) {
      const ref = el.getAttribute('data-xopc-ref');
      if (!ref) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue;
      const shortRef = ref.replace(/^xopc-/, '');
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;box-sizing:border-box;border:1.5px solid rgba(220,38,38,0.85);border-radius:3px;left:' + Math.max(0, Math.round(rect.left)) + 'px;top:' + Math.max(0, Math.round(rect.top)) + 'px;width:' + Math.round(rect.width) + 'px;height:' + Math.round(rect.height) + 'px;';
      const badge = document.createElement('span');
      badge.textContent = shortRef;
      badge.style.cssText = 'position:absolute;left:-1px;top:-1px;background:#dc2626;color:#fff;font:700 10px/12px ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 3px;border-radius:2px;white-space:nowrap;';
      box.appendChild(badge);
      container.appendChild(box);
    }
  }
  (document.documentElement || document.body)?.appendChild(container);
  return true;
})()`;
}

/**
 * Capture a clean screenshot via CDP while temporarily hiding the Agent Overlay
 * and optionally projecting Set-of-Marks (SoM) labels for vision grounding.
 */
export async function cdpCaptureCleanScreenshot(
  transport: CdpTransport,
  options?: {
    format?: 'jpeg' | 'png';
    quality?: number;
    somMarks?: CdpSomMark[];
    evaluate?: (expression: string) => Promise<unknown>;
  },
): Promise<string> {
  const evalFn = options?.evaluate
    ?? (async (expression: string) => {
      await transport.send('Runtime.evaluate', { expression, returnByValue: true });
    });

  await evalFn(buildAgentOverlayVisibilityScript(false)).catch(() => {});
  const useSom = Array.isArray(options?.somMarks);
  if (useSom) {
    await evalFn(buildSomOverlayScript(true, options.somMarks)).catch(() => {});
  }
  try {
    const res = await transport.send<{ data: string }>('Page.captureScreenshot', {
      format: options?.format ?? 'jpeg',
      ...(options?.format === 'png' ? {} : { quality: options?.quality ?? 74 }),
      fromSurface: true,
    });
    return res.data;
  } finally {
    if (useSom) {
      await evalFn(buildSomOverlayScript(false)).catch(() => {});
    }
    await evalFn(buildAgentOverlayVisibilityScript(true)).catch(() => {});
  }
}

import { AGENT_OVERLAY_HOST_ID, AGENT_PICKER_HOST_ID } from './agent-overlay.js';
import type { BrowserNode } from './index.js';
import type { BrowserSemanticTarget } from './dom.js';
export { redactBrowserUrl, SENSITIVE_URL_PARAM_PATTERN } from './url-redact.js';

export interface EmbeddedDomObserveResult {
  url: string;
  title: string;
  focused?: string;
  viewport: { width: number; height: number; scrollX: number; scrollY: number; scrollHeight?: number; scrollPercent?: number };
  nodes: BrowserNode[];
  omittedNodeCount: number;
  hasCrossOriginFrames: boolean;
  crossOriginFrameCount: number;
  mainFrameBodyTextLength: number;
}

export interface EmbeddedDomInspectResult {
  found: boolean;
  reason?: 'not_found' | 'detached' | 'hidden' | 'disabled' | 'obstructed' | 'sensitive' | 'unsupported_control';
  kind?: 'button' | 'link' | 'textbox' | 'contenteditable' | 'select' | 'checkbox' | 'radio' | 'other';
  sensitive?: boolean;
  disabled?: boolean;
  checked?: boolean;
  center?: { x: number; y: number };
  bounds?: { x: number; y: number; width: number; height: number };
  tagName?: string;
  role?: string;
  name?: string;
  href?: string;
  states?: string[];
  obstructingTag?: string;
}

export type EmbeddedDomOperation =
  | { op: 'observe'; maxNodes?: number; maxTextLength?: number }
  | { op: 'resolve'; target: BrowserSemanticTarget }
  | { op: 'inspect'; ref: string; scrollIntoView?: boolean; forAction?: 'click' | 'hover' | 'fill' | 'select' | 'check' | 'press' | 'scroll' }
  | { op: 'activate'; ref: string; scrollIntoView: true; forAction: 'click' | 'check' }
  | { op: 'prepare_fill'; ref: string }
  | { op: 'apply_select'; ref: string; value: string }
  | { op: 'scroll'; ref?: string; deltaY: number }
  | { op: 'check_wait'; condition: 'page_idle' | 'text' | 'visible' | 'hidden'; value?: string; ref?: string }
  | { op: 'read_expectation'; urlIncludes?: string; titleIncludes?: string; textIncludes?: string; ref?: string; state?: 'visible' | 'hidden' };

/**
 * Self-contained DOM runner intended to execute inside an Electron isolated world
 * (`webContents.mainFrame.executeJavaScriptInIsolatedWorld`) or in unit tests.
 * Keep ALL helpers inside this function so `Function.prototype.toString()` stays self-contained.
 */
export function runEmbeddedDomOperation(input: EmbeddedDomOperation, excludedShadowHosts: readonly string[] = []): unknown {
  const root = globalThis as any;
  const doc = root.document as Document | undefined;
  if (!doc || !doc.documentElement) {
    return { error: 'DOCUMENT_UNAVAILABLE' };
  }

  const SENSITIVE_PARAM_RE = /^(?:access_?token|id_?token|refresh_?token|auth(?:_?token)?|token|code|state|session(?:_?id)?|sid|api_?key|key|secret|password|passwd|pwd|jwt|sig|signature|credential|csrf|xsrf|nonce|otp|ticket)$/i;
  const SENSITIVE_FIELD_RE = /cc-|one-time-code|transaction-|password|passwd|token|secret|otp|cvv|cvc|card.?number|security.?code|captcha|verify.?code|验证码|密码|口令|银行卡|卡号|安全码|支付密码/i;
  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    '[contenteditable=""]',
    '[contenteditable="true"]',
    '[contenteditable="plaintext-only"]',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="combobox"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="tab"]',
    '[role="switch"]',
    '[tabindex]:not([tabindex="-1"])',
    'h1',
    'h2',
    'h3',
    'label',
    'output',
    '[role="status"]',
    '[role="alert"]',
  ].join(',');

  const redactUrl = (raw: string): string => {
    if (!raw || typeof raw !== 'string') return '';
    try {
      const parsed = new URL(raw, root.location?.href);
      if (!['http:', 'https:'].includes(parsed.protocol)) return raw.slice(0, 2048);
      parsed.username = '';
      parsed.password = '';
      for (const key of [...parsed.searchParams.keys()]) {
        if (SENSITIVE_PARAM_RE.test(key)) parsed.searchParams.set(key, '[REDACTED]');
      }
      if (parsed.hash && parsed.hash.length > 1) {
        const frag = parsed.hash.slice(1);
        if (frag.includes('=')) {
          const fragParams = new URLSearchParams(frag);
          let mutated = false;
          for (const key of [...fragParams.keys()]) {
            if (SENSITIVE_PARAM_RE.test(key)) {
              fragParams.set(key, '[REDACTED]');
              mutated = true;
            }
          }
          if (mutated) parsed.hash = '#' + fragParams.toString();
        } else if (frag.length >= 24 && /^[A-Za-z0-9._-]+$/.test(frag)) {
          parsed.hash = '#[REDACTED]';
        }
      }
      return parsed.toString().slice(0, 4096);
    } catch {
      return String(raw).slice(0, 2048);
    }
  };

  const normalize = (value: unknown, maxLen = 240): string =>
    String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, maxLen);

  const refMap: Map<string, WeakRef<Element>> = root.__xopcEmbeddedRefMap instanceof Map
    ? root.__xopcEmbeddedRefMap
    : (root.__xopcEmbeddedRefMap = new Map<string, WeakRef<Element>>());
  const elemToRef: WeakMap<Element, string> = root.__xopcEmbeddedElemToRef instanceof WeakMap
    ? root.__xopcEmbeddedElemToRef
    : (root.__xopcEmbeddedElemToRef = new WeakMap<Element, string>());

  const getOrAssignRef = (el: Element): string => {
    const existing = elemToRef.get(el);
    if (existing) {
      refMap.set(existing, new WeakRef(el));
      return existing;
    }
    const next = `e${(root.__xopcEmbeddedRefCounter = (root.__xopcEmbeddedRefCounter || 0) + 1)}`;
    elemToRef.set(el, next);
    refMap.set(next, new WeakRef(el));
    return next;
  };

  const lookupRef = (ref: string): Element | null => {
    const weak = refMap.get(ref);
    const el = weak?.deref() ?? null;
    if (!el || !el.isConnected) return null;
    return el;
  };

  const isVisible = (el: Element): boolean => {
    if (!el.isConnected) return false;
    const htmlEl = el as HTMLElement;
    if (htmlEl.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    const style = root.getComputedStyle?.(el);
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const getRole = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toUpperCase();
    if (tag === 'A') return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'H1' || tag === 'H2' || tag === 'H3') return 'heading';
    if (tag === 'INPUT') {
      const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (['submit', 'button', 'reset'].includes(type)) return 'button';
      return 'textbox';
    }
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return 'textbox';
    return 'text';
  };

  const getName = (el: Element): string => {
    const labelledBy = el.getAttribute('aria-labelledby');
    let labelText = '';
    if (labelledBy) {
      labelText = labelledBy
        .split(/\s+/)
        .map((id) => doc.getElementById(id)?.textContent || '')
        .join(' ');
    }
    const inputEl = el as HTMLInputElement;
    const directLabel = inputEl.labels?.[0]?.textContent || '';
    const legend = el.tagName.toUpperCase() === 'FIELDSET' ? el.querySelector('legend')?.textContent || '' : '';
    const buttonValue = ['submit', 'button', 'reset'].includes((inputEl.type || '').toLowerCase()) ? inputEl.value || '' : '';
    const innerText = (el as HTMLElement).innerText;
    const renderedText = typeof innerText === 'string' ? innerText : (el.textContent || '');
    const imageLabel = el.tagName === 'A' && !renderedText.trim()
      ? Array.from(el.querySelectorAll<HTMLImageElement>('img[alt]')).find(image => image.alt.trim() && isVisible(image))?.alt
      : '';
    return normalize(
      labelText
      || el.getAttribute('aria-label')
      || directLabel
      || legend
      || el.getAttribute('alt')
      || el.getAttribute('placeholder')
      || (el.tagName === 'INPUT' && buttonValue)
      || renderedText.trim()
      || imageLabel
      || el.getAttribute('title')
      || buttonValue
      || '',
    );
  };

  const isSensitive = (el: Element): boolean => {
    const inputEl = el as HTMLInputElement;
    const type = (inputEl.type || '').toLowerCase();
    if (type === 'password' || type === 'file' || type === 'hidden') return true;
    const signals = [
      inputEl.autocomplete || el.getAttribute('autocomplete') || '',
      inputEl.name || el.getAttribute('name') || '',
      el.id || '',
      el.getAttribute('aria-label') || '',
      el.getAttribute('placeholder') || '',
      el.getAttribute('data-testid') || '',
      getName(el),
    ].join(' ');
    return SENSITIVE_FIELD_RE.test(signals);
  };

  const getStates = (el: Element): string[] => {
    const states: string[] = [];
    const inputEl = el as HTMLInputElement;
    if (isSensitive(el)) states.push('sensitive');
    if (inputEl.disabled || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
    if (inputEl.checked || el.getAttribute('aria-checked') === 'true') states.push('checked');
    if (el.getAttribute('aria-expanded') === 'true') states.push('expanded');
    if (el.getAttribute('aria-selected') === 'true') states.push('selected');
    const pressed = el.getAttribute('aria-pressed');
    if (pressed === 'true') states.push('pressed');
    if (pressed === 'false') states.push('not-pressed');
    if (pressed === 'mixed') states.push('mixed-pressed');
    if (el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === 'plaintext-only') {
      states.push('contenteditable');
    }
    const tag = el.tagName.toUpperCase();
    if ((tag === 'BUTTON' || tag === 'INPUT') && (inputEl.type || '').toLowerCase() === 'submit') {
      states.push('submit');
    } else if (tag === 'BUTTON' && !el.hasAttribute('type') && el.closest('form')) {
      states.push('submit');
    }
    if (states.includes('submit') && inputEl.form
      && (el.getAttribute('formmethod') || inputEl.form.method).toLowerCase() === 'get') states.push('get-form');
    return states;
  };

  const collectElements = (limit: number): { elements: Element[]; crossOriginFrameCount: number } => {
    const elements: Element[] = [];
    const seen = new Set<Element>();
    let crossOriginFrameCount = 0;
    const queue: Array<Document | ShadowRoot> = [doc];
    while (queue.length > 0 && elements.length < limit) {
      const container = queue.shift()!;
      const frames = container.querySelectorAll('iframe');
      for (const frame of Array.from(frames)) {
        try {
          // Accessing contentDocument throws SecurityError for cross-origin iframes.
          const frameDoc = (frame as HTMLIFrameElement).contentDocument;
          if (!frameDoc) {
            crossOriginFrameCount += 1;
          }
        } catch {
          crossOriginFrameCount += 1;
        }
      }
      const matched = container.querySelectorAll(INTERACTIVE_SELECTOR);
      for (const el of Array.from(matched)) {
        if (!seen.has(el)) {
          seen.add(el);
          elements.push(el);
          if (elements.length >= limit) break;
        }
      }
      // Traverse open Shadow DOM hosts.
      const all = container.querySelectorAll('*');
      for (const el of Array.from(all)) {
        if (el.shadowRoot && !excludedShadowHosts.includes(el.id)) queue.push(el.shadowRoot);
      }
    }
    return { elements, crossOriginFrameCount };
  };

  const deepActiveElement = (): Element | null => {
    let active: Element | null = doc.activeElement;
    while (active && (active as HTMLElement).shadowRoot?.activeElement) {
      active = (active as HTMLElement).shadowRoot!.activeElement;
    }
    return active;
  };

  const deepElementFromPoint = (x: number, y: number): Element | null => {
    let hit: Element | null = doc.elementFromPoint(x, y);
    while (hit && (hit as HTMLElement).shadowRoot) {
      const inner = (hit as HTMLElement).shadowRoot!.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };

  const buildNode = (el: Element, maxTextLen: number): BrowserNode => {
    const ref = getOrAssignRef(el);
    const sensitive = isSensitive(el);
    const role = getRole(el);
    const name = getName(el).slice(0, maxTextLen);
    const rect = el.getBoundingClientRect();
    const tag = el.tagName.toUpperCase();
    let value: string | undefined;
    if (!sensitive) {
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        const rawVal = String((el as HTMLInputElement).value ?? '');
        if (rawVal) value = rawVal.slice(0, maxTextLen);
      } else if (el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === 'plaintext-only') {
        const rawVal = normalize((el as HTMLElement).innerText || el.textContent || '', maxTextLen);
        if (rawVal) value = rawVal;
      }
    }
    const href = tag === 'A' && (el as HTMLAnchorElement).href
      ? redactUrl((el as HTMLAnchorElement).href)
      : undefined;
    return {
      ref,
      role,
      name,
      ...(value !== undefined ? { value } : {}),
      ...(href ? { href } : {}),
      states: getStates(el),
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };
  };

  if (input.op === 'observe') {
    const maxNodes = Math.min(Math.max(input.maxNodes ?? 200, 10), 400);
    const maxTextLen = Math.min(Math.max(input.maxTextLength ?? 240, 40), 1000);
    const { elements, crossOriginFrameCount } = collectElements(1500);
    const nodes: BrowserNode[] = [];
    let omittedNodeCount = 0;
    const active = deepActiveElement();
    let focusedRef: string | undefined;

    for (const el of elements) {
      if (!isVisible(el)) continue;
      if (nodes.length >= maxNodes) {
        omittedNodeCount += 1;
        continue;
      }
      const node = buildNode(el, maxTextLen);
      // Skip noise headings/labels with empty name and no value
      if (!node.name && !node.value && ['text', 'heading'].includes(node.role)) continue;
      if (active && el === active) focusedRef = node.ref;
      nodes.push(node);
    }

    const bodyTextLen = normalize(doc.body?.innerText || doc.body?.textContent || '', 500).length;
    const vpWidth = Math.round(root.innerWidth || 0);
    const vpHeight = Math.round(root.innerHeight || 0);
    const vpScrollX = Math.round(root.scrollX || 0);
    const vpScrollY = Math.round(root.scrollY || 0);
    const vpScrollHeight = Math.round(Math.max(doc.documentElement?.scrollHeight || 0, doc.body?.scrollHeight || 0, vpHeight));
    const vpMaxScroll = Math.max(1, vpScrollHeight - vpHeight);
    const vpScrollPercent = vpScrollHeight <= vpHeight
      ? 100
      : Math.min(100, Math.max(0, Math.round((vpScrollY / vpMaxScroll) * 100)));
    return {
      url: redactUrl(String(root.location?.href || '')),
      title: normalize(doc.title || '', 240),
      ...(focusedRef ? { focused: focusedRef } : {}),
      viewport: {
        width: vpWidth,
        height: vpHeight,
        scrollX: vpScrollX,
        scrollY: vpScrollY,
        scrollHeight: vpScrollHeight,
        scrollPercent: vpScrollPercent,
      },
      nodes,
      omittedNodeCount,
      hasCrossOriginFrames: crossOriginFrameCount > 0,
      crossOriginFrameCount,
      mainFrameBodyTextLength: bodyTextLen,
    } satisfies EmbeddedDomObserveResult;
  }

  if (input.op === 'resolve') {
    const target = input.target;
    const { elements } = collectElements(1500);
    const matches = elements.filter((el) => {
      if (!isVisible(el)) return false;
      const role = getRole(el);
      const name = getName(el);
      const testId = el.getAttribute('data-testid') || undefined;
      const container = el.parentElement?.closest('form,fieldset,section,[role="region"],[role="group"],[role="dialog"]');
      const scope = container && getName(container) ? { role: getRole(container), name: getName(container) } : undefined;
      return role === target.role
        && (!target.name || name === target.name)
        && (!target.nameIncludes || name.includes(target.nameIncludes))
        && (!target.testId || testId === target.testId)
        && (!target.scope || (scope?.role === target.scope.role && scope?.name === target.scope.name));
    });
    if (matches.length !== 1) return { matches: matches.length };
    return { matches: 1, node: buildNode(matches[0], 240) };
  }

  if (input.op === 'inspect' || input.op === 'activate') {
    const el = lookupRef(input.ref);
    if (!el) return { found: false, reason: 'not_found' } satisfies EmbeddedDomInspectResult;
    if (input.scrollIntoView) {
      try {
        (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
      } catch {
        (el as HTMLElement).scrollIntoView();
      }
    }
    if (!isVisible(el)) return { found: false, reason: 'hidden' } satisfies EmbeddedDomInspectResult;
    const inputEl = el as HTMLInputElement;
    const disabled = Boolean(inputEl.disabled || el.getAttribute('aria-disabled') === 'true');
    const sensitive = isSensitive(el);
    const rect = el.getBoundingClientRect();
    const center = {
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
    };
    const tagName = el.tagName.toUpperCase();
    const ce = el.getAttribute('contenteditable');
    const isCe = ce === '' || ce === 'true' || ce === 'plaintext-only';
    const kind: EmbeddedDomInspectResult['kind'] = isCe
      ? 'contenteditable'
      : tagName === 'SELECT'
        ? 'select'
        : tagName === 'TEXTAREA'
          ? 'textbox'
          : tagName === 'INPUT'
            ? (inputEl.type || '').toLowerCase() === 'checkbox'
              ? 'checkbox'
              : (inputEl.type || '').toLowerCase() === 'radio'
                ? 'radio'
                : ['submit', 'button', 'reset'].includes((inputEl.type || '').toLowerCase())
                  ? 'button'
                  : 'textbox'
            : tagName === 'A'
              ? 'link'
              : tagName === 'BUTTON' || el.getAttribute('role') === 'button'
                ? 'button'
                : 'other';

    if (disabled && input.forAction !== 'scroll') {
      return { found: false, reason: 'disabled', kind, disabled: true, sensitive } satisfies EmbeddedDomInspectResult;
    }
    if (sensitive && ['fill', 'select', 'check'].includes(input.forAction || '')) {
      return { found: false, reason: 'sensitive', kind, sensitive: true } satisfies EmbeddedDomInspectResult;
    }
    if (['click', 'check', 'fill'].includes(input.forAction || '')) {
      const hit = deepElementFromPoint(center.x, center.y);
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
        return {
          found: false,
          reason: 'obstructed',
          kind,
          center,
          obstructingTag: hit.tagName.toLowerCase(),
        } satisfies EmbeddedDomInspectResult;
      }
    }
    if (input.op === 'activate') {
      if (typeof (el as HTMLElement).click !== 'function') {
        return { found: false, reason: 'not_found' } satisfies EmbeddedDomInspectResult;
      }
      (el as HTMLElement).click();
      return { found: true } satisfies EmbeddedDomInspectResult;
    }
    return {
      found: true,
      kind,
      sensitive,
      disabled,
      checked: Boolean(inputEl.checked || el.getAttribute('aria-checked') === 'true'),
      center,
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      tagName,
      role: getRole(el),
      name: getName(el),
      href: tagName === 'A' && (el as HTMLAnchorElement).href ? redactUrl((el as HTMLAnchorElement).href) : undefined,
      states: getStates(el),
    } satisfies EmbeddedDomInspectResult;
  }

  if (input.op === 'prepare_fill') {
    const el = lookupRef(input.ref) as HTMLElement | null;
    if (!el || !isVisible(el)) return { ok: false, reason: 'not_found' };
    if (isSensitive(el)) return { ok: false, reason: 'sensitive' };
    el.focus();
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const proto = tag === 'TEXTAREA' ? root.HTMLTextAreaElement?.prototype : root.HTMLInputElement?.prototype;
      const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
      if (setter) setter.call(el, '');
      else (el as HTMLInputElement).value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, kind: 'input' };
    }
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') {
      const selection = root.getSelection?.();
      if (selection && doc.createRange) {
        const range = doc.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      el.textContent = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, kind: 'contenteditable' };
    }
    return { ok: false, reason: 'unsupported_control' };
  }

  if (input.op === 'apply_select') {
    const el = lookupRef(input.ref) as HTMLSelectElement | null;
    if (!el || !isVisible(el) || el.tagName.toUpperCase() !== 'SELECT') return { ok: false, reason: 'not_found' };
    if (el.disabled) return { ok: false, reason: 'disabled' };
    const options = Array.from(el.options || []);
    const match = options.find((opt) => opt.value === input.value || normalize(opt.textContent) === normalize(input.value));
    if (!match) return { ok: false, reason: 'option_not_found' };
    el.focus();
    el.value = match.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: el.value };
  }

  if (input.op === 'scroll') {
    if (input.ref) {
      const el = lookupRef(input.ref) as HTMLElement | null;
      if (!el || !isVisible(el)) return { ok: false, reason: 'not_found' };
      el.scrollBy({ top: input.deltaY });
      return { ok: true };
    }
    root.scrollBy?.({ top: input.deltaY });
    return { ok: true };
  }

  if (input.op === 'check_wait') {
    if (input.condition === 'page_idle') {
      return { satisfied: doc.readyState === 'complete' };
    }
    if (input.condition === 'text') {
      const needle = input.value || '';
      const haystack = doc.body?.innerText || doc.body?.textContent || '';
      return { satisfied: needle.length > 0 && haystack.includes(needle) };
    }
    const el = input.ref ? lookupRef(input.ref) : null;
    const vis = el ? isVisible(el) : false;
    return { satisfied: input.condition === 'visible' ? vis : !vis };
  }

  if (input.op === 'read_expectation') {
    const url = redactUrl(String(root.location?.href || ''));
    const title = normalize(doc.title || '', 240);
    const bodyText = doc.body?.innerText || doc.body?.textContent || '';
    const refEl = input.ref ? lookupRef(input.ref) : null;
    const refVisible = refEl ? isVisible(refEl) : false;
    if (input.urlIncludes && !url.includes(input.urlIncludes)) return { ok: false, detail: 'URL did not match expectation.' };
    if (input.titleIncludes && !title.includes(input.titleIncludes)) return { ok: false, detail: 'Title did not match expectation.' };
    if (input.textIncludes && !bodyText.includes(input.textIncludes)) return { ok: false, detail: 'Expected text was not visible.' };
    if (input.ref && input.state === 'visible' && !refVisible) return { ok: false, detail: 'Expected element was not visible.' };
    if (input.ref && input.state === 'hidden' && refVisible) return { ok: false, detail: 'Expected element remained visible.' };
    return { ok: true };
  }

  return { error: 'UNKNOWN_OPERATION' };
}

/**
 * Serializes a call to `runEmbeddedDomOperation` with JSON-encoded validated arguments
 * for execution in Electron's isolated world (`executeJavaScriptInIsolatedWorld`).
 */
export function buildEmbeddedDomScript(input: EmbeddedDomOperation): string {
  const excludedShadowHosts = [AGENT_OVERLAY_HOST_ID, AGENT_PICKER_HOST_ID];
  return `(${runEmbeddedDomOperation.toString()})(${JSON.stringify(input)},${JSON.stringify(excludedShadowHosts)})`;
}

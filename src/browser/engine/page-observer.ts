import type { ElementHandle, Page } from 'playwright-core';
import { redactBrowserUrl } from '@xopcai/browser-control-contract';

export const XOPC_PAGE_REFS_SYMBOL_KEY = '__xopc_page_refs__';
const SOM_OVERLAY_ID = '__xopc_som_overlay__';

export interface ObservedElementBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ObservedElement {
  ref: string;
  role: string;
  name: string;
  value?: string;
  placeholder?: string;
  disabled?: boolean;
  checked?: boolean;
  expanded?: boolean;
  required?: boolean;
  inViewport: boolean;
  box: ObservedElementBox;
}

export interface ObservedIframe {
  id?: string;
  title?: string;
  src: string;
  box: ObservedElementBox;
}

export interface PageObservationResult {
  epoch?: number;
  url: string;
  title: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number; maxY: number; percent: number };
  dialogs: string[];
  alerts: string[];
  iframes: ObservedIframe[];
  elements: ObservedElement[];
  totalElements: number;
  truncated: boolean;
  summary: string;
}

export interface ObservePageOptions {
  epoch?: number;
  maxNodes?: number;
  includeOffscreen?: boolean;
  maxSummaryChars?: number;
}

function formatObservedElementLine(el: ObservedElement): string {
  const cx = Math.round(el.box.x + el.box.width / 2);
  const cy = Math.round(el.box.y + el.box.height / 2);
  const attrs: string[] = [];
  if (el.value !== undefined) attrs.push(`value=${JSON.stringify(el.value)}`);
  if (el.placeholder) attrs.push(`placeholder=${JSON.stringify(el.placeholder)}`);
  if (el.checked !== undefined) attrs.push(el.checked ? 'checked' : 'unchecked');
  if (el.expanded !== undefined) attrs.push(el.expanded ? 'expanded' : 'collapsed');
  if (el.disabled) attrs.push('disabled');
  if (el.required) attrs.push('required');
  if (!el.inViewport) attrs.push('offscreen');
  const namePart = el.name ? ` ${JSON.stringify(el.name)}` : '';
  const attrPart = attrs.length ? ` ${attrs.join(' ')}` : '';
  return `[${el.ref}] ${el.role}${namePart}${attrPart} (${cx},${cy})`;
}

export interface ParsedElementRef {
  epoch?: number;
  id: string;
  canonical: string;
}

/**
 * Parse ref IDs such as `"@s2:e12"`, `"s2:e12"`, `"@e12"`, `"e12"`, or `"12"`.
 * Always extracts the underlying DOM ref key (`"e12"`) plus optional snapshot epoch.
 */
export function parseElementRef(raw: string): ParsedElementRef {
  const trimmed = String(raw ?? '').trim().replace(/^@/, '');
  const epochMatch = /^s(\d+):e?(\d+)$/i.exec(trimmed);
  if (epochMatch) {
    const epoch = Number.parseInt(epochMatch[1]!, 10);
    const id = `e${epochMatch[2]!}`;
    return { epoch, id, canonical: `s${epoch}:${id}` };
  }
  if (/^\d+$/.test(trimmed)) {
    const id = `e${trimmed}`;
    return { id, canonical: id };
  }
  return { id: trimmed, canonical: trimmed };
}

/** Normalize ref IDs such as `"@s2:e12"`, `"@e12"`, `"e12"`, or `"12"` to canonical `"e12"`. */
export function normalizeElementRefId(raw: string): string {
  return parseElementRef(raw).id;
}

interface RawScanOutput {
  title: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number; maxY: number; percent: number };
  dialogs: string[];
  alerts: string[];
  iframes: ObservedIframe[];
  elements: ObservedElement[];
  totalElements: number;
  truncated: boolean;
}

/**
 * Perform a single-roundtrip viewport-aware DOM + open Shadow DOM scan, storing
 * WeakRefs under `Symbol.for('__xopc_page_refs__')` with zero DOM mutations.
 */
export async function observePage(
  page: Page,
  options: ObservePageOptions = {},
): Promise<PageObservationResult> {
  const maxNodes = Math.max(10, Math.min(500, options.maxNodes ?? 180));
  const includeOffscreen = options.includeOffscreen !== false;

  const raw = await page.evaluate(
    ({ symbolKey, limit, allowOffscreen }: { symbolKey: string; limit: number; allowOffscreen: boolean }) => {
      type AnyEl = {
        tagName?: string;
        id?: string;
        type?: string;
        value?: string;
        checked?: boolean;
        disabled?: boolean;
        required?: boolean;
        hidden?: boolean;
        innerText?: string;
        textContent?: string;
        shadowRoot?: { children?: ArrayLike<AnyEl> } | null;
        children?: ArrayLike<AnyEl>;
        getAttribute?: (name: string) => string | null;
        getBoundingClientRect?: () => { x: number; y: number; width: number; height: number; top: number; left: number; bottom: number; right: number };
        hasAttribute?: (name: string) => boolean;
        closest?: (selector: string) => AnyEl | null;
        labels?: ArrayLike<{ innerText?: string; textContent?: string }>;
        selectedOptions?: ArrayLike<{ textContent?: string }>;
        tabIndex?: number;
        isContentEditable?: boolean;
      };

      const g = globalThis as unknown as Record<PropertyKey, unknown> & {
        document?: {
          title?: string;
          body?: AnyEl | null;
          documentElement?: {
            scrollWidth?: number;
            scrollHeight?: number;
            clientWidth?: number;
            clientHeight?: number;
            scrollLeft?: number;
            scrollTop?: number;
          } | null;
          querySelectorAll?: (selector: string) => ArrayLike<AnyEl>;
          getElementById?: (id: string) => AnyEl | null;
        };
        innerWidth?: number;
        innerHeight?: number;
        scrollX?: number;
        scrollY?: number;
        getComputedStyle?: (el: AnyEl) => {
          display?: string;
          visibility?: string;
          opacity?: string;
          pointerEvents?: string;
          cursor?: string;
        };
        WeakRef?: new (target: unknown) => { deref: () => unknown };
      };

      const doc = g.document;
      const vw = Number(g.innerWidth ?? doc?.documentElement?.clientWidth ?? 1280);
      const vh = Number(g.innerHeight ?? doc?.documentElement?.clientHeight ?? 800);
      const scrollX = Math.round(Number(g.scrollX ?? doc?.documentElement?.scrollLeft ?? 0));
      const scrollY = Math.round(Number(g.scrollY ?? doc?.documentElement?.scrollTop ?? 0));
      const docHeight = Number(doc?.documentElement?.scrollHeight ?? vh);
      const maxY = Math.max(0, Math.round(docHeight - vh));
      const percent = maxY > 0 ? Math.min(100, Math.max(0, Math.round((scrollY / maxY) * 100))) : 0;

      const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'OPTION']);
      const INTERACTIVE_ROLES = new Set([
        'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch',
        'combobox', 'listbox', 'option', 'tab', 'menuitem', 'menuitemcheckbox',
        'menuitemradio', 'slider', 'spinbutton', 'treeitem',
      ]);
      const LABEL_ATTRS = ['aria-label', 'title', 'data-tooltip', 'data-title', 'data-original-title', 'data-label'];
      const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
      const NATIVE_INTERACTIVE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
      const POINTER_FALLBACK_TAGS = new Set(['DIV', 'SPAN', 'LI', 'LABEL', 'IMG', 'SVG', 'TD']);

      const cleanText = (rawText: string | null | undefined, maxLen = 100): string => {
        if (!rawText) return '';
        return rawText.replace(/\s+/g, ' ').trim().slice(0, maxLen);
      };

      // Prune only genuinely non-overridable subtree hiding (`display: none`, `opacity: 0`,
      // `hidden`, `inert`, `aria-hidden="true"`). Do NOT prune on `visibility: hidden` because
      // descendants can legally override with `visibility: visible`.
      const isSubtreeHidden = (el: AnyEl): boolean => {
        if (!el || el.hidden) return true;
        if (el.hasAttribute?.('inert') || el.getAttribute?.('aria-hidden') === 'true') return true;
        const style = g.getComputedStyle?.(el);
        if (style) {
          if (style.display === 'none') return true;
          if (Number(style.opacity) === 0) return true;
        }
        return false;
      };

      const isVisible = (el: AnyEl): boolean => {
        if (isSubtreeHidden(el)) return false;
        const style = g.getComputedStyle?.(el);
        if (style && (style.visibility === 'hidden' || style.visibility === 'collapse')) return false;
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.width < 2 || rect.height < 2) return false;
        return true;
      };

      const readAttrLabel = (el: AnyEl, maxLen = 100): string => {
        for (const attr of LABEL_ATTRS) {
          const v = cleanText(el.getAttribute?.(attr), maxLen);
          if (v) return v;
        }
        return '';
      };

      // Bounded subtree scan for icon-only controls (`<svg><title>`, `<img alt>`, child `aria-label`/`title`).
      const readSubtreeIconLabel = (el: AnyEl, maxLen = 100): string => {
        const queue: AnyEl[] = [];
        if (el.children) {
          for (let i = 0; i < el.children.length && queue.length < 32; i += 1) {
            queue.push(el.children[i]!);
          }
        }
        let imgAlt = '';
        let svgTitle = '';
        let childAttr = '';
        let visited = 0;
        while (queue.length > 0 && visited < 40) {
          const cur = queue.shift()!;
          visited += 1;
          const tag = (cur.tagName ?? '').toUpperCase();
          if (!tag || SKIP_TEXT_TAGS.has(tag)) continue;
          if (tag === 'TITLE' && !svgTitle) {
            svgTitle = cleanText(cur.textContent, maxLen);
            if (svgTitle) return svgTitle;
          }
          if (tag === 'IMG' && !imgAlt) {
            imgAlt = cleanText(cur.getAttribute?.('alt'), maxLen);
          }
          if (!childAttr) {
            childAttr = cleanText(cur.getAttribute?.('aria-label') || cur.getAttribute?.('title'), maxLen);
          }
          if (cur.children) {
            for (let i = 0; i < cur.children.length && queue.length < 40; i += 1) {
              queue.push(cur.children[i]!);
            }
          }
        }
        return svgTitle || imgAlt || childAttr;
      };

      // Check whether a row/list container holds only a single interactive fallback target.
      const isSingleControlContainer = (container: AnyEl, target: AnyEl): boolean => {
        const queue: AnyEl[] = [container];
        let visited = 0;
        let anchorCount = 0;
        while (queue.length > 0 && visited < 60) {
          const cur = queue.shift()!;
          visited += 1;
          if (cur !== target) {
            const tag = (cur.tagName ?? '').toUpperCase();
            if (NATIVE_INTERACTIVE_TAGS.has(tag)) return false;
            if (tag === 'A' && (cur.hasAttribute?.('href') || ++anchorCount > 1)) return false;
          }
          if (cur.children) {
            for (let i = 0; i < cur.children.length; i += 1) {
              queue.push(cur.children[i]!);
            }
          }
        }
        return visited <= 60;
      };

      const resolveName = (el: AnyEl): string => {
        const ariaLabel = cleanText(el.getAttribute?.('aria-label'), 100);
        if (ariaLabel) return ariaLabel;
        const labelledBy = el.getAttribute?.('aria-labelledby');
        if (labelledBy && doc?.getElementById) {
          const parts = labelledBy.split(/\s+/).map((id) => cleanText(doc.getElementById?.(id)?.innerText, 60)).filter(Boolean);
          if (parts.length) return parts.join(' ').slice(0, 100);
        }
        if (el.labels && el.labels.length > 0) {
          const labelText = cleanText(el.labels[0]?.innerText || el.labels[0]?.textContent, 100);
          if (labelText) return labelText;
        }
        const placeholder = cleanText(el.getAttribute?.('placeholder'), 100);
        const attrLabel = readAttrLabel(el, 100);
        const altAttr = cleanText(el.getAttribute?.('alt'), 100);
        const tag = (el.tagName ?? '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          return placeholder || attrLabel || cleanText(el.getAttribute?.('name'), 60) || '';
        }
        const text = cleanText(el.innerText || el.textContent, 100);
        if (text) return text;
        if (attrLabel) return attrLabel;
        if (altAttr) return altAttr;
        const iconLabel = readSubtreeIconLabel(el, 100);
        if (iconLabel) return iconLabel;
        if (placeholder) return placeholder;

        // Single-control row/list container fallback for unlabeled icon buttons or href-less anchors.
        if (tag === 'A' || tag === 'BUTTON' || (el.getAttribute?.('role') ?? '').toLowerCase() === 'button') {
          const candidates = [
            el.closest?.('tr'),
            el.closest?.('[role="listitem"], [role="menuitem"]'),
            el.closest?.('li'),
          ];
          const seenContainers = new Set<AnyEl>([el]);
          for (const container of candidates) {
            if (!container || seenContainers.has(container)) continue;
            seenContainers.add(container);
            if (!isSingleControlContainer(container, el)) continue;
            const fallbackText = cleanText(container.innerText || container.textContent, 80);
            if (fallbackText) return fallbackText;
          }
        }
        return '';
      };

      const isInteractive = (el: AnyEl): boolean => {
        const tag = (el.tagName ?? '').toUpperCase();
        if (!tag) return false;
        if (tag === 'INPUT' && (el.type ?? '').toLowerCase() === 'hidden') return false;
        if (INTERACTIVE_TAGS.has(tag)) return true;
        if (el.isContentEditable) return true;
        const role = (el.getAttribute?.('role') ?? '').toLowerCase().trim();
        if (role && INTERACTIVE_ROLES.has(role)) return true;
        if (el.hasAttribute?.('onclick')) return true;
        if (typeof el.tabIndex === 'number' && el.tabIndex >= 0 && tag !== 'BODY' && tag !== 'HTML') {
          return true;
        }
        const style = g.getComputedStyle?.(el);
        if (style?.cursor === 'pointer' && POINTER_FALLBACK_TAGS.has(tag)) {
          if (tag === 'SVG') {
            return Boolean(readAttrLabel(el, 60) || readSubtreeIconLabel(el, 60));
          }
          const ownText = cleanText(readAttrLabel(el, 60) || el.innerText || readSubtreeIconLabel(el, 60), 60);
          if (ownText && (!el.children || el.children.length <= 3)) return true;
        }
        return false;
      };

      const resolveRole = (el: AnyEl): string => {
        const explicitRole = (el.getAttribute?.('role') ?? '').toLowerCase().trim();
        if (explicitRole) return explicitRole;
        const tag = (el.tagName ?? '').toLowerCase();
        if (tag === 'a') return 'link';
        if (tag === 'button') return 'button';
        if (tag === 'textarea') return 'textarea';
        if (tag === 'select') return 'select';
        if (tag === 'input') {
          const inputType = (el.type ?? 'text').toLowerCase();
          return `input:${inputType}`;
        }
        if (el.isContentEditable) return 'textbox';
        return tag || 'element';
      };

      const dialogs: string[] = [];
      const alerts: string[] = [];
      const iframes: ObservedIframe[] = [];
      const seenElements = new Set<AnyEl>();
      const inViewCandidates: Array<{ el: AnyEl; item: Omit<ObservedElement, 'ref'> }> = [];
      const offscreenCandidates: Array<{ el: AnyEl; item: Omit<ObservedElement, 'ref'> }> = [];

      const MAX_DFS_DEPTH = 64;
      const visit = (root: AnyEl | null | undefined, depth: number) => {
        if (!root || depth > MAX_DFS_DEPTH) return;
        const stack: Array<{ node: AnyEl; d: number }> = [{ node: root, d: depth }];
        while (stack.length > 0) {
          const current = stack.pop()!;
          const el = current.node;
          if (!el || seenElements.has(el)) continue;
          seenElements.add(el);

          const tag = (el.tagName ?? '').toUpperCase();
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') continue;
          if (el.id === '__xopc_som_overlay__') continue;
          // Prune hidden/occluded subtrees (e.g. `#root[aria-hidden="true"]` behind an open modal
          // or inactive `opacity: 0` panels) so modal controls are never crowded out.
          if (tag !== 'BODY' && isSubtreeHidden(el)) continue;

          const roleAttr = (el.getAttribute?.('role') ?? '').toLowerCase();
          if (
            dialogs.length < 5
            && (roleAttr === 'dialog' || roleAttr === 'alertdialog' || el.getAttribute?.('aria-modal') === 'true' || (tag === 'DIALOG' && el.hasAttribute?.('open')))
            && isVisible(el)
          ) {
            const label = cleanText(el.getAttribute?.('aria-label') || el.innerText, 80);
            if (label) dialogs.push(label);
          }

          if (
            alerts.length < 5
            && (roleAttr === 'alert' || roleAttr === 'status' || el.getAttribute?.('aria-live') === 'assertive')
            && isVisible(el)
          ) {
            const msg = cleanText(el.innerText, 120);
            if (msg && !alerts.includes(msg)) alerts.push(msg);
          }

          if (tag === 'IFRAME' && iframes.length < 8 && isVisible(el)) {
            const r = el.getBoundingClientRect?.();
            if (r) {
              iframes.push({
                ...(el.id ? { id: el.id } : {}),
                ...(el.getAttribute?.('title') ? { title: cleanText(el.getAttribute?.('title'), 60) } : {}),
                src: (el.getAttribute?.('src') ?? 'about:blank').slice(0, 160),
                box: {
                  x: Math.round(r.x),
                  y: Math.round(r.y),
                  width: Math.round(r.width),
                  height: Math.round(r.height),
                },
              });
            }
          }

          if (isInteractive(el) && isVisible(el)) {
            const r = el.getBoundingClientRect?.();
            if (r) {
              const inViewport = r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
              if (inViewport || allowOffscreen) {
                const role = resolveRole(el);
                const name = resolveName(el);
                const isPwd = tag === 'INPUT' && (el.type ?? '').toLowerCase() === 'password';
                let value: string | undefined;
                if (isPwd) {
                  value = el.value ? '[REDACTED]' : '';
                } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
                  const rawVal = typeof el.value === 'string' ? cleanText(el.value, 80) : '';
                  if (rawVal) value = rawVal;
                } else if (tag === 'SELECT') {
                  const selText = el.selectedOptions && el.selectedOptions.length > 0
                    ? cleanText(el.selectedOptions[0]?.textContent, 80)
                    : cleanText(el.value, 80);
                  if (selText) value = selText;
                }
                const placeholder = cleanText(el.getAttribute?.('placeholder'), 60) || undefined;
                const disabled = Boolean(el.disabled || el.getAttribute?.('aria-disabled') === 'true') || undefined;
                const ariaCheckedAttr = el.getAttribute?.('aria-checked');
                const checked = (tag === 'INPUT' && ((el.type ?? '').toLowerCase() === 'checkbox' || (el.type ?? '').toLowerCase() === 'radio'))
                  ? Boolean(el.checked)
                  : ariaCheckedAttr === 'true'
                    ? true
                    : ariaCheckedAttr === 'false'
                      ? false
                      : undefined;
                const expandedAttr = el.getAttribute?.('aria-expanded');
                const expanded = expandedAttr === 'true' ? true : expandedAttr === 'false' ? false : undefined;
                const required = Boolean(el.required || el.getAttribute?.('aria-required') === 'true') || undefined;

                const candidate = {
                  el,
                  item: {
                    role,
                    name,
                    ...(value !== undefined && value !== '' ? { value } : {}),
                    ...(placeholder && placeholder !== name ? { placeholder } : {}),
                    ...(disabled ? { disabled } : {}),
                    ...(checked !== undefined ? { checked } : {}),
                    ...(expanded !== undefined ? { expanded } : {}),
                    ...(required ? { required } : {}),
                    inViewport,
                    box: {
                      x: Math.round(r.x),
                      y: Math.round(r.y),
                      width: Math.round(r.width),
                      height: Math.round(r.height),
                    },
                  },
                };
                if (inViewport) inViewCandidates.push(candidate);
                else offscreenCandidates.push(candidate);
              }
            }
          }

          if (current.d < MAX_DFS_DEPTH) {
            if (el.shadowRoot?.children) {
              for (let i = el.shadowRoot.children.length - 1; i >= 0; i -= 1) {
                stack.push({ node: el.shadowRoot.children[i]!, d: current.d + 1 });
              }
            }
            if (el.children) {
              for (let i = el.children.length - 1; i >= 0; i -= 1) {
                stack.push({ node: el.children[i]!, d: current.d + 1 });
              }
            }
          }
        }
      };

      visit(doc?.body, 0);

      const ordered = [...inViewCandidates, ...offscreenCandidates];
      const totalElements = ordered.length;
      const selected = ordered.slice(0, limit);
      const truncated = totalElements > selected.length;

      // Track 1-based role+name occurrence counts in full document order for deterministic
      // ref recovery when frameworks (React/Vue) replace a DOM node on the same URL.
      const totalByRoleName = new Map<string, number>();
      const nthByElement = new Map<AnyEl, number>();
      for (const entry of ordered) {
        const key = `${entry.item.role}\0${entry.item.name}`;
        const nextNth = (totalByRoleName.get(key) ?? 0) + 1;
        totalByRoleName.set(key, nextNth);
        nthByElement.set(entry.el, nextNth);
      }
      const snapshotUrl = String((g as { location?: { href?: string } }).location?.href ?? '');

      type StoredRefRecord = {
        ref: { deref: () => unknown };
        role: string;
        name: string;
        nth: number;
        totalSameKey: number;
        url: string;
      };
      const refMap = new Map<string, StoredRefRecord>();
      const elements: ObservedElement[] = selected.map((entry, idx) => {
        const ref = `e${idx + 1}`;
        const key = `${entry.item.role}\0${entry.item.name}`;
        refMap.set(ref, {
          ref: g.WeakRef ? new g.WeakRef(entry.el) : { deref: () => entry.el },
          role: entry.item.role,
          name: entry.item.name,
          nth: nthByElement.get(entry.el) ?? 1,
          totalSameKey: totalByRoleName.get(key) ?? 1,
          url: snapshotUrl,
        });
        return { ref, ...entry.item };
      });

      // Share the exact same scan/role/name closures for deterministic same-URL ref recovery
      // without duplicating DOM logic or using eval/new Function (100% CSP-safe).
      const recover = (entry: StoredRefRecord): AnyEl | null => {
        const currentUrl = String((g as { location?: { href?: string } }).location?.href ?? '');
        if (!entry.role || !entry.name || !entry.url || entry.url !== currentUrl || !doc?.body) {
          return null;
        }
        const isUniqueOnlyRole =
          entry.role.startsWith('input:')
          || entry.role === 'textarea'
          || entry.role === 'select'
          || entry.role === 'textbox'
          || entry.role === 'searchbox'
          || entry.role === 'spinbutton'
          || entry.role === 'menuitem'
          || entry.role === 'treeitem';
        if (isUniqueOnlyRole && entry.totalSameKey > 1) return null;

        const matches: AnyEl[] = [];
        const seen = new Set<AnyEl>();
        const stack: Array<{ node: AnyEl; d: number }> = [{ node: doc.body, d: 0 }];
        while (stack.length > 0) {
          const current = stack.pop()!;
          const el = current.node;
          if (!el || seen.has(el)) continue;
          seen.add(el);
          const tag = (el.tagName ?? '').toUpperCase();
          if (SKIP_TEXT_TAGS.has(tag) || el.id === '__xopc_som_overlay__') continue;
          if (tag !== 'BODY' && isSubtreeHidden(el)) continue;

          if (isInteractive(el) && isVisible(el) && resolveRole(el) === entry.role && resolveName(el) === entry.name) {
            matches.push(el);
            if (isUniqueOnlyRole && matches.length > 1) return null;
          }
          if (current.d < MAX_DFS_DEPTH) {
            if (el.shadowRoot?.children) {
              for (let i = el.shadowRoot.children.length - 1; i >= 0; i -= 1) {
                stack.push({ node: el.shadowRoot.children[i]!, d: current.d + 1 });
              }
            }
            if (el.children) {
              for (let i = el.children.length - 1; i >= 0; i -= 1) {
                stack.push({ node: el.children[i]!, d: current.d + 1 });
              }
            }
          }
        }
        if (matches.length === 0) return null;
        const recovered = isUniqueOnlyRole
          ? (matches.length === 1 ? matches[0] : undefined)
          : (matches[Math.max(0, entry.nth - 1)] ?? (matches.length === 1 ? matches[0] : undefined));
        if (!recovered) return null;
        entry.ref = g.WeakRef ? new g.WeakRef(recovered) : { deref: () => recovered };
        return recovered;
      };

      g[Symbol.for(symbolKey)] = { map: refMap, recover };

      return {
        title: cleanText(doc?.title, 160),
        viewport: { width: vw, height: vh },
        scroll: { x: scrollX, y: scrollY, maxY, percent },
        dialogs,
        alerts,
        iframes,
        elements,
        totalElements,
        truncated,
      } satisfies RawScanOutput;
    },
    { symbolKey: XOPC_PAGE_REFS_SYMBOL_KEY, limit: maxNodes, allowOffscreen: includeOffscreen },
  );

  const url = redactBrowserUrl(page.url());
  const sanitizedIframes = raw.iframes.map((frame) => ({
    ...frame,
    src: redactBrowserUrl(frame.src),
  }));
  const epoch = typeof options.epoch === 'number' && options.epoch > 0 ? Math.floor(options.epoch) : undefined;
  const formattedElements = epoch
    ? raw.elements.map((el) => ({ ...el, ref: `s${epoch}:${el.ref}` }))
    : raw.elements;
  const baseResult: Omit<PageObservationResult, 'summary'> = {
    ...(epoch ? { epoch } : {}),
    url,
    title: raw.title,
    viewport: raw.viewport,
    scroll: raw.scroll,
    dialogs: raw.dialogs,
    alerts: raw.alerts,
    iframes: sanitizedIframes,
    elements: formattedElements,
    totalElements: raw.totalElements,
    truncated: raw.truncated,
  };
  const summary = formatPageObservationSummary(baseResult, options.maxSummaryChars ?? 12_000);
  return {
    ...baseResult,
    summary,
  };
}

/** Format a compact, token-efficient observation summary for LLM consumption. */
export function formatPageObservationSummary(
  obs: Omit<PageObservationResult, 'summary'>,
  maxChars = 12_000,
): string {
  const lines: string[] = [
    `Viewport: ${obs.viewport.width}x${obs.viewport.height} | Scroll: ${obs.scroll.percent}% (${obs.scroll.y}/${obs.scroll.maxY})`,
  ];
  if (obs.dialogs.length > 0) {
    lines.push(`Dialogs: ${obs.dialogs.map((d) => `[${d}]`).join(', ')}`);
  }
  if (obs.alerts.length > 0) {
    lines.push(`Alerts: ${obs.alerts.join(' | ')}`);
  }
  if (obs.iframes.length > 0) {
    lines.push(`Iframes: ${obs.iframes.map((f) => {
      const idPart = f.id ? `#${f.id}` : '';
      return `[iframe${idPart} src=${f.src} (${f.box.x},${f.box.y} ${f.box.width}x${f.box.height})]`;
    }).join(', ')}`);
  }
  lines.push(`Interactive elements (${obs.elements.length} shown${obs.truncated ? ` of ${obs.totalElements}` : ''}):`);

  for (const el of obs.elements) {
    lines.push(formatObservedElementLine(el));
  }

  const joined = lines.join('\n');
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars)}\n… [truncated ${joined.length - maxChars} chars]`;
}

/**
 * Capture a Set-of-Mark (SoM) annotated screenshot by painting temporary numbered
 * badges (`1`, `2`, `3` matching `e1`, `e2`, `e3`) in a single top-layer overlay
 * and always removing the overlay immediately in `finally`.
 */
export async function captureSomScreenshot(
  page: Page,
  elements: readonly ObservedElement[],
  options: { quality?: number; fullPage?: boolean; timeout?: number } = {},
): Promise<Buffer> {
  const fullPage = Boolean(options.fullPage);
  const marks = elements
    .filter((el) => (fullPage || el.inViewport) && el.box.width >= 4 && el.box.height >= 4)
    .slice(0, 120)
    .map((el) => ({
      label: el.ref.replace(/^e/, ''),
      box: el.box,
    }));

  await page.evaluate(
    ({
      overlayId,
      items,
      useFullPage,
    }: {
      overlayId: string;
      items: Array<{ label: string; box: ObservedElementBox }>;
      useFullPage: boolean;
    }) => {
      type DocLike = {
        getElementById?: (id: string) => { remove?: () => void } | null;
        createElement?: (tag: string) => {
          id?: string;
          textContent?: string;
          style: Record<string, string>;
          appendChild: (child: unknown) => void;
        };
        documentElement?: {
          appendChild: (child: unknown) => void;
          scrollWidth?: number;
          scrollHeight?: number;
        } | null;
      };
      const g = globalThis as unknown as { document?: DocLike; scrollX?: number; scrollY?: number };
      const doc = g.document;
      if (!doc?.createElement || !doc.documentElement) return;
      doc.getElementById?.(overlayId)?.remove?.();

      const offsetX = useFullPage ? (g.scrollX ?? 0) : 0;
      const offsetY = useFullPage ? (g.scrollY ?? 0) : 0;
      const pos = useFullPage ? 'absolute' : 'fixed';

      const container = doc.createElement('div');
      container.id = overlayId;
      container.style.position = pos;
      container.style.left = '0';
      container.style.top = '0';
      if (useFullPage) {
        container.style.width = `${doc.documentElement.scrollWidth ?? 0}px`;
        container.style.height = `${doc.documentElement.scrollHeight ?? 0}px`;
      } else {
        container.style.inset = '0';
      }
      container.style.pointerEvents = 'none';
      container.style.zIndex = '2147483647';
      container.style.overflow = 'hidden';

      for (const item of items) {
        const left = item.box.x + offsetX;
        const top = item.box.y + offsetY;
        const box = doc.createElement('div');
        box.style.position = pos;
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
        box.style.width = `${item.box.width}px`;
        box.style.height = `${item.box.height}px`;
        box.style.border = '1.5px solid rgba(37, 99, 235, 0.88)';
        box.style.borderRadius = '3px';
        box.style.boxSizing = 'border-box';

        const badge = doc.createElement('div');
        badge.textContent = item.label;
        badge.style.position = pos;
        badge.style.left = `${Math.max(0, left - 1)}px`;
        badge.style.top = `${Math.max(0, top - 14)}px`;
        badge.style.background = '#2563eb';
        badge.style.color = '#ffffff';
        badge.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
        badge.style.fontSize = '10px';
        badge.style.fontWeight = '700';
        badge.style.lineHeight = '13px';
        badge.style.padding = '0 3px';
        badge.style.borderRadius = '2px';
        badge.style.boxShadow = '0 1px 2px rgba(0,0,0,0.35)';

        container.appendChild(box);
        container.appendChild(badge);
      }

      doc.documentElement.appendChild(container);
    },
    { overlayId: SOM_OVERLAY_ID, items: marks, useFullPage: fullPage },
  );

  try {
    return await page.screenshot({
      type: 'jpeg',
      quality: options.quality ?? 75,
      fullPage: Boolean(options.fullPage),
      timeout: options.timeout,
    });
  } finally {
    await page.evaluate((overlayId: string) => {
      const doc = (globalThis as unknown as { document?: { getElementById?: (id: string) => { remove?: () => void } | null } }).document;
      doc?.getElementById?.(overlayId)?.remove?.();
    }, SOM_OVERLAY_ID).catch(() => {});
  }
}

/**
 * Resolve a previously observed `@eN` / `eN` reference directly to a live
 * Playwright `ElementHandle` (works across open Shadow DOM without mutating DOM).
 *
 * When a framework re-renders and replaces the underlying DOM node on the same
 * document URL, delegates to the shared recovery closure captured during `observePage()`.
 */
export async function resolveElementRefHandle(
  page: Page,
  rawRefId: string,
): Promise<ElementHandle> {
  const refId = normalizeElementRefId(rawRefId);
  const jsHandle = await page.evaluateHandle(
    ({ symbolKey, id }: { symbolKey: string; id: string }) => {
      type StoredRefRecord = {
        ref?: { deref: () => unknown };
        deref?: () => unknown;
      };
      type RefStore = {
        map?: Map<string, StoredRefRecord>;
        recover?: (entry: StoredRefRecord) => unknown;
      };

      const g = globalThis as unknown as Record<PropertyKey, unknown>;
      const rawStore = g[Symbol.for(symbolKey)] as RefStore | Map<string, StoredRefRecord> | undefined;
      if (!rawStore) return null;

      const map = rawStore instanceof Map ? rawStore : rawStore.map;
      const entry = map?.get(id);
      if (!entry) return null;

      // Fast path: live WeakRef still connected to the DOM.
      const derefFn = entry.ref ?? (typeof entry.deref === 'function' ? entry : undefined);
      const currentEl = derefFn?.deref?.() as { isConnected?: boolean } | undefined;
      if (currentEl && currentEl.isConnected !== false) {
        return currentEl;
      }

      // Deterministic same-URL recovery reusing observePage()'s own DOM helpers.
      if (!(rawStore instanceof Map) && typeof rawStore.recover === 'function') {
        return rawStore.recover(entry);
      }
      return null;
    },
    { symbolKey: XOPC_PAGE_REFS_SYMBOL_KEY, id: refId },
  );

  const element = jsHandle.asElement() as ElementHandle | null;
  if (!element) {
    await jsHandle.dispose().catch(() => {});
    throw new Error(`Element ref "${refId}" is stale or no longer attached to the DOM. Call await page.observe() to refresh refs.`);
  }
  return element;
}

import type { BrowserRiskLevel } from '@xopcai/browser-control-contract';

import {
  DESTRUCTIVE_PATTERN,
  EXTERNAL_EFFECT_PATTERN,
  LINK_EXTERNAL_EFFECT_PATTERN,
  READ_QUERY_BUTTON_PATTERN,
  maxBrowserRisk,
} from '../policy/browser-policy.js';

export interface PointTargetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PointTargetInspection {
  found: boolean;
  tag?: string;
  role?: string;
  name?: string;
  description?: string;
  href?: string;
  inputType?: string;
  disabled?: boolean;
  isInteractive?: boolean;
  isSubmit?: boolean;
  isSensitive?: boolean;
  rect?: PointTargetRect;
  topTag?: string;
  topRole?: string;
  topName?: string;
}

export interface TargetOcclusionCheck {
  connected: boolean;
  occluded: boolean;
  occluderLabel?: string;
}

/**
 * Self-contained browser evaluation script (string form so esbuild/tsx `__name` helpers
 * are never injected into Playwright's page context).
 * Inspects the actual DOM element at viewport `(x, y)` piercing open shadow roots and
 * ignoring xopc overlays. Never reads sensitive input values.
 */
export function buildInspectPointTargetScript(params: {
  x: number;
  y: number;
}): string {
  const payload = JSON.stringify({
    x: Math.round(params.x),
    y: Math.round(params.y),
  });
  return `((params) => {
    const doc = globalThis.document;
    if (!doc || typeof doc.elementsFromPoint !== 'function') return { found: false };
    const x = params.x;
    const y = params.y;

    const isOverlayNode = (el) => {
      let cur = el;
      while (cur) {
        if (
          cur.id === 'xopc-agent-overlay-host'
          || cur.id === '__xopc_som_overlay'
          || cur.id === 'xopc-element-picker-host'
          || (cur.hasAttribute && cur.hasAttribute('data-xopc-overlay'))
        ) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const elementsAtPoint = (root, px, py) => {
      const raw = typeof root.elementsFromPoint === 'function' ? root.elementsFromPoint(px, py) : [];
      const out = [];
      for (const el of raw) {
        if (!el || isOverlayNode(el)) continue;
        if (el.shadowRoot) {
          const inner = elementsAtPoint(el.shadowRoot, px, py);
          for (const child of inner) {
            if (!out.includes(child)) out.push(child);
          }
        }
        if (!out.includes(el)) out.push(el);
      }
      return out;
    };

    const INTERACTIVE_ROLES = new Set([
      'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab',
      'option', 'checkbox', 'radio', 'switch', 'textbox', 'searchbox', 'combobox',
      'spinbutton', 'slider', 'treeitem',
    ]);

    const isInteractiveEl = (el) => {
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'button' || tag === 'select' || tag === 'textarea' || tag === 'summary') return true;
      if (tag === 'a' && el.hasAttribute('href')) return true;
      if (tag === 'input' && String(el.type || '').toLowerCase() !== 'hidden') return true;
      const role = String(el.getAttribute('role') || '').trim().toLowerCase();
      if (role && INTERACTIVE_ROLES.has(role)) return true;
      if (el.isContentEditable === true) return true;
      if (el.hasAttribute('onclick')) return true;
      const tabIndex = el.getAttribute('tabindex');
      if (tabIndex !== null && Number.parseInt(tabIndex, 10) >= 0) return true;
      return false;
    };

    const inferRole = (el) => {
      const explicit = String(el.getAttribute('role') || '').trim().toLowerCase();
      if (explicit) return explicit;
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'button') return 'button';
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'select') return 'combobox';
      if (tag === 'input') {
        const t = String(el.type || 'text').toLowerCase();
        if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'button';
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'search') return 'searchbox';
        return 'textbox';
      }
      return tag;
    };

    const SENSITIVE_RE = /(?:password|passcode|passwd|otp|mfa|pin|cvv|csc|credit.?card|card.?number|cc-number|cc-csc|secret|token|密码|验证码|口令|安全码|银行卡)/i;

    const isSensitiveEl = (el) => {
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'input') {
        const type = String(el.type || '').toLowerCase();
        if (type === 'password') return true;
        const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
        if (/(?:password|cc-|one-time-code)/.test(ac)) return true;
        const hint = [el.name || '', el.id || '', el.getAttribute('aria-label') || '', el.placeholder || ''].join(' ');
        if (SENSITIVE_RE.test(hint)) return true;
      }
      return false;
    };

    const isSubmitEl = (el) => {
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'input') {
        const t = String(el.type || '').toLowerCase();
        return t === 'submit' || t === 'image';
      }
      if (tag === 'button') {
        const t = String(el.getAttribute('type') || '').toLowerCase();
        if (t === 'submit') return true;
        if (!t && el.closest && el.closest('form')) return true;
      }
      return false;
    };

    const cleanText = (raw, maxLen) => {
      if (!raw) return '';
      return String(raw).replace(/\\s+/g, ' ').trim().slice(0, maxLen || 120);
    };

    const readAccessibleName = (el) => {
      const ariaLabel = cleanText(el.getAttribute('aria-label'));
      if (ariaLabel) return ariaLabel;
      const labelledBy = cleanText(el.getAttribute('aria-labelledby'));
      if (labelledBy) {
        const parts = labelledBy
          .split(/\\s+/)
          .map((id) => cleanText(doc.getElementById(id)?.textContent))
          .filter(Boolean);
        if (parts.length) return parts.join(' ').slice(0, 120);
      }
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'input') {
        const type = String(el.type || 'text').toLowerCase();
        if (type === 'submit' || type === 'button' || type === 'reset') {
          const btnVal = cleanText(el.value);
          if (btnVal) return btnVal;
        }
        if (el.id) {
          const esc = globalThis.CSS && typeof globalThis.CSS.escape === 'function' ? globalThis.CSS.escape(el.id) : el.id;
          const lbl = doc.querySelector('label[for="' + esc + '"]');
          const lblText = cleanText(lbl?.textContent);
          if (lblText) return lblText;
        }
        const placeholder = cleanText(el.placeholder);
        if (placeholder) return placeholder;
        return cleanText(el.getAttribute('title') || el.name);
      }
      if (tag === 'img') return cleanText(el.getAttribute('alt') || el.getAttribute('title'));
      const text = cleanText(el.textContent);
      if (text) return text;
      const imgAlt = cleanText(el.querySelector && el.querySelector('img[alt]')?.getAttribute('alt'));
      if (imgAlt) return imgAlt;
      const svgTitle = cleanText(el.querySelector && el.querySelector('svg title')?.textContent);
      if (svgTitle) return svgTitle;
      return cleanText(el.getAttribute('title'));
    };

    const stack = elementsAtPoint(doc, x, y);
    if (!stack.length) return { found: false };

    const topEl = stack[0];
    let resolved = topEl;
    let interactive = isInteractiveEl(topEl);
    if (!interactive) {
      let cur = topEl.parentElement;
      for (let depth = 0; cur && depth < 6; depth += 1) {
        if (isOverlayNode(cur)) break;
        if (isInteractiveEl(cur)) {
          resolved = cur;
          interactive = true;
          break;
        }
        cur = cur.parentElement;
      }
    }

    const r = resolved.getBoundingClientRect();
    const tag = String(resolved.tagName || '').toLowerCase();
    const role = inferRole(resolved);
    const name = readAccessibleName(resolved);
    const description = cleanText(resolved.getAttribute('title') || resolved.getAttribute('aria-description'));
    const href = tag === 'a' ? (resolved.href || resolved.getAttribute('href') || undefined) : undefined;
    const inputType = tag === 'input' ? String(resolved.type || 'text').toLowerCase() : undefined;
    const disabled = Boolean(resolved.disabled || resolved.getAttribute('aria-disabled') === 'true');
    const topTag = String(topEl.tagName || '').toLowerCase();
    const topRole = inferRole(topEl);
    const topName = readAccessibleName(topEl);

    return {
      found: true,
      tag,
      role,
      ...(name ? { name } : {}),
      ...(description && description !== name ? { description } : {}),
      ...(href ? { href } : {}),
      ...(inputType ? { inputType } : {}),
      ...(disabled ? { disabled: true } : {}),
      isInteractive: interactive,
      ...(isSubmitEl(resolved) ? { isSubmit: true } : {}),
      ...(isSensitiveEl(resolved) ? { isSensitive: true } : {}),
      rect: {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
      ...(topEl !== resolved ? { topTag, topRole, ...(topName ? { topName } : {}) } : {}),
    };
  })(${payload})`;
}

/**
 * Classifies the risk of clicking `(x, y)` using the ACTUAL DOM element found at
 * the landing point, taking the strict maximum over the model's claimed risk so a
 * coordinate click can never downgrade a destructive/payment click.
 */
export function classifyGroundedPointRisk(
  claimedRisk: BrowserRiskLevel,
  inspection?: PointTargetInspection | null,
): BrowserRiskLevel {
  if (!inspection?.found) return claimedRisk;
  let grounded: BrowserRiskLevel = 'draft';
  const label = `${inspection.role ?? ''} ${inspection.name ?? ''} ${inspection.description ?? ''}`.trim();

  if (inspection.isSensitive) {
    grounded = 'sensitive';
  } else if (DESTRUCTIVE_PATTERN.test(label)) {
    grounded = 'destructive';
  } else if (inspection.role === 'link') {
    grounded = LINK_EXTERNAL_EFFECT_PATTERN.test(label) ? 'external_effect' : 'read';
  } else if (inspection.isSubmit) {
    // Fail-closed: an unlabelled submit control is always treated as external_effect.
    if (!inspection.name?.trim()) {
      grounded = 'external_effect';
    } else if (READ_QUERY_BUTTON_PATTERN.test(inspection.name)) {
      grounded = 'draft';
    } else {
      grounded = 'external_effect';
    }
  } else if (EXTERNAL_EFFECT_PATTERN.test(label)) {
    grounded = 'external_effect';
  }

  return maxBrowserRisk(claimedRisk, grounded);
}

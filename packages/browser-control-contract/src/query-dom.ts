import { redactBrowserUrl } from './url-redact.js';

export interface QueryDomScriptOptions {
  selector: string;
  fields?: Record<string, string>;
  limit?: number;
}

export interface RawQueryDomEvalResult {
  error?: string;
  url: string;
  title: string;
  totalMatched: number;
  items: Array<Record<string, string>>;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_FIELDS = 12;

/**
 * Normalize and bound `query_dom` parameters before sending into the page context.
 */
export function normalizeQueryDomOptions(opts: QueryDomScriptOptions): {
  selector: string;
  fields: Record<string, string>;
  limit: number;
} | { error: string } {
  const selector = typeof opts.selector === 'string' ? opts.selector.trim() : '';
  if (!selector) return { error: 'query_dom requires a non-empty CSS selector.' };
  if (selector.length > 400) return { error: 'query_dom selector exceeds 400 characters.' };

  const rawLimit = typeof opts.limit === 'number' && Number.isFinite(opts.limit)
    ? Math.trunc(opts.limit)
    : DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(MAX_LIMIT, rawLimit));

  const fields: Record<string, string> = {};
  if (opts.fields && typeof opts.fields === 'object' && !Array.isArray(opts.fields)) {
    const entries = Object.entries(opts.fields).slice(0, MAX_FIELDS);
    for (const [k, v] of entries) {
      const key = String(k).trim().slice(0, 64);
      const spec = typeof v === 'string' ? v.trim().slice(0, 300) : '';
      if (key && spec) fields[key] = spec;
    }
  }
  if (Object.keys(fields).length === 0) {
    fields.text = '.';
  }
  return { selector, fields, limit };
}

/**
 * Build a self-contained, read-only page-side script for structured DOM querying.
 * Used identically by PlaywrightDriver and ElectronManagedBrowserExecutor.
 */
export function buildQueryDomScript(opts: {
  selector: string;
  fields: Record<string, string>;
  limit: number;
}): string {
  const payload = JSON.stringify(opts);
  return `(() => {
    const cfg = ${payload};
    const SENSITIVE_FIELD_RE = /pass(?:word|wd)?|secret|token|otp|cvv|cvc|ssn|credit.?card|card.?num/i;
    function norm(val, maxLen) {
      return String(val ?? '').replace(/\\s+/g, ' ').trim().slice(0, maxLen || 400);
    }
    function isSensitiveEl(el) {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName;
      if (tag === 'INPUT') {
        const type = String(el.getAttribute('type') || '').toLowerCase();
        if (type === 'password') return true;
      }
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        const hint = [
          el.getAttribute('name'),
          el.getAttribute('id'),
          el.getAttribute('autocomplete'),
          el.getAttribute('aria-label'),
        ].filter(Boolean).join(' ');
        if (SENSITIVE_FIELD_RE.test(hint)) return true;
      }
      return false;
    }
    function isVisible(el) {
      if (!el || !el.isConnected) return false;
      if (
        el.id === 'xopc-managed-agent-pill'
        || el.id === 'xopc-som-overlay'
        || el.id === 'xopc-agent-overlay-host'
        || el.id === 'xopc-element-picker-host'
      ) return false;
      if (el.closest && el.closest('#xopc-managed-agent-pill, #xopc-som-overlay, #xopc-agent-overlay-host, #xopc-element-picker-host, script, style, noscript')) return false;
      const tag = el.tagName;
      if (tag === 'META' || tag === 'OPTION') return true;
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
      const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      return !rect || (rect.width > 0 && rect.height > 0);
    }
    function readText(el) {
      if (!el) return '';
      if (isSensitiveEl(el)) return '[REDACTED]';
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        return norm(el.value || el.getAttribute('value') || '', 400);
      }
      let txt = norm(el.innerText || el.textContent || '', 500);
      const ratingNodes = el.querySelectorAll ? el.querySelectorAll('[role="img"][aria-label]') : [];
      const extras = [];
      for (const node of ratingNodes) {
        const lbl = norm(node.getAttribute('aria-label'), 80);
        if (lbl && /\\d|star|rating|星|分/i.test(lbl) && !txt.includes(lbl)) {
          extras.push(lbl);
          if (extras.length >= 3) break;
        }
      }
      if (extras.length > 0) {
        txt = norm((txt ? txt + ' ' : '') + '[' + extras.join(', ') + ']', 500);
      }
      if (!txt) {
        const aria = norm(el.getAttribute && el.getAttribute('aria-label'), 300);
        if (aria) txt = aria;
      }
      return txt;
    }
    function readAttr(el, attr) {
      if (!el || !attr) return '';
      const lower = attr.toLowerCase();
      if (isSensitiveEl(el) && (lower === 'value' || lower === 'data-value')) return '[REDACTED]';
      if (lower === 'value' && ('value' in el)) return norm(el.value, 400);
      const raw = el.getAttribute ? el.getAttribute(attr) : '';
      if (raw == null) return '';
      if (lower === 'href' || lower === 'src') {
        const trimmed = String(raw).trim();
        if (!trimmed || /^javascript:/i.test(trimmed) || /^data:/i.test(trimmed)) return '';
        try {
          const resolved = new URL(trimmed, window.location.href);
          if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
            return resolved.href.slice(0, 1024);
          }
        } catch {}
      }
      return norm(raw, 400);
    }
    function evalField(root, spec) {
      if (!spec || spec === '.') return readText(root);
      const atIdx = spec.lastIndexOf('@');
      if (atIdx === 0) {
        return readAttr(root, spec.slice(1).trim());
      }
      if (atIdx > 0) {
        const subSel = spec.slice(0, atIdx).trim();
        const attr = spec.slice(atIdx + 1).trim();
        let target = null;
        try { target = subSel ? root.querySelector(subSel) : root; } catch { return ''; }
        return readAttr(target, attr);
      }
      let target = null;
      try { target = root.querySelector(spec); } catch { return ''; }
      return readText(target);
    }

    let matched;
    try {
      matched = Array.from(document.querySelectorAll(cfg.selector));
    } catch (err) {
      return {
        error: 'Invalid CSS selector: ' + (err && err.message ? err.message : String(err)),
        url: window.location.href,
        title: document.title || '',
        totalMatched: 0,
        items: [],
      };
    }

    const visible = matched.filter(isVisible);
    const items = [];
    const fieldEntries = Object.entries(cfg.fields);
    for (const el of visible) {
      if (items.length >= cfg.limit) break;
      const row = {};
      for (const [key, spec] of fieldEntries) {
        row[key] = evalField(el, spec);
      }
      const refEl = el.getAttribute('data-xopc-ref')
        ? el
        : (el.querySelector && el.querySelector('[data-xopc-ref]')) || (el.closest && el.closest('[data-xopc-ref]'));
      const ref = refEl && refEl.getAttribute ? refEl.getAttribute('data-xopc-ref') : '';
      if (ref && !('ref' in row)) row.ref = ref;
      items.push(row);
    }

    return {
      url: window.location.href,
      title: document.title || '',
      totalMatched: visible.length,
      items,
    };
  })()`;
}

/**
 * Post-process raw page-side `query_dom` rows on the host side to ensure all URLs are redacted.
 */
export function sanitizeQueryDomItems(items: Array<Record<string, string>>): Array<Record<string, string>> {
  return items.map((row) => {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) {
      const str = typeof v === 'string' ? v : String(v ?? '');
      if (/^https?:\/\//i.test(str)) {
        clean[k] = redactBrowserUrl(str);
      } else {
        clean[k] = str;
      }
    }
    return clean;
  });
}

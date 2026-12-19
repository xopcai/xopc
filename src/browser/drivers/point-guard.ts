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

export interface PointNearbyMatch {
  name: string;
  role?: string;
  cx: number;
  cy: number;
  distancePx: number;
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
  nearbyMatch?: PointNearbyMatch;
}

export interface RefusedVisualClickSpot {
  x: number;
  y: number;
  actualLabel: string;
  documentId?: string;
  at: number;
}

export type CheckedClickDecision =
  | {
      decision: 'allow';
      x: number;
      y: number;
      snapped?: boolean;
      overrideRepeat?: boolean;
      actualLabel?: string;
    }
  | {
      decision: 'refuse_mismatch';
      actualLabel: string;
      message: string;
      nearbyMatch?: PointNearbyMatch;
    };

export interface TargetOcclusionCheck {
  connected: boolean;
  occluded: boolean;
  occluderLabel?: string;
}

const MAX_SAFE_SNAP_PX = 24;
const REPEAT_OVERRIDE_WINDOW_MS = 60_000;

const GENERIC_UI_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'for', 'and', 'or', 'with',
  'button', 'btn', 'link', 'icon', 'tab', 'menu', 'item', 'option', 'field',
  'input', 'box', 'checkbox', 'radio', 'switch', 'control', 'element', 'area',
  'click', 'press', 'tap', 'select', 'top', 'bottom', 'left', 'right', 'upper',
  'lower', 'center', 'middle', 'first', 'second', 'third', 'next', 'blue', 'red',
  'green', 'white', 'black', 'gray', 'grey', 'primary', 'secondary',
  '按钮', '链接', '图标', '标签', '菜单', '选项', '输入框', '复选框', '开关', '控件',
  '点击', '按下', '选择', '顶部', '底部', '左侧', '右侧', '左边', '右边', '上方', '下方',
  '中间', '蓝色', '红色', '绿色', '白色', '黑色', '灰色', '的', '个', '这', '那',
]);

/**
 * Self-contained browser evaluation script (string form so esbuild/tsx `__name` helpers
 * are never injected into Playwright's page context).
 * Inspects the actual DOM element at viewport `(x, y)` piercing open shadow roots and
 * ignoring xopc overlays. Never reads sensitive input values.
 */
export function buildInspectPointTargetScript(params: {
  x: number;
  y: number;
  targetHint?: string;
}): string {
  const payload = JSON.stringify({
    x: Math.round(params.x),
    y: Math.round(params.y),
    targetHint: typeof params.targetHint === 'string' ? params.targetHint.trim().slice(0, 160) : '',
  });
  return `((params) => {
    const doc = globalThis.document;
    if (!doc || typeof doc.elementsFromPoint !== 'function') return { found: false };
    const x = params.x;
    const y = params.y;
    const targetHint = params.targetHint || '';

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

    let nearbyMatch;
    if (targetHint) {
      const hintLower = targetHint.toLowerCase();
      const candidates = Array.from(
        doc.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"]'),
      ).slice(0, 120);
      let best;
      for (const cand of candidates) {
        if (cand === resolved || isOverlayNode(cand)) continue;
        const cr = cand.getBoundingClientRect();
        if (cr.width < 4 || cr.height < 4) continue;
        const cx = cr.left + cr.width / 2;
        const cy = cr.top + cr.height / 2;
        const dist = Math.hypot(cx - x, cy - y);
        if (dist > 180) continue;
        const cname = readAccessibleName(cand);
        if (!cname) continue;
        const cnameLower = cname.toLowerCase();
        if (cnameLower === hintLower || cnameLower.includes(hintLower) || hintLower.includes(cnameLower)) {
          if (!best || dist < best.distancePx) {
            best = {
              name: cname,
              role: inferRole(cand),
              cx: Math.round(cx),
              cy: Math.round(cy),
              distancePx: Math.round(dist),
            };
          }
        }
      }
      nearbyMatch = best;
    }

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
      ...(nearbyMatch ? { nearbyMatch } : {}),
    };
  })(${payload})`;
}

/**
 * Classifies the risk of clicking `(x, y)` using the ACTUAL DOM element found at
 * the landing point, taking the strict maximum over the model's claimed risk so a
 * vague description like "bottom button" can never downgrade a destructive/payment click.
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

function extractSemanticTokens(raw?: string): string[] {
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const tokens = new Set<string>();
  for (const word of lower.match(/[a-z0-9]+/g) ?? []) {
    if (word.length >= 2 && !GENERIC_UI_STOPWORDS.has(word)) {
      tokens.add(word);
    }
  }
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      if (!GENERIC_UI_STOPWORDS.has(run)) tokens.add(run);
      continue;
    }
    if (!GENERIC_UI_STOPWORDS.has(run)) tokens.add(run);
    for (let i = 0; i < run.length - 1; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (!GENERIC_UI_STOPWORDS.has(bigram)) tokens.add(bigram);
    }
  }
  return [...tokens];
}

function hasSemanticOverlap(targetTokens: string[], actualTokens: string[], targetRaw: string, actualRaw: string): boolean {
  if (!targetTokens.length || !actualTokens.length) return true;
  const targetLower = targetRaw.toLowerCase();
  const actualLower = actualRaw.toLowerCase();
  if (actualLower.length >= 2 && (targetLower.includes(actualLower) || actualLower.includes(targetLower))) {
    return true;
  }
  const actualSet = new Set(actualTokens);
  for (const tok of targetTokens) {
    if (actualSet.has(tok)) return true;
    for (const act of actualTokens) {
      if (tok.length >= 3 && act.length >= 3 && (tok.startsWith(act) || act.startsWith(tok))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checked Click gate for visual clicks:
 * - Refuses ONCE when `(x, y)` lands on a clearly different named interactive control
 *   than `targetDescription`, reporting what is actually under the cursor (and nearby match if found).
 * - Never shifts destructive/sensitive targets > 24px (or at all on mismatch).
 * - Allows a deliberate 2nd attempt on the same spot within 60s (still subject to grounded risk/policy).
 */
export function evaluateCheckedClick(params: {
  targetDescription: string;
  inspection?: PointTargetInspection | null;
  x: number;
  y: number;
  risk: BrowserRiskLevel;
  documentId?: string;
  lastRefusedSpot?: RefusedVisualClickSpot;
  now?: number;
}): CheckedClickDecision {
  const { targetDescription, inspection, x, y, risk, documentId, lastRefusedSpot, now = Date.now() } = params;
  if (!inspection?.found || !inspection.isInteractive) {
    return { decision: 'allow', x, y };
  }
  const actualName = inspection.name?.trim() || '';
  const actualLabel = [inspection.role, actualName ? `"${actualName}"` : ''].filter(Boolean).join(' ') || inspection.tag || 'element';
  if (!actualName) {
    return { decision: 'allow', x, y, actualLabel };
  }

  const targetTokens = extractSemanticTokens(targetDescription);
  const actualTokens = extractSemanticTokens(`${actualName} ${inspection.description ?? ''}`);
  if (!targetTokens.length || !actualTokens.length) {
    return { decision: 'allow', x, y, actualLabel };
  }

  if (hasSemanticOverlap(targetTokens, actualTokens, targetDescription, actualName)) {
    // Gentle center snap within <=24px for compact matching non-destructive controls.
    if (
      inspection.rect
      && risk !== 'destructive'
      && risk !== 'sensitive'
      && inspection.rect.width > 0
      && inspection.rect.height > 0
      && inspection.rect.width <= 260
      && inspection.rect.height <= 90
    ) {
      const cx = Math.round(inspection.rect.x + inspection.rect.width / 2);
      const cy = Math.round(inspection.rect.y + inspection.rect.height / 2);
      if (Math.hypot(cx - x, cy - y) <= MAX_SAFE_SNAP_PX) {
        return { decision: 'allow', x: cx, y: cy, snapped: cx !== x || cy !== y, actualLabel };
      }
    }
    return { decision: 'allow', x, y, actualLabel };
  }

  // If a unique nearby match is within 24px and BOTH the current risk and the nearby control itself are non-consequential, snap safely to it.
  if (
    inspection.nearbyMatch
    && inspection.nearbyMatch.distancePx <= MAX_SAFE_SNAP_PX
    && risk !== 'external_effect'
    && risk !== 'destructive'
    && risk !== 'sensitive'
  ) {
    const nearbyRisk = classifyGroundedPointRisk('draft', {
      found: true,
      role: inspection.nearbyMatch.role,
      name: inspection.nearbyMatch.name,
      isInteractive: true,
    });
    if (nearbyRisk === 'read' || nearbyRisk === 'draft') {
      return {
        decision: 'allow',
        x: inspection.nearbyMatch.cx,
        y: inspection.nearbyMatch.cy,
        snapped: true,
        actualLabel: [inspection.nearbyMatch.role, `"${inspection.nearbyMatch.name}"`].filter(Boolean).join(' '),
      };
    }
  }

  // Allow a deliberate retry at the same spot on the same document & element after a prior mismatch refusal.
  if (
    lastRefusedSpot
    && now - lastRefusedSpot.at <= REPEAT_OVERRIDE_WINDOW_MS
    && (!documentId || !lastRefusedSpot.documentId || lastRefusedSpot.documentId === documentId)
    && lastRefusedSpot.actualLabel === actualLabel
    && Math.hypot(x - lastRefusedSpot.x, y - lastRefusedSpot.y) <= MAX_SAFE_SNAP_PX
  ) {
    return { decision: 'allow', x, y, overrideRepeat: true, actualLabel };
  }

  const nearbyHint = inspection.nearbyMatch
    ? ` Nearby matching control: ${inspection.nearbyMatch.role ?? 'element'} "${inspection.nearbyMatch.name}" at (${inspection.nearbyMatch.cx}, ${inspection.nearbyMatch.cy}).`
    : '';

  return {
    decision: 'refuse_mismatch',
    actualLabel,
    nearbyMatch: inspection.nearbyMatch,
    message: `Checked click paused: aimed at (${Math.round(x)}, ${Math.round(y)}) for "${targetDescription}", but the element actually at that point is ${actualLabel}.${nearbyHint} Re-observe or use a DOM ref to avoid misclicking, or retry the same coordinates if that element is genuinely intended.`,
  };
}

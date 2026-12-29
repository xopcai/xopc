import { createHash } from 'node:crypto';
import type { Page } from 'playwright-core';
import { redactBrowserUrl } from '@xopcai/browser-control-contract';

import {
  BROWSER_SCREENSHOT_FILE_PREFIX,
  pruneExpiredLocalBrowserScreenshots,
} from '../../media/blob-storage.js';
import { recordConversationBrowserScreenshotUri } from '../../media/session-references.js';
import { saveMediaBuffer } from '../../media/store.js';
import type { BrowserProtectedState } from '../protected-state.js';
import { isProtectedPaymentUrl } from '../url-policy.js';

export const MAX_SAVED_SCREENSHOTS_PER_SCRIPT = 2;
export const MAX_SAVED_SCREENSHOTS_PER_RUN = 8;
export const MAX_SAVED_SCREENSHOT_BYTES = 2 * 1024 * 1024;
export const MAX_FULLPAGE_HEIGHT_PX = 8_000;
export const DEFAULT_SAVED_SCREENSHOT_TIMEOUT_MS = 10_000;

const MAX_LABEL_CHARS = 80;
const REDACT_STYLE_ID = '__xopc_screenshot_redact_mask__';

const SENSITIVE_SCREENSHOT_PATH_PATTERNS = [
  /\/(?:oauth2?|sso|saml|oidc)\/(?:authorize|callback|consent|token)(?:\/|$)/i,
  /\/(?:2fa|mfa|totp|otp|two-factor|verify-code|security-key|passkey)(?:\/|$)/i,
  /\/(?:reset-password|change-password|update-password|forgot-password|password-reset)(?:\/|$)/i,
  /\/(?:payment-methods?|add-card|credit-card|bank-account|wire-transfer|cashier)(?:\/|$)/i,
];

const BLOCKED_INTERNAL_PROTOCOLS = new Set([
  'chrome:',
  'chrome-extension:',
  'edge:',
  'file:',
  'devtools:',
]);

/** Known hosted payment-card / wallet iframe origins that embed sensitive inputs cross-origin. */
const SENSITIVE_EMBEDDED_IFRAME_HOSTS = [
  'js.stripe.com',
  'elements.stripe.com',
  'checkout.stripe.com',
  'assets.braintreegateway.com',
  'pay.google.com',
  'applepay.cdn-apple.com',
  'checkoutshopper-live.adyen.com',
  'checkoutshopper-test.adyen.com',
  'js.squareup.com',
  'web.squarecdn.com',
  'pci-connect.squareup.com',
  'checkout.paypal.com',
  'www.paypal.com',
  'cashier.alipay.com',
  'pay.weixin.qq.com',
];

function isSensitiveEmbeddedIframeUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === 'about:blank' || trimmed.startsWith('about:')) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (SENSITIVE_EMBEDDED_IFRAME_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      return true;
    }
    return isProtectedPaymentUrl(trimmed)
      || SENSITIVE_SCREENSHOT_PATH_PATTERNS.some((pattern) => pattern.test(parsed.pathname));
  } catch {
    return false;
  }
}

export interface SavedBrowserScreenshot {
  id: string;
  uri: string;
  path: string;
  name: string;
  label: string;
  mimeType: 'image/jpeg';
  size: number;
  sha256: string;
  url: string;
  title?: string;
  fullPage: boolean;
  savedAt: number;
}

export type ScreenshotSafetyDecision =
  | { allowed: true }
  | { allowed: false; code: string; reason: string };

/** Check whether a URL is too sensitive to persist as a user-facing screenshot. */
export function checkSensitiveScreenshotUrl(rawUrl: string): ScreenshotSafetyDecision {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === 'about:blank') {
    return { allowed: true };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      allowed: false,
      code: 'SENSITIVE_URL_INVALID',
      reason: 'Cannot persist screenshot for an invalid or opaque page URL.',
    };
  }

  if (BLOCKED_INTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return {
      allowed: false,
      code: 'INTERNAL_PAGE_BLOCKED',
      reason: `Cannot persist screenshot of browser internal page (${parsed.protocol}).`,
    };
  }

  if (isProtectedPaymentUrl(trimmed)) {
    return {
      allowed: false,
      code: 'PAYMENT_PAGE_BLOCKED',
      reason: 'Cannot persist screenshot on a payment or checkout confirmation page. Use await user.takeover({ category: "payment", reason: "..." }) instead.',
    };
  }

  if (SENSITIVE_SCREENSHOT_PATH_PATTERNS.some((pattern) => pattern.test(parsed.pathname))) {
    return {
      allowed: false,
      code: 'SENSITIVE_AUTH_PATH_BLOCKED',
      reason: 'Cannot persist screenshot on a sensitive authentication, password, MFA, or payment-method page. Use await user.takeover(...) if human input is needed.',
    };
  }

  return { allowed: true };
}

/**
 * Inspect visible form controls on the active page before persisting a screenshot.
 * Fails closed when a password, credit card, or OTP/2FA input is filled or focused.
 */
const DOM_SENSITIVE_PROBE_SCRIPT = `(() => {
  const doc = globalThis.document;
  if (!doc) return null;
  const isVisible = (el) => {
    if (el.hidden) return false;
    const style = globalThis.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity || '1') === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const CC_AUTOCOMPLETE_RE = /\\bcc-(?:number|csc|exp|exp-month|exp-year)\\b/i;
  const CC_ATTR_RE = /(?:card[-_]?number|cardno|cvv|cvc|csc|security[-_]?code|\\bpan\\b)/i;
  const OTP_ATTR_RE = /(?:^|[-_])(otp|totp|2fa|mfa|smscode|verifycode|authcode)(?:$|[-_])/i;

  const deepActiveElement = (root) => {
    let cur = root && root.activeElement ? root.activeElement : null;
    while (cur && cur.shadowRoot && cur.shadowRoot.activeElement) {
      cur = cur.shadowRoot.activeElement;
    }
    return cur;
  };

  const collectInputs = (root, out, depth) => {
    if (!root || depth > 8) return;
    const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const node of nodes) {
      const tag = node.tagName ? node.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea') {
        out.push(node);
      }
      if (node.shadowRoot) {
        collectInputs(node.shadowRoot, out, depth + 1);
      }
    }
  };

  const active = deepActiveElement(doc);
  const inputs = [];
  collectInputs(doc, inputs, 0);

  for (const input of inputs) {
    if (!isVisible(input)) continue;
    const type = (input.type || '').toLowerCase();
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    const meta = (input.name || '') + ' ' + (input.id || '');
    const hasValue = typeof input.value === 'string' && input.value.trim().length > 0;
    const isFocused = active === input;

    if (type === 'password' && (hasValue || isFocused)) {
      return { code: 'PASSWORD_INPUT_ACTIVE', detail: 'a filled or focused password input' };
    }
    if ((CC_AUTOCOMPLETE_RE.test(autocomplete) || CC_ATTR_RE.test(meta)) && (hasValue || isFocused)) {
      return { code: 'PAYMENT_CARD_INPUT_ACTIVE', detail: 'a filled or focused payment card input' };
    }
    if ((autocomplete.includes('one-time-code') || OTP_ATTR_RE.test(meta)) && (hasValue || isFocused)) {
      return { code: 'OTP_INPUT_ACTIVE', detail: 'a filled or focused verification code (OTP/2FA) input' };
    }
  }
  return null;
})()`;

/**
 * Inspect visible form controls across the main frame, child iframes, and open
 * Shadow DOM trees before persisting a screenshot. Fails closed when a password,
 * payment card, or OTP/2FA input is filled or focused, or when a known hosted
 * payment/auth iframe is embedded on the page.
 */
export async function inspectSensitiveDomForScreenshot(page: Page): Promise<ScreenshotSafetyDecision> {
  try {
    const mainFrame = page.mainFrame();
    const frames = page.frames();

    for (const frame of frames) {
      if (frame.isDetached()) continue;
      if (frame !== mainFrame) {
        const frameUrl = frame.url();
        if (isSensitiveEmbeddedIframeUrl(frameUrl)) {
          return {
            allowed: false,
            code: 'SENSITIVE_IFRAME_EMBEDDED',
            reason: 'Blocked saving screenshot because the page embeds a sensitive payment or authentication iframe. Use await user.takeover(...) instead.',
          };
        }
      }

      try {
        const signal = await frame.evaluate(DOM_SENSITIVE_PROBE_SCRIPT) as { code: string; detail: string } | null;
        if (signal) {
          return {
            allowed: false,
            code: signal.code,
            reason: `Blocked saving screenshot because the page contains ${signal.detail}. Use await user.takeover(...) for credential, OTP, or payment entry instead.`,
          };
        }
      } catch {
        // Main frame inspection must succeed (fail closed); detached/opaque third-party
        // child frames already passed URL inspection above.
        if (frame === mainFrame) {
          return {
            allowed: false,
            code: 'DOM_INSPECTION_FAILED',
            reason: 'Blocked saving screenshot because the page DOM could not be verified as free of sensitive inputs.',
          };
        }
      }
    }
    return { allowed: true };
  } catch {
    return {
      allowed: false,
      code: 'DOM_INSPECTION_FAILED',
      reason: 'Blocked saving screenshot because the page DOM could not be verified as free of sensitive inputs.',
    };
  }
}

/**
 * Temporarily blurs sensitive form fields (password, credit-card, OTP, or explicitly
 * marked sensitive elements) across the main frame, child frames, and open Shadow DOM
 * roots while capturing a user-facing screenshot, then restores.
 */
export async function withTemporaryScreenshotRedactionMask<T>(
  page: Page,
  capture: () => Promise<T>,
): Promise<T> {
  const styleCss = [
    'input[type="password"],',
    'input[autocomplete*="cc-"],',
    'input[autocomplete="one-time-code"],',
    '[data-xopc-sensitive],',
    '[data-sensitive] {',
    '  filter: blur(12px) !important;',
    '  color: transparent !important;',
    '  text-shadow: 0 0 12px rgba(0, 0, 0, 0.85) !important;',
    '}',
  ].join('\n');

  const injectScript = `((id, css) => {
    const injectIntoRoot = (root, depth) => {
      if (!root || depth > 8) return false;
      let applied = false;
      try {
        const target = root.head || root.documentElement || root;
        const existing = root.getElementById ? root.getElementById(id) : root.querySelector?.('#' + id);
        if (!existing && target && typeof target.appendChild === 'function') {
          const doc = root.ownerDocument || globalThis.document;
          const style = doc.createElement('style');
          style.id = id;
          style.textContent = css;
          target.appendChild(style);
          applied = true;
        }
      } catch {}
      const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const node of nodes) {
        if (node.shadowRoot) {
          if (injectIntoRoot(node.shadowRoot, depth + 1)) applied = true;
        }
      }
      return applied;
    };
    return globalThis.document ? injectIntoRoot(globalThis.document, 0) : false;
  })(${JSON.stringify(REDACT_STYLE_ID)}, ${JSON.stringify(styleCss)})`;

  const removeScript = `((id) => {
    const removeFromRoot = (root, depth) => {
      if (!root || depth > 8) return;
      try {
        const el = root.getElementById ? root.getElementById(id) : root.querySelector?.('#' + id);
        el?.remove();
      } catch {}
      const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const node of nodes) {
        if (node.shadowRoot) removeFromRoot(node.shadowRoot, depth + 1);
      }
    };
    if (globalThis.document) removeFromRoot(globalThis.document, 0);
  })(${JSON.stringify(REDACT_STYLE_ID)})`;

  const maskedFrames: ReturnType<Page['frames']> = [];
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue;
    try {
      const ok = Boolean(await frame.evaluate(injectScript));
      if (ok) maskedFrames.push(frame);
    } catch {
      // Best-effort per frame (strict CSP or closed frame).
    }
  }

  try {
    return await capture();
  } finally {
    for (const frame of maskedFrames) {
      if (frame.isDetached()) continue;
      await frame.evaluate(removeScript).catch(() => {});
    }
  }
}

/**
 * Capture a JPEG screenshot with bounded fullPage height and byte-size budget
 * so infinite-scroll pages cannot trigger OOM or oversized artifacts.
 */
export async function captureBoundedJpegScreenshot(
  page: Page,
  options: {
    quality: number;
    fullPage: boolean;
    timeoutMs: number;
    maxBytes?: number;
  },
): Promise<{ buffer: Buffer; fullPageApplied: boolean }> {
  const maxBytes = options.maxBytes ?? MAX_SAVED_SCREENSHOT_BYTES;
  let fullPageApplied = options.fullPage;
  let clip: { x: number; y: number; width: number; height: number } | undefined;

  if (options.fullPage) {
    try {
      const dims = await page.evaluate(`(() => {
        const doc = globalThis.document?.documentElement;
        const body = globalThis.document?.body;
        const win = globalThis.window;
        const scrollHeight = Math.max(doc?.scrollHeight ?? 0, body?.scrollHeight ?? 0, win?.innerHeight || 0);
        const viewportWidth = Math.max(win?.innerWidth || 0, doc?.clientWidth ?? 0, 1);
        return { scrollHeight, viewportWidth };
      })()`) as { scrollHeight: number; viewportWidth: number };
      if (dims.scrollHeight > MAX_FULLPAGE_HEIGHT_PX) {
        fullPageApplied = false;
        clip = { x: 0, y: 0, width: dims.viewportWidth, height: MAX_FULLPAGE_HEIGHT_PX };
      }
    } catch {
      fullPageApplied = false;
    }
  }

  const take = (q: number) =>
    page.screenshot({
      type: 'jpeg',
      quality: q,
      ...(clip ? { clip } : { fullPage: fullPageApplied }),
      timeout: options.timeoutMs,
    });

  let buffer = await take(options.quality);
  if (buffer.byteLength > maxBytes && options.quality > 55) {
    buffer = await take(55);
  }
  if (buffer.byteLength > maxBytes) {
    throw new Error(
      `Screenshot exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit (${buffer.byteLength} bytes). Try capturing the viewport without fullPage.`,
    );
  }

  return { buffer, fullPageApplied };
}

export function sanitizeScreenshotLabel(
  rawLabel: unknown,
  protectedState: BrowserProtectedState,
  rawUrl: string,
  fallbackTitle?: string,
): string {
  const candidate = typeof rawLabel === 'string' ? rawLabel : '';
  const cleaned = candidate.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const base = cleaned || (fallbackTitle ? fallbackTitle.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '') || 'Browser screenshot';
  const redacted = protectedState.redactOutput(base, rawUrl);
  const finalLabel = (typeof redacted === 'string' ? redacted : base).trim() || 'Browser screenshot';
  return finalLabel.slice(0, MAX_LABEL_CHARS);
}

function buildScreenshotFilename(label: string): string {
  const slug = label
    .replace(/[/\\?%*:|"<>]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36);
  return `${BROWSER_SCREENSHOT_FILE_PREFIX}${slug || 'page'}.jpg`;
}

export async function persistSavedBrowserScreenshot(params: {
  buffer: Buffer;
  label: string;
  rawUrl: string;
  title?: string;
  fullPage: boolean;
  conversationId?: string;
}): Promise<SavedBrowserScreenshot> {
  const fileName = buildScreenshotFilename(params.label);
  const saved = await saveMediaBuffer(params.buffer, {
    bucket: 'outbound',
    contentType: 'image/jpeg',
    originalFilename: fileName,
    maxBytes: MAX_SAVED_SCREENSHOT_BYTES,
  });
  if (params.conversationId) {
    recordConversationBrowserScreenshotUri(params.conversationId, saved.uri);
  }
  const sha256 = createHash('sha256').update(params.buffer).digest('hex');

  // Best-effort throttled cleanup of expired local browser screenshots.
  void pruneExpiredLocalBrowserScreenshots().catch(() => {});

  return {
    id: saved.id,
    uri: saved.uri,
    path: saved.path,
    name: `${params.label}.jpg`,
    label: params.label,
    mimeType: 'image/jpeg',
    size: saved.size,
    sha256,
    url: redactBrowserUrl(params.rawUrl),
    ...(params.title ? { title: params.title } : {}),
    fullPage: params.fullPage,
    savedAt: Date.now(),
  };
}

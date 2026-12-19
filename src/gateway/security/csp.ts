import { createHash } from 'node:crypto';

/** Shared HTML runs with an opaque origin, without access to console storage. */
export const SHARED_HTML_CSP = [
  "default-src 'none'",
  'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-forms allow-modals',
  "script-src 'unsafe-inline' https:",
  "style-src 'unsafe-inline' https:",
  'img-src https: data: blob:',
  'media-src https: data: blob:',
  'font-src https: data:',
  'connect-src https:',
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  'form-action https:',
].join('; ');

/**
 * Landing page CSP for public file/directory shares (`/s/:token`).
 * Allows HTTPS form actions so POST download/playback forms still succeed when
 * remote ingress sandboxes the response to an opaque origin.
 */
export const SHARE_LANDING_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "script-src 'self'",
  "style-src 'unsafe-inline'",
  "img-src 'self' https: data:",
  "media-src 'self' https:",
  "form-action 'self' https:",
].join('; ');

/**
 * Returns true when at least one CSP policy in the header already enforces an
 * opaque-origin `sandbox` (i.e. `sandbox` without `allow-same-origin`).
 */
export function hasOpaqueSandboxCsp(csp: string | null | undefined): boolean {
  if (!csp) return false;
  return csp.split(',').some((policy) => {
    const sandboxMatch = policy.match(/(?:^|;)\s*sandbox(?:\s+([^;]*))?(?:;|$)/i);
    if (!sandboxMatch) return false;
    const tokens = (sandboxMatch[1] ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return !tokens.includes('allow-same-origin');
  });
}

/**
 * Compute SHA-256 CSP hashes for inline `<script>` blocks in an HTML string.
 * Only scripts without a `src` attribute are considered inline.
 */
export function computeInlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const scriptRegex = /<script(?:\s[^>]*)?>([^]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(html)) !== null) {
    const openTag = match[0].slice(0, match[0].indexOf('>') + 1);
    if (hasSrcAttribute(openTag)) {
      continue;
    }
    const content = match[1];
    if (!content) {
      continue;
    }
    const hash = createHash('sha256').update(content, 'utf8').digest('base64');
    hashes.push(`sha256-${hash}`);
  }
  return hashes;
}

const ATTRIBUTE_NAME_REGEX = /\s([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g;

function hasSrcAttribute(openTag: string): boolean {
  return Array.from(openTag.matchAll(ATTRIBUTE_NAME_REGEX)).some(
    (attrMatch) => attrMatch[1]?.toLowerCase() === 'src',
  );
}

/**
 * Build a Content-Security-Policy header string.
 *
 * For the gateway console, we use:
 * - `script-src 'self'` + optional SHA-256 hashes for inline scripts (no unsafe-inline)
 * - `style-src 'self' 'unsafe-inline'` (Tailwind + runtime style injection)
 * - `media-src 'self' blob:` (chat voice previews / recorded clips use blob URLs)
 * - `frame-ancestors 'none'` (prevent clickjacking)
 * - `frame-src 'self'` (sandboxed previews and extension UI)
 * - `form-action 'self'` (prevent form submissions to untrusted origins)
 * - `base-uri 'none'` (prevent base tag hijacking)
 * - `object-src 'none'` (prevent plugin execution)
 */
export function buildGatewayConsoleCspHeader(options?: {
  inlineScriptHashes?: string[];
  connectSrc?: string;
}): string {
  const hashes = options?.inlineScriptHashes;
  const scriptSrc = hashes?.length
    ? `script-src 'self' ${hashes.map((hash) => `'${hash}'`).join(' ')}`
    : "script-src 'self'";
  const connectSrc = options?.connectSrc ?? "'self' ws: wss:";

  return [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "frame-src 'self'",
    "form-action 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "worker-src 'self'",
  ].join('; ');
}

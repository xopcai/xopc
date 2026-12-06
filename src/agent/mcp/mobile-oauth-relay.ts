import { randomBytes } from 'node:crypto';

import { McpDraftError } from './connection-drafts.js';

const DEFAULT_RELAY_TTL_MS = 10 * 60_000;
const MAX_ACTIVE_RELAYS = 200;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

const callbackUrls = {
  standard: 'xopc://mcp-callback',
  'android-beta': 'xopc-beta://mcp-callback',
} as const;

export type MobileMcpCallbackTarget = keyof typeof callbackUrls;

interface MobileOAuthRelayEntry {
  target: MobileMcpCallbackTarget;
  origin: string;
  pathname: string;
  onRedirect: (callbackUrl: string) => void;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const activeRelays = new Map<string, MobileOAuthRelayEntry>();

export function resolveMobileMcpCallbackOrigin(publicUrl?: string): string | undefined {
  if (!publicUrl?.trim()) return undefined;
  try {
    const parsed = new URL(publicUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

export function registerMobileMcpCallbackRelay(
  origin: string,
  onRedirect: (callbackUrl: string) => void,
  { target = 'standard', ttlMs = DEFAULT_RELAY_TTL_MS }: { target?: MobileMcpCallbackTarget; ttlMs?: number } = {},
): { token: string; callbackRelayUrl: string; dispose: () => void } {
  const normalizedOrigin = resolveMobileMcpCallbackOrigin(origin);
  if (!normalizedOrigin) {
    throw new McpDraftError(400, 'A secure HTTPS public Gateway origin is required for mobile OAuth callback relay.');
  }
  const now = Date.now();
  for (const [key, entry] of activeRelays) {
    if (entry.expiresAt <= now) {
      clearTimeout(entry.timer);
      activeRelays.delete(key);
    }
  }
  while (activeRelays.size >= MAX_ACTIVE_RELAYS) {
    const oldest = activeRelays.keys().next().value;
    if (!oldest) break;
    const entry = activeRelays.get(oldest);
    if (entry) clearTimeout(entry.timer);
    activeRelays.delete(oldest);
  }
  const token = randomBytes(24).toString('base64url');
  const pathname = `/mcp-setup/callback/mobile/${token}`;
  const callbackRelayUrl = `${normalizedOrigin}${pathname}`;
  const timer = setTimeout(() => {
    activeRelays.delete(token);
  }, Math.max(1000, ttlMs));
  timer.unref();
  activeRelays.set(token, {
    target,
    origin: normalizedOrigin,
    pathname,
    onRedirect,
    expiresAt: now + Math.max(1000, ttlMs),
    timer,
  });
  return {
    token,
    callbackRelayUrl,
    dispose: () => {
      const current = activeRelays.get(token);
      if (current) {
        clearTimeout(current.timer);
        activeRelays.delete(token);
      }
    },
  };
}

export function consumeMobileMcpCallbackRelay(
  token: string,
  callbackUrl: string,
): { accepted: boolean; target: MobileMcpCallbackTarget } | undefined {
  if (!TOKEN_PATTERN.test(token)) return undefined;
  const entry = activeRelays.get(token);
  if (!entry || entry.expiresAt <= Date.now()) {
    if (entry) {
      clearTimeout(entry.timer);
      activeRelays.delete(token);
    }
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    return undefined;
  }
  if (parsed.origin !== entry.origin || parsed.pathname !== entry.pathname) return undefined;
  clearTimeout(entry.timer);
  activeRelays.delete(token);
  try {
    entry.onRedirect(parsed.href);
    return { accepted: true, target: entry.target };
  } catch {
    return { accepted: false, target: entry.target };
  }
}

export function renderMobileMcpCallbackHtml(ok: boolean, target?: MobileMcpCallbackTarget): string {
  const title = ok ? 'Authorization Complete — XOPC' : 'Authorization Could Not Be Completed — XOPC';
  const heading = ok ? '授权已完成' : '授权链接已失效';
  const body = ok
    ? '正在返回 XOPC 完成连接。如果没有自动跳转，请点击下方按钮或手动切回 XOPC。'
    : '请返回 XOPC 重新发起授权。';
  const actionHref = target ? `${callbackUrls[target]}?status=${ok ? 'ok' : 'error'}` : undefined;
  const actionLabel = ok ? '返回 XOPC' : '返回 XOPC 重试';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>${title}</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      padding: 24px; box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
      background: #f6f7f9; color: #111827;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #0f1115; color: #f3f4f6; }
      .card { background: #181c23; border-color: #272c37; }
      .desc { color: #9ca3af; }
    }
    .card {
      width: 100%; max-width: 380px; border-radius: 20px; padding: 28px 24px;
      background: #ffffff; border: 1px solid #e5e7eb; text-align: center;
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.06);
    }
    .icon {
      width: 48px; height: 48px; margin: 0 auto 16px; border-radius: 999px;
      display: flex; align-items: center; justify-content: center; font-size: 22px;
      background: ${ok ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)'};
      color: ${ok ? '#10b981' : '#ef4444'};
    }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    .desc { margin: 0 0 22px; font-size: 14px; line-height: 1.55; color: #4b5563; }
    .btn {
      display: inline-block; width: 100%; box-sizing: border-box; padding: 13px 18px;
      border-radius: 999px; background: #2563eb; color: #ffffff; text-decoration: none;
      font-size: 15px; font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${ok ? '✓' : '!'}</div>
    <h1>${heading}</h1>
    <p class="desc">${body}</p>
    ${actionHref ? `<a class="btn" href="${actionHref}">${actionLabel}</a>` : ''}
  </div>
  ${ok && actionHref ? `<script>setTimeout(function(){window.location.replace(${JSON.stringify(actionHref)});},120);</script>` : ''}
</body>
</html>`;
}

/**
 * Generic public webhook route registry for channel plugins and extensions.
 * Allows any channel or extension to mount signature-verified webhook ingress
 * on the Gateway without hardcoding channel-specific routes in core Hono files.
 * Backed by a `globalThis[Symbol.for(...)]` registry so standalone Electron
 * extension bundles register routes visible to `out/server/gateway.js`.
 */

export interface ChannelWebhookRequest {
  method: string;
  path: string;
  rawBody: string;
  headers: Record<string, string>;
  query: Record<string, string>;
}

export interface ChannelWebhookResponse {
  status: number;
  body?: unknown;
  text?: string;
  contentType?: string;
  headers?: Record<string, string>;
}

export type ChannelWebhookHandler = (
  req: ChannelWebhookRequest,
) => Promise<ChannelWebhookResponse | null>;

interface RegisteredWebhookEntry {
  path: string;
  ownerId: string;
  handler: ChannelWebhookHandler;
}

const CHANNEL_WEBHOOK_BRIDGE_KEY = Symbol.for('xopc.channelWebhookBridge');

function getWebhookRoutes(): Map<string, RegisteredWebhookEntry> {
  const g = globalThis as Record<symbol, unknown>;
  let routes = g[CHANNEL_WEBHOOK_BRIDGE_KEY] as Map<string, RegisteredWebhookEntry> | undefined;
  if (!routes) {
    routes = new Map<string, RegisteredWebhookEntry>();
    g[CHANNEL_WEBHOOK_BRIDGE_KEY] = routes;
  }
  return routes;
}

export function normalizeChannelWebhookPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') {
    throw new Error('Webhook path must be a non-root path (e.g. "/webhooks/my-channel" or "/slack/events")');
  }
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withSlash.includes('..') || withSlash.includes('\0')) {
    throw new Error(`Invalid webhook path: "${rawPath}"`);
  }
  return withSlash;
}

export function registerChannelWebhookRoute(params: {
  path: string;
  ownerId: string;
  handler: ChannelWebhookHandler;
}): () => void {
  const normalized = normalizeChannelWebhookPath(params.path);
  const webhookRoutes = getWebhookRoutes();
  const existing = webhookRoutes.get(normalized);
  if (existing && existing.ownerId !== params.ownerId) {
    throw new Error(
      `Webhook path conflict at "${normalized}": already registered by "${existing.ownerId}"`,
    );
  }
  webhookRoutes.set(normalized, {
    path: normalized,
    ownerId: params.ownerId,
    handler: params.handler,
  });
  return () => {
    const current = webhookRoutes.get(normalized);
    if (current?.ownerId === params.ownerId) {
      webhookRoutes.delete(normalized);
    }
  };
}

export function listRegisteredChannelWebhooks(): Array<{ path: string; ownerId: string }> {
  return [...getWebhookRoutes().values()].map(({ path, ownerId }) => ({ path, ownerId }));
}

export async function dispatchChannelWebhook(
  req: ChannelWebhookRequest,
): Promise<ChannelWebhookResponse | null> {
  let normalized: string;
  try {
    normalized = normalizeChannelWebhookPath(req.path);
  } catch {
    return null;
  }

  const webhookRoutes = getWebhookRoutes();
  const exact = webhookRoutes.get(normalized);
  if (exact) {
    return exact.handler({ ...req, path: normalized });
  }

  // Fallback to longest matching path prefix boundary (e.g. "/webhooks/feishu" matches "/webhooks/feishu/events").
  let bestMatch: RegisteredWebhookEntry | undefined;
  for (const entry of webhookRoutes.values()) {
    if (
      normalized.startsWith(`${entry.path}/`) &&
      (!bestMatch || entry.path.length > bestMatch.path.length)
    ) {
      bestMatch = entry;
    }
  }
  if (!bestMatch) return null;
  return bestMatch.handler({ ...req, path: normalized });
}

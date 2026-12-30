import { createHash, timingSafeEqual } from 'node:crypto';

import type { Hono } from 'hono';

import {
  consumeMobileMcpCallbackRelay,
  renderMobileMcpCallbackHtml,
  resolveMobileMcpCallbackOrigin,
} from '../../../agent/mcp/mobile-oauth-relay.js';
import { composioLogoResponse } from '../../../connectors/composio-logo.js';
import {
  appendComposioTriggerEvent,
  applyComposioConnectionLifecycleEvent,
  normalizeComposioTriggerPayload,
  verifyComposioWebhook,
} from '../../../connectors/composio-triggers.js';
import { PACKAGE_VERSION } from '../../../package-version.js';
import { resolveAssistantOwnerId } from '../../../assistant/repository.js';
import { resolveAutomationWebhookSecret } from '../../../automations/webhook-secrets.js';
import {
  buildInboundHookSignal,
  checkInboundHookRateLimit,
  claimInboundHookDelivery,
  completeInboundHookDelivery,
  extractCanonicalSignalEntity,
  getInboundHook,
  isInboundEventAllowedByHook,
  MAX_INBOUND_HOOK_BODY_BYTES,
  recordSignalEntityWatermark,
  releaseInboundHookDelivery,
  touchInboundHookReceivedAt,
  verifyInboundHookSignature,
} from '../../../signal-feeds/index.js';
import {
  claimConnectorWebhookDelivery,
  completeConnectorWebhookDelivery,
  releaseConnectorWebhookDelivery,
} from '../../../storage/sqlite/index.js';
import { setChannelRealtimeEventPublisher } from '../../../channels/channel-event-bridge.js';
import { dispatchChannelWebhook } from '../../../channels/channel-webhook-bridge.js';
import { ensureCloudCellCatalogWarm } from '../../cloud-cell/cloud-cell-catalog-warm.js';
import {
  CLOUD_CELL_MODEL_ROUTER_URL_HEADER,
  CLOUD_CELL_MODEL_TOKEN_HEADER,
  ingestCloudCellModelToken,
} from '../../cloud-cell/cloud-cell-model-auth.js';
import {
  EDGE_ASSERTION_HEADER,
  isCloudCellMode,
  resolveCloudEdgeAuthFromEnv,
  verifyCloudEdgeAssertion,
} from '../../security/cloud-edge-assertion.js';
import type { GatewayService } from '../../service.js';
import { serveStaticFile } from '../lib/static-ui.js';
import { isTunnelIngress } from '../../security/tunnel-ingress.js';

const PUBLIC_UI_ROOT_ASSETS = [
  // Credential-free demo resources; setup and evidence APIs remain authenticated.
  'browser-setup-test.html',
  'browser-setup-test.js',
  'apple-touch-icon.png',
  'favicon-16x16.png',
  'favicon-32x32.png',
  'favicon.png',
  'favicon.svg',
  'notification-sw.js',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'site.webmanifest',
] as const;

function secretsEqual(actual: string, expected: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(actual).digest(),
    createHash('sha256').update(expected).digest(),
  );
}

export function registerPublicGatewayRoutes(app: Hono, service: GatewayService): void {
  setChannelRealtimeEventPublisher((eventName, event) => {
    service.emit(eventName, event);
  });

  const ingestVerifiedCloudWebhookModelToken = async (c: import('hono').Context): Promise<void> => {
    if (!isCloudCellMode()) return;
    const modelToken = c.req.header(CLOUD_CELL_MODEL_TOKEN_HEADER)?.trim();
    const assertion = c.req.header(EDGE_ASSERTION_HEADER)?.trim();
    if (!modelToken || !assertion) return;
    try {
      const edgeConfig = service.getResolvedAuth().cloudEdge ?? resolveCloudEdgeAuthFromEnv();
      const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
      const remoteAddress = env?.incoming?.socket?.remoteAddress;
      const verified = verifyCloudEdgeAssertion({
        token: assertion,
        remoteAddress,
        config: edgeConfig,
      });
      if (!verified.ok) return;
      ingestCloudCellModelToken(modelToken, c.req.header(CLOUD_CELL_MODEL_ROUTER_URL_HEADER));
      await ensureCloudCellCatalogWarm();
    } catch {
      // Non-fatal: channel webhook verification still runs independently
    }
  };

  const handlePluginWebhook = async (c: import('hono').Context) => {
    await ingestVerifiedCloudWebhookModelToken(c);
    const rawBody = c.req.method === 'GET' || c.req.method === 'HEAD' ? '' : await c.req.text();
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => {
      if (key === 'cookie' && isTunnelIngress(c)) return;
      headers[key.toLowerCase()] = value;
    });
    const query: Record<string, string> = {};
    const url = new URL(c.req.url);
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });
    const result = await dispatchChannelWebhook({
      method: c.req.method,
      path: c.req.path,
      rawBody,
      headers,
      query,
    });
    if (!result) return null;
    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) {
        c.header(k, v);
      }
    }
    if (result.status === 204) {
      return c.body(null, 204);
    }
    const status = result.status as 200 | 201 | 202 | 400 | 401 | 403 | 404 | 405 | 500;
    if (result.body !== undefined) {
      return c.json(result.body, status);
    }
    return c.text(result.text ?? '', status);
  };

  // Generic public webhook ingress for channel plugins and extensions (e.g. /webhooks/<channel>/*).
  // Cryptographic verification is enforced by each registered webhook handler.
  app.all('/webhooks/*', async (c) => {
    const res = await handlePluginWebhook(c);
    if (res) return res;
    return c.json({ ok: false, error: 'Webhook route is not registered.' }, 404);
  });

  // Public Slack HTTP Request URLs ingress (Events API, Interactivity, Slash Commands).
  // Verified via Slack HMAC-SHA256 signingSecret inside the registered Slack webhook handler.
  app.post('/slack/*', async (c) => {
    const res = await handlePluginWebhook(c);
    if (res) return res;
    return c.json({ ok: false, error: 'Slack HTTP webhook route is not active.' }, 404);
  });

  app.get('/mcp-setup/callback/mobile/:token', c => {
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer');
    try {
      const incoming = new URL(c.req.url);
      if (incoming.search.length > 8192 || [...incoming.searchParams.keys()].some(key => !['code', 'state', 'iss', 'error', 'error_description'].includes(key)
        || incoming.searchParams.getAll(key).length !== 1)) return c.html(renderMobileMcpCallbackHtml(false), 400);
      const origin = resolveMobileMcpCallbackOrigin(service.currentConfig.gateway.publicUrl);
      if (!origin) return c.html(renderMobileMcpCallbackHtml(false), 400);
      const token = c.req.param('token');
      const target = new URL(`/mcp-setup/callback/mobile/${encodeURIComponent(token)}`, origin);
      target.search = incoming.search;
      const result = consumeMobileMcpCallbackRelay(token, target.href);
      return c.html(renderMobileMcpCallbackHtml(result?.accepted ?? false, result?.target), result?.accepted ? 200 : 400);
    } catch { return c.html(renderMobileMcpCallbackHtml(false), 400); }
  });

  app.get('/mcp-setup/callback/:id', c => {
    c.header('Cache-Control', 'no-store'); c.header('Referrer-Policy', 'no-referrer');
    try {
      const incoming = new URL(c.req.url);
      if (incoming.search.length > 8192 || [...incoming.searchParams.keys()].some(key => !['code', 'state', 'iss', 'error', 'error_description'].includes(key)
        || incoming.searchParams.getAll(key).length !== 1)) return c.text('Invalid authorization response.', 400);
      // Build origin from deployment configuration, never Host or forwarded headers.
      const origin = service.currentConfig.gateway.publicUrl;
      if (!origin) return c.text('Secure callback is unavailable.', 400);
      const target = new URL(`/mcp-setup/callback/${encodeURIComponent(c.req.param('id'))}`, origin);
      target.search = incoming.search;
      const path = service.mcpSetup.relayCallback(c.req.param('id'), target.href);
      return c.redirect(path, 303);
    } catch { return c.text('Authorization response was rejected. Return to the secure connection page and check its status.', 400); }
  });

  app.get('/health', (c) => {
    c.header('Cache-Control', 'no-store');
    const health = service.getHealth();
    return c.json({ status: health.ready ? 'ok' : 'starting', ready: health.ready });
  });

  /** Public probe with readiness in the response body. */
  app.get('/api/health', (c) => {
    c.header('Cache-Control', 'no-store');
    const health = service.getHealth();
    return c.json({
      status: health.ready ? 'ok' : 'starting',
      ready: health.ready,
      clarificationVersions: process.env.XOPC_CLARIFY_MULTI_QUESTION === 'false' ? [1] : [1, 2],
    });
  });

  app.post('/api/connectors/composio/webhook', async (c) => {
    const secret = process.env.COMPOSIO_WEBHOOK_SECRET?.trim();
    if (!secret) return c.json({ ok: false, error: 'Composio webhook is not configured.' }, 503);
    const webhookId = c.req.header('webhook-id')?.trim() ?? '';
    const body = await c.req.text();
    let payload: unknown;
    try {
      payload = verifyComposioWebhook({
        body,
        webhookId,
        webhookTimestamp: c.req.header('webhook-timestamp')?.trim() ?? '',
        signature: c.req.header('webhook-signature')?.trim() ?? '',
        secret,
      });
    } catch {
      return c.json({ ok: false, error: 'Invalid Composio webhook.' }, 401);
    }
    try {
      const claim = claimConnectorWebhookDelivery({
        id: webhookId,
        provider: 'composio',
        payloadHash: createHash('sha256').update(body).digest('hex'),
      });
      if (claim !== 'claimed') {
        return c.json({ ok: true, payload: { eventId: webhookId, duplicate: true, status: claim } });
      }
      const archivedPayload = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? { ...payload as Record<string, unknown>, id: webhookId }
        : { id: webhookId, data: payload };
      const normalized = normalizeComposioTriggerPayload(archivedPayload, webhookId);
      const inactiveConnectionId = applyComposioConnectionLifecycleEvent(archivedPayload);
      if (inactiveConnectionId) service.setConnectorLearningPaused(inactiveConnectionId, true);
      const event = await appendComposioTriggerEvent(service.currentConfig, archivedPayload);
      if (normalized.toolkit) service.requestConnectorLearningForToolkit(normalized.toolkit);
      const canonicalEntity = normalized.toolkit
        ? extractCanonicalSignalEntity({
            sourceFamily: normalized.toolkit,
            payload: normalized.data,
            fallbackId: webhookId,
          })
        : undefined;
      const ingested = service.ingestAutomationEvent({
        id: `connector:composio:${webhookId}`,
        type: `connector.${normalized.trigger ?? normalized.type}`,
        source: normalized.toolkit ? `composio:${normalized.toolkit}` : 'composio',
        subject: canonicalEntity && canonicalEntity.entityKind !== 'event'
          ? { kind: canonicalEntity.entityKind, id: canonicalEntity.entityId }
          : { kind: 'connector_event', id: webhookId },
        dedupeKey: webhookId,
        trust: 'connector',
        payload: {
          ...normalized.data,
          ...(canonicalEntity && canonicalEntity.entityKind !== 'event'
            ? {
                feedChannel: 'push',
                entityKey: canonicalEntity.entityKey,
                entityKind: canonicalEntity.entityKind,
                entityId: canonicalEntity.entityId,
              }
            : {}),
          connectorId: normalized.toolkit ? `composio-${normalized.toolkit}` : 'composio',
          webhookId,
        },
      });
      completeConnectorWebhookDelivery(webhookId);
      if (canonicalEntity && canonicalEntity.entityKind !== 'event') {
        try {
          recordSignalEntityWatermark({
            ownerId: resolveAssistantOwnerId(),
            entityKey: canonicalEntity.entityKey,
            channel: 'push',
            contentHash: createHash('sha256').update(body).digest('hex'),
            eventAt: Date.now(),
          });
        } catch {
          // Best-effort watermark recording for push-pull dedup.
        }
      }
      return c.json({ ok: true, payload: { eventId: event.id, automationDeliveries: ingested.deliveryCount } });
    } catch (error) {
      releaseConnectorWebhookDelivery(webhookId, error);
      return c.json({ ok: false, error: 'Composio webhook processing failed.' }, 500);
    }
  });

  app.post('/api/automation-hooks/:automationId', async (c) => {
    await ingestVerifiedCloudWebhookModelToken(c);
    const automationId = c.req.param('automationId');
    const automation = await service.automationServiceInstance.get(automationId);
    if (!automation || !automation.enabled || automation.trigger.kind !== 'webhook') {
      return c.json({ ok: false, error: 'Automation webhook not found.' }, 404);
    }
    const secretId = automation.trigger.secretId?.trim();
    let expectedSecret: string | undefined;
    try {
      expectedSecret = secretId ? resolveAutomationWebhookSecret(secretId) : undefined;
    } catch {
      return c.json({ ok: false, error: 'Automation webhook secrets are misconfigured.' }, 503);
    }
    if (!expectedSecret) return c.json({ ok: false, error: 'Automation webhook secret is not configured.' }, 503);
    const authorization = c.req.header('authorization')?.trim() ?? '';
    const suppliedSecret = authorization.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : c.req.header('x-xopc-webhook-secret')?.trim() ?? '';
    if (!suppliedSecret || !secretsEqual(suppliedSecret, expectedSecret)) {
      return c.json({ ok: false, error: 'Invalid automation webhook secret.' }, 401);
    }
    const idempotencyKey = c.req.header('idempotency-key')?.trim();
    if (!idempotencyKey || idempotencyKey.length > 200) {
      return c.json({ ok: false, error: 'A valid Idempotency-Key header is required.' }, 400);
    }
    const declaredSize = Number(c.req.header('content-length') ?? 0);
    if (Number.isFinite(declaredSize) && declaredSize > 256 * 1024) {
      return c.json({ ok: false, error: 'Webhook payload is too large.' }, 413);
    }
    const rawBody = await c.req.text();
    if (Buffer.byteLength(rawBody) > 256 * 1024) {
      return c.json({ ok: false, error: 'Webhook payload is too large.' }, 413);
    }
    let payload: Record<string, unknown>;
    try {
      const parsed = rawBody ? JSON.parse(rawBody) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid payload');
      payload = parsed as Record<string, unknown>;
    } catch {
      return c.json({ ok: false, error: 'Webhook payload must be a JSON object.' }, 400);
    }
    try {
      const result = service.ingestAutomationEvent({
        id: `webhook:${automationId}:${idempotencyKey}`,
        type: 'automation.webhook.received',
        source: `webhook:${automationId}`,
        subject: { kind: 'automation', id: automationId },
        correlationId: c.req.header('x-correlation-id')?.trim() || undefined,
        dedupeKey: idempotencyKey,
        trust: 'untrusted_webhook',
        payload,
      }, { targetAutomationIds: [automationId] });
      return c.json({ ok: true, eventId: result.event.id, duplicate: !result.created }, result.created ? 202 : 200);
    } catch {
      return c.json({ ok: false, error: 'Automation webhook ingestion failed.' }, 500);
    }
  });

  // Public Push SignalFeed ingress: external systems POST events directly into SignalFold.
  app.post('/api/signals/in/:hookId', async (c) => {
    await ingestVerifiedCloudWebhookModelToken(c);
    const hookId = c.req.param('hookId')?.trim() ?? '';
    if (!hookId) return c.json({ ok: false, error: 'Invalid signal hook.' }, 400);

    const hook = getInboundHook(hookId);
    if (!hook || !hook.enabled) {
      return c.json({ ok: false, error: 'Signal hook not found.' }, 404);
    }

    const declaredSize = Number(c.req.header('content-length') ?? 0);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_INBOUND_HOOK_BODY_BYTES) {
      return c.json({ ok: false, error: 'Signal payload exceeds 256 KiB limit.' }, 413);
    }

    const rate = checkInboundHookRateLimit(hook.hookId, hook.rateLimitPerMin);
    if (!rate.allowed) {
      c.header('Retry-After', String(rate.retryAfterSeconds));
      return c.json({ ok: false, error: 'Signal hook rate limit exceeded.' }, 429);
    }

    const rawBody = await c.req.text();
    if (Buffer.byteLength(rawBody) > MAX_INBOUND_HOOK_BODY_BYTES) {
      return c.json({ ok: false, error: 'Signal payload exceeds 256 KiB limit.' }, 413);
    }

    let parsedBody: Record<string, unknown>;
    try {
      const parsed = rawBody ? JSON.parse(rawBody) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Signal payload must be a JSON object.');
      }
      parsedBody = parsed as Record<string, unknown>;
    } catch {
      return c.json({ ok: false, error: 'Signal payload must be a valid JSON object.' }, 400);
    }

    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    const verified = verifyInboundHookSignature({
      hook,
      headers,
      rawBody,
      parsedBody,
    });
    if (!verified.ok) {
      return c.json({ ok: false, error: verified.reason }, 401);
    }

    const now = Date.now();
    const built = buildInboundHookSignal({
      hook,
      headers,
      body: parsedBody,
      rawBody,
      nowMs: now,
    });

    if (built.challengeResponse) {
      return c.json(built.challengeResponse, 200);
    }

    if (!isInboundEventAllowedByHook(hook, built.eventType)) {
      return c.json({ ok: true, accepted: false, reason: 'event_type_filtered' }, 202);
    }

    const payloadHash = createHash('sha256').update(rawBody).digest('hex');
    const claim = claimInboundHookDelivery({
      hookId: hook.hookId,
      deliveryId: built.deliveryId,
      payloadHash,
      now,
    });
    if (claim !== 'claimed') {
      return c.json({ ok: true, signalId: built.envelope.id, duplicate: true, status: claim }, 200);
    }

    try {
      const result = service.ingestAutomationEvent(built.envelope);
      completeInboundHookDelivery(hook.hookId, built.deliveryId, result.event.id, now);
      touchInboundHookReceivedAt(hook.hookId, now);
      recordSignalEntityWatermark({
        ownerId: hook.ownerId,
        entityKey: built.entityKey,
        channel: 'push',
        contentHash: built.contentHash,
        eventAt: built.occurredAtMs,
        now,
      });
      return c.json({
        ok: true,
        signalId: result.event.id,
        entityKey: built.entityKey,
        duplicate: !result.created,
      }, result.created ? 202 : 200);
    } catch (error) {
      releaseInboundHookDelivery(hook.hookId, built.deliveryId, error);
      return c.json({ ok: false, error: 'Signal hook ingestion failed.' }, 500);
    }
  });

  app.get('/api', (c) => {
    return c.json({
      service: 'xopc-gateway',
      version: PACKAGE_VERSION,
      transport: 'streamable-http',
      endpoints: [
        'GET  /health',
        'GET  /api/health',
        'GET  /status',
        'GET  /api/status',
        'POST /api/sessions/:conversationId/inputs',
        'GET  /api/sessions/:conversationId/input-state',
        'PATCH/DELETE /api/sessions/:conversationId/inputs/:inputId',
        'POST /api/agent/abort',
        'POST /api/send',
        'POST /api/realtime/tickets',
        'WS   /api/realtime/v1/ws',
        'GET  /api/channels/catalog',
        'GET  /api/channels/status',
        'POST /api/channels/:channelId/actions/:actionId',
        'GET  /api/config',
        'GET  /api/agents',
        'POST /api/agents',
        'PATCH /api/agents/:id',
        'DELETE /api/agents/:id',
        'GET/PUT/DELETE /api/agents/:id/avatar',
        'GET/PUT /api/agents/:id/files/...',
        'DELETE /api/providers/:providerId/key',
        'PATCH /api/config',
        'POST /api/config/reload',
        '...  /api/automations/*',
        '...  /api/automation-runs/*',
        'GET/PATCH /api/sessions/:key/agent-config',
        '...  /api/sessions/*',
        'GET  /api/host/fs/meta',
        'GET  /api/host/fs/list',
      ],
    });
  });

  app.get('/assets/*', (c) => {
    const path = c.req.path.replace('/assets/', '');
    const response = serveStaticFile(`assets/${path}`, c.req.raw);
    if (response) return response;
    return c.text('Not found', 404);
  });

  /** From `web/public/channel-icons/` (Vite copies to static root). Public: img requests send no Bearer token. */
  app.get('/channel-icons/*', (c) => {
    const path = c.req.path.replace('/channel-icons/', '');
    const response = serveStaticFile(`channel-icons/${path}`, c.req.raw);
    if (response) return response;
    return c.text('Not found', 404);
  });

  app.get('/connector-icons/composio/:toolkit', async (c) => {
    try {
      return await composioLogoResponse(c.req.param('toolkit'));
    } catch {
      return c.json({ ok: false, error: 'Connector logo is unavailable.' }, 404);
    }
  });

  /** From `web/public/connector-icons/` (Vite copies to static root). Public: img requests send no Bearer token. */
  app.get('/connector-icons/*', (c) => {
    const path = c.req.path.replace('/connector-icons/', '');
    const response = serveStaticFile(`connector-icons/${path}`, c.req.raw);
    if (response) return response;
    return c.text('Not found', 404);
  });

  app.get('/favicon.ico', (c) => {
    const response = serveStaticFile('favicon.ico', c.req.raw);
    if (response) return response;
    const fallback = serveStaticFile('logo.svg', c.req.raw);
    if (fallback) return fallback;
    return c.text('Not found', 404);
  });

  for (const assetPath of PUBLIC_UI_ROOT_ASSETS) {
    app.get(`/${assetPath}`, (c) => {
      const response = serveStaticFile(assetPath, c.req.raw);
      if (response) return response;
      return c.text('Not found', 404);
    });
  }

  app.get('/logo.svg', (c) => {
    const response = serveStaticFile('logo.svg', c.req.raw);
    if (response) return response;
    return c.text('Not found', 404);
  });

  app.get('/logo-dark.svg', (c) => {
    const response = serveStaticFile('logo-dark.svg', c.req.raw);
    if (response) return response;
    return c.text('Not found', 404);
  });

  app.get('/', (c) => {
    const response = serveStaticFile('index.html', c.req.raw);
    if (response) return response;
    return c.text('UI not found', 404);
  });
}

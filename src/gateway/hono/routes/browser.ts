/** Browser Control status and driver diagnostics. */
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { bodyLimit } from 'hono/body-limit';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { browserTabBindingRequestSchema, browserVaultOrigin } from '@xopcai/gateway-contract';
import { BROWSER_EXTENSION_PROTOCOL_VERSION, BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';

import { ManagedBrowserLiveError } from '../../../browser/managed-live-runtime.js';
import { getBrowserOutcomeThumbnail, latestBrowserOutcome } from '../../../browser/browser-outcome.js';
import {
  findDesktopManagedBrowserEndpoint,
  launchUnifiedPlaywrightSession,
} from '../../../browser/cdp-relay/session-launcher.js';
import { checkBrowserReadiness } from '../../../browser/readiness.js';
import {
  discoverUserChromeDebugEndpoints,
  openChromeRemoteDebuggingPage,
  resolveManagedChromeProfile,
  shutdownAllManagedChrome,
  type NativeChromeAttachChannel,
} from '../../../browser/managed-chrome/index.js';
import { getSharedSitePlaybookStore, toPlaybookSummary } from '../../../browser/playbooks/playbook-store.js';
import { BrowserProfileBusy, clearBrowserProfileSite, defaultBrowserProfilePath, parseProfileOrigin, resolveBrowserProfilePath } from '../../../browser/profile-storage.js';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import { cloudCellUnavailableResponse } from '../../security/cloud-cell-guard.js';
import { isLoopbackClientIp } from '../../security/loopback.js';
import { isRemoteIngress } from '../../security/tunnel-ingress.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import { browserAssistance, BrowserAssistanceError } from '../../../browser/assistance.js';
import { runProcess } from '../../../process/run-process.js';
import { getDevice } from '../../../storage/sqlite/device-access-repository.js';
import {
  deleteBrowserTabBinding,
  getBrowserTabBinding,
  setBrowserTabBinding,
} from '../../../storage/sqlite/browser-tab-binding-repository.js';
import { resolveStateDir } from '../../../config/paths.js';
import { createLogger } from '../../../utils/logger.js';
import { registerBrowserInteractionRoutes } from './browser-interactions.js';
import { registerBrowserVaultRoutes } from './browser-vault.js';

const log = createLogger('Hono:Browser');

interface ExtensionStatusPayload {
  running: boolean;
  socketConnected: boolean;
  connected: boolean;
  localConnected: boolean;
  localManagementAvailable: boolean;
  driverKind: 'extension';
  protocolVersion: number | null;
  expectedProtocolVersion: number | null;
  extensionVersion: string | null;
  endpoints: Array<{
    endpointId: string;
    principalId: string;
    displayName: string;
    platform: string;
    appVersion: string;
    lastHeartbeatAt: number;
  }>;
  artifacts: Record<string, unknown>;
  bridgeHeld: boolean;
  refCount: number;
  transport: 'gateway-realtime';
  setupState?: 'not_installed' | 'installed_not_connected' | 'connected';
}

async function extensionStatus(
  service: AuthenticatedRouteDeps['service'],
  includeLocalArtifacts: boolean,
): Promise<ExtensionStatusPayload> {
  const endpoints = service.endpointTools.registry.list()
    .filter((item) => item.kind === 'browser'
      && item.tools.some((tool) => tool.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME))
    .sort((left, right) => right.lastHeartbeatAt - left.lastHeartbeatAt);
  const endpoint = endpoints[0];
  const connected = endpoints.length > 0;
  const localConnected = endpoints.some((item) => item.localTransport === true);
  const extensionVersion = endpoint?.appVersion ?? null;

  const doctor = includeLocalArtifacts
    ? await import('../../../browser/providers/browser-ext-install.js')
      .then(({ browserExtDoctor }) => browserExtDoctor({ runtimeExtensionVersion: extensionVersion ?? undefined }))
    : undefined;
  const setupState = connected
    ? 'connected'
    : doctor
      ? doctor.installed === true ? 'installed_not_connected' : 'not_installed'
      : undefined;
  return {
    running: true,
    socketConnected: connected,
    connected,
    localConnected,
    localManagementAvailable: includeLocalArtifacts,
    driverKind: 'extension',
    protocolVersion: connected ? BROWSER_EXTENSION_PROTOCOL_VERSION : null,
    expectedProtocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
    extensionVersion,
    endpoints: endpoints.map((item) => ({
      endpointId: item.endpointId,
      principalId: item.principalId,
      displayName: item.displayName,
      platform: item.platform,
      appVersion: item.appVersion,
      lastHeartbeatAt: item.lastHeartbeatAt,
    })),
    artifacts: {
      ...(doctor ? {
        installed: doctor.installed,
        bundledAvailable: doctor.bundledAvailable,
        extensionDir: doctor.extensionDir,
        xopcVersion: doctor.xopcVersion,
        installedVersion: doctor.installedVersion,
        needsRefresh: doctor.needsRefresh,
        needsChromeReload: doctor.needsChromeReload,
        nativeHost: doctor.nativeHost,
      } : {}),
    },
    bridgeHeld: false,
    refCount: endpoints.length,
    transport: 'gateway-realtime',
    ...(setupState ? { setupState } : {}),
  };
}

export function isLocalOwnerRequest(c: Context, service: AuthenticatedRouteDeps['service']): boolean {
  if (isRemoteIngress(c) || isCloudCellMode()) return false;
  const principal = getGatewayPrincipal(c);
  if (principal.kind !== 'owner' && principal.kind !== 'trusted-proxy') return false;
  if (service.currentConfig.gateway?.bind === 'loopback') return true;
  try {
    return isLoopbackClientIp(getConnInfo(c).remote.address);
  } catch {
    return false;
  }
}

function isOwnerRequest(c: Context): boolean {
  const principal = getGatewayPrincipal(c);
  return principal.kind === 'owner' || principal.kind === 'trusted-proxy';
}

function chromeDevicePrincipal(c: Context) {
  const principal = getGatewayPrincipal(c);
  if (principal.kind !== 'device' || !principal.deviceId) return undefined;
  const device = getDevice(principal.deviceId);
  return device?.platform === 'chrome' && device.revokedAt === undefined ? principal : undefined;
}

function canManageBrowserSession(c: Context, service: AuthenticatedRouteDeps['service'], conversationId: string): boolean {
  const principal = chromeDevicePrincipal(c);
  if (principal) return getBrowserTabBinding(conversationId)?.principalId === principal.deviceId;
  return isLocalOwnerRequest(c, service);
}

function canViewBrowserPreview(c: Context): boolean {
  const principal = getGatewayPrincipal(c);
  if (!hasGatewayScope(principal.scopes, 'sessions.read') || !hasGatewayScope(principal.scopes, 'agents.run')) return false;
  if (principal.kind === 'owner' || principal.kind === 'trusted-proxy') return true;
  if (principal.kind !== 'device' || !principal.deviceId) return false;
  const device = getDevice(principal.deviceId);
  const mobileAllowed = device?.platform === 'android'
    || device?.platform === 'ios'
    || device?.platform === 'harmonyos';
  return mobileAllowed && device.revokedAt === undefined;
}

const managedClientIdSchema = z.string().min(1).max(160);
const managedTakeoverBodySchema = z.strictObject({
  clientId: managedClientIdSchema,
  browserSessionId: z.string().min(1).max(160).optional(),
  assistanceId: z.string().min(1).max(160).optional(),
  nativeView: z.boolean().optional(),
});
const managedEpochBodySchema = z.strictObject({
  clientId: managedClientIdSchema,
  epoch: z.number().int().positive(),
});
const managedPauseGraceBodySchema = z.strictObject({
  clientId: managedClientIdSchema,
  epoch: z.number().int().positive(),
  graceMs: z.number().int().min(10_000).max(60_000).optional(),
});
const managedRecoverAssistanceBodySchema = z.strictObject({
  clientId: managedClientIdSchema,
  waitId: z.string().min(1).max(160).optional(),
});
const managedOptionalEpochBodySchema = z.strictObject({
  clientId: managedClientIdSchema,
  epoch: z.number().int().positive().optional(),
});
const managedHandbackBodySchema = managedTakeoverBodySchema.extend({ epoch: z.number().int().positive().optional() });
const managedViewportBodySchema = z.strictObject({
  clientId: managedClientIdSchema,
  preset: z.enum(['mobile', 'desktop']),
  epoch: z.number().int().positive().optional(),
});
const managedModifierSchema = z.enum(['Control', 'Meta', 'Alt', 'Shift']);
const managedSpecialKeySchema = z.enum([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);
const managedShortcutKeySchema = z.string().regex(/^[a-zA-Z0-9]$/);

const managedInteractiveEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pointer'),
    phase: z.enum(['down', 'move', 'up', 'cancel', 'click']),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    button: z.enum(['left', 'right', 'middle']).optional(),
    inputMode: z.enum(['touch', 'mouse']).optional(),
    clickCount: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    modifiers: z.array(managedModifierSchema).max(4).optional(),
  }),
  z.strictObject({
    kind: z.literal('wheel'),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    deltaX: z.number().min(-2000).max(2000),
    deltaY: z.number().min(-2000).max(2000),
  }),
  z.strictObject({
    kind: z.literal('text'),
    text: z.string().min(1).max(1024),
  }),
  z.strictObject({
    kind: z.literal('key'),
    key: z.union([managedSpecialKeySchema, managedShortcutKeySchema]),
    modifiers: z.array(managedModifierSchema).max(4).optional(),
  }).refine(
    (value) => managedSpecialKeySchema.safeParse(value.key).success || Boolean(value.modifiers && value.modifiers.length > 0),
    { message: 'Printable keys require a modifier; use text input for plain characters.' },
  ),
  z.strictObject({
    kind: z.literal('navigate'),
    action: z.enum(['back', 'forward', 'reload', 'goto']),
    url: z.string().min(1).max(2048).optional(),
  }).refine(
    (value) => value.action !== 'goto' || (typeof value.url === 'string' && /^https?:\/\//i.test(value.url.trim())),
    { message: 'Direct navigation requires an http(s) URL.' },
  ),
  z.strictObject({
    kind: z.literal('tab'),
    action: z.enum(['activate', 'close', 'create']),
    tabId: z.string().min(1).max(160).optional(),
    url: z.string().min(1).max(2048).optional(),
  }).refine(
    (value) => (value.action === 'create' || Boolean(value.tabId))
      && (!value.url || /^https?:\/\//i.test(value.url.trim())),
    { message: 'Invalid browser tab action.' },
  ),
]);
const managedInputBodySchema = z.strictObject({
  clientId: managedClientIdSchema,
  epoch: z.number().int().positive(),
  seq: z.number().int().positive(),
  event: managedInteractiveEventSchema,
});

function managedActor(c: Context, clientId: string) {
  const principal = getGatewayPrincipal(c);
  const device = principal.kind === 'device' && principal.deviceId ? getDevice(principal.deviceId) : undefined;
  return {
    actorKey: `${principal.principalId}:${clientId}`,
    principalId: principal.principalId,
    deviceId: principal.deviceId,
    deviceName: device?.displayName || (principal.kind === 'device' ? 'Mobile' : 'xopc'),
  };
}

function managedErrorResponse(c: Context, error: unknown) {
  if (error instanceof ManagedBrowserLiveError) {
    return c.json({ ok: false, error: { code: error.code, message: error.message } }, error.status as 404 | 409 | 429);
  }
  if (error instanceof BrowserAssistanceError) {
    return c.json({ ok: false, error: { code: error.code, message: error.message } }, error.status as 409 | 503);
  }
  return c.json({ ok: false, error: { code: 'BROWSER_LIVE_ERROR', message: error instanceof Error ? error.message : String(error) } }, 500);
}

export function registerBrowserRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;
  registerBrowserVaultRoutes(authenticated, deps);
  registerBrowserInteractionRoutes(authenticated, deps);

  authenticated.post('/api/browser/profile/clear-site', strictRateLimitMiddleware, bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.admin')) return c.json({ error: 'Forbidden' }, 403);
    const body = z.object({ origin: z.string().max(2048) }).safeParse(await c.req.json().catch(() => null));
    const origin = body.success ? parseProfileOrigin(body.data.origin) : undefined;
    if (!origin) return c.json({ error: 'Enter a site origin, such as https://example.com.' }, 400);
    const config = service.currentConfig.browser;
    const path = config.driver.kind === 'playwright' ? resolveBrowserProfilePath(config, defaultBrowserProfilePath()) : undefined;
    if (!path) return c.json({ error: 'The configured Gateway browser has no saved profile.' }, 409);
    try {
      return c.json({ ok: true, ...await clearBrowserProfileSite(path, origin) });
    } catch (error) {
      if (error instanceof BrowserProfileBusy) return c.json({ error: error.message }, 409);
      return c.json({ error: 'Unable to update the saved browser profile.' }, 500);
    }
  });

  authenticated.post('/api/browser/profile/reset-managed', strictRateLimitMiddleware, async (c) => {
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'gateway.admin')) {
      return c.json({ ok: false, error: 'Forbidden' }, 403);
    }
    const config = service.currentConfig.browser;
    if (config.driver.kind !== 'managed_chrome' || config.profile?.storage === 'temporary') {
      return c.json({ ok: false, error: 'The configured managed browser does not use a persistent profile.' }, 409);
    }
    const profile = resolveManagedChromeProfile(config, 'reset');
    if (profile.ephemeral) {
      return c.json({ ok: false, error: 'Temporary profiles reset automatically.' }, 409);
    }
    const profilesRoot = resolve(config.profile?.dir?.trim() || join(resolveStateDir(), 'chrome-profiles'));
    const rel = relative(profilesRoot, profile.userDataDir);
    if (!rel || rel.startsWith('..') || resolve(profilesRoot, rel) !== profile.userDataDir) {
      return c.json({ ok: false, error: 'Refusing to clear a profile path outside the managed profiles directory.' }, 400);
    }
    try {
      await shutdownAllManagedChrome();
      const cleared = existsSync(profile.userDataDir);
      if (cleared) {
        rmSync(profile.userDataDir, { recursive: true, force: true });
      }
      log.info({ slug: profile.slug, cleared, userDataDir: profile.userDataDir }, 'Managed Chrome profile reset');
      return c.json({ ok: true, payload: { slug: profile.slug, cleared } });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });

  authenticated.get('/api/browser/preview/:conversationId', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c)) return c.json({ available: false });
    const conversationId = c.req.param('conversationId');
    const clientId = c.req.query('clientId')?.trim() || c.req.header('X-Xopc-Client-Id')?.trim();
    const principal = getGatewayPrincipal(c);
    const actorKey = clientId ? `${principal.principalId}:${clientId}` : undefined;
    const managed = service.managedBrowserLive?.status(conversationId, actorKey, principal.deviceId);
    if (managed?.available) return c.json(managed);
    const wait = browserAssistance(conversationId);
    if (wait?.status === 'open' && wait.checkpoint.extensionTab) {
      const target = wait.checkpoint.extensionTab;
      return c.json({
        available: true, mode: 'extension' as const, status: 'needs_user' as const,
        runId: wait.originRunId,
        browserSessionId: wait.checkpoint.browserSessionId, assistanceId: wait.id,
        ...(wait.checkpoint.category ? { assistanceCategory: wait.checkpoint.category } : {}),
        ...(wait.checkpoint.formHints ? { assistanceFormHints: wait.checkpoint.formHints } : {}),
        url: target.origin, reason: wait.checkpoint.reason, sourceDevice: service.endpointTools.registry.get(target.endpointId)?.displayName,
      });
    }
    const target = service.browserPreviews.currentTarget(conversationId);
    if (!target) return c.json(latestBrowserOutcome(conversationId) ?? managed ?? { available: false });
    return c.json({
      available: true,
      mode: 'extension' as const,
      status: 'running' as const,
      runId: target.runId,
      browserSessionId: target.browserSessionId,
      previewTargetId: target.previewTargetId,
      privacyPaused: false,
      url: target.origin,
      sourceDevice: service.endpointTools.registry.get(target.endpointId)?.displayName,
    });
  });

  authenticated.get('/api/browser/preview/:conversationId/outcome-thumbnail', (c) => {
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    if (!canViewBrowserPreview(c)) return c.body(null, 403);
    const conversationId = c.req.param('conversationId');
    const runId = c.req.query('runId')?.trim() || undefined;
    const bytes = getBrowserOutcomeThumbnail(conversationId, runId);
    if (!bytes) return c.body(null, 404);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  const extensionWait = (c: Context) => {
    const principal = chromeDevicePrincipal(c);
    if (!principal || !hasGatewayScope(principal.scopes, 'sessions.read') || !hasGatewayScope(principal.scopes, 'agents.run')) return undefined;
    const wait = browserAssistance(c.req.param('conversationId') ?? '');
    const target = wait?.checkpoint.extensionTab;
    if (!wait || !target) return undefined;
    const endpoint = service.endpointTools.registry.get(target.endpointId);
    if (endpoint?.kind !== 'browser' || endpoint.principalId !== principal.deviceId) return undefined;
    return { wait, target };
  };

  authenticated.get('/api/browser/extension/:conversationId/assistance', (c) => {
    c.header('Cache-Control', 'no-store');
    const current = extensionWait(c);
    return c.json({ payload: current?.wait.status === 'open' ? {
      waitId: current.wait.id, tabId: current.target.tabId, origin: current.target.origin,
    } : null });
  });

  authenticated.post('/api/browser/extension/:conversationId/handback', bodyLimit({ maxSize: 4096 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const current = extensionWait(c);
    if (!current) return c.json({ error: { message: 'The original Chrome tab is unavailable.' } }, 404);
    const input = z.strictObject({ waitId: z.uuid(), tabId: z.number().int().positive(), origin: z.string().max(600) })
      .safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: { message: 'Invalid Chrome handback.' } }, 400);
    const isCompatibleOrigin = (() => {
      if (input.data.origin === current.target.origin) return true;
      const candidate = URL.parse(input.data.origin);
      const expected = URL.parse(current.target.origin);
      if (!candidate || !expected || candidate.protocol !== expected.protocol || candidate.port !== expected.port) {
        return false;
      }
      if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return false;
      return candidate.hostname.endsWith(`.${expected.hostname}`) || expected.hostname.endsWith(`.${candidate.hostname}`);
    })();
    if (
      current.wait.status === 'cancelled'
      || current.wait.status === 'completed'
      || input.data.waitId !== current.wait.id
      || input.data.tabId !== current.target.tabId
      || !isCompatibleOrigin
    ) {
      return c.json({ error: { message: 'Return to the original site in the same Chrome tab.' } }, 409);
    }
    try {
      service.resumeBrowserAssistance(current.wait.conversationId, current.wait.id);
      service.managedBrowserLive?.clearControlForExternalHandback(current.wait.conversationId);
      return c.json({ ok: true });
    } catch (error) {
      if (!(error instanceof BrowserAssistanceError)) throw error;
      return c.json({ error: { code: error.code, message: error.message } }, { status: error.status as 409 });
    }
  });

  authenticated.post('/api/browser/extension/:conversationId/focus', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser control is not authorized.' } }, 403);
    }
    const conversationId = c.req.param('conversationId');
    const wait = browserAssistance(conversationId);
    const previewTarget = service.browserPreviews.currentTarget(conversationId);
    const managed = service.managedBrowserLive?.status(conversationId);

    let endpointId: string | undefined;
    let sessionId: string | undefined;
    let tabId: number | undefined;

    if (wait?.status === 'open' && wait.checkpoint.extensionTab) {
      endpointId = wait.checkpoint.extensionTab.endpointId;
      tabId = wait.checkpoint.extensionTab.tabId;
      sessionId = wait.checkpoint.browserSessionId;
    } else if (previewTarget) {
      endpointId = previewTarget.endpointId;
      tabId = previewTarget.tabId;
      sessionId = previewTarget.browserSessionId;
    } else if (managed?.available && managed.driver === 'extension') {
      sessionId = managed.browserSessionId;
      const parsedTab = Number(managed.browserTabId);
      if (Number.isInteger(parsedTab) && parsedTab > 0) tabId = parsedTab;
      const connectedBrowser = service.endpointTools.registry.list().find((item) =>
        item.kind === 'browser' && item.tools.some((tool) => tool.descriptor.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME),
      );
      endpointId = connectedBrowser?.endpointId;
    }

    if (!endpointId || !sessionId) {
      return c.json({ ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'No active Chrome tab found for this conversation.' } }, 404);
    }

    const tool = service.endpointTools.registry.getTool(endpointId, BROWSER_CONTROL_ENDPOINT_TOOL_NAME);
    if (!tool) {
      return c.json({ ok: false, error: { code: 'DRIVER_UNAVAILABLE', message: 'Chrome extension is offline. Open Chrome to continue.' } }, 409);
    }

    try {
      const response = await service.endpointTools.invocations.invoke({
        endpointId,
        toolCallId: `browser-focus:${randomUUID()}`,
        toolName: tool.descriptor.name,
        arguments: {
          input: {
            action: 'live_focus_tab',
            sessionId,
            ...(tabId !== undefined ? { tabId } : {}),
          },
          timeoutMs: 4_000,
          visualFallback: false,
        },
        descriptorRevision: tool.revision,
      });
      const jsonItem = response.content.find((item) => item.type === 'json');
      const result = jsonItem && 'value' in jsonItem ? (jsonItem.value as { ok?: boolean; error?: { message?: string } }) : undefined;
      if (result && result.ok === false) {
        return c.json({
          ok: false,
          error: { code: 'SESSION_NOT_FOUND', message: result.error?.message || 'The Chrome tab is no longer open.' },
        }, 409);
      }
      if (process.platform === 'darwin') {
        void runProcess({ program: 'open', args: ['-a', 'Google Chrome'], timeoutMs: 5_000, maxOutputBytes: 8_192 });
      }
      return c.json({ ok: true, focused: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to focus Chrome tab.';
      return c.json({ ok: false, error: { code: 'DRIVER_UNAVAILABLE', message } }, 409);
    }
  });

  authenticated.post('/api/browser/extension/:conversationId/resume', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser handback is not authorized.' } }, 403);
    }
    const conversationId = c.req.param('conversationId');
    const wait = browserAssistance(conversationId);
    if (!wait || wait.status !== 'open' || !wait.checkpoint.extensionTab) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No pending Chrome handback for this conversation.' } }, 404);
    }
    try {
      service.managedBrowserLive?.clearControlForExternalHandback(conversationId);
      service.resumeBrowserAssistance(conversationId, wait.id);
      return c.json({ ok: true });
    } catch (error) {
      if (!(error instanceof BrowserAssistanceError)) throw error;
      return c.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status as 409 });
    }
  });

  authenticated.get('/api/browser/managed/:conversationId/frame', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.body(null, 403);
    const after = Number(c.req.query('after') ?? '0');
    if (!Number.isSafeInteger(after) || after < 0) return c.body(null, 400);
    const clientId = c.req.query('clientId')?.trim() || c.req.header('X-Xopc-Client-Id')?.trim() || 'viewer';
    const actorKey = `${getGatewayPrincipal(c).principalId}:${clientId}`;
    const conversationId = c.req.param('conversationId');
    const thumbnail = c.req.query('thumbnail') === '1';
    const canShowThumbnail = () => {
      const status = service.managedBrowserLive?.status(conversationId);
      return (status?.status === 'running' || status?.status === 'needs_user')
        && !status.takeoverPending && !status.privacyPaused;
    };
    if (thumbnail && !canShowThumbnail()) return c.body(null, 423);
    let result: Awaited<ReturnType<typeof service.managedBrowserLive.waitForFrame>>;
    try {
      result = await service.managedBrowserLive.waitForFrame(
        conversationId,
        actorKey,
        after,
        1200,
        c.req.raw.signal,
        c.req.query('browserSessionId'),
        getGatewayPrincipal(c).deviceId,
      );
    } catch (error) {
      log.warn({ err: error, conversationId }, 'Managed browser frame poll failed');
      return managedErrorResponse(c, error);
    }
    if (result.kind === 'unavailable') return c.body(null, 404);
    if (result.kind === 'privacy_paused' || (thumbnail && !canShowThumbnail())) return c.body(null, 423);
    if (result.kind === 'empty') return c.body(null, 204);
    c.header('Content-Type', 'image/jpeg');
    c.header('X-Xopc-Preview-Frame', String(result.frame.seq));
    c.header('X-Xopc-Viewport-Width', String(result.frame.width));
    c.header('X-Xopc-Viewport-Height', String(result.frame.height));
    if (!thumbnail) {
      const overlayMeta = service.managedBrowserLive.getFrameOverlayMeta(
        conversationId,
        actorKey,
        getGatewayPrincipal(c).deviceId,
      );
      if (typeof overlayMeta.inPageOverlay === 'boolean') {
        c.header('X-Xopc-Preview-InPage-Overlay', overlayMeta.inPageOverlay ? '1' : '0');
      }
      if (overlayMeta.overlay) {
        c.header('X-Xopc-Preview-Overlay', Buffer.from(JSON.stringify(overlayMeta.overlay), 'utf8').toString('base64'));
      }
    }
    return c.body(Uint8Array.from(result.frame.bytes));
  });

  authenticated.post('/api/browser/managed/:conversationId/takeover', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser takeover is not authorized.' } }, 403);
    const parsed = managedTakeoverBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid takeover request.' } }, 400);
    try {
      const payload = await service.managedBrowserLive.takeover(
        c.req.param('conversationId'),
        managedActor(c, parsed.data.clientId),
        parsed.data.browserSessionId,
        parsed.data.assistanceId,
        undefined,
        parsed.data.nativeView ? { nativeView: true } : undefined,
      );
      return c.json({ ok: true, payload });
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/heartbeat', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser control is not authorized.' } }, 403);
    const parsed = managedEpochBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid heartbeat request.' } }, 400);
    try {
      const actor = managedActor(c, parsed.data.clientId);
      const payload = service.managedBrowserLive.heartbeat(c.req.param('conversationId'), actor.actorKey, parsed.data.epoch);
      return c.json({ ok: true, payload });
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/pause-grace', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser control is not authorized.' } }, 403);
    const parsed = managedPauseGraceBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid background grace request.' } }, 400);
    try {
      const actor = managedActor(c, parsed.data.clientId);
      const payload = service.managedBrowserLive.pauseForBackgroundGrace(
        c.req.param('conversationId'),
        actor.actorKey,
        parsed.data.epoch,
        parsed.data.graceMs,
      );
      return c.json({ ok: true, payload });
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/recover-assistance', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser recovery is not authorized.' } }, 403);
    const parsed = managedRecoverAssistanceBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid recovery request.' } }, 400);
    try {
      const actor = managedActor(c, parsed.data.clientId);
      const payload = await service.recoverManagedBrowserAssistance(
        c.req.param('conversationId'),
        parsed.data.waitId,
        actor.actorKey,
        actor.deviceId,
      );
      return c.json({ ok: true, payload });
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/release', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser control is not authorized.' } }, 403);
    const parsed = managedOptionalEpochBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid release request.' } }, 400);
    const actor = managedActor(c, parsed.data.clientId);
    const payload = service.managedBrowserLive.release(c.req.param('conversationId'), actor.actorKey, parsed.data.epoch);
    return c.json({ ok: true, payload: payload ?? null });
  });

  authenticated.post('/api/browser/managed/:conversationId/handback', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser handback is not authorized.' } }, 403);
    const parsed = managedHandbackBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid handback request.' } }, 400);
    try {
      const actor = managedActor(c, parsed.data.clientId);
      const payload = service.managedBrowserLive.handback(c.req.param('conversationId'), actor.actorKey, parsed.data.epoch, parsed.data.browserSessionId, parsed.data.assistanceId, actor.deviceId);
      return c.json({ ok: true, payload });
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/viewport', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser viewport control is not authorized.' } }, 403);
    }
    const parsed = managedViewportBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid viewport request.' } }, 400);
    }
    try {
      const actor = managedActor(c, parsed.data.clientId);
      const payload = await service.managedBrowserLive.setViewportPreset(
        c.req.param('conversationId'),
        actor.actorKey,
        parsed.data.preset,
        parsed.data.epoch,
      );
      return c.json({ ok: true, payload });
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/stop', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Stopping browser task is not authorized.' } }, 403);
    }
    const parsed = managedTakeoverBodySchema.extend({ runId: z.string().min(1).max(160).optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid stop request.' } }, 400);
    }
    try {
      const actor = managedActor(c, parsed.data.clientId);
      const conversationId = c.req.param('conversationId');
      await service.managedBrowserLive.stopTask(conversationId, actor.actorKey,
        parsed.data.browserSessionId, parsed.data.assistanceId, parsed.data.runId);
      service.emit?.('browser.assistance.settled', { conversationId });
      return c.json({ ok: true });
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/focus-window', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Native browser window focus');
    }
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Focusing browser window is not authorized.' } }, 403);
    }
    const anchorBoundsSchema = z.object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().positive(),
      height: z.number().positive(),
    }).strict().optional();
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = z.object({ anchorBounds: anchorBoundsSchema }).strict().safeParse(rawBody ?? {});
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid focus-window payload.' } }, 400);
    }
    const focused = await service.managedBrowserLive.focusNativeWindow(
      c.req.param('conversationId'),
      parsed.data.anchorBounds,
    );
    if (!focused) {
      return c.json({ ok: false, error: { code: 'UNAVAILABLE', message: 'No headed browser window is available for this session.' } }, 404);
    }
    return c.json({ ok: true });
  });

  authenticated.post('/api/browser/managed/:conversationId/input', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c) || !service.managedBrowserLive) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser input is not authorized.' } }, 403);
    const parsed = managedInputBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid browser input payload.' } }, 400);
    try {
      const actor = managedActor(c, parsed.data.clientId);
      await service.managedBrowserLive.input(
        c.req.param('conversationId'),
        actor.actorKey,
        parsed.data.epoch,
        parsed.data.seq,
        parsed.data.event as Parameters<typeof service.managedBrowserLive.input>[4],
      );
      return c.body(null, 204);
    } catch (error) {
      return managedErrorResponse(c, error);
    }
  });

  const snapshotPath = '/api/browser/preview/:requestId/snapshot';
  authenticated.post(snapshotPath, bodyLimit({ maxSize: 80 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const chrome = chromeDevicePrincipal(c);
    const token = c.req.header('X-Xopc-Preview');
    if (!chrome || !token || c.req.header('Content-Type') !== 'image/jpeg') return c.body(null, 403);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const stored = service.browserPreviews.publishSnapshot(c.req.param('requestId'), chrome.principalId, token, bytes);
    return c.body(null, stored ? 204 : 404);
  });

  authenticated.get(snapshotPath, (c) => {
    c.header('Cache-Control', 'no-store');
    const token = c.req.header('X-Xopc-Preview');
    if (!token) return c.body(null, 403);
    const after = Number(c.req.query('after') ?? '0');
    if (!Number.isSafeInteger(after) || after < 0) return c.body(null, 400);
    const result = service.browserPreviews.readSnapshot(c.req.param('requestId'), getGatewayPrincipal(c).principalId, token, after);
    if (!result) return c.body(null, 404);
    if (!result.snapshot) return c.body(null, 204);
    c.header('Content-Type', 'image/jpeg');
    c.header('X-Xopc-Preview-Frame', String(result.snapshot.version));
    return c.body(Uint8Array.from(result.snapshot.bytes));
  });

  authenticated.get('/api/browser/playbooks', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser playbooks access is not authorized.' } }, 403);
    }
    const rawOrigin = c.req.query('origin')?.trim();
    try {
      const store = getSharedSitePlaybookStore();
      const items = store.list(rawOrigin || undefined).map(toPlaybookSummary);
      return c.json({ ok: true, payload: { playbooks: items } });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid origin query';
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message } }, 400);
    }
  });

  authenticated.delete('/api/browser/playbooks/:id', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canViewBrowserPreview(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Deleting browser playbooks is not authorized.' } }, 403);
    }
    const id = c.req.param('id').trim();
    if (!id) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing playbook id' } }, 400);
    }
    const deleted = getSharedSitePlaybookStore().delete(id);
    if (!deleted) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Playbook not found' } }, 404);
    }
    return c.json({ ok: true });
  });

  authenticated.get('/api/browser/chrome-attach/discover', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Local Chrome attach discovery');
    }
    if (!canViewBrowserPreview(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser discovery is not authorized.' } }, 403);
    }
    const endpoints = await discoverUserChromeDebugEndpoints();
    return c.json({
      ok: true,
      payload: {
        available: endpoints.length > 0,
        endpoints: endpoints.map((ep) => ({
          brand: ep.brand,
          port: ep.port,
          source: ep.source,
        })),
      },
    });
  });

  authenticated.post('/api/browser/chrome-attach/open-debug-page', strictRateLimitMiddleware, async (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Local Chrome remote debugging');
    }
    if (!isLocalOwnerRequest(c, service)) {
      return c.json({ ok: false, error: 'Local owner access required.' }, 403);
    }
    const body = await c.req.json().catch(() => ({})) as { channel?: unknown };
    const allowedChannels: ReadonlyArray<NativeChromeAttachChannel> = ['auto', 'chrome', 'edge', 'brave', 'chromium'];
    const configuredChannel = service.currentConfig.browser.driver.kind === 'chrome_attach'
      ? service.currentConfig.browser.driver.channel
      : 'auto';
    const channel: NativeChromeAttachChannel =
      typeof body.channel === 'string' && allowedChannels.includes(body.channel as NativeChromeAttachChannel)
        ? body.channel as NativeChromeAttachChannel
        : configuredChannel;
    try {
      const payload = await openChromeRemoteDebuggingPage({ channel });
      return c.json({ ok: true, payload });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  authenticated.get('/api/browser/tabs', (c) => {
    const conversationId = (c.req.query('conversationId') ?? '').trim();
    if (!conversationId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Missing conversationId' } }, 400);
    }
    const binding = getBrowserTabBinding(conversationId);
    if (!binding) return c.json({ ok: true, payload: { tabs: [] } });
    if (!canManageBrowserSession(c, service, conversationId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Tab binding belongs to another device' } }, 403);
    }
    return c.json({
      ok: true,
      payload: {
        tabs: [{
          id: binding.id,
          title: new URL(binding.urlOrigin).hostname,
          url: binding.urlOrigin,
          documentId: binding.documentId,
          active: true,
        }],
      },
    });
  });

  authenticated.get('/api/browser/tab-bindings/:conversationId', (c) => {
    const conversationId = c.req.param('conversationId').trim();
    const binding = getBrowserTabBinding(conversationId);
    if (!binding) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Tab binding not found' } }, 404);
    if (!canManageBrowserSession(c, service, conversationId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Tab binding belongs to another device' } }, 403);
    }
    return c.json({ ok: true, payload: binding });
  });

  authenticated.put('/api/browser/tab-bindings/:conversationId', async (c) => {
    const principal = chromeDevicePrincipal(c);
    if (!principal?.deviceId) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Chrome device access required' } }, 403);
    }
    const parsed = browserTabBindingRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid tab binding' } }, 400);
    }
    const endpoint = service.endpointTools.registry.get(parsed.data.endpointId);
    if (!service.endpointTools.registry.verifyTurnClaim(parsed.data.endpointId, parsed.data.turnToken)
      || endpoint?.kind !== 'browser' || endpoint.principalId !== principal.deviceId) {
      return c.json({ ok: false, error: { code: 'INVALID_ENDPOINT', message: 'Browser endpoint is not active' } }, 401);
    }
    const conversationId = c.req.param('conversationId').trim();
    if (!conversationId || !await service.sessions.getSession(conversationId)) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Session not found' } }, 404);
    }
    const { turnToken: _turnToken, ...bindingInput } = parsed.data;
    const binding = setBrowserTabBinding({
      ...bindingInput,
      conversationId,
      principalId: principal.deviceId,
    });
    return c.json({ ok: true, payload: binding });
  });

  authenticated.delete('/api/browser/tab-bindings/:conversationId', (c) => {
    const conversationId = c.req.param('conversationId').trim();
    if (!canManageBrowserSession(c, service, conversationId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Tab binding belongs to another device' } }, 403);
    }
    return c.json({ ok: true, payload: { removed: deleteBrowserTabBinding(conversationId) } });
  });

  authenticated.get('/api/browser/extension-status', async (c) => {
    try {
      return c.json(await extensionStatus(service, isLocalOwnerRequest(c, service)));
    } catch (error) {
      return c.json({
        running: false,
        connected: false,
        driverKind: 'extension',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  authenticated.get('/api/browser/status', async (c) => {
    const config = service.currentConfig.browser;
    const localManagementAvailable = isLocalOwnerRequest(c, service);
    if (!config.enabled) {
      return c.json({ ok: true, payload: { enabled: false, driverKind: config.driver.kind, state: 'disabled' } });
    }
    const desktopManagedConnected = Boolean(findDesktopManagedBrowserEndpoint(service.endpointTools));
    const driverStatus = config.driver.kind === 'extension'
      ? await extensionStatus(service, localManagementAvailable)
        .catch((error) => ({ error: error instanceof Error ? error.message : String(error) }))
      : config.driver.kind === 'playwright'
        ? await import('../../../browser/providers/playwright-doctor.js').then(({ playwrightChromiumDoctor }) => playwrightChromiumDoctor())
        : config.driver.kind === 'managed_chrome'
          ? await import('../../../browser/managed-chrome/index.js').then(async ({ findManagedChromeBinaryForConfig }) => {
              const binary = await findManagedChromeBinaryForConfig(config);
              return {
                installed: Boolean(binary),
                ...(binary ? { brand: binary.brand, executablePath: binary.executablePath, source: binary.source } : {}),
                electronFallbackAvailable: desktopManagedConnected,
              };
            })
          : config.driver.kind === 'chrome_attach'
            ? await discoverUserChromeDebugEndpoints({
                channel: config.driver.channel,
                userDataDir: config.driver.userDataDir,
                port: config.driver.port,
              }).then((endpoints) => ({
                available: endpoints.length > 0,
                endpoints: endpoints.map((ep) => ({ brand: ep.brand, port: ep.port, source: ep.source })),
              }))
            : config.driver.kind === 'electron'
              ? { connected: desktopManagedConnected }
              : undefined;
    const extensionConnected = config.driver.kind === 'extension'
      ? (driverStatus as { connected?: boolean }).connected === true
      : true;
    const readiness = await checkBrowserReadiness(service.currentConfig, {
      extensionConnected,
      desktopManagedConnected,
      checkExtensionInstall: localManagementAvailable,
    });
    const extensionProtocolDetail = config.driver.kind === 'extension'
      && driverStatus
      && 'socketConnected' in driverStatus
      && driverStatus.socketConnected
      && !driverStatus.connected
      ? `Chrome extension protocol ${driverStatus.protocolVersion ?? 'unknown'} does not match ${driverStatus.expectedProtocolVersion ?? 'the gateway'}. Reload the extension in Chrome.`
      : undefined;
    return c.json({
      ok: true,
      payload: {
        enabled: true,
        driverKind: config.driver.kind,
        localManagementAvailable,
        state: !readiness && extensionConnected ? 'ready' : 'needs_attention',
        reason: readiness?.hint.reason ?? (extensionConnected ? undefined : 'extension_not_connected'),
        detail: readiness?.hint.detail ?? extensionProtocolDetail,
        driverStatus,
      },
    });
  });

  authenticated.post('/api/browser/test', strictRateLimitMiddleware, async (c) => {
    if (!isLocalOwnerRequest(c, service)) {
      return c.json({ ok: false, error: 'Local owner access required.' }, 403);
    }
    if (!service.currentConfig.browser.enabled) {
      return c.json({ ok: false, error: 'Browser Control is disabled.' }, 400);
    }
    const startedAt = Date.now();
    let testSession: Awaited<ReturnType<typeof launchUnifiedPlaywrightSession>> | undefined;
    try {
      testSession = await launchUnifiedPlaywrightSession({
        sessionId: `probe-${startedAt}`,
        conversationId: `probe-${startedAt}`,
        config: service.currentConfig.browser,
        endpointTools: service.endpointTools,
      });
      return c.json({
        ok: true,
        payload: { driverKind: service.currentConfig.browser.driver.kind, durationMs: Date.now() - startedAt },
      });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
    } finally {
      await testSession?.close().catch(() => {});
    }
  });

  authenticated.post('/api/browser/extension/install', strictRateLimitMiddleware, async (c) => {
    if (!isLocalOwnerRequest(c, service)) {
      return c.json({ ok: false, error: 'Local owner access required.' }, 403);
    }
    const body = await c.req.json().catch(() => ({})) as { force?: unknown };
    try {
      const {
        browserExtDoctor,
        ensureBrowserExtensionArtifacts,
        installBrowserNativeMessagingHost,
      } = await import('../../../browser/providers/browser-ext-install.js');
      const result = await ensureBrowserExtensionArtifacts({ force: body.force === true });
      const nativeHost = await installBrowserNativeMessagingHost({
        configPath: service.getHealth().configPath,
      });
      return c.json({ ok: true, payload: { ...result, nativeHost, doctor: await browserExtDoctor() } });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });

  authenticated.get('/api/browser/extension/archive', strictRateLimitMiddleware, async (c) => {
    if (!isOwnerRequest(c)) {
      return c.json({ ok: false, error: 'Owner access required.' }, 403);
    }
    try {
      const { createBrowserExtensionArchive } = await import('../../../browser/providers/browser-ext-install.js');
      const archive = await createBrowserExtensionArchive();
      const body = new Uint8Array(archive.data.byteLength);
      body.set(archive.data);
      return c.body(body, 200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${archive.filename}"`,
        'Cache-Control': 'private, no-store',
      });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });

  authenticated.post('/api/browser/extension/open', strictRateLimitMiddleware, async (c) => {
    if (!isLocalOwnerRequest(c, service)) {
      return c.json({ ok: false, error: 'Local owner access required.' }, 403);
    }
    const body = await c.req.json().catch(() => ({})) as { action?: unknown };
    const action = body.action === 'chrome' || body.action === 'folder' || body.action === 'both'
      ? body.action
      : 'both';
    try {
      const { openBrowserExtensionInstallUi } = await import('../../../browser/providers/browser-ext-install.js');
      return c.json({ ok: true, payload: await openBrowserExtensionInstallUi({ action }) });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  authenticated.get('/api/browser/playwright/doctor', async (c) => {
    if (isCloudCellMode()) {
      return cloudCellUnavailableResponse(c, 'Playwright Chromium doctor');
    }
    try {
      const { playwrightChromiumDoctor } = await import('../../../browser/providers/playwright-doctor.js');
      return c.json({ ok: true, payload: await playwrightChromiumDoctor() });
    } catch (error) {
      return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });
}

import { getDesktopExecutionGrant } from '../../../storage/sqlite/desktop-execution-repository.js';
import { z } from 'zod';
import {
  endpointPrincipalRegistrationSchema,
} from '@xopcai/endpoint-tools-protocol';
import type { Hono } from 'hono';

import { getEndpointDeviceSettings, renameEndpointDevice } from '../../../storage/sqlite/endpoint-device-settings-repository.js';
import { runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import {
  createEndpointPrincipal,
  getDevice,
  getEndpointPrincipal,
  listDevices,
  listEndpointPrincipals,
  revokeEndpointPrincipal,
  revokeDevice,
  listEndpointToolInvocationAuditPage,
} from '../../../storage/sqlite/index.js';
import { getP2pLinkService } from '../../../p2p-link/index.js';
import { parseEndpointPublicKey } from '../../../endpoint-tools/auth.js';
import { desktopDeviceEndpointKey } from '../../../endpoint-tools/desktop-observation.js';
import { endpointToolRevision } from '../../../endpoint-tools/registry.js';
import {
  ENDPOINT_UPLOAD_MAX_BYTES,
  EndpointUploadError,
} from '../../../endpoint-tools/upload-service.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { createLogger } from '../../../utils/logger.js';

const log = createLogger('EndpointUpload');

async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        value.fill(0);
        throw new EndpointUploadError('Uploaded file is too large', 'UPLOAD_TOO_LARGE');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
    for (const chunk of chunks) chunk.fill(0);
    reader.releaseLock();
  }
}

export function registerEndpointToolRoutes(
  authenticated: Hono,
  deps: AuthenticatedRouteDeps,
): void {
  authenticated.get('/api/endpoint-tools/devices', (c) => {
    const liveList = deps.service.endpointTools.registry.list();
    const liveEndpointIds = new Set(liveList.map((ep) => ep.endpointId));
    const endpointsByPrincipal = new Map<string, typeof liveList>();
    for (const endpoint of liveList) {
      const endpoints = endpointsByPrincipal.get(endpoint.principalId) ?? [];
      endpoints.push(endpoint);
      endpointsByPrincipal.set(endpoint.principalId, endpoints);
    }

    const wakeablesByPrincipal = new Map<string, NonNullable<ReturnType<NonNullable<typeof deps.service.endpointTools.wakeProvider>['listWakeable']>>[number]>();
    for (const wakeable of deps.service.endpointTools.wakeProvider?.listWakeable() ?? []) {
      wakeablesByPrincipal.set(wakeable.principalId, wakeable);
      if (liveEndpointIds.has(wakeable.endpointId)) continue;
      const endpoints = endpointsByPrincipal.get(wakeable.principalId) ?? [];
      endpoints.push({
        principalId: wakeable.principalId,
        endpointId: wakeable.endpointId,
        connectionId: 'wakeable',
        displayName: wakeable.displayName,
        kind: wakeable.kind,
        platform: wakeable.platform,
        appVersion: wakeable.appVersion,
        availability: 'background',
        lifecycle: 'wakeable',
        lastHeartbeatAt: 0,
        tools: wakeable.tools.map((descriptor) => ({
          descriptor,
          revision: endpointToolRevision(descriptor),
        })),
        ...(wakeable.workspaceSummary ? { workspaceSummary: wakeable.workspaceSummary } : {}),
      });
      endpointsByPrincipal.set(wakeable.principalId, endpoints);
    }

    const devicesById = new Map(listDevices().map((device) => [device.id, device]));
    const principalsById = new Map(listEndpointPrincipals().map((principal) => [principal.id, principal]));
    const ids = new Set([
      ...devicesById.keys(),
      ...principalsById.keys(),
      ...wakeablesByPrincipal.keys(),
    ]);
    const actor = getGatewayPrincipal(c);
    const devices = [...ids].filter(id => actor.kind !== 'device' || id === actor.deviceId).map((id) => {
      const access = devicesById.get(id);
      const principal = principalsById.get(id);
      const wakeable = wakeablesByPrincipal.get(id);
      const settings = principal ? getEndpointDeviceSettings(id) : undefined;
      const lastSeenAt = Math.max(access?.lastSeenAt ?? 0, principal?.lastSeenAt ?? 0) || undefined;
      const createdAtRaw = Math.min(
        access?.createdAt ?? Number.POSITIVE_INFINITY,
        principal?.createdAt ?? Number.POSITIVE_INFINITY,
      );
      return {
        id,
        displayName: settings?.nickname ?? principal?.displayName ?? access?.displayName ?? wakeable?.displayName ?? id,
        settingsRevision: settings?.revision ?? 0,
        kind: principal?.kind ?? wakeable?.kind ?? (access?.platform === 'chrome' ? 'browser' : access?.platform === 'desktop' ? 'desktop' : 'mobile'),
        platform: principal?.platform ?? wakeable?.platform ?? access?.platform ?? 'unknown',
        createdAt: Number.isFinite(createdAtRaw) ? createdAtRaw : 0,
        ...(lastSeenAt ? { lastSeenAt } : {}),
        access: access ? {
          scopes: access.scopes,
          requestProofVersion: access.requestProofVersion,
          createdAt: access.createdAt,
          ...(access.lastSeenAt ? { lastSeenAt: access.lastSeenAt } : {}),
          ...(access.revokedAt ? { revokedAt: access.revokedAt } : {}),
        } : null,
        principal: principal ? {
          createdAt: principal.createdAt,
          ...(principal.lastSeenAt ? { lastSeenAt: principal.lastSeenAt } : {}),
          ...(principal.revokedAt ? { revokedAt: principal.revokedAt } : {}),
        } : null,
        endpoints: endpointsByPrincipal.get(id) ?? [],
      };
    }).sort((left, right) => (right.lastSeenAt ?? right.createdAt) - (left.lastSeenAt ?? left.createdAt));

    return c.json({ ok: true, payload: devices });
  });

  authenticated.post('/api/endpoint-tools/devices/revoke', async (c) => {
    const body = await c.req.json().catch(() => null) as { ids?: unknown; onlyOffline?: unknown } | null;
    if (!Array.isArray(body?.ids) || body.ids.length === 0 || body.ids.length > 100
      || body.ids.some((id) => typeof id !== 'string' || !id.trim())) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Expected 1 to 100 device ids' } }, 400);
    }
    if (body.onlyOffline !== undefined && typeof body.onlyOffline !== 'boolean') {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Expected onlyOffline to be a boolean' } }, 400);
    }

    const ids = new Set(body.ids.map((id) => (id as string).trim()));
    const runtime = deps.service.endpointTools;
    if (body.onlyOffline && runtime.registry.list().some(endpoint => ids.has(endpoint.principalId))) {
      return c.json({ ok: false, error: { code: 'DEVICE_ONLINE', message: 'A selected device is online' } }, 409);
    }
    const revokedDevices = runSqliteWriteTransaction(() => Array.from(ids, id => {
      const access = getDevice(id);
      const principal = getEndpointPrincipal(id);
      const accessRevoked = Boolean(access && access.revokedAt === undefined && revokeDevice(id));
      const principalRevoked = Boolean(principal && principal.revokedAt === undefined && revokeEndpointPrincipal(id));
      return { id, found: Boolean(access || principal), accessRevoked, principalRevoked };
    }));
    const p2pRevocations: Promise<unknown>[] = [];
    const results = revokedDevices.map(({ id, found, accessRevoked, principalRevoked }) => {
      if (accessRevoked || principalRevoked) runtime.registry.revokePrincipal(id);
      if (accessRevoked) {
        deps.service.realtime.disconnectPrincipal(id);
        deps.service.voiceRealtime.disconnectPrincipal(id);
        deps.service.noteRecordingLiveStreams?.disconnectPrincipal(id);
        deps.service.tuiTerminalWs?.disconnectPrincipal(id);
        p2pRevocations.push(getP2pLinkService().revokeDevicePeer(id));
      }
      if (principalRevoked) {
        for (const endpoint of runtime.registry.list()) {
          if (endpoint.principalId === id) runtime.disconnect(endpoint.endpointId, 'Device revoked');
        }
      }
      return { id, found, revoked: accessRevoked || principalRevoked };
    });
    if (p2pRevocations.length > 0) {
      await Promise.all(p2pRevocations);
    }
    return c.json({ ok: true, payload: { results } });
  });

  authenticated.post('/api/endpoint-tools/principals', async (c) => {
    const parsed = endpointPrincipalRegistrationSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid endpoint principal' } }, 400);
    }
    const gatewayPrincipal = getGatewayPrincipal(c);
    if (gatewayPrincipal.kind === 'device') {
      const device = gatewayPrincipal.deviceId ? getDevice(gatewayPrincipal.deviceId) : undefined;
      const ownsPrincipal = parsed.data.principalId === gatewayPrincipal.deviceId;
      const compatibleKind = device?.platform === 'bridge'
        ? (parsed.data.kind === 'bridge' || parsed.data.kind === 'sandbox') && parsed.data.publicKey === desktopDeviceEndpointKey(device)
        : device?.platform === 'chrome'
        ? parsed.data.kind === 'browser' && parsed.data.platform === 'chrome'
        : device?.platform === 'desktop' ? parsed.data.kind === 'desktop' && parsed.data.platform === 'desktop'
          && (device.scopes.includes('desktop.observe.state') || device.scopes.includes('desktop.observe.screen') || device.scopes.includes('desktop.execute') && getDesktopExecutionGrant(device.id)?.active) && parsed.data.publicKey === desktopDeviceEndpointKey(device)
        : parsed.data.kind === 'mobile';
      if (!ownsPrincipal || !compatibleKind) {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Endpoint identity does not match this device' } }, 403);
      }
    }
    try {
      parseEndpointPublicKey(parsed.data.publicKey);
    } catch {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid endpoint public key' } }, 400);
    }
    const existing = getEndpointPrincipal(parsed.data.principalId);
    if (existing && !existing.revokedAt
      && existing.displayName === parsed.data.displayName
      && existing.kind === parsed.data.kind
      && existing.platform === parsed.data.platform
      && existing.publicKey === parsed.data.publicKey) {
      return c.json({ ok: true, payload: existing }, 200);
    }
    if (existing) {
      if (existing.revokedAt) {
        return c.json({
          ok: false,
          error: { code: 'PRINCIPAL_REVOKED', message: 'Endpoint principal was revoked' },
        }, 403);
      }
      return c.json({ ok: false, error: { code: 'CONFLICT', message: 'Endpoint principal already exists' } }, 409);
    }
    const principal = createEndpointPrincipal({
      id: parsed.data.principalId,
      displayName: parsed.data.displayName,
      kind: parsed.data.kind,
      platform: parsed.data.platform,
      publicKey: parsed.data.publicKey,
    });
    return c.json({ ok: true, payload: principal }, 201);
  });

  authenticated.get('/api/endpoint-tools/invocations', (c) => {
    const page = Number(c.req.query('page') ?? 1);
    const pageSize = Number(c.req.query('pageSize') ?? 20);
    const status = c.req.query('status');
    const effect = c.req.query('effect');
    const operationId = c.req.query('operationId');
    const actor = getGatewayPrincipal(c), requestedPrincipalId = c.req.query('principalId');
    if (actor.kind === 'device' && (!actor.deviceId || requestedPrincipalId !== undefined && requestedPrincipalId !== actor.deviceId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Device audit belongs to another principal' } }, 403);
    }
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100
      || (status && !['running', 'succeeded', 'failed'].includes(status))
      || (effect && !['read', 'write', 'destructive'].includes(effect))
      || (operationId !== undefined && !z.uuid().safeParse(operationId).success)) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid invocation filters' } }, 400);
    }
    return c.json({
      ok: true,
      payload: listEndpointToolInvocationAuditPage({
        page,
        pageSize,
        query: c.req.query('query'),
        principalId: actor.kind === 'device' ? actor.deviceId : requestedPrincipalId,
        operationId,
        status: status as 'running' | 'succeeded' | 'failed' | undefined,
        effect: effect as 'read' | 'write' | 'destructive' | undefined,
      }),
    });
  });

  authenticated.post('/api/endpoint-tools/invocations/:invocationId/files', async (c) => {
    const invocationId = c.req.param('invocationId');
    const endpointId = c.req.header('x-endpoint-id') ?? '';
    const token = c.req.header('x-endpoint-upload-token') ?? '';
    const name = c.req.query('name') ?? '';
    const mimeType = c.req.header('content-type')?.split(';', 1)[0]?.trim() ?? '';
    const declaredLength = Number(c.req.header('content-length') ?? 0);
    if (declaredLength > ENDPOINT_UPLOAD_MAX_BYTES) {
      return c.json({ ok: false, error: { code: 'RESULT_TOO_LARGE', message: 'Uploaded file is too large' } }, 413);
    }
    const actor = getGatewayPrincipal(c);
    const endpoint = deps.service.endpointTools.registry.get(endpointId);
    if (actor.kind !== 'owner' && !(actor.kind === 'device' && actor.deviceId === endpoint?.principalId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Upload belongs to another device' } }, 403);
    }
    let bytes: Uint8Array | undefined;
    try {
      const limits = deps.service.endpointTools.uploads.getGrantLimits(invocationId, endpointId, token);
      if (declaredLength > limits.maxBytes) throw new EndpointUploadError('Uploaded file is too large', 'UPLOAD_TOO_LARGE');
      bytes = await readBoundedBody(c.req.raw.body, limits.maxBytes);
      const file = await deps.service.endpointTools.uploads.uploadValidated({
        invocationId,
        endpointId,
        token,
        name,
        mimeType,
        bytes,
      });
      return c.json({
        ok: true,
        payload: {
          type: 'file' as const,
          fileId: file.fileId,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          sha256: file.sha256,
        },
      }, 201);
    } catch (error) {
      const code = error instanceof EndpointUploadError ? error.code : 'UPLOAD_FAILED';
      const status = code === 'UPLOAD_TOO_LARGE' ? 413 : code === 'UPLOAD_BUSY' ? 429 : 400;
      log.warn({ invocationId, endpointId, phase: 'frame_upload', errorCode: code, httpStatus: status,
        size: bytes?.byteLength ?? declaredLength }, `Endpoint upload rejected: ${code}`);
      return c.json({
        ok: false,
        error: { code, message: error instanceof EndpointUploadError ? error.message : 'Endpoint upload failed' },
      }, status);
    } finally { bytes?.fill(0); }
  });

  authenticated.get('/api/endpoint-tools/files/:fileId', (c) => {
    const file = deps.service.endpointTools.uploads.getFile(c.req.param('fileId'));
    const actor = getGatewayPrincipal(c);
    if (file && actor.kind !== 'owner' && !(actor.kind === 'device' && actor.deviceId === file.principalId)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Endpoint file is not accessible' } }, 403);
    }
    const bytes = file && deps.service.endpointTools.uploads.readFile(file.fileId);
    if (!file || !bytes) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Endpoint file not found' } }, 404);
    }
    c.header('Content-Type', file.mimeType);
    c.header('Content-Length', String(file.size));
    c.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return c.body(body);
  });
}

export function registerDeviceSettingsRoutes(authenticated: Hono): void {
  authenticated.patch('/api/endpoint-tools/devices/:principalId', async c => {
    const parsed = z.strictObject({ nickname: z.string().trim().min(1).max(80),
      expectedRevision: z.number().int().nonnegative() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid device settings' } }, 400);
    const actor = getGatewayPrincipal(c);
    const id = c.req.param('principalId');
    if (actor.kind !== 'owner' && !(actor.kind === 'device' && actor.deviceId === id)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Device settings are not accessible' } }, 403);
    }
    const principal = getEndpointPrincipal(id);
    if (!principal || principal.revokedAt) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Device is unavailable' } }, 404);
    const settings = renameEndpointDevice(id, parsed.data.nickname, parsed.data.expectedRevision);
    if (!settings) return c.json({ ok: false, error: { code: 'CONFLICT', message: 'Device settings changed. Refresh before saving.' } }, 409);
    return c.json({ ok: true, payload: settings });
  });

}

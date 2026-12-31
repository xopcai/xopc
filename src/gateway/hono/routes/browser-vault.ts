import { bodyLimit } from 'hono/body-limit';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  BROWSER_VAULT_PERSONAL_DETAIL_KINDS,
  type BrowserVaultPersonalDetailKind,
} from '@xopcai/gateway-contract';

import { BrowserAssistanceError } from '../../../browser/assistance.js';
import { ManagedBrowserLiveError } from '../../../browser/managed-live-runtime.js';
import { BrowserVaultError, normalizeVaultOrigin } from '../../../browser/vault/browser-vault.js';
import { detectExternalVaultProviders } from '../../../browser/vault/external-provider.js';
import { getDevice } from '../../../storage/sqlite/device-access-repository.js';
import { createLogger } from '../../../utils/logger.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const log = createLogger('Gateway:BrowserVault');

const vaultPolicySchema = z.enum(['manual_only', 'ask', 'auto']);

const createVaultEntrySchema = z.strictObject({
  origin: z.string().min(1).max(2048),
  label: z.string().max(120).optional(),
  username: z.string().min(1).max(512),
  password: z.string().min(1).max(4096),
  totpSecret: z.string().max(512).optional(),
  policy: vaultPolicySchema.optional(),
  notes: z.string().max(500).optional(),
});

const updateVaultEntrySchema = z.strictObject({
  label: z.string().max(120).optional(),
  username: z.string().min(1).max(512).optional(),
  password: z.string().min(1).max(4096).optional(),
  totpSecret: z.string().max(512).optional(),
  policy: vaultPolicySchema.optional(),
  notes: z.string().max(500).optional(),
});

const personalDetailKindSchema = z.enum(BROWSER_VAULT_PERSONAL_DETAIL_KINDS);

const createVaultItemBodySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('login'),
    origin: z.string().min(1).max(2048),
    label: z.string().max(120).optional(),
    username: z.string().min(1).max(512),
    password: z.string().min(1).max(4096),
    totpSecret: z.string().max(512).optional(),
    policy: vaultPolicySchema.optional(),
    notes: z.string().max(500).optional(),
  }),
  z.strictObject({
    kind: z.literal('credential'),
    title: z.string().min(1).max(64),
    owner: z.string().max(32).optional(),
    account: z.string().max(320).optional(),
    password: z.string().max(4096).optional(),
    totpSecret: z.string().max(512).optional(),
    website: z.string().max(256).optional(),
    notes: z.string().max(500).optional(),
  }),
  z.strictObject({
    kind: z.literal('personal_info'),
    detailKind: personalDetailKindSchema,
    value: z.string().min(1).max(1024),
    owner: z.string().max(32).optional(),
    fieldLabel: z.string().max(40).optional(),
  }),
]);

const updateGenericCredentialBodySchema = z.strictObject({
  revision: z.number().int().positive().optional(),
  title: z.string().min(1).max(64).optional(),
  owner: z.string().min(1).max(32).optional(),
  account: z.string().max(320).nullable().optional(),
  password: z.string().max(4096).nullable().optional(),
  totpSecret: z.string().max(512).nullable().optional(),
  website: z.string().max(256).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
});

const updatePersonalInfoBodySchema = z.strictObject({
  revision: z.number().int().positive().optional(),
  value: z.string().min(1).max(1024).optional(),
  owner: z.string().max(32).nullable().optional(),
  fieldLabel: z.string().max(40).nullable().optional(),
});

const importVaultCsvSchema = z.strictObject({
  csv: z.string().min(1).max(512 * 1024),
  defaultPolicy: z.enum(['ask', 'manual_only']).optional(),
  onDuplicate: z.enum(['skip', 'update']).optional(),
});

const managedVaultFillSchema = z.strictObject({
  clientId: z.string().min(1).max(160),
  epoch: z.number().int().positive(),
  credentialId: z.string().min(1).max(80),
});

const managedVaultSaveSchema = z.strictObject({
  clientId: z.string().min(1).max(160),
  epoch: z.number().int().positive(),
  label: z.string().max(120).optional(),
  username: z.string().min(1).max(512),
  password: z.string().min(1).max(4096),
  totpSecret: z.string().max(512).optional(),
  policy: vaultPolicySchema.optional(),
  notes: z.string().max(500).optional(),
});

function isActiveMobileDevice(deviceId?: string): boolean {
  if (!deviceId) return false;
  const device = getDevice(deviceId);
  const mobileAllowed = device?.platform === 'android'
    || device?.platform === 'ios'
    || device?.platform === 'harmonyos';
  return mobileAllowed && device.revokedAt === undefined;
}

function describeVaultActor(c: Context): { actorKind: string; actorLabel?: string } {
  const principal = getGatewayPrincipal(c);
  if (principal.kind === 'device' && principal.deviceId) {
    const device = getDevice(principal.deviceId);
    const label = device ? `${device.displayName} (${device.platform})` : principal.deviceId;
    return { actorKind: 'mobile_device', actorLabel: label };
  }
  return { actorKind: principal.kind, actorLabel: principal.principalId };
}

function canAccessBrowserVault(c: Context): boolean {
  const principal = getGatewayPrincipal(c);
  if (!hasGatewayScope(principal.scopes, 'sessions.read') || !hasGatewayScope(principal.scopes, 'agents.run')) return false;
  if (principal.kind === 'owner' || principal.kind === 'trusted-proxy') return true;
  if (principal.kind !== 'device') return false;
  return isActiveMobileDevice(principal.deviceId);
}

function canAdministerBrowserVault(c: Context): boolean {
  const principal = getGatewayPrincipal(c);
  if (principal.kind === 'owner' || principal.kind === 'trusted-proxy') {
    return hasGatewayScope(principal.scopes, 'gateway.admin');
  }
  if (principal.kind === 'device' && isActiveMobileDevice(principal.deviceId)) {
    return hasGatewayScope(principal.scopes, 'vault.manage');
  }
  return false;
}

function vaultErrorResponse(c: Context, error: unknown) {
  if (error instanceof BrowserVaultError) {
    return c.json(
      { ok: false, error: { code: error.code, message: error.message } },
      error.status as 400 | 404 | 409 | 500,
    );
  }
  if (error instanceof ManagedBrowserLiveError) {
    return c.json(
      { ok: false, error: { code: error.code, message: error.message } },
      error.status as 404 | 409 | 429,
    );
  }
  if (error instanceof BrowserAssistanceError) {
    return c.json(
      { ok: false, error: { code: error.code, message: error.message } },
      error.status as 409 | 503,
    );
  }
  return c.json({ ok: false, error: { code: 'VAULT_ERROR', message: 'Vault operation failed.' } }, 500);
}

export function registerBrowserVaultRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;

  authenticated.get('/api/browser/vault', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser vault access is not authorized.' } }, 403);
    }
    const originParam = c.req.query('origin')?.trim();
    const isAdmin = canAdministerBrowserVault(c);
    if (!isAdmin) {
      const { conversationId, clientId, epoch } = c.req.query();
      const actor = getGatewayPrincipal(c);
      const live = conversationId && clientId
        ? service.managedBrowserLive?.status(conversationId, `${actor.principalId}:${clientId}`)
        : undefined;
      if (!live?.available || !live.ownControl || String(live.controlEpoch) !== epoch ||
          !originParam || originParam !== live.vaultOrigin) {
        return c.json({ ok: false, error: { code: 'BROWSER_CONTROL_LOST', message: 'Take control of this site first.' } }, 409);
      }
    }
    try {
      const entries = (originParam
        ? service.browserVault.list(originParam)
        : service.browserVault.list()
      ).map((entry) => {
        if (isAdmin && !originParam) return entry;
        const host = new URL(entry.origin).hostname;
        const label = entry.label === `${host} (${entry.usernameHint})` ? host : entry.label;
        return { ...entry, label, username: entry.usernameHint, notes: undefined };
      });
      return c.json({
        ok: true,
        payload: {
          entries,
          canManage: isAdmin,
          keyProtection: service.browserVault.getKeyProtection(),
        },
      });
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.get('/api/browser/vault/audit', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewing vault audit history requires vault management access.' } }, 403);
    }
    const rawLimit = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    return c.json({
      ok: true,
      payload: {
        entries: service.browserVault.listAudit(limit),
        keyProtection: service.browserVault.getKeyProtection(),
      },
    });
  });

  // ── Unified Vault Items API (`login` + `credential` + `personal_info`) ──────

  authenticated.get('/api/browser/vault/items', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Managing vault items requires owner admin access.' } }, 403);
    }
    try {
      return c.json({
        ok: true,
        payload: {
          logins: service.browserVault.list(),
          credentials: service.browserVault.listGenericCredentials(),
          personalInfo: service.browserVault.listPersonalInfo(),
          canManage: true,
          keyProtection: service.browserVault.getKeyProtection(),
        },
      });
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.get('/api/browser/vault/items/:kind/:id', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewing vault details requires owner admin access.' } }, 403);
    }
    const kind = c.req.param('kind');
    const id = c.req.param('id');
    try {
      if (kind === 'login') {
        return c.json({ ok: true, payload: { kind, item: service.browserVault.getLoginDetail(id) } });
      }
      if (kind === 'credential') {
        return c.json({ ok: true, payload: { kind, item: service.browserVault.getGenericCredentialDetail(id) } });
      }
      if (kind === 'personal_info') {
        return c.json({ ok: true, payload: { kind, item: service.browserVault.getPersonalInfoDetail(id) } });
      }
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Unknown vault item kind.' } }, 400);
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/vault/items', strictRateLimitMiddleware, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Managing vault items requires owner admin access.' } }, 403);
    }
    const parsed = createVaultItemBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid vault item payload.' } }, 400);
    }
    try {
      if (parsed.data.kind === 'login') {
        const item = service.browserVault.create(parsed.data);
        service.browserVault.recordAudit({
          action: 'create',
          origin: item.origin,
          credentialId: item.id,
          ...describeVaultActor(c),
          outcome: 'ok',
          detail: `policy=${item.policy}`,
        });
        return c.json({ ok: true, payload: { kind: 'login', item } }, 201);
      }
      if (parsed.data.kind === 'credential') {
        const item = service.browserVault.createGenericCredential(parsed.data);
        service.browserVault.recordAudit({
          action: 'create',
          credentialId: item.id,
          ...describeVaultActor(c),
          outcome: 'ok',
          detail: `generic_credential:${item.title}`,
        });
        return c.json({ ok: true, payload: { kind: 'credential', item } }, 201);
      }
      const item = service.browserVault.createPersonalInfo({
        detailKind: parsed.data.detailKind as BrowserVaultPersonalDetailKind,
        value: parsed.data.value,
        owner: parsed.data.owner,
        fieldLabel: parsed.data.fieldLabel,
      });
      service.browserVault.recordAudit({
        action: 'create_personal_info',
        credentialId: item.id,
        ...describeVaultActor(c),
        outcome: 'ok',
        detail: `personal_info:${item.detailKind}`,
      });
      return c.json({ ok: true, payload: { kind: 'personal_info', item } }, 201);
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.put('/api/browser/vault/items/:kind/:id', strictRateLimitMiddleware, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Managing vault items requires owner admin access.' } }, 403);
    }
    const kind = c.req.param('kind');
    const id = c.req.param('id');
    const rawBody = await c.req.json().catch(() => null);
    try {
      if (kind === 'login') {
        const parsed = updateVaultEntrySchema.safeParse(rawBody);
        if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid login update.' } }, 400);
        const item = service.browserVault.update(id, parsed.data);
        service.browserVault.recordAudit({ action: 'update', origin: item.origin, credentialId: item.id, ...describeVaultActor(c), outcome: 'ok' });
        return c.json({ ok: true, payload: { kind, item } });
      }
      if (kind === 'credential') {
        const parsed = updateGenericCredentialBodySchema.safeParse(rawBody);
        if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid credential update.' } }, 400);
        const item = service.browserVault.updateGenericCredential(id, parsed.data);
        service.browserVault.recordAudit({ action: 'update', credentialId: item.id, ...describeVaultActor(c), outcome: 'ok' });
        return c.json({ ok: true, payload: { kind, item } });
      }
      if (kind === 'personal_info') {
        const parsed = updatePersonalInfoBodySchema.safeParse(rawBody);
        if (!parsed.success) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid personal info update.' } }, 400);
        const item = service.browserVault.updatePersonalInfo(id, parsed.data);
        service.browserVault.recordAudit({ action: 'update_personal_info', credentialId: item.id, ...describeVaultActor(c), outcome: 'ok' });
        return c.json({ ok: true, payload: { kind, item } });
      }
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Unknown vault item kind.' } }, 400);
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.delete('/api/browser/vault/items/:kind/:id', strictRateLimitMiddleware, (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Managing vault items requires owner admin access.' } }, 403);
    }
    const kind = c.req.param('kind');
    const id = c.req.param('id');
    const revParam = c.req.query('revision');
    const expectedRevision = revParam && /^\d+$/.test(revParam) ? Number.parseInt(revParam, 10) : undefined;
    try {
      let deleted = false;
      if (kind === 'login') deleted = service.browserVault.delete(id);
      else if (kind === 'credential') deleted = service.browserVault.deleteGenericCredential(id, expectedRevision);
      else if (kind === 'personal_info') deleted = service.browserVault.deletePersonalInfo(id, expectedRevision);
      else return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Unknown vault item kind.' } }, 400);
      if (!deleted) {
        return c.json({ ok: false, error: { code: 'VAULT_ENTRY_NOT_FOUND', message: 'Vault item was not found.' } }, 404);
      }
      service.browserVault.recordAudit({
        action: kind === 'personal_info' ? 'delete_personal_info' : 'delete',
        credentialId: id,
        ...describeVaultActor(c),
        outcome: 'ok',
      });
      return c.json({ ok: true, payload: { deleted: true } });
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.get('/api/browser/vault/providers', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser vault access is not authorized.' } }, 403);
    }
    const providers = await detectExternalVaultProviders();
    return c.json({ ok: true, payload: { providers, keyProtection: service.browserVault.getKeyProtection() } });
  });

  authenticated.post('/api/browser/vault/import-csv', strictRateLimitMiddleware, bodyLimit({ maxSize: 600 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Importing vault credentials requires owner admin access.' } }, 403);
    }
    const parsed = importVaultCsvSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid CSV import payload.' } }, 400);
    }
    try {
      const result = service.browserVault.importFromCsv(parsed.data.csv, {
        defaultPolicy: parsed.data.defaultPolicy,
        onDuplicate: parsed.data.onDuplicate,
      });
      service.browserVault.recordAudit({
        action: 'import_csv',
        ...describeVaultActor(c),
        outcome: 'ok',
        detail: `imported=${result.imported} updated=${result.updated}`,
      });
      log.info(
        { imported: result.imported, updated: result.updated, skipped: result.skipped },
        'Imported browser vault credentials from CSV',
      );
      return c.json({ ok: true, payload: result });
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/vault', strictRateLimitMiddleware, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Managing vault credentials requires owner admin access.' } }, 403);
    }
    const parsed = createVaultEntrySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid vault credential payload.' } }, 400);
    }
    try {
      const entry = service.browserVault.create(parsed.data);
      service.browserVault.recordAudit({
        action: 'create',
        origin: entry.origin,
        credentialId: entry.id,
        ...describeVaultActor(c),
        outcome: 'ok',
        detail: `policy=${entry.policy}`,
      });
      log.info({ credentialId: entry.id, origin: entry.origin, policy: entry.policy }, 'Browser vault credential saved');
      return c.json({ ok: true, payload: { entry } }, 201);
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.patch('/api/browser/vault/:id', strictRateLimitMiddleware, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Managing vault credentials requires owner admin access.' } }, 403);
    }
    const parsed = updateVaultEntrySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid vault credential update.' } }, 400);
    }
    try {
      const entry = service.browserVault.update(c.req.param('id'), parsed.data);
      service.browserVault.recordAudit({
        action: 'update',
        origin: entry.origin,
        credentialId: entry.id,
        ...describeVaultActor(c),
        outcome: 'ok',
        detail: `policy=${entry.policy}`,
      });
      log.info({ credentialId: entry.id, origin: entry.origin, policy: entry.policy }, 'Browser vault credential updated');
      return c.json({ ok: true, payload: { entry } });
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.delete('/api/browser/vault/:id', strictRateLimitMiddleware, (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAdministerBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Managing vault credentials requires owner admin access.' } }, 403);
    }
    const id = c.req.param('id');
    const existing = service.browserVault.getMeta(id);
    const deleted = service.browserVault.delete(id);
    if (!deleted) {
      return c.json({ ok: false, error: { code: 'VAULT_ENTRY_NOT_FOUND', message: 'Vault credential was not found.' } }, 404);
    }
    service.browserVault.recordAudit({
      action: 'delete',
      origin: existing?.origin,
      credentialId: id,
      ...describeVaultActor(c),
      outcome: 'ok',
    });
    log.info({ credentialId: id }, 'Browser vault credential deleted');
    return c.json({ ok: true });
  });

  authenticated.post('/api/browser/managed/:conversationId/vault-fill', strictRateLimitMiddleware, bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c) || !service.managedBrowserLive) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser vault fill is not authorized.' } }, 403);
    }
    const parsed = managedVaultFillSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid vault fill request.' } }, 400);
    }
    const conversationId = c.req.param('conversationId');
    const principal = getGatewayPrincipal(c);
    const actorKey = `${principal.principalId}:${parsed.data.clientId}`;
    try {
      const liveStatus = service.managedBrowserLive.status(conversationId, actorKey);
      if (!liveStatus?.available || !liveStatus.ownControl || liveStatus.controlEpoch !== parsed.data.epoch) {
        throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Take over the browser before filling saved credentials.', 409);
      }
      const liveOrigin = normalizeVaultOrigin(liveStatus.url);
      const { meta, secret } = await service.browserVault.resolveSecretForOriginAsync(parsed.data.credentialId, liveOrigin);
      const result = await service.managedBrowserLive.fillVaultCredentials(
        conversationId,
        actorKey,
        parsed.data.epoch,
        meta.origin,
        secret,
      );
      service.browserVault.recordAudit({
        action: 'fill_password',
        origin: result.origin,
        credentialId: meta.id,
        conversationId,
        ...describeVaultActor(c),
        outcome: 'ok',
        detail: `user=${result.filledUsername ? 'yes' : 'no'} pass=${result.filledPassword ? 'yes' : 'no'}`,
      });
      log.info(
        { conversationId, credentialId: meta.id, origin: result.origin, filledUsername: result.filledUsername, filledPassword: result.filledPassword },
        'Filled browser vault credential during user takeover',
      );
      return c.json({
        ok: true,
        payload: {
          credentialId: meta.id,
          origin: result.origin,
          filledUsername: result.filledUsername,
          filledPassword: result.filledPassword,
        },
      });
    } catch (error) {
      if (error instanceof BrowserVaultError && error.code === 'VAULT_ORIGIN_MISMATCH') {
        service.browserVault.recordAudit({
          action: 'denied',
          credentialId: parsed.data.credentialId,
          conversationId,
          ...describeVaultActor(c),
          outcome: 'denied',
          detail: 'fill_password origin_mismatch',
        });
      }
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/vault-totp', strictRateLimitMiddleware, bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c) || !service.managedBrowserLive) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser vault 2FA fill is not authorized.' } }, 403);
    }
    const parsed = managedVaultFillSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid vault 2FA fill request.' } }, 400);
    }
    const conversationId = c.req.param('conversationId');
    const principal = getGatewayPrincipal(c);
    const actorKey = `${principal.principalId}:${parsed.data.clientId}`;
    try {
      const liveStatus = service.managedBrowserLive.status(conversationId, actorKey);
      if (!liveStatus?.available || !liveStatus.ownControl || liveStatus.controlEpoch !== parsed.data.epoch) {
        throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Take over the browser before filling a 2FA code.', 409);
      }
      const liveOrigin = normalizeVaultOrigin(liveStatus.url);
      const { meta, code, remainingSeconds, period } = await service.browserVault.generateTotpForOriginAsync(parsed.data.credentialId, liveOrigin);
      const result = await service.managedBrowserLive.fillVaultTotp(
        conversationId,
        actorKey,
        parsed.data.epoch,
        meta.origin,
        code,
      );
      service.browserVault.recordAudit({
        action: 'fill_totp',
        origin: result.origin,
        credentialId: meta.id,
        conversationId,
        ...describeVaultActor(c),
        outcome: 'ok',
        detail: `filled=${result.filled ? 'yes' : 'no'}`,
      });
      log.info(
        { conversationId, credentialId: meta.id, origin: result.origin, filled: result.filled },
        'Filled browser vault TOTP 2FA code during user takeover',
      );
      return c.json({
        ok: true,
        payload: {
          credentialId: meta.id,
          origin: result.origin,
          filled: result.filled,
          remainingSeconds,
          period,
        },
      });
    } catch (error) {
      if (error instanceof BrowserVaultError && error.code === 'VAULT_ORIGIN_MISMATCH') {
        service.browserVault.recordAudit({
          action: 'denied',
          credentialId: parsed.data.credentialId,
          conversationId,
          ...describeVaultActor(c),
          outcome: 'denied',
          detail: 'fill_totp origin_mismatch',
        });
      }
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/managed/:conversationId/vault-save', strictRateLimitMiddleware, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c) || !service.managedBrowserLive) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Saving browser vault credentials is not authorized.' } }, 403);
    }
    const parsed = managedVaultSaveSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid takeover vault save payload.' } }, 400);
    }
    const conversationId = c.req.param('conversationId');
    const principal = getGatewayPrincipal(c);
    const actorKey = `${principal.principalId}:${parsed.data.clientId}`;
    try {
      const liveStatus = service.managedBrowserLive.status(conversationId, actorKey);
      if (!liveStatus?.available || !liveStatus.ownControl || liveStatus.controlEpoch !== parsed.data.epoch) {
        throw new ManagedBrowserLiveError('BROWSER_CONTROL_LOST', 'Take over the browser before saving credentials for this site.', 409);
      }
      const liveOrigin = normalizeVaultOrigin(liveStatus.url);
      const entry = service.browserVault.create({
        origin: liveOrigin,
        label: parsed.data.label,
        username: parsed.data.username,
        password: parsed.data.password,
        totpSecret: parsed.data.totpSecret,
        policy: parsed.data.policy,
        notes: parsed.data.notes,
      });
      service.browserVault.recordAudit({
        action: 'takeover_save',
        origin: entry.origin,
        credentialId: entry.id,
        conversationId,
        ...describeVaultActor(c),
        outcome: 'ok',
        detail: `policy=${entry.policy}`,
      });
      log.info(
        { conversationId, credentialId: entry.id, origin: entry.origin, policy: entry.policy },
        'Saved browser vault credential during user takeover',
      );
      const host = new URL(entry.origin).hostname;
      const safeLabel = entry.label === `${host} (${entry.usernameHint})` ? host : entry.label;
      return c.json(
        {
          ok: true,
          payload: {
            entry: {
              ...entry,
              label: safeLabel,
              username: entry.usernameHint,
              notes: undefined,
            },
          },
        },
        201,
      );
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });
}

import { bodyLimit } from 'hono/body-limit';
import type { Context, Hono } from 'hono';
import { z } from 'zod';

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

function canAccessBrowserVault(c: Context): boolean {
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

function canAdministerBrowserVault(c: Context): boolean {
  const principal = getGatewayPrincipal(c);
  return (principal.kind === 'owner' || principal.kind === 'trusted-proxy')
    && hasGatewayScope(principal.scopes, 'gateway.admin');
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
      return c.json({ ok: true, payload: { entries, canManage: isAdmin } });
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
    return c.json({ ok: true, payload: { providers } });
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
    const deleted = service.browserVault.delete(id);
    if (!deleted) {
      return c.json({ ok: false, error: { code: 'VAULT_ENTRY_NOT_FOUND', message: 'Vault credential was not found.' } }, 404);
    }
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
      const { meta, secret } = service.browserVault.resolveSecretForOrigin(parsed.data.credentialId, liveOrigin);
      const result = await service.managedBrowserLive.fillVaultCredentials(
        conversationId,
        actorKey,
        parsed.data.epoch,
        meta.origin,
        secret,
      );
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
      const { meta, code, remainingSeconds, period } = service.browserVault.generateTotpForOrigin(parsed.data.credentialId, liveOrigin);
      const result = await service.managedBrowserLive.fillVaultTotp(
        conversationId,
        actorKey,
        parsed.data.epoch,
        meta.origin,
        code,
      );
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
      return vaultErrorResponse(c, error);
    }
  });
}

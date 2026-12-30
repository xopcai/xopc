import { randomUUID } from 'node:crypto';
import { bodyLimit } from 'hono/body-limit';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';
import {
  BROWSER_VAULT_PERSONAL_DETAIL_KINDS,
  isSensitiveFinancialOrigin,
  type BrowserVaultPersonalDetailKind,
} from '@xopcai/gateway-contract';

import { browserAssistance, BrowserAssistanceError, type BrowserAssistance } from '../../../browser/assistance.js';
import { ManagedBrowserLiveError } from '../../../browser/managed-live-runtime.js';
import { BrowserVaultError, normalizeVaultOrigin, type BrowserVaultEntryMeta } from '../../../browser/vault/browser-vault.js';
import { detectExternalVaultProviders } from '../../../browser/vault/external-provider.js';
import { credentialFillScript, totpFillScript } from '../../../browser/vault/fill-script.js';
import { stagedVaultSaves } from '../../../browser/vault/staged-save.js';
import { parseTotpSecret } from '../../../browser/vault/totp.js';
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

const assistanceVaultLoginSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('saved'),
    assistanceId: z.string().min(1).max(160),
    credentialId: z.string().min(1).max(80),
    autoResume: z.boolean().optional(),
  }),
  z.strictObject({
    mode: z.literal('direct'),
    assistanceId: z.string().min(1).max(160),
    username: z.string().trim().min(1).max(512),
    password: z.string().min(1).max(4096),
    label: z.string().max(120).optional(),
    totpSecret: z.string().max(512).optional(),
    saveToVault: z.boolean().optional(),
    deferSaveUntilVerified: z.boolean().optional(),
    policy: vaultPolicySchema.optional(),
    autoResume: z.boolean().optional(),
  }),
]);

const assistanceVaultOtpSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('totp'),
    assistanceId: z.string().min(1).max(160),
    credentialId: z.string().min(1).max(80),
    autoResume: z.boolean().optional(),
  }),
  z.strictObject({
    mode: z.literal('code'),
    assistanceId: z.string().min(1).max(160),
    code: z.string().trim().min(1).max(32),
    autoResume: z.boolean().optional(),
  }),
]);

type AssistanceVaultTarget =
  | {
      kind: 'managed';
      wait: BrowserAssistance;
      origin: string;
    }
  | {
      kind: 'extension';
      wait: BrowserAssistance;
      origin: string;
      endpointId: string;
      tabId: number;
      sessionId: string;
    };

function maskVaultEntryForClient(entry: BrowserVaultEntryMeta): BrowserVaultEntryMeta {
  const host = new URL(entry.origin).hostname;
  const label = entry.label === `${host} (${entry.usernameHint})` ? host : entry.label;
  return { ...entry, label, username: entry.usernameHint, notes: undefined };
}

function resolveAssistanceVaultTarget(
  service: AuthenticatedRouteDeps['service'],
  conversationId: string,
  assistanceId: string,
): AssistanceVaultTarget {
  const wait = browserAssistance(conversationId);
  if (!wait || wait.status !== 'open' || wait.id !== assistanceId) {
    throw new ManagedBrowserLiveError(
      'BROWSER_TARGET_CHANGED',
      'This login request is no longer active. Refresh and try again.',
      409,
    );
  }
  const managedStatus = service.managedBrowserLive?.status(conversationId);
  if (managedStatus?.available && managedStatus.browserSessionId === wait.checkpoint.browserSessionId) {
    if (managedStatus.controlOwner) {
      throw new ManagedBrowserLiveError(
        'BROWSER_CONTROL_BUSY',
        `${managedStatus.controlOwner} is currently controlling this browser.`,
        409,
      );
    }
    if (managedStatus.privacyPaused || managedStatus.takeoverPending || managedStatus.approvalPending) {
      throw new ManagedBrowserLiveError(
        'BROWSER_CONTROL_BUSY',
        'Finish the active browser review or control session before filling credentials.',
        409,
      );
    }
    if (!managedStatus.vaultAvailable) {
      throw new ManagedBrowserLiveError('VAULT_FILL_UNSUPPORTED', 'Autofill is unavailable on this browser.', 409);
    }
    const origin = normalizeVaultOrigin(managedStatus.url || wait.checkpoint.url);
    return { kind: 'managed', wait, origin };
  }
  if (wait.checkpoint.extensionTab) {
    const ext = wait.checkpoint.extensionTab;
    const tool = service.endpointTools.registry.getTool?.(ext.endpointId, BROWSER_CONTROL_ENDPOINT_TOOL_NAME);
    if (!tool) {
      throw new ManagedBrowserLiveError('DRIVER_UNAVAILABLE', 'Chrome extension is offline. Open Chrome to continue.', 409);
    }
    const origin = normalizeVaultOrigin(ext.origin || wait.checkpoint.url);
    return {
      kind: 'extension',
      wait,
      origin,
      endpointId: ext.endpointId,
      tabId: ext.tabId,
      sessionId: wait.checkpoint.browserSessionId,
    };
  }
  throw new ManagedBrowserLiveError('VAULT_FILL_UNSUPPORTED', 'Direct vault login is unavailable for this browser target.', 409);
}

async function invokeExtensionLiveVaultFill(
  service: AuthenticatedRouteDeps['service'],
  target: Extract<AssistanceVaultTarget, { kind: 'extension' }>,
  payload: { kind: 'credentials'; script: string } | { kind: 'totp'; script: string },
): Promise<{ filledUsername?: boolean; filledPassword?: boolean; filled?: boolean }> {
  const tool = service.endpointTools.registry.getTool?.(target.endpointId, BROWSER_CONTROL_ENDPOINT_TOOL_NAME);
  if (!tool) {
    throw new ManagedBrowserLiveError('DRIVER_UNAVAILABLE', 'Chrome extension is offline. Open Chrome to continue.', 409);
  }
  let response: Awaited<ReturnType<typeof service.endpointTools.invocations.invoke>>;
  try {
    response = await service.endpointTools.invocations.invoke({
      endpointId: target.endpointId,
      toolCallId: `browser-vault-fill:${randomUUID()}`,
      toolName: tool.descriptor.name,
      arguments: {
        input: {
          action: 'live_vault_fill',
          sessionId: target.sessionId,
          tabId: target.tabId,
          origin: target.origin,
          script: payload.script,
          kind: payload.kind,
        },
        timeoutMs: 6_000,
        visualFallback: false,
      },
      descriptorRevision: tool.revision,
    });
  } catch {
    throw new ManagedBrowserLiveError(
      'DRIVER_UNAVAILABLE',
      'Chrome extension did not respond. Check Chrome and retry.',
      409,
    );
  }
  const jsonItem = response.content.find((item) => item.type === 'json');
  const result = jsonItem && 'value' in jsonItem
    ? (jsonItem.value as {
        ok?: boolean;
        receipt?: {
          live?: { filledUsername?: boolean; filledPassword?: boolean; filled?: boolean };
          data?: { vault?: { filledUsername?: boolean; filledPassword?: boolean; filled?: boolean } };
        };
        error?: { code?: string; message?: string };
      })
    : undefined;
  if (!result || result.ok === false) {
    const code = result?.error?.code === 'BLOCKED_URL'
      ? 'VAULT_ORIGIN_MISMATCH'
      : result?.error?.code === 'SESSION_NOT_FOUND'
        ? 'BROWSER_TARGET_CHANGED'
        : 'VAULT_FILL_UNSUPPORTED';
    throw new ManagedBrowserLiveError(code, result?.error?.message || 'Could not fill credentials in Chrome.', 409);
  }
  const live = result.receipt?.live ?? result.receipt?.data?.vault;
  return {
    filledUsername: Boolean(live?.filledUsername),
    filledPassword: Boolean(live?.filledPassword),
    filled: Boolean(live?.filled),
  };
}

function buildVaultLoginResumeNote(result: { filledUsername: boolean; filledPassword: boolean }): string {
  if (result.filledUsername && result.filledPassword) {
    return '用户已在聊天内通过安全凭据库（Vault）向当前页面填入了账号和密码（密码对你不可见）。请先调用 `await page.observe()` 检查当前页面状态，然后点击页面上的登录/提交按钮，并验证是否登录成功或触发了二次验证（如短信验证码、滑块或扫码）；如触发二次验证请再次调用 `await user.takeover({ category: "mfa", reason: "..." })`。';
  }
  if (result.filledUsername) {
    return '用户已在聊天内通过安全凭据库（Vault）向当前页面填入了账号。请先调用 `await page.observe()` 检查当前页面，点击「下一步/继续」进入密码或验证环节；如仍需登录或二次验证请调用 `await user.takeover({ category: "login", reason: "..." })`。';
  }
  return '用户已在聊天内通过安全凭据库（Vault）向当前页面填入了密码（密码对你不可见）。请先调用 `await page.observe()` 检查当前页面并点击登录/提交按钮，再验证登录结果。';
}

function buildVaultOtpResumeNote(): string {
  return '用户已在聊天内安全填入了验证码/动态码（内容对你不可见）。请先调用 `await page.observe()` 检查当前页面状态，如需点击确认/登录按钮请点击并验证是否登录成功。';
}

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

  authenticated.get('/api/browser/assistance/:conversationId/vault', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser vault access is not authorized.' } }, 403);
    }
    const conversationId = c.req.param('conversationId');
    const assistanceId = c.req.query('assistanceId')?.trim();
    if (!assistanceId) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'assistanceId query parameter is required.' } }, 400);
    }
    try {
      const target = resolveAssistanceVaultTarget(service, conversationId, assistanceId);
      const entries = service.browserVault.list(target.origin).map(maskVaultEntryForClient);
      return c.json({
        ok: true,
        payload: {
          origin: target.origin,
          assistanceId: target.wait.id,
          mode: target.kind,
          category: target.wait.checkpoint.category ?? 'other',
          sensitiveOrigin: isSensitiveFinancialOrigin(target.origin),
          canFill: true,
          canSave: true,
          ...(target.wait.checkpoint.formHints ? { formHints: target.wait.checkpoint.formHints } : {}),
          entries,
        },
      });
    } catch (error) {
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/assistance/:conversationId/vault-login', strictRateLimitMiddleware, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser vault login is not authorized.' } }, 403);
    }
    const parsed = assistanceVaultLoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid assistance vault login payload.' } }, 400);
    }
    const conversationId = c.req.param('conversationId');
    const data = parsed.data;
    try {
      const target = resolveAssistanceVaultTarget(service, conversationId, data.assistanceId);
      let credentialId: string | undefined;
      let credentials: { username: string; password: string };
      if (data.mode === 'saved') {
        const resolved = await service.browserVault.resolveSecretForOriginAsync(data.credentialId, target.origin);
        credentialId = resolved.meta.id;
        credentials = { username: resolved.secret.username, password: resolved.secret.password };
      } else {
        if (data.saveToVault && data.totpSecret?.trim()) {
          try {
            parseTotpSecret(data.totpSecret);
          } catch {
            throw new BrowserVaultError('INVALID_TOTP', 'Invalid 2FA key. Enter a valid Base32 secret or otpauth:// URI.', 400);
          }
        }
        credentials = { username: data.username, password: data.password };
      }

      const fillResult = target.kind === 'managed'
        ? await service.managedBrowserLive!.fillAssistanceVaultCredentials(
            conversationId,
            target.wait.id,
            target.origin,
            credentials,
          )
        : {
            ...await invokeExtensionLiveVaultFill(service, target, {
              kind: 'credentials',
              script: credentialFillScript(target.origin, credentials),
            }),
            origin: target.origin,
          };
      const filledUsername = Boolean(fillResult.filledUsername);
      const filledPassword = Boolean(fillResult.filledPassword);
      const filledAny = filledUsername || filledPassword;

      let savedEntry: BrowserVaultEntryMeta | undefined;
      let saveWarning: string | undefined;
      let stagedSave = false;
      if (data.mode === 'direct' && data.saveToVault && filledAny) {
        if (data.deferSaveUntilVerified) {
          stagedVaultSaves.stage({
            conversationId,
            assistanceId: target.wait.id,
            origin: target.origin,
            username: data.username,
            password: data.password,
            label: data.label,
            totpSecret: data.totpSecret,
            policy: data.policy,
            ...describeVaultActor(c),
          });
          stagedSave = true;
        } else {
          try {
            const existing = service.browserVault.list(target.origin).find((entry) => entry.username === data.username);
            const trimmedTotp = data.totpSecret?.trim();
            const stored = existing
              ? service.browserVault.update(existing.id, {
                  password: data.password,
                  ...(data.label !== undefined ? { label: data.label } : {}),
                  ...(trimmedTotp ? { totpSecret: trimmedTotp } : {}),
                  ...(data.policy !== undefined ? { policy: data.policy } : {}),
                })
              : service.browserVault.create({
                  origin: target.origin,
                  label: data.label,
                  username: data.username,
                  password: data.password,
                  ...(trimmedTotp ? { totpSecret: trimmedTotp } : {}),
                  policy: data.policy,
                });
            credentialId = stored.id;
            savedEntry = maskVaultEntryForClient(stored);
            service.browserVault.recordAudit({
              action: existing ? 'update' : 'takeover_save',
              origin: stored.origin,
              credentialId: stored.id,
              conversationId,
              ...describeVaultActor(c),
              outcome: 'ok',
              detail: `assistance_chat policy=${stored.policy}`,
            });
          } catch (saveError) {
            saveWarning = saveError instanceof BrowserVaultError ? saveError.code : 'VAULT_ERROR';
            log.warn(
              { conversationId, origin: target.origin, code: saveWarning },
              `Filled login credentials, but saving to vault failed: ${saveWarning}`,
            );
          }
        }
      }

      service.browserVault.recordAudit({
        action: 'fill_password',
        origin: target.origin,
        ...(credentialId ? { credentialId } : {}),
        conversationId,
        ...describeVaultActor(c),
        outcome: filledAny ? 'ok' : 'error',
        detail: `assistance_${target.kind} mode=${data.mode} user=${filledUsername ? 'yes' : 'no'} pass=${filledPassword ? 'yes' : 'no'}`,
      });
      log.info(
        {
          conversationId,
          assistanceId: target.wait.id,
          mode: data.mode,
          targetKind: target.kind,
          origin: target.origin,
          filledUsername,
          filledPassword,
          savedToVault: Boolean(savedEntry),
        },
        'Processed in-chat assistance vault login',
      );

      let resumed = false;
      if (filledAny && data.autoResume !== false) {
        try {
          service.resumeBrowserAssistance(conversationId, target.wait.id, {
            resumeNote: buildVaultLoginResumeNote({ filledUsername, filledPassword }),
          });
        } catch (resumeError) {
          if (stagedSave) stagedVaultSaves.clear(conversationId);
          throw resumeError;
        }
        if (target.kind === 'extension') {
          service.managedBrowserLive?.clearControlForExternalHandback(conversationId);
        }
        if (target.kind === 'managed') {
          service.managedBrowserLive?.notifyAssistanceResumed(conversationId);
        }
        resumed = true;
      } else if (stagedSave) {
        stagedVaultSaves.clear(conversationId);
        stagedSave = false;
      }

      return c.json({
        ok: true,
        payload: {
          origin: target.origin,
          ...(credentialId ? { credentialId } : {}),
          filledUsername,
          filledPassword,
          resumed,
          ...(savedEntry ? { savedEntry } : {}),
          ...(stagedSave ? { stagedSave: true } : {}),
          ...(saveWarning ? { saveWarning } : {}),
        },
      });
    } catch (error) {
      if ((error instanceof BrowserVaultError || error instanceof ManagedBrowserLiveError) && error.code === 'VAULT_ORIGIN_MISMATCH') {
        service.browserVault.recordAudit({
          action: 'denied',
          ...(data.mode === 'saved' ? { credentialId: data.credentialId } : {}),
          conversationId,
          ...describeVaultActor(c),
          outcome: 'denied',
          detail: 'assistance_fill_password origin_mismatch',
        });
      }
      return vaultErrorResponse(c, error);
    }
  });

  authenticated.post('/api/browser/assistance/:conversationId/vault-otp', strictRateLimitMiddleware, bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!canAccessBrowserVault(c)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Browser vault verification is not authorized.' } }, 403);
    }
    const parsed = assistanceVaultOtpSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid assistance verification code payload.' } }, 400);
    }
    const conversationId = c.req.param('conversationId');
    const data = parsed.data;
    try {
      const target = resolveAssistanceVaultTarget(service, conversationId, data.assistanceId);
      let credentialId: string | undefined;
      let code: string;
      let remainingSeconds: number | undefined;
      let period: number | undefined;
      if (data.mode === 'totp') {
        const generated = await service.browserVault.generateTotpForOriginAsync(data.credentialId, target.origin);
        credentialId = generated.meta.id;
        code = generated.code;
        remainingSeconds = generated.remainingSeconds;
        period = generated.period;
      } else {
        code = data.code;
      }

      const fillResult = target.kind === 'managed'
        ? await service.managedBrowserLive!.fillAssistanceVaultTotp(
            conversationId,
            target.wait.id,
            target.origin,
            code,
          )
        : {
            ...await invokeExtensionLiveVaultFill(service, target, {
              kind: 'totp',
              script: totpFillScript(target.origin, code),
            }),
            origin: target.origin,
          };
      const filled = Boolean(fillResult.filled);

      service.browserVault.recordAudit({
        action: 'fill_totp',
        origin: target.origin,
        ...(credentialId ? { credentialId } : {}),
        conversationId,
        ...describeVaultActor(c),
        outcome: filled ? 'ok' : 'error',
        detail: `assistance_${target.kind} mode=${data.mode} filled=${filled ? 'yes' : 'no'}`,
      });
      log.info(
        {
          conversationId,
          assistanceId: target.wait.id,
          mode: data.mode,
          targetKind: target.kind,
          origin: target.origin,
          filled,
        },
        'Processed in-chat assistance vault OTP fill',
      );

      let resumed = false;
      if (filled && data.autoResume !== false) {
        service.resumeBrowserAssistance(conversationId, target.wait.id, {
          resumeNote: buildVaultOtpResumeNote(),
        });
        if (target.kind === 'extension') {
          service.managedBrowserLive?.clearControlForExternalHandback(conversationId);
        }
        if (target.kind === 'managed') {
          service.managedBrowserLive?.notifyAssistanceResumed(conversationId);
        }
        resumed = true;
      }

      return c.json({
        ok: true,
        payload: {
          origin: target.origin,
          ...(credentialId ? { credentialId } : {}),
          filled,
          resumed,
          ...(remainingSeconds !== undefined ? { remainingSeconds } : {}),
          ...(period !== undefined ? { period } : {}),
        },
      });
    } catch (error) {
      if ((error instanceof BrowserVaultError || error instanceof ManagedBrowserLiveError) && error.code === 'VAULT_ORIGIN_MISMATCH') {
        service.browserVault.recordAudit({
          action: 'denied',
          ...(data.mode === 'totp' ? { credentialId: data.credentialId } : {}),
          conversationId,
          ...describeVaultActor(c),
          outcome: 'denied',
          detail: 'assistance_fill_totp origin_mismatch',
        });
      }
      return vaultErrorResponse(c, error);
    }
  });
}

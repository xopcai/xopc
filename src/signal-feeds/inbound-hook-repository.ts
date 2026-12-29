import { randomBytes, randomUUID } from 'node:crypto';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import {
  CreateInboundHookSchema,
  RotateInboundHookSecretSchema,
  UpdateInboundHookSchema,
  type CreateInboundHookInput,
  type InboundHookAuthMode,
  type InboundHookProviderPreset,
  type InboundHookRoute,
  type RotateInboundHookSecretInput,
  type SignalEntityWatermark,
  type SignalHookDeliveryClaim,
  type SignalInboundHookPublicView,
  type SignalInboundHookRecord,
  type UpdateInboundHookInput,
} from './types.js';

type HookRow = {
  hook_id: string;
  owner_id: string;
  name: string;
  enabled: number;
  provider_preset: InboundHookProviderPreset;
  auth_mode: InboundHookAuthMode;
  secret_value: string;
  secret_hint: string;
  previous_secret_value: string | null;
  previous_secret_expires_at: number | null;
  project_id: string | null;
  default_route: InboundHookRoute;
  fold_window_ms: number;
  rate_limit_per_min: number;
  allowed_event_types_json: string | null;
  last_received_at: number | null;
  created_at: number;
  updated_at: number;
};

type WatermarkRow = {
  owner_id: string;
  entity_key: string;
  last_channel: 'push' | 'pull';
  last_content_hash: string;
  last_event_at: number;
  updated_at: number;
};

function generateHookSecret(): string {
  return `xopc_hk_${randomBytes(24).toString('hex')}`;
}

export function maskHookSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 10) return '****';
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

function defaultAuthModeForPreset(preset: InboundHookProviderPreset): InboundHookAuthMode {
  if (preset === 'github' || preset === 'linear' || preset === 'slack' || preset === 'feishu') {
    return 'provider_signature';
  }
  return 'bearer_secret';
}

function mapHookRow(row: HookRow): SignalInboundHookRecord {
  return {
    hookId: row.hook_id,
    ownerId: row.owner_id,
    name: row.name,
    enabled: row.enabled === 1,
    providerPreset: row.provider_preset,
    authMode: row.auth_mode,
    secretValue: row.secret_value,
    secretHint: row.secret_hint,
    ...(row.previous_secret_value ? { previousSecretValue: row.previous_secret_value } : {}),
    ...(row.previous_secret_expires_at !== null ? { previousSecretExpiresAt: row.previous_secret_expires_at } : {}),
    ...(row.project_id ? { projectId: row.project_id } : {}),
    defaultRoute: row.default_route,
    foldWindowMs: row.fold_window_ms,
    rateLimitPerMin: row.rate_limit_per_min,
    ...(row.allowed_event_types_json ? { allowedEventTypes: JSON.parse(row.allowed_event_types_json) as string[] } : {}),
    ...(row.last_received_at !== null ? { lastReceivedAt: row.last_received_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toPublicInboundHookView(
  hook: SignalInboundHookRecord,
  publicBaseUrl?: string,
): SignalInboundHookPublicView {
  const ingestPath = `/api/signals/in/${encodeURIComponent(hook.hookId)}`;
  const normalizedBase = publicBaseUrl?.trim().replace(/\/+$/u, '');
  const ingestUrl = normalizedBase ? `${normalizedBase}${ingestPath}` : undefined;
  return {
    hookId: hook.hookId,
    ownerId: hook.ownerId,
    name: hook.name,
    enabled: hook.enabled,
    providerPreset: hook.providerPreset,
    authMode: hook.authMode,
    secretHint: hook.secretHint,
    ...(hook.previousSecretExpiresAt !== undefined ? { previousSecretExpiresAt: hook.previousSecretExpiresAt } : {}),
    ...(hook.projectId ? { projectId: hook.projectId } : {}),
    defaultRoute: hook.defaultRoute,
    foldWindowMs: hook.foldWindowMs,
    rateLimitPerMin: hook.rateLimitPerMin,
    ...(hook.allowedEventTypes ? { allowedEventTypes: hook.allowedEventTypes } : {}),
    ...(hook.lastReceivedAt !== undefined ? { lastReceivedAt: hook.lastReceivedAt } : {}),
    createdAt: hook.createdAt,
    updatedAt: hook.updatedAt,
    ingestPath,
    ...(ingestUrl ? { ingestUrl } : {}),
    publicReachable: Boolean(ingestUrl),
  };
}

export function createInboundHook(
  ownerId: string,
  input: CreateInboundHookInput,
  now = Date.now(),
): { hook: SignalInboundHookRecord; secret: string } {
  const parsed = CreateInboundHookSchema.parse(input);
  const hookId = `hk_${randomUUID().replace(/-/gu, '').slice(0, 16)}`;
  const secret = parsed.secret ?? generateHookSecret();
  const secretHint = maskHookSecret(secret);
  const authMode = parsed.authMode ?? defaultAuthModeForPreset(parsed.providerPreset);

  const created = runSqliteWriteTransaction(db => {
    db.prepare(`
      INSERT INTO signal_inbound_hooks(
        hook_id, owner_id, name, enabled, provider_preset, auth_mode,
        secret_value, secret_hint, project_id, default_route, fold_window_ms,
        rate_limit_per_min, allowed_event_types_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      hookId,
      ownerId,
      parsed.name,
      parsed.enabled ? 1 : 0,
      parsed.providerPreset,
      authMode,
      secret,
      secretHint,
      parsed.projectId ?? null,
      parsed.defaultRoute,
      parsed.foldWindowMs,
      parsed.rateLimitPerMin,
      parsed.allowedEventTypes ? JSON.stringify(parsed.allowedEventTypes) : null,
      now,
      now,
    );
    return db.prepare('SELECT * FROM signal_inbound_hooks WHERE hook_id = ?').get(hookId) as unknown as HookRow;
  });

  return { hook: mapHookRow(created), secret };
}

export function listInboundHooks(ownerId: string): SignalInboundHookRecord[] {
  const rows = getSqliteDatabase()
    .prepare('SELECT * FROM signal_inbound_hooks WHERE owner_id = ? ORDER BY updated_at DESC, hook_id ASC')
    .all(ownerId) as unknown as HookRow[];
  return rows.map(mapHookRow);
}

export function getInboundHook(hookId: string, ownerId?: string): SignalInboundHookRecord | undefined {
  const db = getSqliteDatabase();
  const row = ownerId
    ? db.prepare('SELECT * FROM signal_inbound_hooks WHERE hook_id = ? AND owner_id = ?').get(hookId, ownerId)
    : db.prepare('SELECT * FROM signal_inbound_hooks WHERE hook_id = ?').get(hookId);
  return row ? mapHookRow(row as unknown as HookRow) : undefined;
}

export function updateInboundHook(
  ownerId: string,
  hookId: string,
  input: UpdateInboundHookInput,
  now = Date.now(),
): SignalInboundHookRecord | undefined {
  const parsed = UpdateInboundHookSchema.parse(input);
  return runSqliteWriteTransaction(db => {
    const existing = db.prepare('SELECT * FROM signal_inbound_hooks WHERE hook_id = ? AND owner_id = ?')
      .get(hookId, ownerId) as unknown as HookRow | undefined;
    if (!existing) return undefined;
    db.prepare(`
      UPDATE signal_inbound_hooks
      SET name = ?,
          enabled = ?,
          provider_preset = ?,
          auth_mode = ?,
          project_id = ?,
          default_route = ?,
          fold_window_ms = ?,
          rate_limit_per_min = ?,
          allowed_event_types_json = ?,
          updated_at = ?
      WHERE hook_id = ? AND owner_id = ?
    `).run(
      parsed.name ?? existing.name,
      parsed.enabled === undefined ? existing.enabled : parsed.enabled ? 1 : 0,
      parsed.providerPreset ?? existing.provider_preset,
      parsed.authMode ?? existing.auth_mode,
      parsed.projectId === undefined ? existing.project_id : parsed.projectId,
      parsed.defaultRoute ?? existing.default_route,
      parsed.foldWindowMs ?? existing.fold_window_ms,
      parsed.rateLimitPerMin ?? existing.rate_limit_per_min,
      parsed.allowedEventTypes === undefined
        ? existing.allowed_event_types_json
        : parsed.allowedEventTypes === null
          ? null
          : JSON.stringify(parsed.allowedEventTypes),
      now,
      hookId,
      ownerId,
    );
    const updated = db.prepare('SELECT * FROM signal_inbound_hooks WHERE hook_id = ?').get(hookId) as unknown as HookRow;
    return mapHookRow(updated);
  });
}

export function rotateInboundHookSecret(
  ownerId: string,
  hookId: string,
  input: RotateInboundHookSecretInput = { gracePeriodMs: 24 * 3_600_000 },
  now = Date.now(),
): { hook: SignalInboundHookRecord; secret: string } | undefined {
  const parsed = RotateInboundHookSecretSchema.parse(input);
  const nextSecret = parsed.secret ?? generateHookSecret();
  const nextHint = maskHookSecret(nextSecret);
  const previousExpiresAt = parsed.gracePeriodMs > 0 ? now + parsed.gracePeriodMs : null;

  const updated = runSqliteWriteTransaction(db => {
    const existing = db.prepare('SELECT * FROM signal_inbound_hooks WHERE hook_id = ? AND owner_id = ?')
      .get(hookId, ownerId) as unknown as HookRow | undefined;
    if (!existing) return undefined;
    db.prepare(`
      UPDATE signal_inbound_hooks
      SET secret_value = ?,
          secret_hint = ?,
          previous_secret_value = ?,
          previous_secret_expires_at = ?,
          updated_at = ?
      WHERE hook_id = ? AND owner_id = ?
    `).run(
      nextSecret,
      nextHint,
      previousExpiresAt ? existing.secret_value : null,
      previousExpiresAt,
      now,
      hookId,
      ownerId,
    );
    return db.prepare('SELECT * FROM signal_inbound_hooks WHERE hook_id = ?').get(hookId) as unknown as HookRow;
  });

  return updated ? { hook: mapHookRow(updated), secret: nextSecret } : undefined;
}

export function deleteInboundHook(ownerId: string, hookId: string): boolean {
  return runSqliteWriteTransaction(db => {
    const result = db.prepare('DELETE FROM signal_inbound_hooks WHERE hook_id = ? AND owner_id = ?')
      .run(hookId, ownerId);
    return Number(result.changes ?? 0) > 0;
  });
}

export function touchInboundHookReceivedAt(hookId: string, now = Date.now()): void {
  runSqliteWriteTransaction(db => {
    db.prepare('UPDATE signal_inbound_hooks SET last_received_at = ?, updated_at = ? WHERE hook_id = ?')
      .run(now, now, hookId);
  });
}

const IN_FLIGHT_DELIVERY_LEASE_MS = 5 * 60_000;

export function claimInboundHookDelivery(input: {
  hookId: string;
  deliveryId: string;
  payloadHash: string;
  now?: number;
}): SignalHookDeliveryClaim {
  const now = input.now ?? Date.now();
  return runSqliteWriteTransaction(db => {
    const existing = db.prepare(
      'SELECT status, received_at FROM signal_hook_deliveries WHERE hook_id = ? AND delivery_id = ?',
    ).get(input.hookId, input.deliveryId) as { status?: string; received_at?: number } | undefined;

    if (existing?.status === 'completed') return 'duplicate_completed';
    if (
      existing?.status === 'in_flight'
      && typeof existing.received_at === 'number'
      && existing.received_at > now - IN_FLIGHT_DELIVERY_LEASE_MS
    ) {
      return 'duplicate_in_flight';
    }

    db.prepare(`
      INSERT INTO signal_hook_deliveries(hook_id, delivery_id, payload_hash, status, received_at)
      VALUES (?, ?, ?, 'in_flight', ?)
      ON CONFLICT(hook_id, delivery_id) DO UPDATE SET
        payload_hash = excluded.payload_hash,
        status = 'in_flight',
        error = NULL,
        received_at = excluded.received_at
    `).run(input.hookId, input.deliveryId, input.payloadHash, now);
    return 'claimed';
  });
}

export function completeInboundHookDelivery(
  hookId: string,
  deliveryId: string,
  signalId: string,
  now = Date.now(),
): void {
  runSqliteWriteTransaction(db => {
    db.prepare(`
      UPDATE signal_hook_deliveries
      SET status = 'completed', signal_id = ?, error = NULL, completed_at = ?
      WHERE hook_id = ? AND delivery_id = ?
    `).run(signalId, now, hookId, deliveryId);
  });
}

export function releaseInboundHookDelivery(
  hookId: string,
  deliveryId: string,
  error: unknown,
  now = Date.now(),
): void {
  const message = error instanceof Error ? error.message : String(error);
  runSqliteWriteTransaction(db => {
    db.prepare(`
      UPDATE signal_hook_deliveries
      SET status = 'failed', error = ?, completed_at = ?
      WHERE hook_id = ? AND delivery_id = ?
    `).run(message.slice(0, 1_000), now, hookId, deliveryId);
  });
}

export function recordSignalEntityWatermark(input: {
  ownerId: string;
  entityKey: string;
  channel: 'push' | 'pull';
  contentHash: string;
  eventAt: number;
  now?: number;
}): void {
  const now = input.now ?? Date.now();
  runSqliteWriteTransaction(db => {
    db.prepare(`
      INSERT INTO signal_entity_watermarks(
        owner_id, entity_key, last_channel, last_content_hash, last_event_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, entity_key) DO UPDATE SET
        last_channel = excluded.last_channel,
        last_content_hash = excluded.last_content_hash,
        last_event_at = MAX(signal_entity_watermarks.last_event_at, excluded.last_event_at),
        updated_at = excluded.updated_at
    `).run(input.ownerId, input.entityKey, input.channel, input.contentHash, input.eventAt, now);
  });
}

export function getSignalEntityWatermark(ownerId: string, entityKey: string): SignalEntityWatermark | undefined {
  const row = getSqliteDatabase().prepare(
    'SELECT * FROM signal_entity_watermarks WHERE owner_id = ? AND entity_key = ?',
  ).get(ownerId, entityKey) as unknown as WatermarkRow | undefined;
  if (!row) return undefined;
  return {
    ownerId: row.owner_id,
    entityKey: row.entity_key,
    lastChannel: row.last_channel,
    lastContentHash: row.last_content_hash,
    lastEventAt: row.last_event_at,
    updatedAt: row.updated_at,
  };
}

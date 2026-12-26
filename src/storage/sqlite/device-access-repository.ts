import crypto from 'node:crypto';

import { initialDeviceRefreshTokenSchema, isMobileDevicePlatform, buildRefreshProofMessage } from '@xopcai/gateway-contract';

import { buckets } from '../../gateway/rate-limit/index.js';

import type { GatewayScope } from '../../gateway/security/gateway-scopes.js';
import { parseGatewayScopes } from '../../gateway/security/gateway-scopes.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';
import { revokeDesktopExecutionRow } from './desktop-execution-state.js';

const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1_000;
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1_000;
const REFRESH_PROOF_MAX_AGE_MS = 5 * 60 * 1_000;
const ACCESS_TOKEN_PREFIX = 'xopc_at_';
const REFRESH_TOKEN_PREFIX = 'xopc_rt_';

export type DevicePlatform = import('@xopcai/gateway-contract').DevicePlatform;
export type DevicePublicKeyJwk = crypto.webcrypto.JsonWebKey;

export type DeviceRecord = {
  id: string;
  displayName: string;
  platform: DevicePlatform;
  extensionId?: string;
  publicKeyJwk: DevicePublicKeyJwk;
  requestProofVersion: number;
  scopes: GatewayScope[];
  createdAt: number;
  lastSeenAt?: number;
  revokedAt?: number;
};

export type DeviceAccessIdentity = {
  deviceId: string;
  accessSessionId: string;
  scopes: GatewayScope[];
};

export type DeviceTokenPair = {
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
};

type DeviceRow = {
  device_id: string;
  display_name: string;
  platform: DevicePlatform;
  public_key_jwk: string;
  request_proof_version: number;
  extension_id: string | null;
  scopes_json: string;
  created_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
};

type RefreshCredentialRow = {
  credential_id: string;
  device_id: string;
  token_hash: string;
  expires_at: number;
  replaced_by: string | null;
  rotation_request_id: string | null;
  revoked_at: number | null;
};

function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function buildToken(prefix: string, id: string): string {
  return `${prefix}${id}_${crypto.randomBytes(32).toString('base64url')}`;
}

function parseToken(token: string, prefix: string): { id: string } | undefined {
  if (!token.startsWith(prefix)) return undefined;
  const separator = token.indexOf('_', prefix.length);
  if (separator <= prefix.length || separator === token.length - 1) return undefined;
  return { id: token.slice(prefix.length, separator) };
}

function deviceFromRow(row: DeviceRow): DeviceRecord {
  return {
    id: row.device_id,
    displayName: row.display_name,
    platform: row.platform,
    publicKeyJwk: JSON.parse(row.public_key_jwk) as DevicePublicKeyJwk,
    requestProofVersion: row.request_proof_version,
    ...(row.extension_id ? { extensionId: row.extension_id } : {}),
    scopes: parseGatewayScopes(row.scopes_json),
    createdAt: row.created_at,
    ...(row.last_seen_at === null ? {} : { lastSeenAt: row.last_seen_at }),
    ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at }),
  };
}

export function createDevice(input: {
  id?: string;
  displayName: string;
  platform: DevicePlatform;
  publicKeyJwk: DevicePublicKeyJwk;
  extensionId?: string;
  scopes: readonly GatewayScope[];
  now?: number;
}): DeviceRecord {
  const id = input.id ?? crypto.randomUUID();
  const createdAt = input.now ?? Date.now();
  getSqliteDatabase().prepare(`
    INSERT INTO devices (
      device_id, display_name, platform, extension_id, public_key_jwk, scopes_json, created_at, request_proof_version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    id,
    input.displayName,
    input.platform,
    input.extensionId ?? null,
    JSON.stringify(input.publicKeyJwk),
    JSON.stringify([...new Set(input.scopes)]),
    createdAt,
  );
  return getDevice(id)!;
}

export function ensureCloudMobileDevice(input: {
  id: string;
  platform: 'ios' | 'android' | 'harmonyos';
  displayName?: string;
  now?: number;
}): DeviceRecord {
  const existing = getDevice(input.id);
  const now = input.now ?? Date.now();
  if (existing) {
    if (existing.revokedAt !== undefined || existing.platform !== input.platform) {
      runSqliteWriteTransaction((db) => {
        db.prepare(
          `UPDATE devices
           SET platform = ?, revoked_at = NULL, last_seen_at = ?
           WHERE device_id = ?`,
        ).run(input.platform, now, input.id);
      });
    }
    return getDevice(input.id)!;
  }
  const label = input.displayName ?? `XOPC Cloud (${input.platform})`;
  runSqliteWriteTransaction((db) => {
    db.prepare(`
      INSERT OR IGNORE INTO devices (
        device_id, display_name, platform, extension_id, public_key_jwk, scopes_json, created_at, last_seen_at, request_proof_version
      ) VALUES (?, ?, ?, NULL, '{}', ?, ?, ?, 1)
    `).run(input.id, label, input.platform, JSON.stringify(['notifications.self']), now, now);
  });
  return getDevice(input.id)!;
}

export function getDevice(deviceId: string): DeviceRecord | undefined {
  const row = getSqliteDatabase().prepare('SELECT * FROM devices WHERE device_id = ?')
    .get(deviceId) as DeviceRow | undefined;
  return row ? deviceFromRow(row) : undefined;
}

export function listDevices(): DeviceRecord[] {
  return (getSqliteDatabase().prepare('SELECT * FROM devices ORDER BY created_at DESC')
    .all() as unknown as DeviceRow[]).map(deviceFromRow);
}

function issueAccessToken(deviceId: string, now: number): Pick<
  DeviceTokenPair,
  'accessToken' | 'accessTokenExpiresAt'
> {
  const accessSessionId = crypto.randomUUID();
  const accessToken = buildToken(ACCESS_TOKEN_PREFIX, accessSessionId);
  const accessTokenExpiresAt = now + ACCESS_TOKEN_TTL_MS;
  getSqliteDatabase().prepare(`
    INSERT INTO device_access_sessions (
      session_id, device_id, token_hash, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `).run(accessSessionId, deviceId, tokenHash(accessToken), accessTokenExpiresAt, now);
  return { accessToken, accessTokenExpiresAt };
}

export function issueDeviceTokenPair(deviceId: string, now = Date.now()): DeviceTokenPair {
  const device = getDevice(deviceId);
  if (!device || device.revokedAt !== undefined) throw new Error('Device is unavailable');

  const refreshCredentialId = crypto.randomUUID();
  const refreshToken = buildToken(REFRESH_TOKEN_PREFIX, refreshCredentialId);
  const refreshTokenExpiresAt = now + REFRESH_TOKEN_TTL_MS;

  const access = runSqliteWriteTransaction((db) => {
    const issuedAccess = issueAccessToken(deviceId, now);
    db.prepare(`
      INSERT INTO device_refresh_credentials (
        credential_id, device_id, token_hash, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(refreshCredentialId, deviceId, tokenHash(refreshToken), refreshTokenExpiresAt, now);
    return issuedAccess;
  });

  return { ...access, refreshToken, refreshTokenExpiresAt };
}

/** Registers a phone-generated bootstrap credential without persisting its secret. */
export function registerInitialDeviceRefreshToken(deviceId: string, token: string, now = Date.now()): number {
  initialDeviceRefreshTokenSchema.parse(token);
  const parsed = parseToken(token, REFRESH_TOKEN_PREFIX)!;
  const expiresAt = now + REFRESH_TOKEN_TTL_MS;
  getSqliteDatabase().prepare(`INSERT INTO device_refresh_credentials
    (credential_id, device_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(parsed.id, deviceId, tokenHash(token), expiresAt, now);
  return expiresAt;
}

export function authenticateDeviceAccessToken(
  token: string,
  now = Date.now(),
): DeviceAccessIdentity | undefined {
  const parsed = parseToken(token, ACCESS_TOKEN_PREFIX);
  if (!parsed) return undefined;
  const row = getSqliteDatabase().prepare(`
    SELECT a.session_id, a.device_id, a.token_hash, a.expires_at, a.revoked_at,
           d.scopes_json, d.revoked_at AS device_revoked_at
    FROM device_access_sessions a
    JOIN devices d ON d.device_id = a.device_id
    WHERE a.session_id = ?
  `).get(parsed.id) as {
    session_id: string;
    device_id: string;
    token_hash: string;
    expires_at: number;
    revoked_at: number | null;
    scopes_json: string;
    device_revoked_at: number | null;
  } | undefined;
  if (
    !row
    || row.expires_at <= now
    || row.revoked_at !== null
    || row.device_revoked_at !== null
    || !crypto.timingSafeEqual(Buffer.from(row.token_hash, 'hex'), Buffer.from(tokenHash(token), 'hex'))
  ) {
    return undefined;
  }
  getSqliteDatabase().prepare('UPDATE devices SET last_seen_at = ? WHERE device_id = ?')
    .run(now, row.device_id);
  return {
    deviceId: row.device_id,
    accessSessionId: row.session_id,
    scopes: parseGatewayScopes(row.scopes_json),
  };
}

export { buildRefreshProofMessage };

function verifyRefreshProof(
  publicKeyJwk: DevicePublicKeyJwk,
  message: string,
  signature: string,
): boolean {
  try {
    const publicKey = crypto.createPublicKey({ key: publicKeyJwk, format: 'jwk' });
    return crypto.verify(
      'sha256',
      Buffer.from(message),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    );
  } catch {
    return false;
  }
}

export class DeviceRefreshRateLimitError extends Error {
  constructor(readonly retryAfterMs: number) { super('Too many device refresh requests'); }
}

export class DeviceRefreshReuseError extends Error {
  constructor(readonly deviceId: string) { super('Refresh credential reuse detected'); }
}

export function rotateDeviceRefreshToken(input: {
  refreshToken: string;
  timestamp: number;
  nonce: string;
  requestId: string;
  nextRefreshToken: string;
  signature: string;
  requestProofVersion: 1;
  now?: number;
}): DeviceTokenPair {
  const now = input.now ?? Date.now();
  const parsed = parseToken(input.refreshToken, REFRESH_TOKEN_PREFIX);
  const nextParsed = parseToken(input.nextRefreshToken, REFRESH_TOKEN_PREFIX);
  if (!parsed || !nextParsed || parsed.id === nextParsed.id) throw new Error('Invalid refresh credential');
  if (Math.abs(now - input.timestamp) > REFRESH_PROOF_MAX_AGE_MS) {
    throw new Error('Refresh proof expired');
  }

  const result = runSqliteWriteTransaction((db): DeviceTokenPair | { reusedDeviceId: string } => {
    const credential = db.prepare(`
      SELECT credential_id, device_id, token_hash, expires_at, replaced_by,
             rotation_request_id, revoked_at
      FROM device_refresh_credentials WHERE credential_id = ?
    `).get(parsed.id) as RefreshCredentialRow | undefined;
    const suppliedHash = tokenHash(input.refreshToken);
    if (!credential || credential.token_hash !== suppliedHash) throw new Error('Invalid refresh credential');
    const deviceRow = db.prepare('SELECT * FROM devices WHERE device_id = ?')
      .get(credential.device_id) as DeviceRow | undefined;
    if (!deviceRow || deviceRow.revoked_at !== null) throw new Error('Device is unavailable');
    const message = buildRefreshProofMessage({
      credentialId: credential.credential_id,
      timestamp: input.timestamp,
      nonce: input.nonce,
      requestId: input.requestId,
      nextRefreshToken: input.nextRefreshToken,
      requestProofVersion: input.requestProofVersion,
    });
    if (!verifyRefreshProof(JSON.parse(deviceRow.public_key_jwk) as DevicePublicKeyJwk, message, input.signature)) {
      throw new Error('Invalid refresh proof');
    }
    const refreshBudget = buckets.deviceRefresh().consume(credential.device_id);
    if (!refreshBudget.allowed) throw new DeviceRefreshRateLimitError(refreshBudget.retryAfterMs);
    if (deviceRow.request_proof_version !== 1 || input.requestProofVersion !== 1) throw new Error('Unsupported request proof version');
    if (
      credential.replaced_by === nextParsed.id
      && credential.rotation_request_id === input.requestId
    ) {
      const nextCredential = db.prepare(`
        SELECT credential_id, device_id, token_hash, expires_at, replaced_by,
               rotation_request_id, revoked_at
        FROM device_refresh_credentials WHERE credential_id = ?
      `).get(nextParsed.id) as RefreshCredentialRow | undefined;
      if (nextCredential?.token_hash === tokenHash(input.nextRefreshToken)
        && nextCredential.revoked_at === null && nextCredential.replaced_by === null
        && nextCredential.expires_at > now) {
        const access = issueAccessToken(credential.device_id, now);
        return {
          ...access,
          refreshToken: input.nextRefreshToken,
          refreshTokenExpiresAt: nextCredential.expires_at,
        };
      }
    }
    if (credential.replaced_by !== null || credential.revoked_at !== null) {
      db.prepare('UPDATE devices SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL')
        .run(now, credential.device_id);
      db.prepare('UPDATE device_access_sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL')
        .run(now, credential.device_id);
      db.prepare('UPDATE device_refresh_credentials SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL')
        .run(now, credential.device_id);
      return { reusedDeviceId: credential.device_id };
    }
    if (credential.expires_at <= now) throw new Error('Refresh credential expired');
    const access = issueAccessToken(credential.device_id, now);
    const refreshTokenExpiresAt = now + REFRESH_TOKEN_TTL_MS;
    db.prepare(`
      INSERT INTO device_refresh_credentials (
        credential_id, device_id, token_hash, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(nextParsed.id, credential.device_id, tokenHash(input.nextRefreshToken), refreshTokenExpiresAt, now);
    db.prepare(`
      UPDATE device_refresh_credentials
      SET last_used_at = ?, replaced_by = ?, rotation_request_id = ?, revoked_at = ?
      WHERE credential_id = ?
    `).run(now, nextParsed.id, input.requestId, now, credential.credential_id);
    return {
      ...access,
      refreshToken: input.nextRefreshToken,
      refreshTokenExpiresAt,
    };
  });
  if ('reusedDeviceId' in result) throw new DeviceRefreshReuseError(result.reusedDeviceId);
  return result;
}

export function revokeDevice(deviceId: string, now = Date.now()): boolean {
  return runSqliteWriteTransaction((db) => {
    const changed = db.prepare(
      'UPDATE devices SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL',
    ).run(now, deviceId).changes > 0;
    db.prepare('UPDATE device_access_sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL')
      .run(now, deviceId);
    db.prepare('UPDATE device_refresh_credentials SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL')
      .run(now, deviceId);
    db.prepare(`DELETE FROM device_push_endpoints WHERE device_id = ? AND push_token NOT LIKE 'platform-push:%'`).run(deviceId);
    db.prepare('UPDATE device_push_endpoints SET enabled = 0 WHERE device_id = ?').run(deviceId);
    return changed;
  });
}

/** Checks a live transport without retaining its bearer token. */
export function isDeviceAccessSessionActive(deviceId: string, sessionId: string, now = Date.now()): boolean {
  return Boolean(getSqliteDatabase().prepare(`SELECT 1 FROM device_access_sessions a JOIN devices d ON d.device_id = a.device_id
    WHERE a.device_id = ? AND a.session_id = ? AND a.revoked_at IS NULL AND d.revoked_at IS NULL AND a.expires_at > ?`)
    .get(deviceId, sessionId, now));
}

export function getDesktopStateObservation(deviceId: string): { deviceId: string; stateEnabled: boolean; revision: number } | undefined {
  const device = getDevice(deviceId);
  if (!device || device.revokedAt !== undefined || device.platform !== 'desktop') return;
  const row = getSqliteDatabase().prepare('SELECT revision FROM desktop_observation_grants WHERE device_id = ?').get(deviceId) as { revision: number } | undefined;
  return { deviceId, stateEnabled: device.scopes.includes('desktop.observe.state'), revision: row?.revision ?? 0 };
}

export function getDesktopScreenObservation(deviceId: string): { deviceId: string; screenEnabled: boolean; revision: number } | undefined {
  const base = getDesktopStateObservation(deviceId), device = getDevice(deviceId);
  return base && device ? { deviceId, screenEnabled: device.scopes.includes('desktop.observe.screen'), revision: base.revision } : undefined;
}

/** Revocation advances the shared version even before an earlier capability grant arrives. */
function setDesktopObservationScope(deviceId: string, scope: 'desktop.observe.state' | 'desktop.observe.screen', enabled: boolean, expectedRevision?: number): number | undefined {
  return runSqliteWriteTransaction(db => {
    const device = getDevice(deviceId), current = getDesktopStateObservation(deviceId);
    if (!device || !current) return undefined;
    if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('DESKTOP_OBSERVATION_REVISION_CHANGED');
    if (!Number.isSafeInteger(current.revision + 1)) throw new Error('DESKTOP_OBSERVATION_REVISION_LIMIT');
    const scopes: GatewayScope[] = device.scopes.filter(value => value !== scope && (!enabled || value !== 'desktop.execute'));
    if (enabled) revokeDesktopExecutionRow(db, deviceId);
    if (enabled) scopes.push(scope);
    db.prepare('UPDATE devices SET scopes_json = ? WHERE device_id = ?').run(JSON.stringify(scopes), deviceId);
    db.prepare(`INSERT INTO desktop_observation_grants(device_id, revision, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET revision = excluded.revision, updated_at = excluded.updated_at`).run(deviceId, current.revision + 1, Date.now());
    return current.revision + 1;
  });
}
export function setDesktopStateObservation(deviceId: string, enabled: boolean, expectedRevision?: number): ReturnType<typeof getDesktopStateObservation> {
  const revision = setDesktopObservationScope(deviceId, 'desktop.observe.state', enabled, expectedRevision);
  return revision === undefined ? undefined : { deviceId, stateEnabled: enabled, revision };
}
export function setDesktopScreenObservation(deviceId: string, enabled: boolean, expectedRevision?: number): ReturnType<typeof getDesktopScreenObservation> {
  const revision = setDesktopObservationScope(deviceId, 'desktop.observe.screen', enabled, expectedRevision);
  return revision === undefined ? undefined : { deviceId, screenEnabled: enabled, revision };
}

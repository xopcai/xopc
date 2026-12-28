import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import type { ClientKind } from '@xopcai/gateway-contract';
import { isTrustedProxyAddress } from '../client-ip.js';

export const EDGE_ASSERTION_HEADER = 'x-xopc-edge-assertion';

export interface EdgeAssertionClaims {
  iss: 'xopc-cloud-edge';
  aud: 'xopc-cell';
  jti: string;
  iat: number;
  exp: number;
  sub: string;
  tid: string;
  iid: string;
  gen: number;
  sid: string;
  dev?: string;
  kind: ClientKind;
  scp: string[];
}

export interface CloudEdgeAuthConfig {
  tenantId: string;
  instanceId: string;
  generation: number;
  publicKeyPem?: string;
  publicKeysByKid?: Record<string, string>;
  trustedProxies?: string[];
  maxTtlSeconds?: number;
  clockSkewSeconds?: number;
}

export type CloudEdgeVerifyResult =
  | { ok: true; claims: EdgeAssertionClaims }
  | { ok: false; reason: string };

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function isCloudCellMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.XOPC_CLOUD_CELL === 'true';
}

/**
 * Resolves Cloud Cell Edge Assertion auth config from environment variables.
 *
 * Supported env vars:
 * - `XOPC_CLOUD_CELL=true`
 * - `XOPC_CLOUD_TENANT_ID`: workspace / tenant identifier bound to this Cell
 * - `XOPC_CLOUD_INSTANCE_ID`: endpoint / instance identifier bound to this Cell
 * - `XOPC_CLOUD_GENERATION`: monotonic wake generation integer (default 1)
 * - `XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM`: Ed25519 SPKI PEM public key (literal or `\n`-escaped)
 * - `XOPC_CLOUD_EDGE_PUBLIC_KEYS_JSON`: JSON map `{ "<kid>": "<pem>" }` for zero-downtime key rotation
 * - `XOPC_CLOUD_TRUSTED_PROXIES`: optional comma-separated CIDR/IP allowlist for Edge proxy hops
 */
export function resolveCloudEdgeAuthFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): CloudEdgeAuthConfig {
  const tenantId = (env.XOPC_CLOUD_TENANT_ID ?? env.XOPC_WORKSPACE_ID ?? '').trim();
  const instanceId = (env.XOPC_CLOUD_INSTANCE_ID ?? env.XOPC_SANDBOX_ENDPOINT_ID ?? '').trim();
  const rawGen = env.XOPC_CLOUD_GENERATION?.trim();
  const generation = rawGen && /^\d+$/.test(rawGen) ? Number.parseInt(rawGen, 10) : 1;

  const rawPem = env.XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM?.trim();
  const publicKeyPem = rawPem ? rawPem.replace(/\\n/g, '\n') : undefined;

  let publicKeysByKid: Record<string, string> | undefined;
  const rawMap = env.XOPC_CLOUD_EDGE_PUBLIC_KEYS_JSON?.trim();
  if (rawMap) {
    try {
      const parsed = JSON.parse(rawMap) as Record<string, unknown>;
      const cleaned: Record<string, string> = {};
      for (const [kid, val] of Object.entries(parsed)) {
        if (typeof val === 'string' && val.trim().length > 0) {
          cleaned[kid] = val.trim().replace(/\\n/g, '\n');
        }
      }
      if (Object.keys(cleaned).length > 0) {
        publicKeysByKid = cleaned;
      }
    } catch {
      throw new Error('XOPC_CLOUD_EDGE_PUBLIC_KEYS_JSON must be valid JSON mapping kid -> Ed25519 PEM');
    }
  }

  const trustedProxies = (env.XOPC_CLOUD_TRUSTED_PROXIES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    tenantId,
    instanceId,
    generation,
    ...(publicKeyPem ? { publicKeyPem } : {}),
    ...(publicKeysByKid ? { publicKeysByKid } : {}),
    ...(trustedProxies.length > 0 ? { trustedProxies } : {}),
  };
}

export function assertCloudEdgeAuthConfigured(config: CloudEdgeAuthConfig): void {
  if (!config.tenantId) {
    throw new Error('Cloud Cell mode requires XOPC_CLOUD_TENANT_ID (or XOPC_WORKSPACE_ID)');
  }
  if (!config.instanceId) {
    throw new Error('Cloud Cell mode requires XOPC_CLOUD_INSTANCE_ID (or XOPC_SANDBOX_ENDPOINT_ID)');
  }
  if (!Number.isInteger(config.generation) || config.generation < 0) {
    throw new Error('Cloud Cell mode requires a non-negative integer XOPC_CLOUD_GENERATION');
  }
  const hasKey = Boolean(config.publicKeyPem)
    || Boolean(config.publicKeysByKid && Object.keys(config.publicKeysByKid).length > 0);
  if (!hasKey) {
    throw new Error(
      'Cloud Cell mode requires XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM or XOPC_CLOUD_EDGE_PUBLIC_KEYS_JSON',
    );
  }
}

/**
 * Verifies an Ed25519 `X-Xopc-Edge-Assertion` JWT signed by `xopc-cloud-edge`,
 * enforcing strict tenant, instance, generation, TTL, and optional proxy IP checks.
 */
export function verifyCloudEdgeAssertion(params: {
  token?: string | null;
  remoteAddress?: string;
  config: CloudEdgeAuthConfig;
  nowSeconds?: number;
}): CloudEdgeVerifyResult {
  const { token, remoteAddress, config } = params;

  if (config.trustedProxies && config.trustedProxies.length > 0) {
    if (!remoteAddress || !isTrustedProxyAddress(remoteAddress, config.trustedProxies)) {
      return { ok: false, reason: 'edge_untrusted_source' };
    }
  }

  if (!token || !token.trim()) {
    return { ok: false, reason: 'edge_assertion_missing' };
  }

  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'edge_assertion_malformed' };
  }
  const [headerSeg, payloadSeg, sigSeg] = parts as [string, string, string];
  const header = decodeBase64UrlJson<{ alg?: unknown; typ?: unknown; kid?: unknown }>(headerSeg);
  if (!header || header.alg !== 'EdDSA' || header.typ !== 'xopc-edge+jwt') {
    return { ok: false, reason: 'edge_assertion_invalid_header' };
  }

  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  const pem = (kid && config.publicKeysByKid?.[kid]) || config.publicKeyPem;
  if (!pem) {
    return { ok: false, reason: 'edge_assertion_unknown_kid' };
  }

  try {
    const signature = Buffer.from(sigSeg, 'base64url');
    const ok = cryptoVerify(
      null,
      Buffer.from(`${headerSeg}.${payloadSeg}`, 'utf8'),
      createPublicKey(pem),
      signature,
    );
    if (!ok) {
      return { ok: false, reason: 'edge_assertion_bad_signature' };
    }
  } catch {
    return { ok: false, reason: 'edge_assertion_verify_error' };
  }

  const claims = decodeBase64UrlJson<EdgeAssertionClaims>(payloadSeg);
  if (!claims || claims.iss !== 'xopc-cloud-edge' || claims.aud !== 'xopc-cell') {
    return { ok: false, reason: 'edge_assertion_invalid_claims' };
  }
  if (!claims.sub || !claims.sid || !claims.jti || !Array.isArray(claims.scp)) {
    return { ok: false, reason: 'edge_assertion_missing_subject' };
  }
  if (typeof claims.iat !== 'number' || typeof claims.exp !== 'number') {
    return { ok: false, reason: 'edge_assertion_invalid_timestamps' };
  }

  const now = params.nowSeconds ?? Math.floor(Date.now() / 1_000);
  const skew = config.clockSkewSeconds ?? 5;
  const maxTtl = config.maxTtlSeconds ?? 60;
  if (claims.exp <= now - skew) {
    return { ok: false, reason: 'edge_assertion_expired' };
  }
  if (claims.iat > now + skew) {
    return { ok: false, reason: 'edge_assertion_not_yet_valid' };
  }
  if (claims.exp - claims.iat > maxTtl) {
    return { ok: false, reason: 'edge_assertion_ttl_exceeded' };
  }

  if (claims.tid !== config.tenantId) {
    return { ok: false, reason: 'edge_assertion_tenant_mismatch' };
  }
  if (claims.iid !== config.instanceId) {
    return { ok: false, reason: 'edge_assertion_instance_mismatch' };
  }
  if (claims.gen !== config.generation) {
    return { ok: false, reason: 'edge_assertion_generation_mismatch' };
  }

  return { ok: true, claims };
}

import { isCloudCellMode } from './security/cloud-edge-assertion.js';

export const CLOUD_CELL_MODEL_TOKEN_HEADER = 'x-xopc-cloud-model-token';
export const CLOUD_CELL_MODEL_ROUTER_URL_HEADER = 'x-xopc-model-router-url';
export const CLOUD_CELL_SHARE_TOKEN_HEADER = 'x-xopc-cloud-share-token';
export const CLOUD_CELL_SHARE_URL_HEADER = 'x-xopc-share-url';

export interface CloudCellInjectedModelToken {
  access: string;
  expiresAt?: number;
  routerUrl?: string;
  updatedAt: string;
}

export interface CloudCellInjectedShareToken {
  access: string;
  expiresAt?: number;
  shareUrl?: string;
  updatedAt: string;
}

let injectedModelToken: CloudCellInjectedModelToken | null = null;
let injectedShareToken: CloudCellInjectedShareToken | null = null;
let inflightCatalogWarm: Promise<void> | null = null;
let capabilitySetupRunner: (() => Promise<boolean>) | null = null;
let inflightCapabilitySetup: Promise<void> | null = null;
let capabilitiesConfigured = false;

function decodeJwtExpMs(token: string): number | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as {
      exp?: unknown;
    };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp) && payload.exp > 0) {
      return payload.exp * 1_000;
    }
  } catch {
    // Non-JWT or malformed payload — treat as no explicit expiry
  }
  return undefined;
}

function hydrateFromEnvIfNeeded(): void {
  if (injectedModelToken) return;
  if (!isCloudCellMode()) return;
  const envToken = process.env.XOPC_CLOUD_MODEL_TOKEN?.trim();
  if (!envToken) return;
  const envRouter = process.env.XOPC_MODEL_ROUTER_URL?.trim()?.replace(/\/+$/, '') || undefined;
  injectedModelToken = {
    access: envToken,
    expiresAt: decodeJwtExpMs(envToken),
    routerUrl: envRouter,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Ingests a tenant-scoped `xopc-model-gateway` access token injected by `xopc-cloud-edge`
 * on verified Cloud Cell requests (only active when `XOPC_CLOUD_CELL=true`).
 * Returns `true` when the active token value changed.
 */
export function ingestCloudCellModelToken(
  token: string | null | undefined,
  routerUrl?: string | null,
): boolean {
  if (!isCloudCellMode()) return false;
  const trimmed = token?.trim();
  if (!trimmed) return false;
  const normalizedRouter = routerUrl?.trim()?.replace(/\/+$/, '') || undefined;
  const changed = injectedModelToken?.access !== trimmed
    || (normalizedRouter !== undefined && injectedModelToken?.routerUrl !== normalizedRouter);
  injectedModelToken = {
    access: trimmed,
    expiresAt: decodeJwtExpMs(trimmed),
    routerUrl: normalizedRouter ?? injectedModelToken?.routerUrl,
    updatedAt: new Date().toISOString(),
  };
  return changed;
}

/**
 * Returns a synthetic `OAuthToken`-shaped record for `xopc-cloud` when running inside
 * a Hosted Cloud Cell with an edge-injected tenant model token.
 */
export function getCloudCellOAuthTokenRecord(): {
  type: 'oauth';
  provider: 'xopc-cloud';
  access: string;
  expiresAt?: number;
  createdAt: string;
  updatedAt: string;
} | null {
  if (!isCloudCellMode()) return null;
  hydrateFromEnvIfNeeded();
  if (!injectedModelToken) return null;
  if (injectedModelToken.expiresAt && injectedModelToken.expiresAt <= Date.now()) {
    return null;
  }
  return {
    type: 'oauth',
    provider: 'xopc-cloud',
    access: injectedModelToken.access,
    ...(injectedModelToken.expiresAt ? { expiresAt: injectedModelToken.expiresAt } : {}),
    createdAt: injectedModelToken.updatedAt,
    updatedAt: injectedModelToken.updatedAt,
  };
}

export function getCloudCellModelRouterUrl(): string | undefined {
  if (!isCloudCellMode()) return undefined;
  hydrateFromEnvIfNeeded();
  return injectedModelToken?.routerUrl;
}

export interface CloudCellModelTokenStatus {
  injected: boolean;
  valid: boolean;
  expiresAtMs: number | null;
  remainingSec: number | null;
  routerUrl: string | null;
  updatedAt: string | null;
}

/**
 * Returns non-sensitive metadata about the currently injected tenant model token
 * for internal Cloud Ops diagnostics (never exposes the raw JWT).
 */
export function getCloudCellModelTokenStatus(nowMs = Date.now()): CloudCellModelTokenStatus {
  if (!isCloudCellMode()) {
    return {
      injected: false,
      valid: false,
      expiresAtMs: null,
      remainingSec: null,
      routerUrl: null,
      updatedAt: null,
    };
  }
  hydrateFromEnvIfNeeded();
  if (!injectedModelToken) {
    return {
      injected: false,
      valid: false,
      expiresAtMs: null,
      remainingSec: null,
      routerUrl: null,
      updatedAt: null,
    };
  }
  const expiresAtMs = injectedModelToken.expiresAt ?? null;
  const remainingSec =
    expiresAtMs !== null ? Math.floor((expiresAtMs - nowMs) / 1000) : null;
  const valid = expiresAtMs === null || expiresAtMs > nowMs;
  return {
    injected: true,
    valid,
    expiresAtMs,
    remainingSec,
    routerUrl: injectedModelToken.routerUrl ?? null,
    updatedAt: injectedModelToken.updatedAt,
  };
}

export function ingestCloudCellShareToken(
  token: string | null | undefined,
  shareUrl?: string | null,
): boolean {
  if (!isCloudCellMode()) return false;
  const trimmed = token?.trim();
  if (!trimmed) return false;
  const normalizedUrl = shareUrl?.trim()?.replace(/\/+$/, '') || undefined;
  const changed = injectedShareToken?.access !== trimmed
    || (normalizedUrl !== undefined && injectedShareToken?.shareUrl !== normalizedUrl);
  injectedShareToken = {
    access: trimmed,
    expiresAt: decodeJwtExpMs(trimmed),
    shareUrl: normalizedUrl ?? injectedShareToken?.shareUrl,
    updatedAt: new Date().toISOString(),
  };
  return changed;
}

export function getCloudCellShareOAuthTokenRecord(): {
  type: 'oauth';
  provider: 'xopc-share';
  access: string;
  expiresAt?: number;
  createdAt: string;
  updatedAt: string;
} | null {
  if (!isCloudCellMode()) return null;
  if (!injectedShareToken) return null;
  if (injectedShareToken.expiresAt && injectedShareToken.expiresAt <= Date.now()) {
    return null;
  }
  return {
    type: 'oauth',
    provider: 'xopc-share',
    access: injectedShareToken.access,
    ...(injectedShareToken.expiresAt ? { expiresAt: injectedShareToken.expiresAt } : {}),
    createdAt: injectedShareToken.updatedAt,
    updatedAt: injectedShareToken.updatedAt,
  };
}

export function getCloudCellShareUrl(): string | undefined {
  if (!isCloudCellMode()) return undefined;
  return injectedShareToken?.shareUrl;
}

/**
 * Registers the Gateway-owned capability auto-setup callback invoked once in
 * Hosted Cloud Cell mode after the `xopc-cloud` catalog becomes ready.
 */
export function registerCloudCellCapabilitySetupRunner(runner: (() => Promise<boolean>) | null): void {
  capabilitySetupRunner = runner;
  capabilitiesConfigured = false;
  inflightCapabilitySetup = null;
}

async function ensureCloudCellCapabilitiesConfigured(): Promise<void> {
  if (!isCloudCellMode()) return;
  if (capabilitiesConfigured || !capabilitySetupRunner) return;
  if (inflightCapabilitySetup) {
    await inflightCapabilitySetup;
    return;
  }
  const runner = capabilitySetupRunner;
  inflightCapabilitySetup = runner()
    .then((configured) => {
      if (configured) capabilitiesConfigured = true;
    })
    .catch(() => undefined)
    .finally(() => {
      inflightCapabilitySetup = null;
    });
  await inflightCapabilitySetup;
}

/**
 * Triggers a singleflight `xopc-cloud` model catalog refresh once the Cell receives
 * its first edge-injected tenant token so `xopc-cloud/auto`, web search, image
 * generation, and voice capabilities are immediately callable with zero setup.
 */
export async function ensureCloudCellCatalogWarm(): Promise<void> {
  if (!isCloudCellMode()) return;
  if (!getCloudCellOAuthTokenRecord()) return;
  if (inflightCatalogWarm) {
    await inflightCatalogWarm;
    await ensureCloudCellCapabilitiesConfigured();
    return;
  }

  inflightCatalogWarm = (async () => {
    const { getXopcCloudCatalogCoordinator } = await import('../providers/xopc-cloud-catalog-coordinator.js');
    const coordinator = getXopcCloudCatalogCoordinator();
    const snap = coordinator.snapshot();
    if (snap.state === 'ready' && snap.modelCount > 0) {
      return;
    }
    await coordinator.ensure({ reason: 'oauth', network: 'if-empty', timeoutMs: 10_000 }).catch(() => undefined);
  })().finally(() => {
    inflightCatalogWarm = null;
  });

  await inflightCatalogWarm;

  const { getXopcCloudCatalogCoordinator } = await import('../providers/xopc-cloud-catalog-coordinator.js');
  const after = getXopcCloudCatalogCoordinator().snapshot();
  if (after.state === 'ready' && after.modelCount > 0) {
    await ensureCloudCellCapabilitiesConfigured();
  }
}

/** Test-only reset helper. */
export function __resetCloudCellModelAuthForTests(): void {
  injectedModelToken = null;
  injectedShareToken = null;
  inflightCatalogWarm = null;
  capabilitySetupRunner = null;
  inflightCapabilitySetup = null;
  capabilitiesConfigured = false;
}

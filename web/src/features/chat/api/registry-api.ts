import type { ModelThinkingCapabilities } from '@xopcai/gateway-contract';
import type {
  ExternalRuntimeCommand,
  ExternalRuntimeRateLimits,
  ExternalRuntimeServiceTier,
} from '@/features/settings/types/agent-gateway';
import { apiFetchWithStartupRetry } from '@/lib/gateway-startup-retry';
import { apiUrl } from '@/lib/url';

export type ConfiguredModel = {
  id: string;
  name: string;
  displayNames?: Partial<Record<'zh-CN' | 'en', string>>;
  provider: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  thinking?: ModelThinkingCapabilities;
  serviceTiers?: ExternalRuntimeServiceTier[];
  vision?: boolean;
  computerUse?: { dedicated?: boolean; profile:
    | 'gui-plus-2026-02-26'
    | 'structured-tools-v1'
    | 'openai-responses-computer-v1'
    | 'anthropic-computer-v1'
    | 'gemini-computer-v1'
    | 'grounder-v1';
  };
  recommended?: boolean;
};

async function fetchConfiguredModels(): Promise<ConfiguredModel[]> {
  const res = await apiFetchWithStartupRetry(apiUrl('/api/models'));
  if (!res.ok) throw new Error(`Models: HTTP ${res.status}`);
  const data = (await res.json()) as { payload?: { models?: ConfiguredModel[] } };
  return data.payload?.models ?? [];
}

// Module-level cache for fetchConfiguredModels to prevent duplicate requests
let _modelsCache: ConfiguredModel[] | null = null;
let _modelsCacheExpiry = 0;
let _modelsInflight: Promise<ConfiguredModel[]> | null = null;
let _modelsCacheGen = 0;

const MODELS_CACHE_TTL_MS = 5 * 60_000; // 5 minutes
const EXTERNAL_MODELS_STALE_TTL_MS = 24 * 60 * 60_000; // 24 hours stale-while-revalidate
const EXTERNAL_MODELS_STORAGE_PREFIX = 'xopc.webchat.externalRuntimeModels.v1:';

/** SWR key used by ModelSelector and other consumers. */
export const CONFIGURED_MODELS_SWR_KEY = 'gateway-configured-models';

/** Synchronously read cached built-in models if already loaded in memory. */
export function getCachedConfiguredModelsSync(): ConfiguredModel[] | undefined {
  return _modelsCache ?? undefined;
}

/**
 * Invalidate the module-level models cache so the next fetch hits the server.
 * Also revalidates the SWR key so any mounted `useSWR` hook re-renders.
 */
export async function invalidateConfiguredModelsCache(): Promise<void> {
  _modelsCacheGen += 1;
  _modelsCache = null;
  _modelsCacheExpiry = 0;
  _modelsInflight = null;
  // Lazy import to avoid circular deps; mutate is a standalone SWR util.
  const { mutate } = await import('swr');
  await mutate(CONFIGURED_MODELS_SWR_KEY);
}

/**
 * Fetch configured models with caching and request deduplication.
 * All callers share the same cache within the TTL period.
 */
export async function fetchConfiguredModelsCached(forceRefresh = false): Promise<ConfiguredModel[]> {
  const now = Date.now();
  if (!forceRefresh && _modelsCache && now < _modelsCacheExpiry) {
    return _modelsCache;
  }
  const gen = _modelsCacheGen;
  // Bypass shared in-flight dedupe so callers that pass `true` always get a fresh list (e.g. onboarding).
  if (forceRefresh) {
    const models = await fetchConfiguredModels();
    if (gen === _modelsCacheGen) {
      _modelsCache = models;
      _modelsCacheExpiry = Date.now() + MODELS_CACHE_TTL_MS;
    }
    return models;
  }
  if (_modelsInflight) return _modelsInflight;

  const pending = fetchConfiguredModels()
    .then((models) => {
      if (gen === _modelsCacheGen) {
        _modelsCache = models;
        _modelsCacheExpiry = Date.now() + MODELS_CACHE_TTL_MS;
      }
      return models;
    })
    .finally(() => {
      if (_modelsInflight === pending) _modelsInflight = null;
    });
  _modelsInflight = pending;

  return pending;
}

export type ExternalAgentRuntimeModelsPayload = {
  runtimeKind: string;
  runtimeLabel: string;
  status: string;
  defaultModel: string;
  models: ConfiguredModel[];
  rateLimits?: ExternalRuntimeRateLimits;
  commands?: ExternalRuntimeCommand[];
  supportsCompact?: boolean;
  supportsFork?: boolean;
  supportsRollback?: boolean;
  message?: string;
};

type ExternalModelsCacheEntry = {
  payload: ExternalAgentRuntimeModelsPayload;
  expiresAt: number;
  staleExpiresAt: number;
};

const _externalModelsCache = new Map<string, ExternalModelsCacheEntry>();
const _externalModelsInflight = new Map<string, Promise<ExternalAgentRuntimeModelsPayload>>();
const _externalModelsListeners = new Map<string, Set<() => void>>();
let _externalModelsCacheGen = 0;

function notifyExternalModelsListeners(agentId?: string): void {
  if (agentId) {
    const key = agentId.trim().toLowerCase();
    const listeners = _externalModelsListeners.get(key);
    if (listeners) {
      for (const listener of [...listeners]) listener();
    }
    return;
  }
  for (const listeners of _externalModelsListeners.values()) {
    for (const listener of [...listeners]) listener();
  }
}

export function subscribeExternalRuntimeModels(
  agentId: string | null | undefined,
  listener: () => void,
): () => void {
  const key = agentId?.trim().toLowerCase();
  if (!key) return () => {};
  let listeners = _externalModelsListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    _externalModelsListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = _externalModelsListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) _externalModelsListeners.delete(key);
  };
}

function externalModelsStorageKey(agentId: string): string {
  return `${EXTERNAL_MODELS_STORAGE_PREFIX}${agentId}`;
}

function readPersistedExternalModels(agentId: string): ExternalModelsCacheEntry | undefined {
  if (typeof globalThis.localStorage === 'undefined') return undefined;
  try {
    const raw = globalThis.localStorage.getItem(externalModelsStorageKey(agentId));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; payload?: ExternalAgentRuntimeModelsPayload };
    if (
      typeof parsed?.savedAt !== 'number'
      || !Number.isFinite(parsed.savedAt)
      || !parsed.payload
      || !Array.isArray(parsed.payload.models)
      || parsed.payload.models.length === 0
    ) {
      return undefined;
    }
    const staleExpiresAt = parsed.savedAt + EXTERNAL_MODELS_STALE_TTL_MS;
    if (Date.now() >= staleExpiresAt) return undefined;
    return {
      payload: parsed.payload,
      // Hydrated entries render immediately and revalidate in the background.
      expiresAt: 0,
      staleExpiresAt,
    };
  } catch {
    return undefined;
  }
}

function writePersistedExternalModels(agentId: string, payload: ExternalAgentRuntimeModelsPayload): void {
  if (typeof globalThis.localStorage === 'undefined') return;
  if (!Array.isArray(payload.models) || payload.models.length === 0) return;
  try {
    globalThis.localStorage.setItem(
      externalModelsStorageKey(agentId),
      JSON.stringify({ savedAt: Date.now(), payload }),
    );
  } catch {
    // Browser storage is best-effort only.
  }
}

function removePersistedExternalModels(agentId?: string): void {
  if (typeof globalThis.localStorage === 'undefined') return;
  try {
    if (agentId) {
      globalThis.localStorage.removeItem(externalModelsStorageKey(agentId));
      return;
    }
    const keysToRemove: string[] = [];
    for (let index = 0; index < globalThis.localStorage.length; index += 1) {
      const key = globalThis.localStorage.key(index);
      if (key?.startsWith(EXTERNAL_MODELS_STORAGE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      globalThis.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors.
  }
}

function storeExternalModelsEntry(
  agentId: string,
  payload: ExternalAgentRuntimeModelsPayload,
  gen: number,
): void {
  if (gen !== _externalModelsCacheGen) return;
  const now = Date.now();
  _externalModelsCache.set(agentId, {
    payload,
    expiresAt: now + MODELS_CACHE_TTL_MS,
    staleExpiresAt: payload.models.length > 0 ? now + EXTERNAL_MODELS_STALE_TTL_MS : now + MODELS_CACHE_TTL_MS,
  });
  writePersistedExternalModels(agentId, payload);
  notifyExternalModelsListeners(agentId);
}

function getOrHydrateExternalModelsEntry(agentId: string): ExternalModelsCacheEntry | undefined {
  const existing = _externalModelsCache.get(agentId);
  if (existing) return existing;
  const persisted = readPersistedExternalModels(agentId);
  if (persisted) {
    _externalModelsCache.set(agentId, persisted);
  }
  return persisted;
}

export function agentRuntimeModelsSwrKey(agentId: string): readonly [string, string] {
  return ['gateway-agent-runtime-models', agentId] as const;
}

/** Synchronously read cached external runtime models (memory or persisted localStorage) for instant UI rendering. */
export function getCachedAgentRuntimeModelsSync(
  agentId: string | null | undefined,
): ExternalAgentRuntimeModelsPayload | undefined {
  const id = agentId?.trim();
  if (!id) return undefined;
  const entry = getOrHydrateExternalModelsEntry(id);
  if (!entry) return undefined;
  const now = Date.now();
  if (now < entry.expiresAt) return entry.payload;
  if (now < entry.staleExpiresAt && entry.payload.models.length > 0) return entry.payload;
  return undefined;
}

export function getCachedExternalRuntimeCommandsSync(
  agentId: string | null | undefined,
): ExternalRuntimeCommand[] | undefined {
  const id = agentId?.trim();
  if (!id) return undefined;
  const cached =
    getOrHydrateExternalModelsEntry(id)
    ?? (id.toLowerCase() !== id ? getOrHydrateExternalModelsEntry(id.toLowerCase()) : undefined);
  return cached?.payload.commands;
}

export function hasCachedExternalRuntimeCommand(
  agentId: string | null | undefined,
  commandName: string,
): boolean {
  const target = commandName.trim().replace(/^\/+/, '').toLowerCase();
  if (!target) return false;
  const commands = getCachedExternalRuntimeCommandsSync(agentId);
  if (!commands?.length) return false;
  return commands.some((cmd) => cmd.name.trim().replace(/^\/+/, '').toLowerCase() === target);
}

export async function invalidateAgentRuntimeModelsCache(agentId?: string): Promise<void> {
  _externalModelsCacheGen += 1;
  const { mutate } = await import('swr');
  if (agentId) {
    _externalModelsCache.delete(agentId);
    _externalModelsInflight.delete(agentId);
    removePersistedExternalModels(agentId);
    notifyExternalModelsListeners(agentId);
    await mutate(agentRuntimeModelsSwrKey(agentId));
    return;
  }
  _externalModelsCache.clear();
  _externalModelsInflight.clear();
  removePersistedExternalModels();
  notifyExternalModelsListeners();
  await mutate((key) => Array.isArray(key) && key[0] === 'gateway-agent-runtime-models');
}

async function fetchAgentRuntimeModels(agentId: string, forceRefresh = false): Promise<ExternalAgentRuntimeModelsPayload> {
  const qs = forceRefresh ? '?refresh=1' : '';
  const res = await apiFetchWithStartupRetry(apiUrl(`/api/agents/${encodeURIComponent(agentId)}/runtime-models${qs}`));
  if (!res.ok) throw new Error(`Runtime models: HTTP ${res.status}`);
  const data = (await res.json()) as { payload?: ExternalAgentRuntimeModelsPayload };
  if (!data.payload) throw new Error('Missing runtime models payload');
  return data.payload;
}

function startExternalModelsFetch(
  agentId: string,
  forceRefresh: boolean,
  updateSwrOnFinish: boolean,
): Promise<ExternalAgentRuntimeModelsPayload> {
  const gen = _externalModelsCacheGen;
  if (!forceRefresh) {
    const inflight = _externalModelsInflight.get(agentId);
    if (inflight) return inflight;
  }

  const pending = fetchAgentRuntimeModels(agentId, forceRefresh)
    .then((payload) => {
      storeExternalModelsEntry(agentId, payload, gen);
      if (updateSwrOnFinish && gen === _externalModelsCacheGen) {
        void import('swr')
          .then(({ mutate }) => mutate(agentRuntimeModelsSwrKey(agentId), payload, { revalidate: false }))
          .catch(() => undefined);
      }
      return payload;
    })
    .finally(() => {
      if (_externalModelsInflight.get(agentId) === pending) {
        _externalModelsInflight.delete(agentId);
      }
    });

  if (!forceRefresh) {
    _externalModelsInflight.set(agentId, pending);
  }
  return pending;
}

export async function fetchAgentRuntimeModelsCached(
  agentId: string,
  forceRefresh = false,
): Promise<ExternalAgentRuntimeModelsPayload> {
  const now = Date.now();
  const cached = getOrHydrateExternalModelsEntry(agentId);
  if (!forceRefresh && cached) {
    if (now < cached.expiresAt) {
      return cached.payload;
    }
    if (now < cached.staleExpiresAt && cached.payload.models.length > 0) {
      // Serve the cached model list immediately and refresh SWR in the background.
      void startExternalModelsFetch(agentId, false, true).catch(() => undefined);
      return cached.payload;
    }
  }
  return startExternalModelsFetch(agentId, forceRefresh, false);
}

/**
 * Eagerly warm external runtime model catalogs in the background and prime SWR cache
 * so switching to another agent in the chat composer displays its models immediately.
 */
export function prefetchAgentRuntimeModels(agentIds: readonly string[]): void {
  const uniqueIds = new Set<string>();
  for (const rawId of agentIds) {
    const id = rawId.trim();
    if (id) uniqueIds.add(id);
  }
  if (uniqueIds.size === 0) return;

  const now = Date.now();
  for (const id of uniqueIds) {
    const cached = getOrHydrateExternalModelsEntry(id);
    if (cached && now < cached.expiresAt) {
      void import('swr')
        .then(({ mutate }) => mutate(agentRuntimeModelsSwrKey(id), cached.payload, { revalidate: false }))
        .catch(() => undefined);
      continue;
    }
    if (cached && now < cached.staleExpiresAt && cached.payload.models.length > 0) {
      void import('swr')
        .then(({ mutate }) => mutate(agentRuntimeModelsSwrKey(id), cached.payload, { revalidate: false }))
        .catch(() => undefined);
    }
    void startExternalModelsFetch(id, false, true).catch(() => undefined);
  }
}

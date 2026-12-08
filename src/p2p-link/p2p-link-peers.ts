import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveStateDir } from '../config/paths.js';
import { createLogger } from '../utils/logger.js';
import type { P2pLinkPeerBinding } from './p2p-link-types.js';

const log = createLogger('P2pLink:Peers');
const ENDPOINT_ID_PATTERN = /^[0-9a-f]{64}$/i;

export function isValidP2pEndpointId(value: unknown): value is string {
  return typeof value === 'string' && ENDPOINT_ID_PATTERN.test(value.trim());
}

export function normalizeP2pEndpointId(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!ENDPOINT_ID_PATTERN.test(trimmed)) {
    throw new Error('Invalid P2P endpointId: expected 64 hex characters');
  }
  return trimmed;
}

export function resolveP2pLinkKeyPath(overridePath?: string): string {
  return overridePath?.trim() || join(resolveStateDir(), 'p2p-link.key');
}

export function resolveP2pLinkPeersPath(overridePath?: string): string {
  return overridePath?.trim() || join(resolveStateDir(), 'p2p-link-peers.json');
}

type PeersFilePayload = {
  version: 1;
  bindings: P2pLinkPeerBinding[];
};

export function loadP2pPeerBindings(peersPath = resolveP2pLinkPeersPath()): P2pLinkPeerBinding[] {
  if (!existsSync(peersPath)) return [];
  try {
    const raw = readFileSync(peersPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PeersFilePayload>;
    if (!Array.isArray(parsed.bindings)) return [];
    return parsed.bindings.filter(
      (item): item is P2pLinkPeerBinding =>
        Boolean(item) &&
        typeof item.deviceId === 'string' &&
        item.deviceId.trim().length > 0 &&
        isValidP2pEndpointId(item.endpointId) &&
        typeof item.boundAt === 'string',
    );
  } catch (err) {
    const em = err instanceof Error ? err.message : String(err);
    log.warn({ path: peersPath, errorMessage: em }, `Failed to read P2P peer bindings: ${em}`);
    return [];
  }
}

function saveP2pPeerBindings(bindings: P2pLinkPeerBinding[], peersPath: string): void {
  const dir = dirname(peersPath);
  mkdirSync(dir, { recursive: true });
  const payload: PeersFilePayload = { version: 1, bindings };
  const tmpPath = `${peersPath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, peersPath);
  try {
    chmodSync(peersPath, 0o600);
  } catch {
    /* ignore chmod failure on platforms without POSIX mode bits */
  }
}

export function bindDeviceP2pEndpoint(
  deviceId: string,
  endpointId: string,
  peersPath = resolveP2pLinkPeersPath(),
): P2pLinkPeerBinding {
  const normalizedEndpointId = normalizeP2pEndpointId(endpointId);
  const existing = loadP2pPeerBindings(peersPath).filter((item) => item.deviceId !== deviceId);
  const binding: P2pLinkPeerBinding = {
    deviceId,
    endpointId: normalizedEndpointId,
    boundAt: new Date().toISOString(),
  };
  existing.push(binding);
  saveP2pPeerBindings(existing, peersPath);
  return binding;
}

export function unbindDeviceP2pEndpoint(
  deviceId: string,
  peersPath = resolveP2pLinkPeersPath(),
): P2pLinkPeerBinding | null {
  const existing = loadP2pPeerBindings(peersPath);
  const removed = existing.find((item) => item.deviceId === deviceId) ?? null;
  if (!removed) return null;
  saveP2pPeerBindings(
    existing.filter((item) => item.deviceId !== deviceId),
    peersPath,
  );
  return removed;
}

export function getDeviceP2pEndpointId(
  deviceId: string,
  peersPath = resolveP2pLinkPeersPath(),
): string | null {
  return loadP2pPeerBindings(peersPath).find((item) => item.deviceId === deviceId)?.endpointId ?? null;
}

export function listAllowedP2pEndpointIds(peersPath = resolveP2pLinkPeersPath()): string[] {
  return [...new Set(loadP2pPeerBindings(peersPath).map((item) => item.endpointId))];
}

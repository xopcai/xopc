import { isCloudCellMode } from '../security/cloud-edge-assertion.js';
import type { EndpointRegistry } from '../../endpoint-tools/registry.js';

export const CLOUD_CELL_COMPANION_HINT_HEADER = 'x-xopc-companion-hint';

export type CloudCellCompanionUnattendedMode = 'locked_block' | 'locked_projects_only';

export interface CloudCellCompanionProjectHint {
  id: string;
  label: string;
  tier: 'read_only' | 'code_edit' | 'dev_exec';
  gitBranch?: string;
  allowCodingAgent?: boolean;
  isolateWorktree?: boolean;
}

export interface CloudCellCompanionDeviceHint {
  deviceId: string;
  principalId?: string;
  kind: 'desktop' | 'browser_extension';
  displayName: string;
  platform: string;
  paused: boolean;
  screenLocked: boolean;
  unattendedMode: CloudCellCompanionUnattendedMode;
  chromeConnected: boolean;
  chromeTabsCount: number;
  codingAgents: string[];
  capabilities: string[];
  projects: CloudCellCompanionProjectHint[];
}

const HINT_TTL_MS = 60_000;
const MAX_HINT_HEADER_CHARS = 4_096;

let latestHint: { devices: CloudCellCompanionDeviceHint[]; updatedAt: number } | null = null;

function sanitizeDeviceHint(raw: unknown): CloudCellCompanionDeviceHint | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const deviceId = typeof r.deviceId === 'string' ? r.deviceId.trim().slice(0, 128) : '';
  if (!deviceId) return null;
  const principalId = typeof r.principalId === 'string' ? r.principalId.trim().slice(0, 128) || undefined : undefined;
  const kind = r.kind === 'browser_extension' ? 'browser_extension' : 'desktop';
  const displayName = typeof r.displayName === 'string' ? r.displayName.trim().slice(0, 64) || 'xopc Desktop' : 'xopc Desktop';
  const platform = typeof r.platform === 'string' ? r.platform.trim().slice(0, 24) || 'desktop' : 'desktop';
  const paused = r.paused === true;
  const screenLocked = r.screenLocked === true;
  const unattendedMode: CloudCellCompanionUnattendedMode =
    r.unattendedMode === 'locked_projects_only' ? 'locked_projects_only' : 'locked_block';
  const chromeConnected = r.chromeConnected === true;
  const chromeTabsCount = typeof r.chromeTabsCount === 'number' && Number.isFinite(r.chromeTabsCount)
    ? Math.max(0, Math.min(500, Math.trunc(r.chromeTabsCount)))
    : 0;
  const codingAgents = Array.isArray(r.codingAgents)
    ? r.codingAgents.filter((v): v is string => typeof v === 'string').map((v) => v.trim().slice(0, 32)).filter(Boolean).slice(0, 8)
    : [];
  const capabilities = Array.isArray(r.capabilities)
    ? r.capabilities.filter((v): v is string => typeof v === 'string').map((v) => v.trim().slice(0, 64)).filter(Boolean).slice(0, 16)
    : [];
  const projects: CloudCellCompanionProjectHint[] = [];
  if (Array.isArray(r.projects)) {
    for (const item of r.projects.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, unknown>;
      const id = typeof p.id === 'string' ? p.id.trim().slice(0, 128) : '';
      const label = typeof p.label === 'string' ? p.label.trim().slice(0, 64) : '';
      if (!id || !label) continue;
      const tier = p.tier === 'dev_exec' || p.tier === 'code_edit' ? p.tier : 'read_only';
      const gitBranch = typeof p.gitBranch === 'string' ? p.gitBranch.trim().slice(0, 64) || undefined : undefined;
      projects.push({
        id,
        label,
        tier,
        ...(gitBranch ? { gitBranch } : {}),
        ...(p.isolateWorktree === false ? { isolateWorktree: false } : {}),
        ...(p.allowCodingAgent === true ? { allowCodingAgent: true } : {}),
      });
    }
  }
  return {
    deviceId,
    ...(principalId ? { principalId } : {}),
    kind,
    displayName,
    platform,
    paused,
    screenLocked,
    unattendedMode,
    chromeConnected,
    chromeTabsCount,
    codingAgents,
    capabilities,
    projects,
  };
}

/**
 * Ingests the Edge-verified `x-xopc-companion-hint` header inside Cloud Cell mode.
 * Only call this after `verifyCloudEdgeAssertion` succeeds.
 */
export function ingestCloudCellCompanionHint(
  headerValue: string | null | undefined,
  options?: { nowMs?: number; force?: boolean },
): boolean {
  if (!options?.force && !isCloudCellMode()) return false;
  const trimmed = headerValue?.trim();
  if (!trimmed || trimmed.length > MAX_HINT_HEADER_CHARS) return false;
  try {
    const parsed = JSON.parse(Buffer.from(trimmed, 'base64url').toString('utf8')) as {
      v?: unknown;
      devices?: unknown;
    };
    if (parsed.v !== 1 || !Array.isArray(parsed.devices)) return false;
    const devices = parsed.devices
      .slice(0, 6)
      .map(sanitizeDeviceHint)
      .filter((d): d is CloudCellCompanionDeviceHint => d !== null);
    latestHint = { devices, updatedAt: options?.nowMs ?? Date.now() };
    return true;
  } catch {
    return false;
  }
}

export function getCloudCellCompanionHints(nowMs = Date.now()): CloudCellCompanionDeviceHint[] {
  if (!latestHint) return [];
  if (nowMs - latestHint.updatedAt > HINT_TTL_MS) {
    latestHint = null;
    return [];
  }
  return latestHint.devices;
}

export function clearCloudCellCompanionHintsForTests(): void {
  latestHint = null;
}

/**
 * Determines which desktop companions reported by Edge as online & non-paused should be attached
 * to the Cell's EndpointRegistry before Turn 1 starts.
 */
export function getExpectedAttachableDesktopPrincipals(
  hints: readonly CloudCellCompanionDeviceHint[] = getCloudCellCompanionHints(),
): string[] {
  const principals = new Set<string>();
  for (const device of hints) {
    if (device.kind !== 'desktop') continue;
    if (device.paused) continue;
    if (device.screenLocked && device.unattendedMode === 'locked_block') continue;
    if (device.principalId) principals.add(device.principalId);
  }
  return [...principals];
}

export interface CompanionAttachBarrierResult {
  waitedMs: number;
  expectedCount: number;
  attachedCount: number;
  timedOut: boolean;
}

/**
 * Bounded Turn-1 attach barrier: when Cloud Edge reports an online non-paused desktop companion
 * that has not yet completed its passive Endpoint WS handshake after a cold wake, wait up to
 * `timeoutMs` (default 2s) and resolve immediately the millisecond it registers.
 */
export async function waitForExpectedCloudCompanions(
  registry: Pick<EndpointRegistry, 'list' | 'onChange'> | undefined,
  options?: { timeoutMs?: number; signal?: AbortSignal; nowMs?: number },
): Promise<CompanionAttachBarrierResult> {
  if (!registry) {
    return { waitedMs: 0, expectedCount: 0, attachedCount: 0, timedOut: false };
  }
  const expected = getExpectedAttachableDesktopPrincipals(getCloudCellCompanionHints(options?.nowMs));
  if (expected.length === 0) {
    return { waitedMs: 0, expectedCount: 0, attachedCount: 0, timedOut: false };
  }

  const countAttached = () => {
    const onlinePrincipals = new Set(registry.list().filter((ep) => ep.kind === 'desktop').map((ep) => ep.principalId));
    let count = 0;
    for (const p of expected) {
      if (onlinePrincipals.has(p)) count += 1;
    }
    return count;
  };

  const initialAttached = countAttached();
  if (initialAttached >= expected.length) {
    return { waitedMs: 0, expectedCount: expected.length, attachedCount: initialAttached, timedOut: false };
  }

  const timeoutMs = Math.max(0, Math.min(5_000, options?.timeoutMs ?? 2_000));
  if (timeoutMs === 0 || options?.signal?.aborted) {
    return { waitedMs: 0, expectedCount: expected.length, attachedCount: initialAttached, timedOut: true };
  }

  const startedAt = Date.now();
  return new Promise<CompanionAttachBarrierResult>((resolve) => {
    let settled = false;
    const finish = (timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      options?.signal?.removeEventListener('abort', onAbort);
      resolve({
        waitedMs: Math.max(0, Date.now() - startedAt),
        expectedCount: expected.length,
        attachedCount: countAttached(),
        timedOut,
      });
    };

    const onAbort = () => finish(true);
    const unsubscribe = registry.onChange(() => {
      if (countAttached() >= expected.length) {
        finish(false);
      }
    });
    const timer = setTimeout(() => finish(true), timeoutMs);
    timer.unref?.();
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    // Re-check immediately after subscribing to close any register race
    if (countAttached() >= expected.length) {
      finish(false);
    }
  });
}

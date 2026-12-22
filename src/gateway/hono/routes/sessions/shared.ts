import type { SidebarSessionFilter } from '@xopcai/gateway-contract';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { createGatewayRouteLogger } from '../../lib/route-logger.js';
import { respondStartupUnavailable } from '../../lib/startup-unavailable.js';
import type { StartupUnavailableGatewayMethod } from '../../../startup-readiness.js';
import type { Project } from '../../../../projects/types.js';
import type { SessionType } from '../../../../session/types.js';

export const sessionsRouteLog = createGatewayRouteLogger('Sessions');

export type SessionsStartupMethod = StartupUnavailableGatewayMethod;

const SESSION_TYPES = new Set<SessionType>(['chat', 'cron', 'heartbeat']);
export const DEFAULT_SIDEBAR_STALE_DAYS = 60;

export function isSessionType(value: string): value is SessionType {
  return SESSION_TYPES.has(value as SessionType);
}

export function ensureGatewayReadyForSessions(
  c: Parameters<typeof respondStartupUnavailable>[0],
  service: AuthenticatedRouteDeps['service'],
  method: SessionsStartupMethod,
): Response | null {
  if (service.isGatewayReady()) {
    return null;
  }
  return respondStartupUnavailable(c, method);
}

export function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
  const parsed = value ? Number.parseInt(value, 10) : fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(1, parsed));
}

export function parseOffset(value: string | undefined): number {
  const parsed = value ? Number.parseInt(value, 10) : 0;
  return Number.isFinite(parsed) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, parsed)) : 0;
}

function parseIfNoneMatchTags(header: string): string[] {
  const tags: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ',' && !inQuotes) {
      const trimmed = current.trim();
      if (trimmed) tags.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const trailing = current.trim();
  if (trailing) tags.push(trailing);
  return tags;
}

export function matchesIfNoneMatch(header: string | undefined, currentEtag: string): boolean {
  if (!header) return false;
  const normalizedTarget = currentEtag.replace(/^W\//, '');
  for (const tag of parseIfNoneMatchTags(header)) {
    if (tag === '*') return true;
    if (tag.replace(/^W\//, '') === normalizedTarget) return true;
  }
  return false;
}

export function listAllSidebarProjects(
  service: AuthenticatedRouteDeps['service'],
  options: { updatedAfter?: number; includePinned?: boolean; includeConversationId?: string; sidebarFilter?: SidebarSessionFilter } = {},
): Project[] {
  const items: Project[] = [];
  let offset = 0;
  while (true) {
    const page = service.projects.listWithSidebarSessions({
      status: 'active',
      limit: 50,
      offset,
      ...options,
    });
    items.push(...page.items);
    if (!page.hasMore || page.items.length === 0) return items;
    offset += page.items.length;
  }
}

export function isHistoryCursor(value: string): boolean {
  if (!/^(0|[1-9]\d*)$/.test(value)) return false;
  return Number.isSafeInteger(Number(value));
}

import { randomBytes } from 'node:crypto';

import { getDevice } from '../../storage/sqlite/device-access-repository.js';
import type { GatewayPrincipal } from './gateway-principal.js';
import { hasGatewayScope, isMediaPlaybackPath, requiredGatewayScope } from './gateway-scopes.js';

// Native players make their own metadata and seek requests, so a grant is reusable for one media URL.
const TICKET_TTL_MS = 2 * 60 * 60_000;
const MAX_TICKETS = 2048;
const tickets = new Map<string, { target: string; deviceId: string; expiresAt: number }>();

function mediaTarget(url: URL): string | undefined {
  if (!isMediaPlaybackPath(url.pathname) || url.hash) return;
  const query = url.searchParams;
  if (url.pathname === '/api/media/read') {
    if (query.size !== 2 || !query.get('uri')?.startsWith('media://') ||
      !/^[0-9a-f-]{36}$/i.test(query.get('conversationId') ?? '')) return;
  } else if (query.size || url.search) return;
  query.sort();
  return url.pathname + (query.size ? `?${query}` : '');
}

export function issueMediaPlaybackTicket(path: string, principal: GatewayPrincipal): string | undefined {
  if (path.length > 2048 || !path.startsWith('/') || path.startsWith('//') || /[\\\s#]/.test(path)) return;
  const url = new URL(path, 'http://localhost');
  if (url.pathname + url.search !== path) return;
  const target = mediaTarget(url);
  if (!target) return;
  const scope = requiredGatewayScope('GET', url.pathname);
  if (principal.kind !== 'device' || !principal.deviceId || !scope || !hasGatewayScope(principal.scopes, scope)) return;
  const now = Date.now();
  for (const [ticket, grant] of tickets) {
    if (grant.expiresAt > now) break;
    tickets.delete(ticket);
  }
  if (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!);
  const ticket = randomBytes(32).toString('base64url');
  tickets.set(ticket, { target, deviceId: principal.deviceId, expiresAt: now + TICKET_TTL_MS });
  return `${path}${path.includes('?') ? '&' : '?'}playbackTicket=${ticket}`;
}

export function authenticateMediaPlaybackTicket(url: URL, method: string): GatewayPrincipal | undefined {
  if ((method !== 'GET' && method !== 'HEAD') || url.searchParams.getAll('playbackTicket').length !== 1) return;
  const ticket = url.searchParams.get('playbackTicket');
  const grant = ticket && tickets.get(ticket);
  if (!grant || grant.expiresAt <= Date.now()) return;
  url.searchParams.delete('playbackTicket');
  if (mediaTarget(url) !== grant.target) return;
  const device = getDevice(grant.deviceId);
  const scope = requiredGatewayScope(method, url.pathname);
  if (!device || device.revokedAt !== undefined || !scope || !hasGatewayScope(device.scopes, scope)) return;
  return { kind: 'device', deviceId: device.id, principalId: device.id, scopes: device.scopes };
}

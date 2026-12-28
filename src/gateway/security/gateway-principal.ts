import crypto from 'node:crypto';
import type { ClientKind } from '@xopcai/gateway-contract';
import type { Context } from 'hono';

import { hasGatewayScope, type GatewayScope } from './gateway-scopes.js';
import { isCloudCellMode } from './cloud-edge-assertion.js';
import { getDevice } from '../../storage/sqlite/device-access-repository.js';

export type GatewayPrincipal = {
  kind: 'owner' | 'device' | 'trusted-proxy';
  principalId: string;
  deviceId?: string;
  accessSessionId?: string;
  browserSessionId?: string;
  clientKind?: ClientKind;
  scopes: readonly GatewayScope[];
};

export type CloudMobilePushIdentity = {
  deviceId: string;
  platform: 'ios' | 'android' | 'harmonyos';
};

export function resolveCloudMobilePushIdentity(principal: GatewayPrincipal): CloudMobilePushIdentity | null {
  if (!isCloudCellMode()) return null;
  if (principal.kind !== 'owner' || !principal.accessSessionId?.trim()) return null;
  const rawKind = principal.clientKind;
  const platform: CloudMobilePushIdentity['platform'] | null =
    rawKind === 'ios' ? 'ios' : rawKind === 'android' ? 'android' : rawKind === 'harmony' ? 'harmonyos' : null;
  if (!platform) return null;
  const digest = crypto
    .createHash('sha256')
    .update(`${principal.principalId}:${principal.accessSessionId.trim()}`)
    .digest('hex')
    .slice(0, 24);
  return {
    deviceId: `cloud-${platform}-${digest}`,
    platform,
  };
}

const PRINCIPAL_CONTEXT_KEY = 'gatewayPrincipal';

export function setGatewayPrincipal(c: Context, principal: GatewayPrincipal): void {
  c.set(PRINCIPAL_CONTEXT_KEY, principal);
}

export function getGatewayPrincipal(c: Context): GatewayPrincipal {
  const principal = c.get(PRINCIPAL_CONTEXT_KEY) as GatewayPrincipal | undefined;
  if (!principal) throw new Error('Gateway principal is unavailable');
  return principal;
}

export function getAssistantOwnerId(c: Context): string | null {
  const principal = getGatewayPrincipal(c);
  if (principal.kind === 'owner') return 'local-owner';
  if (principal.kind !== 'device' || !principal.deviceId) return null;
  const platform = getDevice(principal.deviceId)?.platform;
  return platform === 'harmonyos' || platform === 'ios' || platform === 'android' ? 'local-owner' : null;
}

export function canSetSessionFullAccess(c: Context): boolean {
  const { scopes } = getGatewayPrincipal(c);
  return hasGatewayScope(scopes, 'gateway.admin')
    || (hasGatewayScope(scopes, 'agents.run') && hasGatewayScope(scopes, 'workspace.write')
      && getAssistantOwnerId(c) === 'local-owner');
}

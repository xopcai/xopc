import type { PlatformDiscovery } from './contracts.js';

let activeDiscovery: PlatformDiscovery | undefined;

export function setActivePlatformDiscovery(discovery: PlatformDiscovery | undefined): void {
  activeDiscovery = discovery;
}

export function resolveConnectedPlatformDiscovery(): PlatformDiscovery | undefined {
  return activeDiscovery;
}

export function resolveConnectedPlatformEndpoint(
  endpoint: keyof PlatformDiscovery['endpoints'],
): string | undefined {
  return resolveConnectedPlatformDiscovery()?.endpoints[endpoint];
}

function trustedUrl(value: string): URL {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) {
    throw new Error('Invalid Connect endpoint');
  }
  return url;
}

export async function discoverConnect(platform: PlatformDiscovery, signal?: AbortSignal) {
  const control = trustedUrl(platform.endpoints.controlApi).href.replace(/\/+$/, '');
  const issuer = trustedUrl(platform.endpoints.authorizationServer).href.replace(/\/+$/, '');
  const response = await fetch(control + '/connectors/discovery', {
    redirect: 'error', signal: signal ?? AbortSignal.timeout(8000),
  });
  const data = await response.json() as Record<string, unknown>;
  if (!response.ok || data.schemaVersion !== '1' || data.platformId !== platform.platformId ||
    data.authorizationServer !== platform.endpoints.authorizationServer || typeof data.rest !== 'string' ||
    trustedUrl(data.rest).pathname !== '/v1' || !Array.isArray(data.features) || !data.features.includes('managed')) {
    throw new Error('Connect discovery mismatch');
  }
  return { issuer, resource: data.rest, platformId: platform.platformId };
}

import { isIP } from 'node:net';

import { isPublicMcpTarget } from '../agent/mcp/network-policy.js';

export type ConnectorEndpointPolicy = { domains: string[]; pathPrefixes?: string[]; encodeValue?: boolean };

const INTERNAL_DOMAIN_SUFFIX_RE = /\.(?:localhost|local|lan|internal|home\.arpa)$/i;

export function validEndpointDomain(domain: string): boolean {
  const lower = domain.toLowerCase();
  return /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(lower)
    && !INTERNAL_DOMAIN_SUFFIX_RE.test(lower)
    && lower !== 'metadata.google.internal'
    && lower !== 'metadata.goog';
}

export function assertConnectorEndpoint(value: string, policy: ConnectorEndpointPolicy): string {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  const domainMatched = policy.domains.some((rawDomain) => {
    const domain = rawDomain.toLowerCase();
    return domain.startsWith('*.')
      ? host.endsWith(domain.slice(1)) && host !== domain.slice(2)
      : host === domain;
  });
  if (
    url.protocol !== 'https:'
    || (url.port && url.port !== '443')
    || url.username
    || url.password
    || url.hash
    || isIP(host)
    || !isPublicMcpTarget(url)
    || !policy.domains.length
    || policy.domains.some(domain => !validEndpointDomain(domain))
    || !domainMatched
  ) {
    throw new Error('Connector endpoint must use HTTPS on a declared provider domain.');
  }
  if (policy.pathPrefixes?.length && !policy.pathPrefixes.some(prefix => url.pathname === prefix || url.pathname.startsWith(`${prefix.replace(/\/$/, '')}/`))) {
    throw new Error('Connector endpoint is outside the declared MCP path.');
  }
  return value;
}

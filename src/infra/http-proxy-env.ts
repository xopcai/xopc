import { Agent, EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

import type { OutboundProxyConfig } from '../config/outbound-proxy.js';
const PROXY_ENV_KEYS = [
  'http_proxy',
  'HTTP_PROXY',
  'https_proxy',
  'HTTPS_PROXY',
  'no_proxy',
  'NO_PROXY',
] as const;

type ProxyEnv = Record<string, string | undefined>;
export type ResolvedHttpProxySettings = {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
};

let activeGatewayProxyConfig: OutboundProxyConfig | undefined;
let activeGatewayProxyExplicit = false;

export function hasProxyEnv(env: ProxyEnv = process.env): boolean {
  return PROXY_ENV_KEYS.some((key) => typeof env[key] === 'string' && env[key]!.trim().length > 0);
}

export function resolveGatewayHttpProxySettings(
  config?: OutboundProxyConfig,
  env: ProxyEnv = process.env,
): ResolvedHttpProxySettings | undefined {
  const effectiveConfig = config ?? (activeGatewayProxyExplicit ? activeGatewayProxyConfig : undefined);
  if (effectiveConfig?.mode === 'direct') {
    return undefined;
  }
  const httpProxy = (effectiveConfig?.mode === 'custom' ? effectiveConfig.url : env.http_proxy ?? env.HTTP_PROXY ?? '').trim();
  const httpsProxy = (effectiveConfig?.mode === 'custom' ? effectiveConfig.url : env.https_proxy ?? env.HTTPS_PROXY ?? httpProxy).trim();
  if (!httpProxy && !httpsProxy) {
    return undefined;
  }
  const bypass = [effectiveConfig?.mode === 'custom' ? '' : env.no_proxy ?? env.NO_PROXY ?? '', effectiveConfig?.noProxy ?? ''];
  const noProxy = bypass.some(value => value.split(/[,\s]+/).includes('*'))
    ? '*'
    : ['localhost', '127.0.0.1', '::1', ...bypass].filter(Boolean).join(',');
  return { httpProxy, httpsProxy, noProxy };
}

function defaultPort(protocol: string): number {
  return protocol === 'https:' ? 443 : protocol === 'http:' ? 80 : 0;
}

export function resolveProxyUrlForTarget(
  target: URL,
  settings: ResolvedHttpProxySettings | undefined,
): string | undefined {
  if (!settings) return undefined;
  const proxyUrl = target.protocol === 'https:' ? (settings.httpsProxy || settings.httpProxy) : settings.httpProxy;
  if (!proxyUrl) return undefined;
  const hostname = target.hostname.replace(/^\[(.+)\]$/, '$1').toLowerCase().replace(/\.$/, '');
  const port = Number.parseInt(target.port, 10) || defaultPort(target.protocol);
  for (const raw of settings.noProxy.split(/[,\s]+/)) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    let entryHost = entry;
    let entryPort = 0;
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
    if (bracketed) {
      entryHost = bracketed[1]!;
      entryPort = bracketed[2] ? Number.parseInt(bracketed[2], 10) : 0;
    } else {
      const colon = entry.lastIndexOf(':');
      if (colon > 0 && entry.indexOf(':') === colon && /^\d+$/.test(entry.slice(colon + 1))) {
        entryHost = entry.slice(0, colon);
        entryPort = Number.parseInt(entry.slice(colon + 1), 10);
      }
    }
    if (entryPort && entryPort !== port) continue;
    if (entryHost === '*') return undefined;
    const normalized = entryHost.replace(/^\*\./, '.').replace(/\.$/, '');
    if (normalized.startsWith('.')) {
      const suffix = normalized.slice(1);
      if (hostname === suffix || hostname.endsWith(normalized)) return undefined;
    } else if (hostname === normalized || hostname.endsWith(`.${normalized}`)) {
      return undefined;
    }
  }
  return proxyUrl;
}

export function installGlobalProxyDispatcherFromEnv(env: ProxyEnv = process.env): boolean {
  if (!hasProxyEnv(env)) {
    return false;
  }

  setGlobalDispatcher(new EnvHttpProxyAgent());
  return true;
}

installGlobalProxyDispatcherFromEnv();

/** Applied once at Gateway startup; saved changes require a process restart. */
export function configureGatewayHttpProxy(config?: OutboundProxyConfig, env: ProxyEnv = process.env): void {
  activeGatewayProxyConfig = config;
  activeGatewayProxyExplicit = true;
  if (config?.mode === 'direct') {
    setGlobalDispatcher(new Agent());
    return;
  }
  const httpProxy = config?.mode === 'custom' ? config.url : env.http_proxy ?? env.HTTP_PROXY ?? '';
  const httpsProxy = config?.mode === 'custom' ? config.url : env.https_proxy ?? env.HTTPS_PROXY ?? httpProxy;
  const bypass = [config?.mode === 'custom' ? '' : env.no_proxy ?? env.NO_PROXY ?? '', config?.noProxy ?? ''];
  const noProxy = bypass.some(value => value.split(/[,\s]+/).includes('*'))
    ? '*'
    : ['localhost', '127.0.0.1', '::1', ...bypass].filter(Boolean).join(',');
  setGlobalDispatcher(new EnvHttpProxyAgent({ httpProxy, httpsProxy, noProxy }));
}

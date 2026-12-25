import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface BrowserProfileRecord {
  gatewayId: string;
  partition: string;
  adoptedLegacy: boolean;
  createdAt: number;
  updatedAt: number;
}

interface ProfileStoreFile {
  version: 1;
  profiles: Record<string, BrowserProfileRecord>;
}

function hashPartitionSuffix(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 24);
}

/**
 * Maintains stable Electron `persist:` browser partition ownership per verified
 * local Gateway identity, decoupled from short-lived browser session cookies or
 * renderer-supplied identity strings.
 */
export class EmbeddedBrowserProfileStore {
  private cache: ProfileStoreFile | null = null;

  constructor(private readonly userDataDir: string) {}

  private filePath(): string {
    return join(this.userDataDir, 'embedded-browser-profiles.json');
  }

  private read(): ProfileStoreFile {
    if (this.cache) return this.cache;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath(), 'utf8')) as Partial<ProfileStoreFile>;
      if (parsed && parsed.version === 1 && parsed.profiles && typeof parsed.profiles === 'object') {
        this.cache = { version: 1, profiles: { ...parsed.profiles } };
        return this.cache;
      }
    } catch {
      /* Missing or unreadable profile store starts fresh without deleting existing partition directories. */
    }
    this.cache = { version: 1, profiles: {} };
    return this.cache;
  }

  private persist(data: ProfileStoreFile): void {
    this.cache = data;
    try {
      mkdirSync(dirname(this.filePath()), { recursive: true });
      writeFileSync(this.filePath(), JSON.stringify(data, null, 2), { mode: 0o600 });
    } catch {
      /* Best-effort persistence in read-only or test environments. */
    }
  }

  /**
   * Resolves a stable `persist:` partition for a verified local `gatewayId`.
   * Deterministically adopts an existing legacy local partition (`${gatewayId}:gateway-owner`
   * or `${gatewayId}:local-owner`) if its directory exists on disk under `<userData>/Partitions/`.
   */
  resolveForVerifiedGateway(gatewayId: string): BrowserProfileRecord {
    const normalized = gatewayId.trim();
    if (!normalized) throw new Error('Verified gatewayId is required for browser profile');
    const store = this.read();
    const existing = store.profiles[normalized];
    if (existing?.partition?.startsWith('persist:xopc-browser-')) {
      return existing;
    }

    const now = Date.now();
    const legacyCandidates = [
      `${normalized}:gateway-owner`,
      `${normalized}:local-owner`,
    ];
    for (const candidate of legacyCandidates) {
      const partitionName = `xopc-browser-${hashPartitionSuffix(candidate)}`;
      const partitionDir = join(this.userDataDir, 'Partitions', partitionName);
      if (existsSync(partitionDir)) {
        const adopted: BrowserProfileRecord = {
          gatewayId: normalized,
          partition: `persist:${partitionName}`,
          adoptedLegacy: true,
          createdAt: now,
          updatedAt: now,
        };
        store.profiles[normalized] = adopted;
        this.persist(store);
        return adopted;
      }
    }

    const fresh: BrowserProfileRecord = {
      gatewayId: normalized,
      partition: `persist:xopc-browser-${hashPartitionSuffix(`local:${normalized}`)}`,
      adoptedLegacy: false,
      createdAt: now,
      updatedAt: now,
    };
    store.profiles[normalized] = fresh;
    this.persist(store);
    return fresh;
  }

  /**
   * Legacy fallback used only when no verified gatewayId has been bound yet
   * (e.g., remote mode or unit tests without a local gateway coordinator).
   */
  legacyPartitionForIdentity(identity: string): string {
    return `persist:xopc-browser-${hashPartitionSuffix(identity)}`;
  }
}

/**
 * Strips `Electron/<ver>` and `xopc/<ver>` tokens from the default Chromium UA
 * so mainstream OAuth/SSO providers (Google, Microsoft, etc.) do not reject sign-in.
 */
export function buildCompatibleBrowserUserAgent(rawUserAgent: string): string {
  if (!rawUserAgent) return rawUserAgent;
  return rawUserAgent
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s+xopc(?:-desktop)?\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Extracts the Chromium/Chrome version tuple from a User-Agent string.
 */
export function extractChromeVersion(userAgent: string): { major: string; full: string } {
  const match = /\bChrom(?:e|ium)\/(\d+(?:\.\d+)*)/i.exec(userAgent || '');
  const full = match?.[1] || '134.0.0.0';
  const major = full.split('.')[0] || '134';
  return { major, full };
}

export interface EmbeddedOutboundProxyConfig {
  mode: 'environment' | 'custom' | 'direct';
  url?: string;
  noProxy?: string;
}

export interface ElectronSessionProxyConfig {
  mode: 'direct' | 'system' | 'fixed_servers';
  proxyRules?: string;
  proxyBypassRules?: string;
}

function formatProxyBypassRules(rawLists: Array<string | undefined>): string {
  const entries = new Set<string>(['<local>', 'localhost', '127.0.0.1', '[::1]']);
  for (const list of rawLists) {
    if (!list) continue;
    for (const part of list.split(/[,\s;]+/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed === '*') return '*';
      entries.add(trimmed);
    }
  }
  return [...entries].join(';');
}

function normalizeElectronProxyRule(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (['http:', 'https:', 'socks:', 'socks4:', 'socks5:'].includes(parsed.protocol) && parsed.host) {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // Allow host:port shorthands if passed via env vars.
  }
  return trimmed.replace(/\/+$/, '');
}

/**
 * Translates xopc's `gateway.outboundProxy` config + environment variables into
 * an Electron `session.setProxy()` configuration so embedded browser tabs honor
 * the user's configured proxy while defaulting to the OS system proxy when unset.
 */
export function resolveElectronProxyConfig(
  outboundProxy?: EmbeddedOutboundProxyConfig,
  env: Record<string, string | undefined> = process.env,
): ElectronSessionProxyConfig {
  if (outboundProxy?.mode === 'direct') {
    return { mode: 'direct' };
  }
  if (outboundProxy?.mode === 'custom') {
    const customUrl = normalizeElectronProxyRule(outboundProxy.url ?? '');
    if (customUrl) {
      return {
        mode: 'fixed_servers',
        proxyRules: customUrl,
        proxyBypassRules: formatProxyBypassRules([outboundProxy.noProxy]),
      };
    }
    return { mode: 'system' };
  }
  const httpProxy = normalizeElectronProxyRule(env.http_proxy ?? env.HTTP_PROXY ?? '');
  const httpsProxy = normalizeElectronProxyRule(env.https_proxy ?? env.HTTPS_PROXY ?? '');
  if (!httpProxy && !httpsProxy) {
    return { mode: 'system' };
  }
  const proxyRules = httpProxy && httpsProxy && httpProxy !== httpsProxy
    ? `http=${httpProxy};https=${httpsProxy}`
    : (httpsProxy || httpProxy);
  return {
    mode: 'fixed_servers',
    proxyRules,
    proxyBypassRules: formatProxyBypassRules([env.no_proxy ?? env.NO_PROXY, outboundProxy?.noProxy]),
  };
}

/**
 * Precompiles a zero-allocation fast-path sanitizer for `webRequest.onBeforeSendHeaders`.
 * Returns `null` when no header requires modification so Electron can skip copying
 * headers back across the network service boundary.
 */
export function createSecChUaHeaderSanitizer(
  compatUserAgent: string,
): (headers: Record<string, string>) => Record<string, string> | null {
  const { major, full } = extractChromeVersion(compatUserAgent);
  const cleanUaBrand = `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not-A.Brand";v="99"`;
  const cleanFullBrand = `"Chromium";v="${full}", "Google Chrome";v="${full}", "Not-A.Brand";v="99.0.0.0"`;

  return (headers: Record<string, string>): Record<string, string> | null => {
    let next: Record<string, string> | null = null;
    for (const key of Object.keys(headers)) {
      const lower = key.toLowerCase();
      if (lower === 'user-agent') {
        const current = headers[key];
        if (current && (/electron\//i.test(current) || /xopc(?:-desktop)?\//i.test(current))) {
          const clean = buildCompatibleBrowserUserAgent(current);
          if (clean !== current) {
            next ??= { ...headers };
            next[key] = clean;
          }
        }
      } else if (lower === 'sec-ch-ua') {
        if (headers[key] !== cleanUaBrand) {
          next ??= { ...headers };
          next[key] = cleanUaBrand;
        }
      } else if (lower === 'sec-ch-ua-full-version-list') {
        if (headers[key] !== cleanFullBrand) {
          next ??= { ...headers };
          next[key] = cleanFullBrand;
        }
      }
    }
    return next;
  };
}

/**
 * Sanitizes Chromium Client Hints (`Sec-CH-UA`, `Sec-CH-UA-Full-Version-List`)
 * and `User-Agent` headers so Electron brand tokens never leak to OAuth, SSO,
 * or bot-protection endpoints (Google, GitHub, Cloudflare, etc.).
 */
export function sanitizeSecChUaHeaders(
  headers: Record<string, string>,
  compatUserAgent: string,
): Record<string, string> {
  const updated = createSecChUaHeaderSanitizer(compatUserAgent)(headers);
  return updated ?? { ...headers };
}

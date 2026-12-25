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

/**
 * Sanitizes Chromium Client Hints (`Sec-CH-UA`, `Sec-CH-UA-Full-Version-List`)
 * and `User-Agent` headers so Electron brand tokens never leak to OAuth, SSO,
 * or bot-protection endpoints (Google, GitHub, Cloudflare, etc.).
 */
export function sanitizeSecChUaHeaders(
  headers: Record<string, string>,
  compatUserAgent: string,
): Record<string, string> {
  const next: Record<string, string> = { ...headers };
  const { major, full } = extractChromeVersion(compatUserAgent);
  const cleanUaBrand = `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not-A.Brand";v="99"`;
  const cleanFullBrand = `"Chromium";v="${full}", "Google Chrome";v="${full}", "Not-A.Brand";v="99.0.0.0"`;

  for (const key of Object.keys(next)) {
    const lower = key.toLowerCase();
    if (lower === 'user-agent' && next[key]) {
      next[key] = buildCompatibleBrowserUserAgent(next[key]);
    } else if (lower === 'sec-ch-ua') {
      next[key] = cleanUaBrand;
    } else if (lower === 'sec-ch-ua-full-version-list') {
      next[key] = cleanFullBrand;
    }
  }
  return next;
}

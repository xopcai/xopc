import { z } from 'zod';

export const CLIENT_KIND_HEADER = 'X-Xopc-Client-Kind' as const;
export const CLIENT_VERSION_HEADER = 'X-Xopc-Client-Version' as const;
export const CLIENT_BUILD_HEADER = 'X-Xopc-Client-Build' as const;
export const CLIENT_PLATFORM_HEADER = 'X-Xopc-Client-Platform' as const;
export const MIN_CLIENT_VERSION_HEADER = 'X-Xopc-Min-Client-Version' as const;
export const RECOMMENDED_CLIENT_VERSION_HEADER = 'X-Xopc-Recommended-Client-Version' as const;

export const CLIENT_METADATA_HEADERS = [
  CLIENT_KIND_HEADER,
  CLIENT_VERSION_HEADER,
  CLIENT_BUILD_HEADER,
  CLIENT_PLATFORM_HEADER,
] as const;

export const CLIENT_KINDS = [
  'web',
  'electron',
  'ios',
  'android',
  'harmony',
  'browser_extension',
  'cli',
  'tui',
  'bridge',
  'mcp',
] as const;

export const clientKindSchema = z.enum(CLIENT_KINDS);
export type ClientKind = z.infer<typeof clientKindSchema>;

export const MOBILE_CLIENT_KINDS = ['ios', 'android', 'harmony'] as const;
export type MobileClientKind = (typeof MOBILE_CLIENT_KINDS)[number];

export const CLIENT_PLATFORMS = [
  'web',
  'darwin',
  'win32',
  'linux',
  'ios',
  'android',
  'harmonyos',
  'chrome',
  'edge',
  'firefox',
] as const;

export const clientPlatformSchema = z.enum(CLIENT_PLATFORMS);
export type ClientPlatform = z.infer<typeof clientPlatformSchema>;

/** Strict SemVer 2.0.0 pattern (major.minor.patch with optional prerelease & build metadata). */
export const CLIENT_VERSION_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export const CLIENT_BUILD_PATTERN = /^[0-9A-Za-z._-]{1,32}$/;

export const clientVersionSchema = z.string().min(5).max(64).regex(CLIENT_VERSION_PATTERN);
export const clientBuildSchema = z.string().min(1).max(32).regex(CLIENT_BUILD_PATTERN);

export const clientMetadataSchema = z.strictObject({
  kind: clientKindSchema,
  version: clientVersionSchema,
  build: clientBuildSchema.optional(),
  platform: clientPlatformSchema,
});

export type ClientMetadata = z.infer<typeof clientMetadataSchema>;

export interface PartialClientMetadata {
  kind?: ClientKind;
  version?: string;
  build?: string;
  platform?: ClientPlatform;
}

export function isMobileClientKind(kind: string | undefined): kind is MobileClientKind {
  return kind === 'ios' || kind === 'android' || kind === 'harmony';
}

export function isDesktopClientKind(kind: string | undefined): kind is 'electron' {
  return kind === 'electron';
}

export function isInteractiveUiClientKind(kind: string | undefined): boolean {
  return kind === 'web' || kind === 'electron' || isMobileClientKind(kind);
}

/** Normalizes Node's `process.platform` into a valid {@link ClientPlatform}. */
export function normalizeNodeClientPlatform(
  platform: string | undefined = (globalThis as { process?: { platform?: string } }).process?.platform,
): ClientPlatform {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux') {
    return platform;
  }
  return 'linux';
}

/** Builds canonical `X-Xopc-Client-*` headers for HTTP and WebSocket upgrade requests. */
export function buildClientMetadataHeaders(meta: ClientMetadata): Record<string, string> {
  const headers: Record<string, string> = {
    [CLIENT_KIND_HEADER]: meta.kind,
    [CLIENT_VERSION_HEADER]: meta.version,
    [CLIENT_PLATFORM_HEADER]: meta.platform,
  };
  if (meta.build) {
    headers[CLIENT_BUILD_HEADER] = meta.build;
  }
  return headers;
}

/** Builds an RFC 9110 product-token User-Agent string for non-browser clients. */
export function buildClientUserAgent(
  meta: ClientMetadata,
  details?: { osVersion?: string; arch?: string; runtime?: string },
): string {
  const parts: string[] = [meta.platform];
  const sanitizeComment = (value: string | undefined): string | undefined => {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    const cleaned = trimmed.replace(/[()\\\r\n;]+/g, ' ').trim();
    return cleaned || undefined;
  };
  const osVersion = sanitizeComment(details?.osVersion);
  const arch = sanitizeComment(details?.arch);
  const runtime = sanitizeComment(details?.runtime);
  if (osVersion) parts.push(osVersion);
  if (arch) parts.push(arch);
  if (runtime) parts.push(runtime);
  if (meta.build) parts.push(`build/${meta.build}`);
  return `xopc-${meta.kind}/${meta.version} (${parts.join('; ')})`;
}

/**
 * Parses and sanitizes `X-Xopc-Client-*` headers from a request.
 * Invalid values are ignored so malformed headers never crash or pollute logs.
 */
export function parseClientMetadataFromHeaders(
  getHeader: (name: string) => string | undefined,
): PartialClientMetadata {
  const rawKind = getHeader(CLIENT_KIND_HEADER)?.trim().toLowerCase();
  const rawVersion = getHeader(CLIENT_VERSION_HEADER)?.trim();
  const rawBuild = getHeader(CLIENT_BUILD_HEADER)?.trim();
  const rawPlatform = getHeader(CLIENT_PLATFORM_HEADER)?.trim().toLowerCase();

  const kind = clientKindSchema.safeParse(rawKind);
  const version = clientVersionSchema.safeParse(rawVersion);
  const build = clientBuildSchema.safeParse(rawBuild);
  const platform = clientPlatformSchema.safeParse(rawPlatform);

  return {
    ...(kind.success ? { kind: kind.data } : {}),
    ...(version.success ? { version: version.data } : {}),
    ...(build.success ? { build: build.data } : {}),
    ...(platform.success ? { platform: platform.data } : {}),
  };
}

/** Parses required client metadata (`kind`, `version`, `platform`, and optional valid `build`). */
export function parseRequiredClientMetadataFromHeaders(
  getHeader: (name: string) => string | undefined,
): ClientMetadata | null {
  const rawBuild = getHeader(CLIENT_BUILD_HEADER)?.trim();
  if (rawBuild && !clientBuildSchema.safeParse(rawBuild).success) {
    return null;
  }
  const parsed = parseClientMetadataFromHeaders(getHeader);
  if (!parsed.kind || !parsed.version || !parsed.platform) {
    return null;
  }
  return {
    kind: parsed.kind,
    version: parsed.version,
    platform: parsed.platform,
    ...(parsed.build ? { build: parsed.build } : {}),
  };
}

function parseSemverParts(version: string): { core: [number, number, number]; prerelease: string[] } | null {
  const cleaned = version.trim().split('+')[0] ?? '';
  const dashIndex = cleaned.indexOf('-');
  const corePart = dashIndex === -1 ? cleaned : cleaned.slice(0, dashIndex);
  const prereleasePart = dashIndex === -1 ? '' : cleaned.slice(dashIndex + 1);
  const nums = corePart.split('.');
  if (nums.length !== 3 || nums.some((n) => !/^(?:0|[1-9]\d*)$/.test(n))) {
    return null;
  }
  return {
    core: [Number(nums[0]), Number(nums[1]), Number(nums[2])],
    prerelease: prereleasePart ? prereleasePart.split('.') : [],
  };
}

/** Standard SemVer 2.0.0 comparator: returns -1 if a < b, 0 if equal, 1 if a > b. */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) {
    throw new Error(`Invalid SemVer comparison: ${a} vs ${b}`);
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa.core[i]! !== pb.core[i]!) {
      return pa.core[i]! < pb.core[i]! ? -1 : 1;
    }
  }
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const maxLen = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < maxLen; i += 1) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      return Number(ai) < Number(bi) ? -1 : 1;
    }
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

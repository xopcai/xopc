import { bundleManager } from '@kit.AbilityKit';

export const XOPC_CLIENT_KIND: string = 'harmony';
export const XOPC_CLIENT_PLATFORM: string = 'harmonyos';

const SEMVER_PATTERN: RegExp =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const BUILD_PATTERN: RegExp = /^[0-9A-Za-z._-]{1,32}$/;

let cachedVersion: string | undefined = undefined;
let cachedBuild: string | undefined = undefined;
let cachedUserAgent: string | undefined = undefined;

function ensureBundleMetadataLoaded(): void {
  if (cachedVersion !== undefined && cachedBuild !== undefined) return;
  try {
    const info = bundleManager.getBundleInfoForSelfSync(
      bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT
    );
    const rawVersion = info.versionName.trim();
    cachedVersion = rawVersion.length >= 5 && rawVersion.length <= 64 && SEMVER_PATTERN.test(rawVersion)
      ? rawVersion
      : '0.0.0';
    const rawBuild = typeof info.versionCode === 'number' && info.versionCode > 0 ? String(info.versionCode) : '';
    cachedBuild = BUILD_PATTERN.test(rawBuild) ? rawBuild : '';
  } catch (_) {
    cachedVersion = '0.0.0';
    cachedBuild = '';
  }
}

export function xopcAppVersion(): string {
  ensureBundleMetadataLoaded();
  return cachedVersion!;
}

export function xopcAppBuild(): string {
  ensureBundleMetadataLoaded();
  return cachedBuild!;
}

export function xopcClientUserAgent(): string {
  if (cachedUserAgent === undefined) {
    const version = xopcAppVersion();
    const build = xopcAppBuild();
    const comment = build ? XOPC_CLIENT_PLATFORM + '; build/' + build : XOPC_CLIENT_PLATFORM;
    cachedUserAgent = 'xopc-' + XOPC_CLIENT_KIND + '/' + version + ' (' + comment + ')';
  }
  return cachedUserAgent;
}

export function xopcClientMetadataHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Xopc-Client-Kind': XOPC_CLIENT_KIND,
    'X-Xopc-Client-Version': xopcAppVersion(),
    'X-Xopc-Client-Platform': XOPC_CLIENT_PLATFORM,
    'User-Agent': xopcClientUserAgent(),
  };
  const build = xopcAppBuild();
  if (build) {
    headers['X-Xopc-Client-Build'] = build;
  }
  return headers;
}

export function mergeClientMetadataHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
  const merged = xopcClientMetadataHeaders();
  if (extraHeaders) {
    const keys = Object.keys(extraHeaders);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = extraHeaders[k];
      if (v !== undefined && v !== '') {
        merged[k] = v;
      }
    }
  }
  return merged;
}

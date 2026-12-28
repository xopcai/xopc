import {
  buildClientMetadataHeaders,
  clientVersionSchema,
  type ClientMetadata,
} from '@xopcai/gateway-contract';

export function getBrowserExtensionVersion(): string {
  const candidate = typeof chrome !== 'undefined' && chrome.runtime?.getManifest
    ? chrome.runtime.getManifest().version?.trim()
    : '';
  return candidate && clientVersionSchema.safeParse(candidate).success ? candidate : '0.0.1';
}

export function getBrowserExtensionClientMetadata(): ClientMetadata {
  return {
    kind: 'browser_extension',
    version: getBrowserExtensionVersion(),
    platform: 'chrome',
  };
}

export function getBrowserExtensionClientHeaders(): Record<string, string> {
  return buildClientMetadataHeaders(getBrowserExtensionClientMetadata());
}

import {
  buildClientMetadataHeaders,
  buildClientUserAgent,
  clientVersionSchema,
  normalizeNodeClientPlatform,
  type ClientMetadata,
} from '@xopcai/gateway-contract';

import { PACKAGE_VERSION } from '../src/package-version.js';

let runtimeAppVersion: string | undefined;

export function setElectronRuntimeAppVersion(version: string): void {
  const trimmed = version.trim();
  if (clientVersionSchema.safeParse(trimmed).success) {
    runtimeAppVersion = trimmed;
  }
}

export function getElectronClientMetadata(): ClientMetadata {
  return {
    kind: 'electron',
    version: runtimeAppVersion ?? PACKAGE_VERSION,
    platform: normalizeNodeClientPlatform(),
  };
}

export function getElectronClientHeaders(): Record<string, string> {
  const meta = getElectronClientMetadata();
  return {
    ...buildClientMetadataHeaders(meta),
    'User-Agent': buildClientUserAgent(meta, {
      arch: process.arch,
      runtime: 'Electron',
    }),
  };
}

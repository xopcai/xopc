import {
  buildClientMetadataHeaders,
  clientBuildSchema,
  clientVersionSchema,
  type ClientMetadata,
} from '@xopcai/gateway-contract';

import { isElectron } from '@/lib/electron-env';

function resolveWebVersion(): string {
  const candidate = typeof __XOPC_WEB_VERSION__ === 'string' ? __XOPC_WEB_VERSION__.trim() : '';
  return clientVersionSchema.safeParse(candidate).success ? candidate : '0.0.0';
}

function resolveWebBuild(): string | undefined {
  const raw = typeof __XOPC_WEB_COMMIT__ === 'string' ? __XOPC_WEB_COMMIT__.trim() : '';
  if (!raw || raw === 'unknown') return undefined;
  const candidate = raw.slice(0, 8);
  return clientBuildSchema.safeParse(candidate).success ? candidate : undefined;
}

export function getWebClientMetadata(): ClientMetadata {
  const build = resolveWebBuild();
  return {
    kind: isElectron() ? 'electron' : 'web',
    version: resolveWebVersion(),
    platform: 'web',
    ...(build ? { build } : {}),
  };
}

export function getWebClientMetadataHeaders(): Record<string, string> {
  return buildClientMetadataHeaders(getWebClientMetadata());
}

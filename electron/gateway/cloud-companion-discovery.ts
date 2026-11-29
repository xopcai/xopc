import { discoverPlatform } from '../../src/platform/client.js';
import { normalizeGatewayOrigin } from './desktop-settings.js';

export const DEFAULT_XOPC_PLATFORM_URL = 'https://console.xopc.ai';

export interface CloudCompanionDiscoveryInfo {
  platformUrl: string;
  platformId: string;
  displayName: string;
  region: string;
  deploymentMode: 'cloud' | 'private' | 'development';
  managedRuntime: boolean;
  brainOrigin: string | null;
  consoleLoginUrl: string;
  hasSavedCloudToken: boolean;
}

export async function discoverCloudCompanionTarget(
  options: {
    platformUrl?: string;
    fetchImpl?: typeof fetch;
    resolveSavedCloudToken?: () => Promise<string | undefined>;
  } = {},
): Promise<CloudCompanionDiscoveryInfo> {
  const rawUrl = options.platformUrl?.trim()
    || process.env['XOPC_PLATFORM_URL']?.trim()
    || DEFAULT_XOPC_PLATFORM_URL;

  const platformOrigin = normalizeGatewayOrigin(rawUrl);
  const discovery = await discoverPlatform(platformOrigin, options.fetchImpl);

  let brainOrigin: string | null = null;
  if (discovery.capabilities.managedRuntime && discovery.endpoints.agentApi) {
    brainOrigin = normalizeGatewayOrigin(new URL(discovery.endpoints.agentApi).origin);
  }

  const savedToken = await options.resolveSavedCloudToken?.().catch(() => undefined);
  const authServerOrigin = new URL(discovery.endpoints.authorizationServer).origin;

  return {
    platformUrl: platformOrigin,
    platformId: discovery.platformId,
    displayName: discovery.displayName,
    region: discovery.region,
    deploymentMode: discovery.deploymentMode,
    managedRuntime: Boolean(discovery.capabilities.managedRuntime && brainOrigin),
    brainOrigin,
    consoleLoginUrl: `${authServerOrigin}/access/models`,
    hasSavedCloudToken: Boolean(savedToken?.trim()),
  };
}

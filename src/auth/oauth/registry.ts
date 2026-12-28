import { anthropicOAuthProvider } from './anthropic.js';
import { githubCopilotOAuthProvider } from './github-copilot.js';
import { googleAiUltraOAuthProvider } from './google-ai-ultra.js';
import { googleGeminiCliOAuthProvider } from './google-gemini-cli.js';
import { kimiCodingOAuthProvider } from './kimi-coding.js';
import { openaiOAuthProvider } from './openai.js';
import { xopcCloudOAuthProvider, xopcShareOAuthProvider, xopcTunnelOAuthProvider } from './xopc-cloud.js';
import { isCloudCellMode } from '../../gateway/security/cloud-edge-assertion.js';
import type { OAuthProviderInterface } from './types.js';

export type OAuthCloudSupport = 'device_code' | 'edge_managed' | 'unsupported';

export interface OAuthProviderDefinition {
  displayName: string;
  oauthOnly?: boolean;
  purpose: 'models' | 'tunnel' | 'share';
  /** How this provider's OAuth flow behaves inside a hosted XOPC Cloud Cell (`XOPC_CLOUD_CELL=true`). */
  cloudSupport: OAuthCloudSupport;
  provider: OAuthProviderInterface;
  profileId: string;
  urlPrompt: string;
}

function definition(
  provider: OAuthProviderInterface,
  purpose: OAuthProviderDefinition['purpose'],
  cloudSupport: OAuthCloudSupport,
  displayName = provider.name,
): OAuthProviderDefinition {
  return {
    displayName,
    purpose,
    cloudSupport,
    provider,
    profileId: `${provider.id}:default`,
    urlPrompt: '🌐 Please open this URL in your browser:\n',
  };
}

export const OAUTH_PROVIDER_DEFINITIONS: Readonly<Record<string, OAuthProviderDefinition>> = {
  'xopc-cloud': { ...definition(xopcCloudOAuthProvider, 'models', 'edge_managed'), oauthOnly: true },
  'xopc-tunnel': { ...definition(xopcTunnelOAuthProvider, 'tunnel', 'unsupported'), oauthOnly: true },
  'xopc-share': { ...definition(xopcShareOAuthProvider, 'share', 'edge_managed'), oauthOnly: true },
  anthropic: definition(anthropicOAuthProvider, 'models', 'unsupported', 'Anthropic (Claude)'),
  'kimi-coding': definition(kimiCodingOAuthProvider, 'models', 'device_code', 'Kimi For Coding (月之暗面)'),
  'github-copilot': definition(githubCopilotOAuthProvider, 'models', 'device_code'),
  'google-ai-ultra': definition(googleAiUltraOAuthProvider, 'models', 'unsupported', 'Google AI Ultra plan'),
  'google-gemini-cli': definition(googleGeminiCliOAuthProvider, 'models', 'unsupported'),
  openai: definition(openaiOAuthProvider, 'models', 'unsupported'),
};

export function getOAuthProviderDefinition(provider: string): OAuthProviderDefinition | undefined {
  return OAUTH_PROVIDER_DEFINITIONS[provider];
}

export function getOAuthProviderCloudSupport(provider: string): OAuthCloudSupport | undefined {
  return OAUTH_PROVIDER_DEFINITIONS[provider]?.cloudSupport;
}

export function isOAuthProviderAllowedInCloudCell(provider: string): boolean {
  return OAUTH_PROVIDER_DEFINITIONS[provider]?.cloudSupport === 'device_code';
}

export function isOAuthProviderSupportedInRuntime(
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const def = OAUTH_PROVIDER_DEFINITIONS[provider];
  if (!def) return false;
  if (!isCloudCellMode(env)) return true;
  return def.cloudSupport === 'device_code';
}

export function getOAuthProviderInterfaces(): Record<string, OAuthProviderInterface> {
  return Object.fromEntries(Object.entries(OAUTH_PROVIDER_DEFINITIONS).map(([id, value]) => [id, value.provider]));
}

export function getOAuthProviderIds(): string[] {
  return Object.keys(OAUTH_PROVIDER_DEFINITIONS);
}

export function getModelOAuthProviderIds(): string[] {
  return Object.entries(OAUTH_PROVIDER_DEFINITIONS)
    .filter(([, definition]) => definition.purpose === 'models')
    .map(([id]) => id);
}

export function isOAuthOnlyProvider(provider: string): boolean {
  return OAUTH_PROVIDER_DEFINITIONS[provider]?.oauthOnly === true;
}

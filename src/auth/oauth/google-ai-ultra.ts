import { InMemoryModelsStore, type OAuthAuth } from '@earendil-works/pi-ai';

import { piOAuthAdapter } from './pi-oauth-adapter.js';
import type { OAuthProviderInterface } from './types.js';

const GOOGLE_AI_ULTRA_CLIENT_ID_ENV = 'XOPC_GOOGLE_AI_ULTRA_OAUTH_CLIENT_ID';
const GOOGLE_AI_ULTRA_CLIENT_SECRET_ENV = 'XOPC_GOOGLE_AI_ULTRA_OAUTH_CLIENT_SECRET';

export function resolveGoogleAiUltraClientOverride(): { clientId: string; clientSecret: string } | undefined {
  const clientId = process.env[GOOGLE_AI_ULTRA_CLIENT_ID_ENV]?.trim();
  const clientSecret = process.env[GOOGLE_AI_ULTRA_CLIENT_SECRET_ENV]?.trim();
  if (!clientId && !clientSecret) return undefined;
  if (!clientId || !clientSecret) {
    throw new Error(
      `Google AI Ultra OAuth override requires both ${GOOGLE_AI_ULTRA_CLIENT_ID_ENV} and ${GOOGLE_AI_ULTRA_CLIENT_SECRET_ENV}.`,
    );
  }
  return { clientId, clientSecret };
}

async function getGoogleAiUltraOAuth(): Promise<OAuthAuth> {
  const override = resolveGoogleAiUltraClientOverride();
  if (override) {
    const { googleAiUltraProvider } = await import('@earendil-works/pi-ai/providers/google-ai-ultra');
    const oauth = googleAiUltraProvider(override).auth.oauth;
    if (!oauth) throw new Error('Google AI Ultra OAuth is unavailable');
    return oauth;
  }
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const runtime = await ModelRuntime.create({
    modelsPath: null,
    modelsStore: new InMemoryModelsStore(),
    refreshOnCreate: false,
  });
  const oauth = runtime.getProvider('google-ai-ultra')?.auth.oauth;
  if (!oauth) throw new Error('Google AI Ultra OAuth is unavailable');
  return oauth;
}

export const googleAiUltraOAuthProvider: OAuthProviderInterface = {
  ...piOAuthAdapter('google-ai-ultra', 'Google AI Ultra plan', getGoogleAiUltraOAuth),
  usesCallbackServer: true,
  loginMethods: ['browser'],
};

import { readFile, mkdir, rm, readdir } from 'fs/promises';
import { writeTextAtomic } from '../infra/write-file-atomic.js';
import { join, dirname } from 'path';
import { createLogger } from '../utils/logger.js';
import { getApiKeyFromEnv } from '../providers/env-keys.js';
import {
  resolveCredentialsDir,
  resolveAuthProfilesPath,
  resolveAgentAuthProfilesPath,
  resolveOAuthPath,
} from '../config/paths.js';
import type { Config } from '../config/schema.js';
import { getOAuthProviderDefinition } from './oauth/registry.js';
import type { OAuthCredentials } from './oauth/types.js';
import { withOAuthProviderLock } from './oauth-provider-lock.js';
import { assertCurrentModelProvider, isRetiredModelProvider } from '../providers/provider-policy.js';
import {
  getCloudCellOAuthTokenRecord,
  getCloudCellShareOAuthTokenRecord,
} from '../gateway/cloud-cell/cloud-cell-model-auth.js';

const log = createLogger('Credentials');
const warnedExpiredOAuthTokens = new Set<string>();

// ============================================
// Types
// ============================================

export type CredentialType = 'api_key' | 'oauth';

export interface ApiKeyProfile {
  type: 'api_key';
  provider: string;
  profileName?: string;
  envVar?: string | null;
  key: string | null;
}

export interface OAuthToken {
  type: 'oauth';
  provider: string;
  access: string;
  refresh?: string;
  expiresAt?: number;
  scope?: string[];
  createdAt: string;
  updatedAt: string;
}

type PersistedOAuthToken = OAuthToken & Record<string, unknown>;
type OAuthTokenInput = Omit<OAuthToken, 'type' | 'provider' | 'updatedAt'> & Record<string, unknown>;

function toOAuthCredentials(token: OAuthToken): OAuthCredentials {
  const {
    type: _type,
    provider: _provider,
    expiresAt,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...providerFields
  } = token as PersistedOAuthToken;
  return {
    ...providerFields,
    access: token.access,
    refresh: token.refresh ?? '',
    expires: expiresAt ?? Number.MAX_SAFE_INTEGER,
  } as OAuthCredentials;
}

export type CredentialProfile = ApiKeyProfile;

export interface AuthProfilesFile {
  version: number;
  profiles: Record<string, ApiKeyProfile>;
}

// ============================================
// Credential Resolver
// ============================================

export interface CredentialResolverOptions {
  stateDir?: string;
  /** When set, per-agent auth profiles are read from `resolveAgentAuthProfilesPath(appConfig, agentId)`. */
  agentId?: string;
  /** Required when `agentId` is set. */
  appConfig?: Config;
}

export class CredentialResolver {
  private readonly credentialsDir: string;
  private readonly agentId?: string;
  private readonly appConfig?: Config;

  constructor(options: CredentialResolverOptions = {}) {
    this.credentialsDir = options.stateDir
      ? join(options.stateDir, 'credentials')
      : resolveCredentialsDir();
    this.agentId = options.agentId;
    this.appConfig = options.appConfig;
    if (this.agentId && !this.appConfig) {
      throw new Error('CredentialResolver: appConfig is required when agentId is set');
    }
  }

  /**
   * Resolve API key for a provider
   * Priority: Agent private > Global > OAuth > Environment
   */
  async resolveApiKey(provider: string): Promise<string | null> {
    const normalizedProvider = provider.toLowerCase();
    assertCurrentModelProvider(normalizedProvider);
    const oauthDefinition = getOAuthProviderDefinition(normalizedProvider);

    if (oauthDefinition?.oauthOnly) {
      const token = await this.loadOAuthToken(normalizedProvider);
      return token ? oauthDefinition.provider.getApiKey(toOAuthCredentials(token)) : null;
    }

    // 1. Try agent private credentials
    if (this.agentId) {
      const agentKey = await this.loadFromAgentCredentials(normalizedProvider);
      if (agentKey) {
        log.debug({ provider, source: 'agent' }, 'Resolved API key from agent credentials');
        return agentKey;
      }
    }

    // 2. Try global credentials
    const globalKey = await this.resolveGatewayStoredApiKey(normalizedProvider);
    if (globalKey) {
      log.debug({ provider, source: 'global' }, 'Resolved API key from global credentials');
      return globalKey;
    }

    // 3. Try OAuth token (convert to Bearer)
    const oauthToken = await this.loadOAuthToken(normalizedProvider);
    if (oauthToken) {
      log.debug({ provider, source: 'oauth' }, 'Resolved API key from OAuth token');
      return oauthDefinition
        ? oauthDefinition.provider.getApiKey(toOAuthCredentials(oauthToken))
        : oauthToken.access;
    }

    // 4. Environment variables (see `src/providers/env-keys.ts`)
    const envKey = getApiKeyFromEnv(normalizedProvider);
    if (envKey) {
      log.debug({ provider, source: 'env' }, 'Resolved API key from environment');
      return envKey;
    }

    return null;
  }

  /**
   * Check if a provider has credentials configured
   */
  async hasCredentials(provider: string): Promise<boolean> {
    return await this.resolveApiKeySource(provider) !== null;
  }

  /**
   * Which step in {@link resolveApiKey} would supply the key (no secret material).
   */
  async resolveApiKeySource(
    provider: string,
  ): Promise<'agent' | 'global' | 'oauth' | 'env' | null> {
    const normalizedProvider = provider.toLowerCase();
    assertCurrentModelProvider(normalizedProvider);

    if (getOAuthProviderDefinition(normalizedProvider)?.oauthOnly) {
      return await this.hasUsableOAuthTokenRecord(normalizedProvider) ? 'oauth' : null;
    }

    if (this.agentId) {
      const agentKey = await this.loadFromAgentCredentials(normalizedProvider);
      if (agentKey) return 'agent';
    }

    const globalKey = await this.resolveGatewayStoredApiKey(normalizedProvider);
    if (globalKey) return 'global';

    const oauthToken = await this.hasUsableOAuthTokenRecord(normalizedProvider);
    if (oauthToken) return 'oauth';

    if (getApiKeyFromEnv(normalizedProvider)) return 'env';

    return null;
  }

  /**
   * List all available credential profiles
   */
  async listProfiles(): Promise<Array<ApiKeyProfile & { id: string; source: 'agent' | 'global' }>> {
    const profiles: Array<ApiKeyProfile & { id: string; source: 'agent' | 'global' }> = [];

    // Global profiles
    const globalProfiles = await this.loadAuthProfilesFile();
    for (const [id, profile] of Object.entries(globalProfiles.profiles)) {
      profiles.push({ ...profile, id, source: 'global' });
    }

    // Agent private profiles
    if (this.agentId) {
      const agentProfiles = await this.loadAgentAuthProfilesFile();
      for (const [id, profile] of Object.entries(agentProfiles.profiles)) {
        profiles.push({ ...profile, id, source: 'agent' });
      }
    }

    return profiles;
  }

  /**
   * Plaintext API key from global auth profiles only (no env/oauth fallback).
   * Used by the gateway console reveal endpoint.
   */
  async revealGatewayStoredApiKey(provider: string): Promise<string | null> {
    const normalizedProvider = provider.toLowerCase();
    const profiles = await this.loadAuthProfilesFile();
    const profile = this.findProfileForProvider(profiles, normalizedProvider);
    const key = profile?.key?.trim();
    return key || null;
  }

  /** Resolve a stored API-key profile, including its environment reference. */
  async resolveGatewayStoredApiKey(provider: string): Promise<string | null> {
    const profiles = await this.loadAuthProfilesFile();
    const profile = this.findProfileForProvider(profiles, provider);
    if (!profile) return null;
    return (profile.envVar ? this.loadFromEnv(profile.envVar) : null) ?? profile.key;
  }

  /**
   * Save an API key profile
   */
  async saveApiKey(
    provider: string,
    key: string,
    options: {
      profileName?: string;
      envVar?: string | null;
      agentPrivate?: boolean;
    } = {}
  ): Promise<void> {
    const normalizedProvider = provider.toLowerCase();
    assertCurrentModelProvider(normalizedProvider);
    if (getOAuthProviderDefinition(normalizedProvider)?.oauthOnly) {
      throw new Error(`${normalizedProvider} only supports OAuth credentials`);
    }
    const profileId = options.profileName
      ? `${normalizedProvider}:${options.profileName}`
      : `${normalizedProvider}:default`;

    const profile: ApiKeyProfile = {
      type: 'api_key',
      provider: normalizedProvider,
      profileName: options.profileName,
      envVar: options.envVar ?? null,
      key,
    };

    if (options.agentPrivate && this.agentId) {
      await this.saveAgentAuthProfile(profileId, profile);
    } else {
      await this.saveGlobalAuthProfile(profileId, profile);
    }

    log.info({ provider, profileId, agentPrivate: options.agentPrivate }, 'Saved API key');
  }

  /**
   * Delete a credential profile
   */
  async deleteProfile(profileId: string, options: { agentPrivate?: boolean } = {}): Promise<void> {
    if (options.agentPrivate && this.agentId) {
      await this.deleteAgentAuthProfile(profileId);
    } else {
      await this.deleteGlobalAuthProfile(profileId);
    }

    log.info({ profileId, agentPrivate: options.agentPrivate }, 'Deleted credential profile');
  }

  /**
   * Load OAuth token for a provider.
   */
  async loadOAuthToken(provider: string): Promise<OAuthToken | null> {
    const normalizedProvider = provider.toLowerCase();
    if (isRetiredModelProvider(normalizedProvider)) return null;
    let token = await this.loadOAuthTokenRecord(normalizedProvider);
    if (!token) return null;
    let activeToken: OAuthToken = token;
    let expiresAt = activeToken.expiresAt ?? Number.POSITIVE_INFINITY;
    if (expiresAt <= Date.now() + 60_000 && activeToken.refresh) {
      const definition = getOAuthProviderDefinition(normalizedProvider);
      if (definition) {
        try {
          const refreshedToken = await withOAuthProviderLock(normalizedProvider, async () => {
            const current = await this.loadOAuthTokenRecord(normalizedProvider);
            if (!current) return null;
            const currentExpiresAt = current.expiresAt ?? Number.POSITIVE_INFINITY;
            if (currentExpiresAt > Date.now() + 60_000 || !current.refresh) return current;
            const refreshed = await definition.provider.refreshToken(toOAuthCredentials(current));
            const { expires, ...refreshedFields } = refreshed;
            const updated = {
              ...current,
              ...refreshedFields,
              access: refreshed.access,
              refresh: refreshed.refresh,
              expiresAt: expires,
              scope: Array.isArray(refreshed.scope)
                ? refreshed.scope.filter((value): value is string => typeof value === 'string')
                : current.scope,
              updatedAt: new Date().toISOString(),
            } as PersistedOAuthToken;
            await this.saveOAuthToken(normalizedProvider, updated);
            return updated;
          });
          if (!refreshedToken) return null;
          activeToken = refreshedToken;
          expiresAt = activeToken.expiresAt ?? Number.POSITIVE_INFINITY;
        } catch (err) {
          activeToken = await this.loadOAuthTokenRecord(normalizedProvider) ?? activeToken;
          expiresAt = activeToken.expiresAt ?? Number.POSITIVE_INFINITY;
          if (expiresAt > Date.now()) {
            log.warn({ err, provider: normalizedProvider }, 'OAuth refresh failed; using the current access token');
            return activeToken;
          }
        }
      }
    }

    if (expiresAt <= Date.now()) {
      const warnKey = `${provider}:${activeToken.expiresAt}`;
      if (!warnedExpiredOAuthTokens.has(warnKey)) {
        warnedExpiredOAuthTokens.add(warnKey);
        log.warn({ provider, expiresAt: activeToken.expiresAt }, 'OAuth token is expired');
      }
      return null;
    }

    return activeToken;
  }

  private async hasUsableOAuthTokenRecord(provider: string): Promise<OAuthToken | null> {
    const token = await this.loadOAuthTokenRecord(provider);
    if (!token?.access?.trim()) return null;
    if (token.expiresAt && token.expiresAt <= Date.now() && !token.refresh?.trim()) return null;
    return token;
  }

  /**
   * Load the raw OAuth token record, including expired tokens for status UIs.
   */
  async loadOAuthTokenRecord(provider: string): Promise<OAuthToken | null> {
    const normalizedProvider = provider.toLowerCase();
    if (normalizedProvider === 'xopc-cloud') {
      const injected = getCloudCellOAuthTokenRecord();
      if (injected) return injected;
    }
    if (normalizedProvider === 'xopc-share') {
      const injected = getCloudCellShareOAuthTokenRecord();
      if (injected) return injected;
    }
    const oauthPath = resolveOAuthPath(normalizedProvider);

    try {
      const content = await readFile(oauthPath, 'utf-8');
      const token = JSON.parse(content) as PersistedOAuthToken;
      return token.provider === normalizedProvider ? token : null;
    } catch {
      return null;
    }
  }

  /**
   * List persisted OAuth tokens without exposing access/refresh values.
   */
  async listOAuthTokens(): Promise<Array<Omit<OAuthToken, 'access' | 'refresh'> & { hasAccess: boolean; hasRefresh: boolean }>> {
    const oauthDir = join(this.credentialsDir, 'oauth');
    let files: string[];
    try {
      files = await readdir(oauthDir);
    } catch {
      return [];
    }

    const tokens: Array<Omit<OAuthToken, 'access' | 'refresh'> & { hasAccess: boolean; hasRefresh: boolean }> = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const content = await readFile(join(oauthDir, file), 'utf-8');
        const token = JSON.parse(content) as OAuthToken;
        if (token.type !== 'oauth' || !token.provider) continue;
        const { access, refresh, ...safe } = token;
        tokens.push({ ...safe, hasAccess: Boolean(access?.trim()), hasRefresh: Boolean(refresh?.trim()) });
      } catch {
        continue;
      }
    }
    return tokens.sort((a, b) => a.provider.localeCompare(b.provider));
  }

  /**
   * Save raw provider OAuth credentials without converting them to an API key representation.
   */
  async saveOAuthCredentials(provider: string, credentials: OAuthCredentials): Promise<void> {
    const { access, refresh, expires, scope, ...providerFields } = credentials;
    await this.saveOAuthToken(provider, {
      ...providerFields,
      access,
      refresh,
      expiresAt: expires,
      scope: Array.isArray(scope)
        ? scope.filter((value): value is string => typeof value === 'string')
        : undefined,
      createdAt: new Date().toISOString(),
    });
  }

  /**
   * Save OAuth token for a provider.
   */
  async saveOAuthToken(provider: string, token: OAuthTokenInput): Promise<void> {
    const normalizedProvider = provider.toLowerCase();
    assertCurrentModelProvider(normalizedProvider);
    await withOAuthProviderLock(normalizedProvider, async () => {
      const oauthPath = resolveOAuthPath(normalizedProvider);
      await mkdir(dirname(oauthPath), { recursive: true });
      const fullToken = {
        ...token,
        type: 'oauth',
        provider: normalizedProvider,
        updatedAt: new Date().toISOString(),
      } as PersistedOAuthToken;
      await writeTextAtomic(oauthPath, JSON.stringify(fullToken, null, 2));
      log.info({ provider: normalizedProvider }, 'Saved OAuth token');
    });
  }

  /**
   * Delete the OAuth token persisted for a provider.
   */
  async deleteOAuthToken(provider: string): Promise<void> {
    const normalizedProvider = provider.toLowerCase();
    await withOAuthProviderLock(normalizedProvider, async () => {
      const oauthPath = resolveOAuthPath(normalizedProvider);
      await rm(oauthPath, { force: true });
      log.info({ provider: normalizedProvider }, 'Deleted OAuth token');
    });
  }

  /**
   * Disconnect the default credential for a provider from local storage.
   */
  async deleteProviderCredential(provider: string): Promise<void> {
    const normalizedProvider = provider.toLowerCase();
    const file = await this.loadAuthProfilesFile();
    await mkdir(dirname(resolveAuthProfilesPath()), { recursive: true });
    for (const [profileId, profile] of Object.entries(file.profiles)) {
      if (profile.provider === normalizedProvider) {
        delete file.profiles[profileId];
      }
    }
    await writeTextAtomic(resolveAuthProfilesPath(), JSON.stringify(file, null, 2));
    await this.deleteOAuthToken(normalizedProvider);
  }

  // ============================================
  // Private Methods
  // ============================================

  private async loadFromAgentCredentials(provider: string): Promise<string | null> {
    if (!this.agentId) return null;

    const profiles = await this.loadAgentAuthProfilesFile();
    const profile = this.findProfileForProvider(profiles, provider);

    if (!profile) return null;
    if (profile.envVar) return this.loadFromEnv(profile.envVar) ?? profile.key;
    return profile.key;
  }

  private loadFromEnv(envVarName: string): string | null {
    return process.env[envVarName] || null;
  }

  private findProfileForProvider(
    file: AuthProfilesFile,
    provider: string
  ): ApiKeyProfile | null {
    const normalizedProvider = provider.toLowerCase();

    // Look for exact match first
    for (const [, profile] of Object.entries(file.profiles)) {
      if (profile.provider === normalizedProvider) {
        return profile;
      }
    }

    return null;
  }

  private async loadAuthProfilesFile(): Promise<AuthProfilesFile> {
    const path = resolveAuthProfilesPath();

    try {
      const content = await readFile(path, 'utf-8');
      const data = JSON.parse(content);
      return {
        version: data.version || 1,
        profiles: data.profiles || {},
      };
    } catch {
      return { version: 2, profiles: {} };
    }
  }

  private async loadAgentAuthProfilesFile(): Promise<AuthProfilesFile> {
    if (!this.agentId || !this.appConfig) return { version: 2, profiles: {} };

    const path = resolveAgentAuthProfilesPath(this.agentId);

    try {
      const content = await readFile(path, 'utf-8');
      const data = JSON.parse(content);
      return {
        version: data.version || 1,
        profiles: data.profiles || {},
      };
    } catch {
      return { version: 2, profiles: {} };
    }
  }

  private async saveGlobalAuthProfile(profileId: string, profile: ApiKeyProfile): Promise<void> {
    const path = resolveAuthProfilesPath();
    await mkdir(dirname(path), { recursive: true });

    const file = await this.loadAuthProfilesFile();
    file.profiles[profileId] = profile;

    await writeTextAtomic(path, JSON.stringify(file, null, 2));
  }

  private async saveAgentAuthProfile(profileId: string, profile: ApiKeyProfile): Promise<void> {
    if (!this.agentId || !this.appConfig) throw new Error('Agent ID and appConfig required for agent-private profiles');

    const path = resolveAgentAuthProfilesPath(this.agentId);
    await mkdir(dirname(path), { recursive: true });

    const file = await this.loadAgentAuthProfilesFile();
    file.profiles[profileId] = profile;

    await writeTextAtomic(path, JSON.stringify(file, null, 2));
  }

  private async deleteGlobalAuthProfile(profileId: string): Promise<void> {
    const path = resolveAuthProfilesPath();
    const file = await this.loadAuthProfilesFile();

    delete file.profiles[profileId];

    await writeTextAtomic(path, JSON.stringify(file, null, 2));
  }

  private async deleteAgentAuthProfile(profileId: string): Promise<void> {
    if (!this.agentId || !this.appConfig) throw new Error('Agent ID and appConfig required for agent-private profiles');

    const path = resolveAgentAuthProfilesPath(this.agentId);
    const file = await this.loadAgentAuthProfilesFile();

    delete file.profiles[profileId];

    await writeTextAtomic(path, JSON.stringify(file, null, 2));
  }
}

// ============================================
// Convenience Functions
// ============================================

let defaultResolver: CredentialResolver | null = null;

export function getCredentialResolver(options?: CredentialResolverOptions): CredentialResolver {
  if (options) return new CredentialResolver(options);
  defaultResolver ??= new CredentialResolver();
  return defaultResolver;
}

export async function resolveApiKey(provider: string, options?: CredentialResolverOptions): Promise<string | null> {
  const resolver = getCredentialResolver(options);
  return resolver.resolveApiKey(provider);
}

export async function hasCredentials(provider: string, options?: CredentialResolverOptions): Promise<boolean> {
  const resolver = getCredentialResolver(options);
  return resolver.hasCredentials(provider);
}

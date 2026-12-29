import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { CredentialResolver } from '../../auth/credentials.js';
import { getApiKeyFromEnv, resolveModelApiKeyConfig } from '../env-keys.js';

describe('getApiKeyFromEnv', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not treat generic AWS S3/IAM or region env vars as Amazon Bedrock credentials', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'xopc-env-keys-'));
    try {
      vi.stubEnv('XOPC_CLOUD_CELL', 'true');
      vi.stubEnv('AMAZON_BEDROCK_API_KEY', '');
      vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', '');
      vi.stubEnv('AWS_ACCESS_KEY_ID', 'tid_cloud_s3_access_key');
      vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'tsec_cloud_s3_secret_key');
      vi.stubEnv('AWS_REGION', 'us-east-1');

      expect(getApiKeyFromEnv('amazon-bedrock')).toBeUndefined();
      const resolver = new CredentialResolver({ stateDir });
      expect(await resolver.resolveApiKeySource('amazon-bedrock')).toBeNull();
      expect(await resolver.hasCredentials('amazon-bedrock')).toBe(false);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('recognizes AWS_BEARER_TOKEN_BEDROCK and AMAZON_BEDROCK_API_KEY for Amazon Bedrock (case-insensitive)', () => {
    vi.stubEnv('AMAZON_BEDROCK_API_KEY', '');
    vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', 'bedrock-token-123');
    expect(getApiKeyFromEnv('amazon-bedrock')).toBe('bedrock-token-123');
    expect(getApiKeyFromEnv('Amazon-Bedrock')).toBe('bedrock-token-123');

    vi.stubEnv('AMAZON_BEDROCK_API_KEY', 'bedrock-api-key-456');
    expect(getApiKeyFromEnv('amazon-bedrock')).toBe('bedrock-api-key-456');
  });

  it('does not treat non-secret config vars as API keys for azure or google-vertex', () => {
    vi.stubEnv('AZURE_API_KEY', '');
    vi.stubEnv('AZURE_OPENAI_API_KEY', '');
    vi.stubEnv('AZURE_OPENAI_BASE_URL', 'https://example.openai.azure.com');
    expect(getApiKeyFromEnv('azure')).toBeUndefined();

    vi.stubEnv('AZURE_OPENAI_API_KEY', 'azure-secret-key');
    expect(getApiKeyFromEnv('azure')).toBe('azure-secret-key');

    vi.stubEnv('GOOGLE_VERTEX_API_KEY', '');
    vi.stubEnv('GOOGLE_CLOUD_API_KEY', '');
    vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'my-gcp-project');
    vi.stubEnv('GOOGLE_CLOUD_LOCATION', 'us-central1');
    expect(getApiKeyFromEnv('google-vertex')).toBeUndefined();

    vi.stubEnv('GOOGLE_CLOUD_API_KEY', 'vertex-api-key');
    expect(getApiKeyFromEnv('google-vertex')).toBe('vertex-api-key');
  });

  it('ignores whitespace-only environment variables', () => {
    vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', '   ');
    vi.stubEnv('AMAZON_BEDROCK_API_KEY', '\t\n');
    expect(getApiKeyFromEnv('amazon-bedrock')).toBeUndefined();
  });

  it('resolves Bedrock env var references via resolveModelApiKeyConfig', () => {
    vi.stubEnv('AMAZON_BEDROCK_API_KEY', '');
    vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', 'bedrock-token-789');
    expect(resolveModelApiKeyConfig('amazon-bedrock', 'AWS_BEARER_TOKEN_BEDROCK')).toBe('bedrock-token-789');
    expect(resolveModelApiKeyConfig('Amazon-Bedrock', 'AWS_BEARER_TOKEN_BEDROCK')).toBe('bedrock-token-789');

    vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', '');
    expect(resolveModelApiKeyConfig('amazon-bedrock', 'AWS_BEARER_TOKEN_BEDROCK')).toBeUndefined();
  });
});

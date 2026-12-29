import { describe, it, expect } from 'vitest';

import { parseAgentRunError, safeErrorDetail, toProviderSetupPayload } from '../agent-run-error-parser';

describe('parseAgentRunError', () => {
  it('distinguishes an OAuth transport failure from a rejected refresh token', () => {
    expect(parseAgentRunError('OAuth refresh failed for openai: fetch failed')).toMatchObject({ code: 'provider_connection_error', provider: 'openai' });
    expect(parseAgentRunError('OAuth refresh failed for openai: invalid_grant')).toMatchObject({ code: 'provider_auth_invalid' });
  });
  it('redacts credentials from diagnostics', () => {
    const detail = safeErrorDetail('Authorization: Bearer secret-value access_token=access-secret&refresh_token=refresh-secret api_key="sk-private"');
    expect(detail).not.toMatch(/secret-value|access-secret|refresh-secret|sk-private/);
    expect(detail).toContain('[redacted]');
  });
  it('preserves model connection failures without showing provider setup', () => {
    const parsed = parseAgentRunError(JSON.stringify({ kind: 'provider_connection_error',
      code: 'provider_connection_error', provider: 'xopc-cloud', message: 'Connection error.' }));
    expect(parsed?.code).toBe('provider_connection_error');
    expect(parsed && toProviderSetupPayload(parsed)).toBeNull();
  });
  it('parses provider_auth_invalid structured payload', () => {
    const text = JSON.stringify({
      kind: 'provider_auth_invalid',
      code: 'provider_auth_invalid',
      provider: 'dashscope',
      deepLink: '/settings/capabilities/models',
      message: '401 Authentication Fails, Your api key: ****0000 is invalid',
    });
    const parsed = parseAgentRunError(text);
    expect(parsed?.code).toBe('provider_auth_invalid');
    expect(parsed?.provider).toBe('dashscope');
    expect(parsed?.message).toContain('401 Authentication Fails');
  });

  it('maps invalid provider auth to the actionable provider setup card', () => {
    const parsed = parseAgentRunError(JSON.stringify({
      kind: 'provider_auth_invalid',
      code: 'provider_auth_invalid',
      provider: 'bailian',
      deepLink: '/settings/capabilities/models',
      message: '401: {"code":"invalid_api_key"}',
    }));

    expect(parsed && toProviderSetupPayload(parsed)).toEqual({
      kind: 'provider_auth_invalid',
      provider: 'bailian',
      deepLink: '/settings/capabilities/models',
      message: '401: {"code":"invalid_api_key"}',
    });
  });

  it('parses plain missing API key text', () => {
    const parsed = parseAgentRunError('No API key found for openai');
    expect(parsed?.kind).toBe('provider_setup_required');
    expect(parsed?.provider).toBe('openai');
  });

  it('maps legacy assistant turn failed to unknown', () => {
    const parsed = parseAgentRunError('Assistant turn failed');
    expect(parsed?.code).toBe('unknown');
    expect(parsed?.message).toBe('Assistant turn failed');
  });

  it('preserves the XOPC quota recovery code', () => {
    const parsed = parseAgentRunError(JSON.stringify({
      kind: 'xopc_quota_exhausted',
      code: 'model_quota_exhausted',
      provider: 'xopc-cloud',
      message: 'Model quota exhausted',
    }));
    expect(parsed).toMatchObject({
      kind: 'xopc_quota_exhausted',
      code: 'model_quota_exhausted',
    });
  });

  it('preserves the XOPC platform token-limit code', () => {
    const parsed = parseAgentRunError(JSON.stringify({
      kind: 'xopc_platform_limit',
      code: 'platform_token_limit_exceeded',
      message: 'Platform hourly token limit reached',
    }));
    expect(parsed).toMatchObject({
      kind: 'xopc_platform_limit',
      code: 'platform_token_limit_exceeded',
    });
  });

  it('parses structured and plain-text execution_environment_unavailable errors', () => {
    const structured = parseAgentRunError(JSON.stringify({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      workspacePath: '/Users/joyce/develop/today/today-cloud',
      projectId: 'proj-1',
      environmentId: 'env-1',
      environmentKind: 'local_checkout',
      reason: 'missing',
      deepLink: '/projects/proj-1/settings',
      message: 'Execution environment root is unavailable: /Users/joyce/develop/today/today-cloud (ENOENT)',
    }));
    expect(structured).toMatchObject({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      workspacePath: '/Users/joyce/develop/today/today-cloud',
      projectId: 'proj-1',
      environmentKind: 'local_checkout',
      reason: 'missing',
    });

    const plain = parseAgentRunError('Execution environment root is unavailable: /Users/joyce/develop/today/today-cloud');
    expect(plain).toMatchObject({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      workspacePath: '/Users/joyce/develop/today/today-cloud',
    });
  });

  it('classifies endpoint connection readiness errors as send_failed', () => {
    expect(parseAgentRunError('Endpoint connection is not ready')).toEqual({
      kind: 'send_failed',
      code: 'send_failed',
      message: 'Endpoint connection is not ready',
    });
    expect(parseAgentRunError('Endpoint connection is not active')).toEqual({
      kind: 'send_failed',
      code: 'send_failed',
      message: 'Endpoint connection is not active',
    });
  });
});

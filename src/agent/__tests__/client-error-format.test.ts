import { describe, it, expect } from 'vitest';

import { ExecutionEnvironmentUnavailableError } from '../../execution-environments/availability.js';
import {
  formatAgentRunErrorForClient,
  formatAgentRunErrorForDisplay,
} from '../client-error-format.js';

describe('formatAgentRunErrorForClient', () => {
  it('distinguishes OAuth transport failure from a rejected authorization', () => {
    expect(JSON.parse(formatAgentRunErrorForClient('OAuth refresh failed for openai: fetch failed')))
      .toMatchObject({ code: 'provider_connection_error' });
    expect(JSON.parse(formatAgentRunErrorForClient('OAuth refresh failed for openai: invalid_grant')))
      .toMatchObject({ code: 'provider_auth_invalid' });
  });
  it('identifies model connection failures and preserves diagnostic context', () => {
    expect(JSON.parse(formatAgentRunErrorForClient('Connection error.', {
      provider: 'xopc-cloud', modelRef: 'xopc-cloud/openai-codex/gpt-6.1-sol',
    }))).toEqual({ kind: 'provider_connection_error', code: 'provider_connection_error',
      provider: 'xopc-cloud', modelRef: 'xopc-cloud/openai-codex/gpt-6.1-sol', message: 'Connection error.' });
  });
  it('keeps Credit run budget errors separate from wallet exhaustion', () => {
    const payload = JSON.parse(formatAgentRunErrorForClient('402 Task Credit budget exhausted; increase its limit to continue', { provider: 'xopc-cloud' }));
    expect(payload).toMatchObject({ kind: 'xopc_credit_budget_exhausted', code: 'credit_budget_exhausted', deepLink: '/settings/agent-defaults?panel=runtime' });
  });
  it('maps missing API key to provider_setup_required', () => {
    const raw = 'No API key found for dashscope.';
    const out = JSON.parse(formatAgentRunErrorForClient(raw)) as { kind: string; provider: string };
    expect(out.kind).toBe('provider_setup_required');
    expect(out.provider).toBe('dashscope');
  });

  it('maps missing default model to provider_setup_required', () => {
    const raw = 'No default model configured. Choose a model in onboarding or update global Agent defaults.';
    const out = JSON.parse(formatAgentRunErrorForClient(raw)) as { kind: string; deepLink: string };
    expect(out.kind).toBe('provider_setup_required');
    expect(out.deepLink).toBe('/settings/capabilities/models');
  });

  it('maps 401 invalid api key to provider_auth_invalid', () => {
    const raw = '401 Authentication Fails, Your api key: ****0000 is invalid';
    const out = JSON.parse(
      formatAgentRunErrorForClient(raw, { provider: 'dashscope' }),
    ) as { kind: string; code: string; provider: string; deepLink: string };
    expect(out.kind).toBe('provider_auth_invalid');
    expect(out.code).toBe('provider_auth_invalid');
    expect(out.provider).toBe('dashscope');
    expect(out.deepLink).toBe('/settings/capabilities/models');
  });

  it('maps rate limit errors', () => {
    const raw = 'Rate limit exceeded for model';
    const out = JSON.parse(formatAgentRunErrorForClient(raw)) as { kind: string; code: string };
    expect(out.kind).toBe('rate_limit');
    expect(out.code).toBe('rate_limit');
  });

  it('maps XOPC billing errors to the quota recovery flow', () => {
    const raw = '402: {"error":{"code":"model_quota_exhausted","message":"Model quota exhausted"}}';
    const out = JSON.parse(
      formatAgentRunErrorForClient(raw, { provider: 'xopc-cloud' }),
    ) as { kind: string; code: string };
    expect(out.kind).toBe('xopc_quota_exhausted');
    expect(out.code).toBe('model_quota_exhausted');
  });

  it('maps the XOPC shared token cap to the platform recovery flow', () => {
    const raw = '429: {"error":{"code":"platform_token_limit_exceeded"}}';
    const out = JSON.parse(
      formatAgentRunErrorForClient(raw, { provider: 'xopc-cloud' }),
    ) as { kind: string; code: string };
    expect(out.kind).toBe('xopc_platform_limit');
    expect(out.code).toBe('platform_token_limit_exceeded');
  });

  it('does not map another provider quota error to the XOPC recovery flow', () => {
    const raw = '402: model quota exhausted';
    const out = JSON.parse(
      formatAgentRunErrorForClient(raw, { provider: 'openai' }),
    ) as { kind: string; code: string };
    expect(out.kind).not.toBe('xopc_quota_exhausted');
    expect(out.code).not.toBe('model_quota_exhausted');
  });

  it('passes through already-structured payloads', () => {
    const existing = JSON.stringify({
      kind: 'provider_setup_required',
      code: 'provider_setup_required',
      provider: 'openai',
      deepLink: '/settings/capabilities/models',
      message: 'No API key found for openai',
    });
    expect(formatAgentRunErrorForClient(existing)).toBe(existing);
  });

  it('formats ExecutionEnvironmentUnavailableError with recovery metadata', () => {
    const err = new ExecutionEnvironmentUnavailableError({
      environment: {
        id: 'env-123',
        projectId: 'proj-456',
        kind: 'local_checkout',
        rootPath: '/Users/joyce/develop/today/today-cloud',
        status: 'ready',
      },
      reason: 'missing',
      errnoCode: 'ENOENT',
    });
    const out = JSON.parse(formatAgentRunErrorForClient(err.message, { error: err })) as Record<string, unknown>;
    expect(out).toEqual({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      workspacePath: '/Users/joyce/develop/today/today-cloud',
      projectId: 'proj-456',
      deepLink: '/projects/proj-456/settings',
      environmentId: 'env-123',
      environmentKind: 'local_checkout',
      reason: 'missing',
      message: 'Execution environment root is unavailable: /Users/joyce/develop/today/today-cloud (ENOENT)',
    });
  });

  it('formats plain-text execution environment unavailable messages', () => {
    const out = JSON.parse(
      formatAgentRunErrorForClient(
        'Execution environment root is unavailable: /Users/joyce/develop/today/today-cloud (EACCES)',
        { projectId: 'proj-789' },
      ),
    ) as Record<string, unknown>;
    expect(out).toEqual({
      kind: 'execution_environment_unavailable',
      code: 'execution_environment_unavailable',
      workspacePath: '/Users/joyce/develop/today/today-cloud',
      projectId: 'proj-789',
      deepLink: '/projects/proj-789/settings',
      reason: 'permission_denied',
      message: 'Execution environment root is unavailable: /Users/joyce/develop/today/today-cloud (EACCES)',
    });
  });
});

describe('formatAgentRunErrorForDisplay', () => {
  it('extracts message from structured JSON', () => {
    const payload = JSON.stringify({
      kind: 'provider_auth_invalid',
      code: 'provider_auth_invalid',
      message: '401 Authentication Fails',
    });
    expect(formatAgentRunErrorForDisplay(payload)).toBe('401 Authentication Fails');
  });

  it('strips legacy Error: prefix', () => {
    expect(formatAgentRunErrorForDisplay('Error: something broke')).toBe('something broke');
  });
});

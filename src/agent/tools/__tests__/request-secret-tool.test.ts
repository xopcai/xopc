import { describe, expect, it, vi } from 'vitest';

import { DELEGATE_BLOCKED_TOOLS } from '../delegate-tool.js';
import { createRequestSecretTool } from '../request-secret-tool.js';

describe('request_secret tool', () => {
  it('is blocked from delegated sub-agents and marks sequential execution', () => {
    expect(DELEGATE_BLOCKED_TOOLS.has('request_secret')).toBe(true);
    const tool = createRequestSecretTool({ resolveRequestSecret: () => null }) as {
      executionMode?: string;
      supportsParallel?: boolean;
    };
    expect(tool.executionMode).toBe('sequential');
    expect(tool.supportsParallel).toBe(false);
  });

  it('validates url, fields, and value combinations cleanly', async () => {
    const ask = vi.fn();
    const tool = createRequestSecretTool({ resolveRequestSecret: () => ask });

    const badUrl = await tool.execute('1', {
      label: 'OAuth Token',
      reason: 'Auth',
      url: 'javascript:alert(1)',
    });
    expect(badUrl.details).toMatchObject({ error: 'invalid_request' });

    const dupFields = await tool.execute('3', {
      label: 'Creds',
      reason: 'Auth',
      fields: [
        { id: 'user', label: 'User' },
        { id: 'user', label: 'User 2' },
      ],
    });
    expect(dupFields.details).toMatchObject({ error: 'invalid_request' });

    const pastedTool = await tool.execute('4', {
      label: 'Key',
      reason: 'Auth',
      delivery: 'tool',
      value: 'my-secret',
    });
    expect(pastedTool.details).toMatchObject({ error: 'invalid_request' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('supports deferred waiting mode, direct saved mode, and pasted file staging', async () => {
    const waitingTool = createRequestSecretTool({
      resolveRequestSecret: () => async (payload) => {
        expect(payload.delivery).toBe('file');
        return { status: 'waiting', requestId: 'req-wait-1' };
      },
    });
    const waitingRes = await waitingTool.execute('10', {
      label: 'DB Creds',
      reason: 'Connect',
      fields: [
        { id: 'username', label: 'Username' },
        { id: 'password', label: 'Password' },
      ],
    });
    expect(waitingRes.details).toMatchObject({ status: 'waiting', requestId: 'req-wait-1' });
    expect((waitingRes.content[0] as { text: string }).text).toContain('End the current run now');

    const directTool = createRequestSecretTool({
      resolveRequestSecret: () => async () => ({
        status: 'saved',
        ref: 'secret-ref:0123456789abcdef0123456789abcdef',
      }),
      savePastedSecret: async (_tc, input) => ({
        file: `/tmp/secrets/files/pasted-${input.label}`,
      }),
    });
    const directRes = await directTool.execute('11', {
      label: 'API Key',
      reason: 'Call service',
      url: 'https://example.com/keys',
    });
    expect(directRes.details).toMatchObject({
      status: 'saved',
      secretRef: 'secret-ref:0123456789abcdef0123456789abcdef',
    });

    const multiTool = createRequestSecretTool({
      resolveRequestSecret: () => async (payload) => {
        expect(payload.delivery).toBe('tool');
        expect(payload.url).toBe('https://portal.example/signup');
        expect(payload.fields).toEqual([
          { id: 'email', label: 'Email', secret: false },
          { id: 'password', label: 'Password', secret: true },
        ]);
        return {
          status: 'saved',
          refs: {
            email: 'secret-ref:0123456789abcdef0123456789abcdef',
            password: 'secret-ref:fedcba9876543210fedcba9876543210',
          },
        };
      },
    });
    const multiToolRes = await multiTool.execute('13', {
      label: 'Portal Signup',
      reason: 'Complete form fields',
      url: 'https://portal.example/signup',
      delivery: 'tool',
      fields: [
        { id: 'email', label: 'Email', secret: false },
        { id: 'password', label: 'Password', secret: true },
      ],
    });
    expect(multiToolRes.details).toMatchObject({
      status: 'saved',
      secretRefs: {
        email: 'secret-ref:0123456789abcdef0123456789abcdef',
        password: 'secret-ref:fedcba9876543210fedcba9876543210',
      },
    });

    const pastedRes = await directTool.execute('12', {
      label: 'Token',
      reason: 'CLI',
      delivery: 'file',
      value: 'pasted-secret-never-echoed',
    });
    expect(pastedRes.details).toMatchObject({ status: 'saved', file: '/tmp/secrets/files/pasted-Token' });
    expect(JSON.stringify(pastedRes)).not.toContain('pasted-secret-never-echoed');
  });

  it('returns unavailable cleanly when no secret UI handler is attached', async () => {
    const tool = createRequestSecretTool({ resolveRequestSecret: () => null });
    const res = await tool.execute('1', { label: 'Key', reason: 'Auth' });
    expect(res.details).toMatchObject({ status: 'unavailable' });
  });
});

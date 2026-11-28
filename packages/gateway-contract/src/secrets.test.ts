import { describe, expect, it } from 'vitest';

import {
  secretReferenceSchema,
  secretRequestPageUrl,
  secretRequestResponseResultSchema,
  secretRequestsListResponseSchema,
  secretRequestViewSchema,
  secretSubmissionPayloadSchema,
} from './secrets.js';

describe('gateway-contract secrets', () => {
  it('validates http(s) URLs with non-empty host only', () => {
    expect(secretRequestPageUrl('https://platform.openai.com/api-keys')?.toString()).toBe(
      'https://platform.openai.com/api-keys',
    );
    expect(secretRequestPageUrl('http://localhost:8080/token')?.toString()).toBe(
      'http://localhost:8080/token',
    );
    expect(secretRequestPageUrl('javascript:alert(1)')).toBeUndefined();
    expect(secretRequestPageUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(secretRequestPageUrl('https://?state=x')).toBeUndefined();
    expect(secretRequestPageUrl('   ')).toBeUndefined();
  });

  it('rejects secret values or raw references inside SecretRequestView', () => {
    const valid = secretRequestViewSchema.safeParse({
      requestId: 'req-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      toolCallId: 'tc-1',
      label: 'OpenAI Key',
      reason: 'Required to call API',
      delivery: 'tool',
      status: 'pending',
      supportsReference: true,
      createdAt: 1000,
      updatedAt: 1000,
    });
    expect(valid.success).toBe(true);

    const leakedValue = secretRequestViewSchema.safeParse({
      requestId: 'req-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      toolCallId: 'tc-1',
      label: 'OpenAI Key',
      reason: 'Required to call API',
      delivery: 'tool',
      status: 'pending',
      supportsReference: true,
      createdAt: 1000,
      updatedAt: 1000,
      value: 'sk-secret',
    });
    expect(leakedValue.success).toBe(false);

    const leakedRef = secretRequestViewSchema.safeParse({
      requestId: 'req-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      toolCallId: 'tc-1',
      label: 'OpenAI Key',
      reason: 'Required to call API',
      delivery: 'tool',
      status: 'pending',
      supportsReference: true,
      createdAt: 1000,
      updatedAt: 1000,
      reference: 'op://Vault/Item/field',
    });
    expect(leakedRef.success).toBe(false);

    const badUrl = secretRequestViewSchema.safeParse({
      requestId: 'req-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      toolCallId: 'tc-1',
      label: 'OpenAI Key',
      reason: 'Required to call API',
      url: 'javascript:alert(1)',
      delivery: 'tool',
      status: 'pending',
      supportsReference: true,
      createdAt: 1000,
      updatedAt: 1000,
    });
    expect(badUrl.success).toBe(false);
  });

  it('validates submission payloads and response envelopes strictly', () => {
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'save', value: 'my-secret' }).success).toBe(true);
    expect(
      secretSubmissionPayloadSchema.safeParse({
        action: 'save',
        values: { username: 'alice', password: 'pw' },
      }).success,
    ).toBe(true);
    expect(
      secretSubmissionPayloadSchema.safeParse({
        action: 'save',
        reference: { provider: 'one_password', reference: 'op://Vault/Item/password' },
      }).success,
    ).toBe(true);
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'decline' }).success).toBe(true);

    // Blank / ambiguous save modes are rejected.
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'save', value: '   ' }).success).toBe(false);
    expect(secretSubmissionPayloadSchema.safeParse({ action: 'save' }).success).toBe(false);
    expect(
      secretSubmissionPayloadSchema.safeParse({
        action: 'save',
        value: 'a',
        reference: { provider: 'one_password', reference: 'op://V/I/f' },
      }).success,
    ).toBe(false);

    expect(
      secretReferenceSchema.safeParse({ provider: 'one_password', reference: 'op://V/I/f\nnewline' }).success,
    ).toBe(false);

    expect(secretRequestsListResponseSchema.safeParse({ requests: [] }).success).toBe(true);
    expect(
      secretRequestResponseResultSchema.safeParse({
        ok: false,
        error: { code: 'reference_unreadable', message: 'Locked' },
      }).success,
    ).toBe(true);
  });
});

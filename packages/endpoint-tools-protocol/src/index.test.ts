import { describe, expect, it } from 'vitest';

import {
  ENDPOINT_TEXT_OUTPUT_SCHEMA,
  artifactUriSchema,
  canonicalJson,
  clientEndpointMessageSchema,
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  endpointDeviceEventSchema,
  endpointDeviceJobRequestSchema,
  endpointHelloPayloadSchema,
  endpointHelloSigningPayload,
  endpointLifecycleSchema,
  endpointTurnClaimSchema,
  endpointWorkspaceSummarySchema,
  sandboxCommandDescriptor,
  sandboxWorkspaceDescriptor,
  serverEndpointMessageSchema,
  turnOriginSchema,
} from './index.js';

const hello = {
    principalId: 'browser-profile',
    endpointId: 'tab-1',
    connectionInstanceId: 'bf1a9f36-caf1-41a7-8d22-e1d6e6b4bb55',
    displayName: 'Chrome tab',
    kind: 'web' as const,
    platform: 'web',
    appVersion: '1.0.0',
    availability: 'foreground' as const,
    nonce: 'nonce-1',
    signedAt: 1,
    signature: 'signed-message-value',
    tools: [{
      name: 'web.clipboard.write',
      title: 'Write clipboard',
      description: 'Write text to the browser clipboard.',
      inputSchema: { type: 'object' },
      outputSchema: ENDPOINT_TEXT_OUTPUT_SCHEMA,
      policyId: 'user.foreground-write',
      sensitivity: 'private' as const,
      effect: 'write' as const,
      confirmation: 'always' as const,
      requiresForeground: true as const,
      requiredPermissions: ['clipboard-write'],
      timeoutMs: 10_000,
      maxConcurrency: 1,
      supportsCancellation: false,
      idempotent: true,
      resultKinds: ['text' as const],
    }],
};

describe('endpoint tool protocol', () => {
  it('accepts a strict endpoint identity', () => {
    expect(endpointHelloPayloadSchema.parse(hello)).toEqual(hello);
  });

  it('rejects unknown wire fields', () => {
    expect(() => endpointHelloPayloadSchema.parse({ ...hello, unexpectedField: true })).toThrow();
  });

  it('rejects non-SemVer placeholder appVersion values', () => {
    expect(() => endpointHelloPayloadSchema.parse({ ...hello, appVersion: '1' })).toThrow();
    expect(() => endpointHelloPayloadSchema.parse({ ...hello, appVersion: '1.0' })).toThrow();
    expect(() => endpointHelloPayloadSchema.parse({ ...hello, appVersion: 'cloud-companion' })).toThrow();
  });

  it.each([1, 2])('rejects protocol v%i messages instead of entering a compatibility path', version => {
    expect(() => clientEndpointMessageSchema.parse({
      protocolVersion: version,
      messageId: 'bf1a9f36-caf1-41a7-8d22-e1d6e6b4bb55',
      type: 'tool.received',
      sentAt: 1,
      payload: { invocationId: 'af1a9f36-caf1-41a7-8d22-e1d6e6b4bb55' },
    })).toThrow();
  });

  it('canonicalizes object keys recursively', () => {
    expect(canonicalJson({ z: 1, a: { d: 2, b: 1 } })).toBe('{"a":{"b":1,"d":2},"z":1}');
  });

  it('rejects values that JSON cannot sign without loss', () => {
    expect(() => canonicalJson({ value: undefined })).toThrow(/does not support/);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(/finite/);
  });

  it('excludes the signature from the signed hello payload', () => {
    const signed = endpointHelloSigningPayload(hello);
    expect(signed).not.toContain('signed-message-value');
    expect(signed).toContain('browser-profile');
  });

  it('requires an explicit, strict turn origin', () => {
    expect(turnOriginSchema.parse({ type: 'endpoint', endpointId: 'tab-1' })).toEqual({
      type: 'endpoint',
      endpointId: 'tab-1',
    });
    expect(() => turnOriginSchema.parse({ type: 'endpoint' })).toThrow();
    expect(() => turnOriginSchema.parse({ type: 'web', endpointId: 'tab-1' })).toThrow();
  });

  it('requires an active connection token for endpoint turn claims', () => {
    expect(endpointTurnClaimSchema.parse({
      type: 'endpoint',
      endpointId: 'tab-1',
      token: 'a'.repeat(32),
    })).toEqual({ type: 'endpoint', endpointId: 'tab-1', token: 'a'.repeat(32) });
    expect(() => endpointTurnClaimSchema.parse({ type: 'endpoint', endpointId: 'tab-1' })).toThrow();
  });

  it('keeps background jobs and events outside the interactive tool transport', () => {
    const job = {
      jobId: 'bf1a9f36-caf1-41a7-8d22-e1d6e6b4bb55',
      endpointId: 'phone-1',
      capability: 'mobile.notes.sync',
      input: { cursor: 'next' },
      idempotencyKey: 'notes-sync-1',
      consentGrantId: 'grant-1',
      createdAt: 1,
      expiresAt: 2,
    };
    expect(endpointDeviceJobRequestSchema.parse(job)).toEqual(job);
    expect(endpointDeviceEventSchema.parse({
      eventId: 'af1a9f36-caf1-41a7-8d22-e1d6e6b4bb55',
      endpointId: 'phone-1',
      subscriptionId: 'subscription-1',
      eventType: 'mobile.notes.changed',
      data: { noteId: 'note-1' },
      occurredAt: 1,
    })).toBeTruthy();
    expect(() => serverEndpointMessageSchema.parse({
      protocolVersion: 2,
      messageId: 'cf1a9f36-caf1-41a7-8d22-e1d6e6b4bb55',
      type: 'device.job',
      sentAt: 1,
      payload: job,
    })).toThrow();
  });

  it('supports sandbox endpoints, wakeable lifecycles, artifact handles, and bounded workspace summaries', () => {
    expect(endpointLifecycleSchema.options).toEqual(['online', 'wakeable', 'waking', 'hibernating', 'offline']);
    const sha = 'a'.repeat(64);
    expect(artifactUriSchema.parse(`artifact://sha256/${sha}`)).toBe(`artifact://sha256/${sha}`);
    expect(() => artifactUriSchema.parse('artifact://md5/1234')).toThrow();

    const sandboxHello = endpointHelloPayloadSchema.parse({
      ...hello,
      principalId: 'cloud-sandbox-principal',
      endpointId: 'sandbox:default',
      kind: 'sandbox',
      platform: 'linux',
      availability: 'background',
      workspaceSummary: {
        rootLabels: ['workspace'],
        gitBranch: 'main',
        agentsMdExcerpt: '# Project Guide',
        updatedAt: 100,
      },
      tools: [
        sandboxWorkspaceDescriptor('read'),
        sandboxCommandDescriptor(),
        endpointArtifactImportDescriptor('sandbox'),
        endpointArtifactExportDescriptor('sandbox'),
      ],
    });
    expect(sandboxHello.kind).toBe('sandbox');
    expect(sandboxHello.workspaceSummary?.gitBranch).toBe('main');

    expect(() => endpointWorkspaceSummarySchema.parse({
      rootLabels: ['workspace'],
      agentsMdExcerpt: 'x'.repeat(20_000),
      updatedAt: 1,
    })).toThrow();
  });
});

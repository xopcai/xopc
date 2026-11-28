import { describe, expect, it, vi } from 'vitest';

import {
  endpointArtifactExportDescriptor,
  endpointArtifactImportDescriptor,
  endpointHelloPayloadSchema,
  sandboxCommandDescriptor,
  sandboxWorkspaceDescriptor,
  type ServerEndpointMessage,
} from '@xopcai/endpoint-tools-protocol';

import { EndpointInvocationService, EndpointToolExecutionError } from '../invocation-service.js';
import { EndpointRegistry, endpointToolRevision } from '../registry.js';
import { DeviceTargetResolver } from '../target-resolver.js';
import { EndpointTaskTargetService } from '../task-targets.js';
import type { EndpointWakeProvider } from '../wake-provider.js';

describe('wakeable cloud sandbox and multi-endpoint safety (ADR 0004)', () => {
  it('discovers a wakeable sandbox, wakes it transparently on invoke, and fails closed for offline desktop devices', async () => {
    const registry = new EndpointRegistry();
    const targets = new EndpointTaskTargetService(registry);
    targets.setDefaultEndpoint('conv-1', 'sandbox:default');

    const commandTool = sandboxCommandDescriptor();
    const readTool = sandboxWorkspaceDescriptor('read');
    const exportTool = endpointArtifactExportDescriptor('sandbox');
    const importTool = endpointArtifactImportDescriptor('sandbox');

    let sandboxOnline = false;
    const ensureAwake = vi.fn(async (endpointId: string) => {
      expect(endpointId).toBe('sandbox:default');
      const hello = endpointHelloPayloadSchema.parse({
        principalId: 'cloud-sandbox-principal',
        endpointId: 'sandbox:default',
        connectionInstanceId: '22222222-2222-4222-8222-222222222222',
        displayName: 'Cloud Workspace',
        kind: 'sandbox',
        platform: 'linux',
        appVersion: '1.0.0',
        availability: 'background',
        nonce: 'wake-nonce',
        signedAt: Date.now(),
        signature: 'sandbox-signature-placeholder',
        workspaceSummary: {
          rootLabels: ['workspace'],
          gitBranch: 'main',
          agentsMdExcerpt: '# Cloud Sandbox',
          updatedAt: 100,
        },
        tools: [commandTool, readTool, exportTool, importTool],
      });
      registry.register(hello, 'conn-sandbox-1', {
        readyState: 1,
        send: (raw: string) => {
          const msg = JSON.parse(raw) as ServerEndpointMessage;
          if (msg.type === 'tool.invoke') {
            invocations.handleMessage('sandbox:default', {
              protocolVersion: 3,
              messageId: '33333333-3333-4333-8333-333333333333',
              type: 'tool.received',
              sentAt: Date.now(),
              payload: { invocationId: msg.payload.invocationId },
            });
            invocations.handleMessage('sandbox:default', {
              protocolVersion: 3,
              messageId: '44444444-4444-4444-8444-444444444444',
              type: 'tool.result',
              sentAt: Date.now(),
              payload: {
                invocationId: msg.payload.invocationId,
                content: [{
                  type: 'json',
                  value: {
                    exitCode: 0,
                    stdout: 'sandbox awake\n',
                    stderr: '',
                    truncated: false,
                    timedOut: false,
                    durationMs: 12,
                  },
                }],
              },
            });
          }
        },
        close: () => {},
      });
      sandboxOnline = true;
    });

    const wakeProvider: EndpointWakeProvider = {
      listWakeable: () => sandboxOnline ? [] : [{
        principalId: 'cloud-sandbox-principal',
        endpointId: 'sandbox:default',
        displayName: 'Cloud Workspace',
        kind: 'sandbox',
        platform: 'linux',
        appVersion: '1.0.0',
        lifecycle: 'wakeable',
        tools: [commandTool, readTool, exportTool, importTool],
        workspaceSummary: {
          rootLabels: ['workspace'],
          gitBranch: 'main',
          updatedAt: 100,
        },
      }],
      getWakeable: (id) => (!sandboxOnline && id === 'sandbox:default')
        ? wakeProvider.listWakeable()[0]
        : undefined,
      ensureAwake,
    };

    const invocations = new EndpointInvocationService(registry, { wakeProvider });
    const owner = { kind: 'owner' as const, principalId: 'owner-1', scopes: ['gateway.admin'] };
    const resolver = new DeviceTargetResolver(registry, targets, undefined, owner, false, wakeProvider);

    // 1. Before waking, the hibernated sandbox appears in candidates as 'wakeable'
    const candidatesBefore = resolver.candidates('conv-1', { type: 'channel', channel: 'telegram' });
    expect(candidatesBefore).toHaveLength(1);
    expect(candidatesBefore[0]).toMatchObject({
      endpointId: 'sandbox:default',
      kind: 'sandbox',
      lifecycle: 'wakeable',
    });
    expect(resolver.resolve('conv-1', { type: 'channel', channel: 'telegram' }, 'sandbox:default', 'sandbox.command.run'))
      .toBeDefined();

    // 2. Offline personal desktop fails closed and never silently falls back to sandbox
    await expect(invocations.invoke({
      endpointId: 'macbook:desktop',
      toolCallId: 'call-offline-mac',
      toolName: 'desktop.command.run',
      arguments: { workspaceId: '11111111-1111-4111-8111-111111111111', argv: ['ls'] },
      descriptorRevision: 'unused',
    })).rejects.toMatchObject({
      name: 'EndpointToolExecutionError',
      code: 'ENDPOINT_OFFLINE',
    } satisfies Partial<EndpointToolExecutionError>);
    expect(ensureAwake).not.toHaveBeenCalled();

    // 3. Invoking the wakeable sandbox wakes it once and executes without foreground confirmation
    const result = await invocations.invoke({
      endpointId: 'sandbox:default',
      toolCallId: 'call-sandbox-1',
      toolName: 'sandbox.command.run',
      arguments: { cmd: 'echo "sandbox awake"' },
      descriptorRevision: endpointToolRevision(commandTool),
    });
    expect(ensureAwake).toHaveBeenCalledTimes(1);
    expect(result.content).toEqual([{
      type: 'json',
      value: {
        exitCode: 0,
        stdout: 'sandbox awake\n',
        stderr: '',
        truncated: false,
        timedOut: false,
        durationMs: 12,
      },
    }]);
    expect(registry.get('sandbox:default')?.lifecycle).toBe('online');
  });
});

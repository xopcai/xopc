import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  EMBEDDED_BROWSER_CONTROL_TOOL,
  EMBEDDED_BROWSER_DESCRIPTOR,
  EMBEDDED_BROWSER_LEASE_TIMEOUT_MS,
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
} from '@xopcai/browser-control-contract/embedded';

import { EmbeddedBrowserGrantError, EmbeddedBrowserGrantRegistry } from '../grant-registry.js';
import { EmbeddedTabBrowserRuntime } from '../runtime.js';

function sampleGrant(overrides: Partial<Parameters<EmbeddedBrowserGrantRegistry['createGrant']>[0]> = {}) {
  const now = Date.now();
  return {
    grantId: randomUUID(),
    gatewayId: 'gw-1',
    principalId: 'principal-1',
    endpointId: 'desktop-ep-1',
    connectionInstanceId: 'conn-1',
    conversationId: 'conv-1',
    transcriptId: 'tr-1',
    tabId: 'tab-1',
    documentGeneration: 1,
    origin: 'https://app.example.com',
    mode: 'act' as const,
    epoch: 1,
    issuedAt: now,
    expiresAt: now + 120_000,
    maxExpiresAt: now + 900_000,
    ...overrides,
  };
}

describe('EmbeddedBrowserGrantRegistry', () => {
  it('validates launch secret fail-closed and enforces reservation idempotency, isolation, and run binding', () => {
    const emptyRegistry = new EmbeddedBrowserGrantRegistry(() => undefined);
    expect(emptyRegistry.verifyLaunchSecret('any')).toBe(false);

    const registry = new EmbeddedBrowserGrantRegistry(() => 'secret-launch-token');
    expect(registry.verifyLaunchSecret('wrong')).toBe(false);
    expect(registry.verifyLaunchSecret('secret-launch-token')).toBe(true);

    const grant = registry.createGrant(sampleGrant());
    // Cross-conversation reservation denied
    expect(() =>
      registry.reserveForClientMessage({
        grantId: grant.grantId,
        conversationId: 'other-conv',
        transcriptId: 'tr-1',
        endpointId: 'desktop-ep-1',
        clientMessageId: 'msg-1',
      }),
    ).toThrow(EmbeddedBrowserGrantError);

    // Same clientMessageId is idempotent; different clientMessageId cannot steal
    registry.reserveForClientMessage({
      grantId: grant.grantId,
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      endpointId: 'desktop-ep-1',
      clientMessageId: 'msg-1',
    });
    registry.reserveForClientMessage({
      grantId: grant.grantId,
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      endpointId: 'desktop-ep-1',
      clientMessageId: 'msg-1',
    });
    expect(() =>
      registry.reserveForClientMessage({
        grantId: grant.grantId,
        conversationId: 'conv-1',
        transcriptId: 'tr-1',
        endpointId: 'desktop-ep-1',
        clientMessageId: 'msg-2',
      }),
    ).toThrow(EmbeddedBrowserGrantError);

    // Bind to runId, then release on settlement
    const bound = registry.bindToRun({ conversationId: 'conv-1', clientMessageId: 'msg-1', runId: 'run-1' });
    expect(bound?.status).toBe('active');
    expect(registry.getActiveForRun('conv-1', 'run-1')?.grantId).toBe(grant.grantId);
    expect(registry.getActiveForRun('conv-1', 'run-2')).toBeUndefined();

    registry.releaseForRun('run-1');
    expect(registry.getActiveForRun('conv-1', 'run-1')).toBeUndefined();
  });

  it('expires active grants after 10s lease timeout', () => {
    vi.useFakeTimers();
    try {
      const registry = new EmbeddedBrowserGrantRegistry(() => 's');
      const grant = registry.createGrant(sampleGrant());
      registry.reserveForClientMessage({
        grantId: grant.grantId,
        conversationId: 'conv-1',
        transcriptId: 'tr-1',
        endpointId: 'desktop-ep-1',
        clientMessageId: 'msg-1',
      });
      registry.bindToRun({ conversationId: 'conv-1', clientMessageId: 'msg-1', runId: 'run-1' });
      vi.advanceTimersByTime(EMBEDDED_BROWSER_LEASE_TIMEOUT_MS + 100);
      expect(registry.getActiveForRun('conv-1', 'run-1')).toBeUndefined();
      expect(registry.get(grant.grantId)?.status).toBe('expired');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('EmbeddedTabBrowserRuntime', () => {
  it('isolates observations from event bus, enforces consequentialActions=deny, and strips visual payloads', async () => {
    const grants = new EmbeddedBrowserGrantRegistry(() => 's');
    const grant = grants.createGrant(sampleGrant());
    grants.reserveForClientMessage({
      grantId: grant.grantId,
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      endpointId: 'desktop-ep-1',
      clientMessageId: 'msg-1',
    });
    grants.bindToRun({ conversationId: 'conv-1', clientMessageId: 'msg-1', runId: 'run-1' });

    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const invoke = vi.fn(async () => ({
      content: [{
        type: 'json',
        value: {
          version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
          dispatch: 'completed',
          epoch: 1,
          documentGeneration: 1,
          result: {
            ok: true,
            receipt: {
              action: 'observe',
              risk: 'read',
              durationMs: 12,
              verified: true,
              observation: {
                sessionId: grant.grantId,
                tabId: 'tab-1',
                revision: 1,
                documentId: 'doc-1',
                url: 'https://app.example.com/inbox',
                title: 'Inbox',
                nodes: [{ ref: 'e1', role: 'button', name: '确认支付', states: ['submit'] }],
                changes: { added: [], changed: [], removed: [] },
                visual: { mimeType: 'image/png', data: 'SHOULD_BE_STRIPPED' },
              },
            },
          },
        },
      }],
    }));

    const endpoints = {
      registry: {
        get: () => ({ endpointId: 'desktop-ep-1', kind: 'desktop', connectionId: 'ws-1', connectionInstanceId: 'conn-1' }),
        getTool: (_ep: string, name: string) => name === EMBEDDED_BROWSER_CONTROL_TOOL ? { descriptor: EMBEDDED_BROWSER_DESCRIPTOR, revision: 'rev-1' } : undefined,
      },
      invocations: { invoke },
    } as any;

    const runtime = new EmbeddedTabBrowserRuntime({
      endpoints,
      grants,
      grantId: grant.grantId,
      conversationId: 'conv-1',
      runId: 'run-1',
      origin: 'https://app.example.com',
      getConfig: () => ({
        enabled: true,
        driver: { kind: 'extension' },
        observation: { maxNodes: 200, maxCharacters: 20_000, visualFallback: 'auto' },
        limits: { maxSequenceLength: 10, sessionTimeoutMs: 600_000, actionTimeoutMs: 10_000 },
        security: { consequentialActions: 'allow', uploads: 'allow', crossDomainNavigation: 'allow', allowedPrivateHosts: [] },
      } as any),
      emitSafeEvent: (type, payload) => emitted.push({ type, payload }),
    });

    const obsResult = await runtime.execute('conv-1', { action: 'observe', target: { kind: 'automation_window' } });
    expect(obsResult.ok).toBe(true);
    if (obsResult.ok) {
      // Visual stripped even if desktop returned one
      expect(obsResult.receipt.observation?.visual).toBeUndefined();
    }
    // Event bus NEVER receives browser.observation.created or raw DOM nodes
    expect(emitted.some((e) => e.type === 'browser.observation.created')).toBe(false);
    expect(JSON.stringify(emitted)).not.toContain('确认支付');
    expect(runtime.getLastObservation()?.url).toBe('https://app.example.com/inbox');

    // High-impact click is denied with POLICY_REQUIRES_USER even though global config had consequentialActions='allow'
    const payClick = await runtime.execute('conv-1', { action: 'click', revision: 1, ref: 'e1' });
    expect(payClick.ok).toBe(false);
    expect(!payClick.ok && payClick.error.code).toBe('POLICY_REQUIRES_USER');
    expect(invoke).toHaveBeenCalledTimes(1); // blocked before even hitting desktop endpoint
  });
});

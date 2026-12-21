import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  DESKTOP_MANAGED_BROWSER_DESCRIPTOR,
  EMBEDDED_BROWSER_CONTROL_TOOL,
  EMBEDDED_BROWSER_DESCRIPTOR,
  EMBEDDED_BROWSER_READ_ONLY_ACTIONS,
  embeddedBrowserGrantSigningPayload,
  embeddedBrowserLeaseSigningPayload,
  embeddedBrowserResumeSigningPayload,
  embeddedBrowserRevokeSigningPayload,
  embeddedBrowserTakeoverSigningPayload,
} from './embedded.js';
import { buildEmbeddedDomScript, redactBrowserUrl } from './observe-script.js';

describe('embedded browser contract', () => {
  it('accepts managed tab, screencast, and cdpEndpoint replies under the Gateway output schema', () => {
    const validate = new Ajv2020().compile(DESKTOP_MANAGED_BROWSER_DESCRIPTOR.outputSchema);
    const tabs = [{ id: 'tab-1', url: 'about:blank', title: 'Browser', active: true }];
    const reply = { version: 1, ok: true };
    expect(validate([{ type: 'json', value: { ...reply, tabs } }])).toBe(true);
    expect(validate([{ type: 'json', value: { ...reply, tabs, screencastStarted: true } }])).toBe(true);
    expect(validate([{ type: 'json', value: { ...reply, tabs, cdpEndpoint: 'ws://127.0.0.1:9222/cdp?token=abc' } }])).toBe(true);
    expect(validate([{ type: 'json', value: { ...reply, tabs, cdpEndpoint: 12345 } }])).toBe(false);
    expect(validate([{ type: 'json', value: { ...reply, tabs, screencastStarted: 'true' } }])).toBe(false);
  });

  it('exposes private desktop descriptor and read-only action allowlist including scroll', () => {
    expect(EMBEDDED_BROWSER_DESCRIPTOR.name).toBe(EMBEDDED_BROWSER_CONTROL_TOOL);
    expect(EMBEDDED_BROWSER_DESCRIPTOR.policyId).toBe('browser.embedded-tab-scoped');
    expect(EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has('observe')).toBe(true);
    expect(EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has('scroll')).toBe(true);
    expect(EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has('wait')).toBe(true);
    expect(EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has('close')).toBe(true);
    expect(EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has('click')).toBe(false);
    expect(EMBEDDED_BROWSER_READ_ONLY_ACTIONS.has('fill')).toBe(false);
  });

  it('produces deterministic canonical signing payloads for grant, lease, revoke, takeover, and resume', () => {
    const grantPayload = embeddedBrowserGrantSigningPayload({
      grantId: 'grant-1',
      gatewayId: 'gw-1',
      principalId: 'principal-1',
      endpointId: 'ep-1',
      connectionInstanceId: 'conn-1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      tabId: 'tab-1',
      documentGeneration: 2,
      origin: 'https://app.example.com',
      mode: 'act',
      epoch: 1,
      issuedAt: 1000,
      expiresAt: 121000,
      maxExpiresAt: 901000,
    });
    expect(grantPayload).toContain('xopc-embedded-browser-grant-v1\ngrant-1\ngw-1');

    expect(embeddedBrowserRevokeSigningPayload({
      grantId: 'grant-1',
      gatewayId: 'gw-1',
      principalId: 'principal-1',
      endpointId: 'ep-1',
      connectionInstanceId: 'conn-1',
      epoch: 2,
      reason: 'user_stop',
      signedAt: 2000,
    })).toContain('xopc-embedded-browser-revoke-v1\ngrant-1');

    expect(embeddedBrowserLeaseSigningPayload({
      grantId: 'grant-1',
      gatewayId: 'gw-1',
      principalId: 'principal-1',
      endpointId: 'ep-1',
      connectionInstanceId: 'conn-1',
      epoch: 1,
      signedAt: 3000,
    })).toContain('xopc-embedded-browser-lease-v1\ngrant-1');

    expect(embeddedBrowserTakeoverSigningPayload({
      conversationId: 'conv-1',
      grantId: 'grant-1',
      gatewayId: 'gw-1',
      principalId: 'principal-1',
      endpointId: 'ep-1',
      connectionInstanceId: 'conn-1',
      epoch: 2,
      reason: 'user_takeover',
      signedAt: 3500,
    })).toContain('xopc-embedded-browser-takeover-v1\nconv-1');

    expect(embeddedBrowserResumeSigningPayload({
      conversationId: 'conv-1',
      waitId: 'wait-1',
      grantId: 'grant-2',
      gatewayId: 'gw-1',
      principalId: 'principal-1',
      endpointId: 'ep-1',
      connectionInstanceId: 'conn-1',
      signedAt: 4000,
    })).toContain('xopc-embedded-browser-resume-v1\nconv-1\nwait-1\ngrant-2');
  });

  it('redacts credentials, sensitive query parameters, and sensitive hash fragments in URLs', () => {
    const redacted = redactBrowserUrl('https://user:pass@example.com/cb?code=abc123&page=2&access_token=secret#id_token=xyz&tab=home');
    expect(redacted).not.toContain('user:pass');
    expect(redacted).not.toContain('abc123');
    expect(redacted).not.toContain('secret');
    expect(redacted).not.toContain('xyz');
    expect(redacted).toContain('page=2');
    expect(redacted).toContain('tab=home');
    expect(redacted).toContain('%5BREDACTED%5D');

    const longHash = redactBrowserUrl('https://example.com/#eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_longtoken');
    expect(longHash).toBe('https://example.com/#[REDACTED]');
  });

  it('serializes self-contained isolated-world script string', () => {
    const script = buildEmbeddedDomScript({ op: 'observe', maxNodes: 50 });
    expect(script).toContain('"op":"observe"');
    expect(script).toContain('"maxNodes":50');
    expect(script.startsWith('(')).toBe(true);
  });
});

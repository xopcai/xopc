import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  BrowserProtectedState,
  BrowserWriteGuard,
  isBufferableNetworkResponse,
  isSensitiveFieldKey,
  redactSensitiveNetworkPayload,
} from '../protected-state.js';
import { captureTakeoverViewportScreenshot } from '../takeover-screenshot.js';
import { BrowserVaultService } from '../vault/browser-vault.js';
import { StagedVaultSaveStore } from '../vault/staged-save.js';

describe('P1 browser security: Protected State, Network Redaction, Write Guard, Staged Vault, Takeover Screenshot', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces Protected State: blocks evaluate/screenshot/attribute-selectors, redacts encoded variants, and releases on navigation', () => {
    const ps = new BrowserProtectedState();
    const loginUrl = 'https://auth.example.com/login';
    ps.enter(loginUrl, ['Super$ecret&Pass 123', 'alice@example.com']);

    expect(ps.isActive(loginUrl)).toBe(true);
    expect(() => ps.assertCommandAllowed('page.evaluate', loginUrl)).toThrow(/FORM_PROTECTED/);
    expect(() => ps.assertCommandAllowed('page.screenshot', loginUrl)).toThrow(/FORM_PROTECTED/);
    expect(() => ps.assertCommandAllowed('locator.evaluate', loginUrl)).toThrow(/FORM_PROTECTED/);
    expect(() => ps.assertCommandAllowed('locator.count', loginUrl, ['input[value^="S"]'])).toThrow(/FORM_PROTECTED/);
    expect(() => ps.assertCommandAllowed('locator.click', loginUrl, ['xpath=//input[@type="password"]'])).toThrow(/FORM_PROTECTED/);

    // Semantic / plain button locators stay allowed while protected.
    expect(() => ps.assertCommandAllowed('locator.click', loginUrl, ['button.submit'])).not.toThrow();

    // Redacts raw, HTML-escaped, and URL-encoded spellings across nested output.
    const output = ps.redactOutput({
      raw: 'Value is Super$ecret&Pass 123',
      html: 'Value is Super$ecret&amp;Pass 123',
      encoded: `q=${encodeURIComponent('Super$ecret&Pass 123')}`,
      user: 'alice@example.com',
    }, loginUrl) as Record<string, string>;

    expect(output.raw).toBe('Value is [REDACTED]');
    expect(output.html).toBe('Value is [REDACTED]');
    expect(output.encoded).toBe('q=[REDACTED]');
    expect(output.user).toBe('[REDACTED]');

    // Navigating to a new document automatically releases Protected State.
    const dashboardUrl = 'https://auth.example.com/dashboard';
    expect(ps.isActive(dashboardUrl)).toBe(false);
    expect(() => ps.assertCommandAllowed('page.screenshot', dashboardUrl)).not.toThrow();
  });

  it('deeply redacts sensitive network response bodies while preserving harmless business fields', () => {
    expect(isBufferableNetworkResponse('https://api.example.com/v1/orders', 'application/json; charset=utf-8')).toBe(true);
    expect(isBufferableNetworkResponse('https://cdn.example.com/app.js', 'text/plain')).toBe(false);
    expect(isBufferableNetworkResponse('https://cdn.example.com/logo.png', 'image/png')).toBe(false);

    expect(isSensitiveFieldKey('accessToken')).toBe(true);
    expect(isSensitiveFieldKey('smsCode')).toBe(true);
    expect(isSensitiveFieldKey('code')).toBe(true);
    expect(isSensitiveFieldKey('fareCode')).toBe(false);
    expect(isSensitiveFieldKey('ticketPrice')).toBe(false);
    expect(isSensitiveFieldKey('sessionCount')).toBe(false);

    const payload = JSON.stringify({
      fareCode: 'G101',
      ticketPrice: 553,
      sessionCount: 2,
      accessToken: 'tok_secret_xyz',
      user: {
        phone: '13800138000',
        password: 'pw',
        displayName: 'Alice',
      },
    });
    const redacted = JSON.parse(redactSensitiveNetworkPayload(payload, 'application/json')) as Record<string, unknown>;
    expect(redacted.fareCode).toBe('G101');
    expect(redacted.ticketPrice).toBe(553);
    expect(redacted.sessionCount).toBe(2);
    expect(redacted.accessToken).toBe('[REDACTED]');
    expect((redacted.user as Record<string, unknown>).phone).toBe('[REDACTED]');
    expect((redacted.user as Record<string, unknown>).password).toBe('[REDACTED]');
    expect((redacted.user as Record<string, unknown>).displayName).toBe('Alice');
  });

  it('blocks duplicate identical consequential submissions after a mutating HTTP request on the same page', () => {
    const guard = new BrowserWriteGuard();
    const url = 'https://shop.example.com/checkout';
    expect(guard.checkAndRecordSubmit(url, 'button', 'Submit Order').duplicate).toBe(false);
    // Simulate a POST request firing after first submit.
    guard.onHttpRequest('POST', 'https://shop.example.com/api/orders');
    const second = guard.checkAndRecordSubmit(url, 'button', 'Submit Order');
    expect(second.duplicate).toBe(true);
    expect(second.reason).toContain('DUPLICATE_SUBMIT_BLOCKED');

    // Navigating to a different page resets guard cleanly.
    guard.onNavigate('https://shop.example.com/checkout/step2');
    expect(guard.checkAndRecordSubmit('https://shop.example.com/checkout/step2', 'button', 'Submit Order').duplicate).toBe(false);
  });

  it('stages vault credentials until follow-up verification accepts or discards them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-staged-vault-'));
    tempDirs.push(dir);
    const vault = new BrowserVaultService({ credentialsDir: dir });
    const store = new StagedVaultSaveStore();

    // Case 1: rejected -> discarded without saving.
    store.stage({
      conversationId: 'conv-1',
      assistanceId: 'assist-1',
      origin: 'https://login.example.com',
      username: 'alice',
      password: 'wrong-password',
      actorKind: 'owner',
    });
    expect(vault.list('https://login.example.com')).toHaveLength(0);
    const rejected = store.settle('conv-1', 'rejected', vault);
    expect(rejected).toEqual({ saved: 0, discarded: 1 });
    expect(vault.list('https://login.example.com')).toHaveLength(0);

    // Case 2: accepted -> committed to vault.
    store.stage({
      conversationId: 'conv-2',
      assistanceId: 'assist-2',
      origin: 'https://login.example.com',
      username: 'alice',
      password: 'correct-password',
      policy: 'ask',
      actorKind: 'owner',
    });
    const accepted = store.settle('conv-2', 'accepted', vault);
    expect(accepted.saved).toBe(1);
    expect(vault.list('https://login.example.com')).toHaveLength(1);
  });

  it('captures bounded takeover viewport screenshot for IM channels and fails closed when protected', async () => {
    const mockHandle = {
      captureThumbnail: async () => Uint8Array.from(Buffer.from('fake-jpeg-bytes')),
    };
    const captured = await captureTakeoverViewportScreenshot(mockHandle);
    expect(captured?.mimeType).toBe('image/jpeg');
    expect(captured?.bytes).toBe(Buffer.byteLength('fake-jpeg-bytes'));

    // Protected state -> fail closed (null)
    expect(await captureTakeoverViewportScreenshot(mockHandle, { protectedStateActive: true })).toBeNull();
  });
});

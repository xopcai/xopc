import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BrowserControlResult, BrowserObservation } from '@xopcai/browser-control-contract';

import { BrowserConfigSchema } from '../../config/schema.js';
import type { BrowserDriver } from '../drivers/browser-driver.js';
import { BrowserRuntime } from '../runtime/browser-runtime.js';
import { BrowserUploadStaging } from '../upload-staging.js';
import { evaluateDomainPolicy, isProtectedPaymentUrl, matchesDomainRule } from '../url-policy.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Domain policy, payment protection, and screenshot artifacts', () => {
  it('matches exact and wildcard domain rules without suffix spoofing', () => {
    expect(matchesDomainRule('example.com', 'example.com')).toBe(true);
    expect(matchesDomainRule('app.example.com', '*.example.com')).toBe(true);
    expect(matchesDomainRule('example.com', '*.example.com')).toBe(true);
    expect(matchesDomainRule('evil-example.com', '*.example.com')).toBe(false);
  });

  it('detects protected payment gateways and checkout confirmation paths', () => {
    expect(isProtectedPaymentUrl('https://checkout.stripe.com/c/pay/cs_123')).toBe(true);
    expect(isProtectedPaymentUrl('https://pay.google.com/gp/p/ui/pay')).toBe(true);
    expect(isProtectedPaymentUrl('https://shop.example.com/checkout/confirm')).toBe(true);
    expect(isProtectedPaymentUrl('https://docs.example.com/pricing')).toBe(false);
  });

  it('enforces denylist, protected payment gates, and allowlist mode', () => {
    expect(evaluateDomainPolicy('https://evil.example/a', { denylist: ['*.evil.example'] }))
      .toMatchObject({ decision: 'deny', code: 'BLOCKED_URL' });
    expect(evaluateDomainPolicy('https://checkout.stripe.com/pay', { protectedPaymentPatterns: true }))
      .toMatchObject({ decision: 'deny', code: 'POLICY_REQUIRES_USER' });
    expect(evaluateDomainPolicy('https://unlisted.example', { mode: 'allowlist', allowlist: ['docs.example.com'] }))
      .toMatchObject({ decision: 'deny', code: 'POLICY_REQUIRES_USER' });
    expect(evaluateDomainPolicy('https://docs.example.com/guide', { mode: 'allowlist', allowlist: ['docs.example.com'] }))
      .toEqual({ decision: 'allow' });
  });

  it('persists screenshot artifacts to disk and records them in BrowserHostFacts', async () => {
    const stagingDir = makeTempDir('xopc-artifacts-');
    const staging = new BrowserUploadStaging(stagingDir);
    const pngBase64 = Buffer.from('fake-jpeg-bytes').toString('base64');
    const observation: BrowserObservation = {
      sessionId: 'sess-1',
      tabId: 'tab-1',
      revision: 3,
      documentId: 'doc-1',
      url: 'https://docs.example.com/guide',
      title: 'Guide',
      nodes: [],
      changes: { added: [], changed: [], removed: [] },
      visual: { mimeType: 'image/jpeg', data: pngBase64, width: 1280, height: 720 },
    };
    const driver: BrowserDriver = {
      kind: 'playwright',
      connect: vi.fn(),
      disconnect: vi.fn(),
      createSession: vi.fn(),
      closeSession: vi.fn(),
      navigate: vi.fn(async (): Promise<BrowserControlResult> => ({
        ok: true,
        receipt: { action: 'navigate', risk: 'read', durationMs: 5, verified: true, observation },
      })),
      observe: vi.fn(async () => observation),
      perform: vi.fn(),
      tabs: vi.fn(),
    };

    const browser = BrowserConfigSchema.parse({
      enabled: true,
      driver: { kind: 'playwright', headless: true },
      security: {
        domainPolicy: {
          mode: 'allowlist',
          allowlist: ['docs.example.com'],
          denylist: ['blocked.example'],
          protectedPaymentPatterns: true,
        },
      },
    });

    const runtime = new BrowserRuntime({
      getConfig: () => browser,
      createDriver: async () => driver,
      uploadStaging: staging,
    });

    // Unlisted domain is gated by POLICY_REQUIRES_USER.
    expect(await runtime.execute('task-a', { action: 'navigate', url: 'https://other.example' }))
      .toMatchObject({ ok: false, error: { code: 'POLICY_REQUIRES_USER' } });

    // Allowed domain succeeds and persists screenshot artifact.
    const res = await runtime.execute('task-a', { action: 'navigate', url: 'https://docs.example.com/guide' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.receipt.screenshotPath).toBeTruthy();
      expect(existsSync(res.receipt.screenshotPath!)).toBe(true);
    }

    const facts = runtime.getHostFacts('task-a')!;
    expect(facts.latestScreenshotPath).toBeTruthy();
    expect(facts.artifacts).toHaveLength(1);
    expect(facts.artifacts[0]?.kind).toBe('screenshot');
    expect(facts.blockedEvents).toHaveLength(1);
  });
});

import { describe, expect, it } from 'vitest';

import { validateManagedNavigationUrl } from '../managed-executor.js';

describe('ElectronManagedBrowserExecutor URL & security policy', () => {
  it('blocks cloud metadata SSRF and loopback hosts unless explicitly allowlisted', () => {
    expect(validateManagedNavigationUrl('http://169.254.169.254/latest/meta-data/')).toMatchObject({
      code: 'BLOCKED_URL',
    });
    expect(validateManagedNavigationUrl('http://localhost:3100/zh')).toMatchObject({
      code: 'BLOCKED_URL',
    });
    expect(validateManagedNavigationUrl('http://localhost:3100/zh', {
      allowedPrivateHosts: ['localhost'],
    })).toBeNull();
  });

  it('enforces wildcard denylist, allowlist mode, and protected payment takeover gating', () => {
    const policy = {
      domainPolicy: {
        mode: 'open' as const,
        allowlist: [],
        denylist: ['*.evil.example'],
        protectedPaymentPatterns: true,
      },
    };
    expect(validateManagedNavigationUrl('https://tracker.evil.example/pixel', policy)).toMatchObject({
      code: 'BLOCKED_URL',
    });
    expect(validateManagedNavigationUrl('https://checkout.stripe.com/c/pay/cs_test_1', policy)).toMatchObject({
      code: 'POLICY_REQUIRES_USER',
    });
    expect(validateManagedNavigationUrl('https://developer.mozilla.org/zh-CN/', policy)).toBeNull();
  });
});

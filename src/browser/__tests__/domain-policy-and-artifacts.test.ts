import { describe, expect, it } from 'vitest';

import { evaluateDomainPolicy, isProtectedPaymentUrl, matchesDomainRule } from '../url-policy.js';

describe('Domain policy and payment protection', () => {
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
});

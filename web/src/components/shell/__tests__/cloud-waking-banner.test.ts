import { describe, expect, it } from 'vitest';

import { formatCloudWelcomeCopy } from '../cloud-waking-banner';

describe('formatCloudWelcomeCopy', () => {
  it('shows clear free-allowance copy for free-only users', () => {
    const credits = {
      availableCreditMicro: '2000000',
      reservedCreditMicro: '0',
      minWakeCreditMicro: '30000',
      grantedCreditMicro: '2000000',
      purchasedCreditMicro: '0',
      monthlyFreeCreditMicro: '2000000',
      isPaid: false,
    };

    expect(formatCloudWelcomeCopy(credits, true)).toBe(
      '已赠送 200.0 免费额度（每月补充 200.0），云端模型、联网搜索与生图开箱即用',
    );
    expect(formatCloudWelcomeCopy(credits, false)).toBe(
      '200.0 free Credits included (200.0 added monthly) — cloud models, web search & image generation ready',
    );
  });

  it('shows clear available-balance copy for paid / purchased-balance accounts', () => {
    const credits = {
      availableCreditMicro: '5897000',
      reservedCreditMicro: '0',
      minWakeCreditMicro: '30000',
      grantedCreditMicro: '20000',
      purchasedCreditMicro: '5877000',
      monthlyFreeCreditMicro: '20000',
      isPaid: true,
    };

    expect(formatCloudWelcomeCopy(credits, true)).toBe(
      '云端空间已就绪，当前可用 589.7 Credits（另有每月 2.00 免费额度）',
    );
    expect(formatCloudWelcomeCopy(credits, false)).toBe(
      'Cloud workspace ready — 589.7 Credits available (plus 2.00/mo free allowance)',
    );
  });

  it('omits monthly allowance clause when monthlyFreeCreditMicro is zero or missing', () => {
    const credits = {
      availableCreditMicro: '50000',
      reservedCreditMicro: '0',
      minWakeCreditMicro: '30000',
      purchasedCreditMicro: '50000',
    };

    expect(formatCloudWelcomeCopy(credits, true)).toBe('云端空间已就绪，当前可用 5.00 Credits');
    expect(formatCloudWelcomeCopy(credits, false)).toBe('Cloud workspace ready — 5.00 Credits available');
  });

  it('handles zero available balance gracefully', () => {
    const credits = {
      availableCreditMicro: '0',
      reservedCreditMicro: '0',
      minWakeCreditMicro: '30000',
      monthlyFreeCreditMicro: '2000000',
      isPaid: false,
    };

    expect(formatCloudWelcomeCopy(credits, true)).toBe(
      '云端模型、联网搜索与生图已就绪（每月赠送 200.0 免费额度）',
    );
    expect(formatCloudWelcomeCopy(credits, false)).toBe(
      'Cloud models, web search & image generation ready (200.0/mo free allowance)',
    );
  });
});

import { describe, expect, it } from 'vitest';

import { extractAuthApiError, localizeCloudAuthError } from '../cloud-auth-errors';

describe('localizeCloudAuthError', () => {
  it('localizes Better Auth email OTP errors in Chinese and English', () => {
    expect(
      localizeCloudAuthError({ code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts', status: 403, zh: true }),
    ).toContain('重新发送');
    expect(
      localizeCloudAuthError({ code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts', status: 403, zh: false }),
    ).toContain('request a new code');

    expect(
      localizeCloudAuthError({ code: 'INVALID_OTP', message: 'Invalid OTP', status: 400, zh: true }),
    ).toContain('验证码不正确');
    expect(
      localizeCloudAuthError({ code: 'OTP_EXPIRED', message: 'OTP expired', status: 400, zh: true }),
    ).toContain('验证码已过期');
    expect(
      localizeCloudAuthError({
        code: 'EMAIL_RATE_LIMITED',
        message: 'Too many verification emails. Please try again later.',
        status: 429,
        zh: true,
      }),
    ).toContain('验证码发送过于频繁');
  });

  it('handles HTTP 429 and Better Auth message-only payloads', () => {
    expect(
      localizeCloudAuthError({ message: 'Too many attempts', status: 403, zh: true }),
    ).toContain('验证码错误次数过多');
    expect(
      localizeCloudAuthError({ message: 'Too many requests. Please try again later.', status: 429, zh: true }),
    ).toBe('操作过于频繁，请稍后再试。');
  });

  it('extracts both top-level Better Auth and nested Cloud Edge error payloads', () => {
    expect(extractAuthApiError({ code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts' })).toEqual({
      code: 'TOO_MANY_ATTEMPTS',
      message: 'Too many attempts',
    });
    expect(extractAuthApiError({ ok: false, error: { code: 'invite_expired', message: 'Expired' } })).toEqual({
      code: 'invite_expired',
      message: 'Expired',
    });
  });
});

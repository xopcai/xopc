import { describe, expect, it } from 'vitest';

import { assertAllowedWeixinCdnUrl } from '../cdn/pic-decrypt.js';
import { WeixinAccountConfigSchema, WeixinConfigSchema } from '../config-schema.js';

describe('Weixin security defaults and CDN URL validation', () => {
  it('defaults dmPolicy to pairing for both channel and account schemas', () => {
    const top = WeixinConfigSchema.parse({});
    expect(top.dmPolicy).toBe('pairing');

    const acc = WeixinAccountConfigSchema.parse({});
    expect(acc.dmPolicy).toBe('pairing');
  });

  it('allows Tencent CDN https URLs and blocks private/non-CDN/http URLs', () => {
    expect(() =>
      assertAllowedWeixinCdnUrl('https://novac2c.cdn.weixin.qq.com/c2c/download?foo=1'),
    ).not.toThrow();
    expect(() =>
      assertAllowedWeixinCdnUrl('https://mmbiz.qpic.cn/mmbiz_jpg/abc/0'),
    ).not.toThrow();

    expect(() =>
      assertAllowedWeixinCdnUrl('http://novac2c.cdn.weixin.qq.com/c2c/download?foo=1'),
    ).toThrow(/only https/i);
    expect(() =>
      assertAllowedWeixinCdnUrl('https://169.254.169.254/latest/meta-data/'),
    ).toThrow(/not an allowed/i);
    expect(() =>
      assertAllowedWeixinCdnUrl('https://127.0.0.1:18790/api/config'),
    ).toThrow(/not an allowed/i);
    expect(() =>
      assertAllowedWeixinCdnUrl('https://evil.example.com/payload.bin'),
    ).toThrow(/not an allowed/i);
  });
});

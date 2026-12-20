import { describe, expect, it } from 'vitest';
import type { BrowserObservation } from '@xopcai/browser-control-contract';

import {
  detectAssistantBarrierBlocker,
  detectAssistantTakeoverIntent,
  detectBrowserLoginFormHints,
  detectBrowserTakeoverBarrier,
  formatTakeoverNotice,
  inferTakeoverCategory,
  isFillableSensitiveForm,
} from '../takeover-detection.js';
import { formatBrowserObservation } from '../observation/format.js';

function makeObs(overrides: Partial<BrowserObservation> = {}): BrowserObservation {
  return {
    sessionId: 'sess-1',
    tabId: 'tab-1',
    documentId: 'doc-1',
    revision: 1,
    url: 'https://example.com/',
    title: 'Example',
    nodes: [],
    changes: { added: [], changed: [], removed: [] },
    ...overrides,
  };
}

describe('browser takeover detection and Muse copy', () => {
  it('detects 12306 login page (URL + QR/password) and appends takeover hint in observation formatting', () => {
    const obs = makeObs({
      url: 'https://kyfw.12306.cn/otn/resources/login.html',
      title: '中国铁路12306网站',
      nodes: [
        { ref: 'xopc-e1', role: 'textbox', name: '用户名/邮箱/手机号', states: [] },
        { ref: 'xopc-e2', role: 'textbox', name: '密码', states: ['sensitive'] },
        { ref: 'xopc-e3', role: 'button', name: '扫码登录', states: [] },
        { ref: 'xopc-e4', role: 'button', name: '立即登录', states: ['submit'] },
      ],
      textExcerpt: '账号登录 扫码登录 请打开铁路12306手机APP扫码登录',
    });

    const barrier = detectBrowserTakeoverBarrier(obs);
    expect(barrier).toBeDefined();
    expect(barrier?.category).toBe('login');
    expect(barrier?.defaultReasonZh).toContain('扫码');

    const formatted = formatBrowserObservation(obs);
    expect(formatted).toContain('Takeover hint (login)');
    expect(formatted).toContain('action="request_user"');
    expect(formatted).toContain('category="login"');
  });

  it('detects CAPTCHA, MFA, and payment barriers without false positives on normal pages', () => {
    expect(detectBrowserTakeoverBarrier(makeObs({
      url: 'https://site.example/challenge',
      title: 'Security Check',
      textExcerpt: 'Please verify you are human to continue (Cloudflare Turnstile).',
    }))?.category).toBe('captcha');

    expect(detectBrowserTakeoverBarrier(makeObs({
      url: 'https://site.example/account/verify',
      title: 'Two-factor authentication',
      nodes: [{ ref: 'xopc-e1', role: 'textbox', name: '短信验证码', states: ['sensitive'] }],
      textExcerpt: '请输入 6 位短信验证码完成二次验证',
    }))?.category).toBe('mfa');

    expect(detectBrowserTakeoverBarrier(makeObs({
      url: 'https://shop.example/checkout',
      title: '收银台',
      nodes: [{ ref: 'xopc-e1', role: 'button', name: '立即支付', states: ['submit'] }],
      textExcerpt: '请选择付款方式并确认支付 ¥199.00',
    }))?.category).toBe('payment');

    const normal = makeObs({
      url: 'https://news.example/article/123',
      title: 'Daily Tech News',
      nodes: [{ ref: 'xopc-e1', role: 'link', name: 'Read more', states: [] }],
      textExcerpt: 'Today in engineering news, browser performance improved by 20%.',
    });
    expect(detectBrowserTakeoverBarrier(normal)).toBeUndefined();
    expect(formatBrowserObservation(normal)).not.toContain('Takeover hint');
  });

  it('detects when the assistant prose asks the user to complete login or verification in the browser', () => {
    expect(detectAssistantTakeoverIntent(
      '已经在内置浏览器中为你打开了 12306 登录页面（https://kyfw.12306.cn/otn/resources/login.html）。请直接在浏览器预览界面中完成登录（可选择扫码登录，或输入账号密码并完成验证）。登录完成后告诉我，我可以继续帮你查票或处理后续操作。',
    )).toBe(true);

    expect(detectAssistantTakeoverIntent(
      'I opened the sign-in page. Please log in in the browser preview and let me know once you have signed in so I can continue.',
    )).toBe(true);

    expect(detectAssistantTakeoverIntent(
      '我已经查询到了今天北京南到上海虹桥的 G1 次列车，二等座还有余票。',
    )).toBe(false);

    // Pure inspection of a login page does not false-trigger barrier blocker, while blocked replies do.
    expect(detectAssistantBarrierBlocker('该页面标题是 Sign in to GitHub，提供账号密码和 Passkey 按钮。')).toBe(false);
    expect(detectAssistantBarrierBlocker('当前页面需要先登录账号才能查询余票。')).toBe(true);
    expect(detectAssistantBarrierBlocker('Access is blocked by CAPTCHA verification.')).toBe(true);
  });

  it('infers categories and formats Muse-style bilingual takeover notices', () => {
    expect(inferTakeoverCategory({ reason: '请完成 12306 扫码登录' })).toBe('login');
    expect(inferTakeoverCategory({ reason: '请填写导出用途备注' })).toBe('form');
    expect(inferTakeoverCategory({ reason: 'Please complete the slider CAPTCHA' })).toBe('captcha');
    expect(inferTakeoverCategory({ reason: 'Enter SMS 2FA code' })).toBe('mfa');
    expect(inferTakeoverCategory({ reason: 'Confirm order payment' })).toBe('payment');

    const zhNotice = formatTakeoverNotice({
      category: 'login',
      reason: '请完成 12306 登录',
      url: 'https://kyfw.12306.cn/otn/resources/login.html',
      language: 'zh',
    });
    expect(zhNotice).toContain('需要你登录账号（kyfw.12306.cn）');
    expect(zhNotice).toContain('交给助手继续');
    expect(zhNotice).toContain('请勿在聊天中发送密码或验证码');

    const enNotice = formatTakeoverNotice({
      category: 'login',
      reason: 'Sign in to 12306 to query tickets.',
      url: 'https://kyfw.12306.cn/otn/resources/login.html',
      language: 'en',
    });
    expect(enNotice).toContain('Sign in to continue (kyfw.12306.cn)');
    expect(enNotice).toContain('hand control back');
  });

  it('extracts login, OTP, and QR form hints for inline chat Vault UI decisions', () => {
    const dual12306 = detectBrowserLoginFormHints(makeObs({
      url: 'https://kyfw.12306.cn/otn/leftTicket/init',
      title: '中国铁路12306',
      textExcerpt: '账号登录 扫码登录 忘记密码',
      nodes: [
        { ref: 'xopc-e1', role: 'textbox', name: '用户名/邮箱/手机号', states: [] },
        { ref: 'xopc-e2', role: 'textbox', name: '密码', states: ['sensitive'] },
        { ref: 'xopc-e3', role: 'button', name: '立即登录', states: [] },
      ],
    }));
    expect(dual12306).toEqual({
      hasPasswordInput: true,
      hasOtpInput: false,
      hasQrLoginCue: true,
    });

    const otpStep = detectBrowserLoginFormHints(makeObs({
      url: 'https://kyfw.12306.cn/otn/leftTicket/init',
      title: '短信验证',
      textExcerpt: '请输入手机验证码',
      nodes: [{ ref: 'xopc-e1', role: 'textbox', name: '短信验证码', states: [] }],
    }));
    expect(otpStep).toEqual({
      hasPasswordInput: false,
      hasOtpInput: true,
      hasQrLoginCue: false,
    });
  });

  it('does not misclassify multi-field forms with password/confirmPassword inputs as login walls and emits a Form hint instead', () => {
    const signupObs = makeObs({
      url: 'https://www.marriott.com/loyalty/createAccount/createAccountPage1.mi',
      title: 'Join Marriott Bonvoy',
      nodes: [
        { ref: 'xopc-e13', role: 'textbox', name: 'First Name', states: [] },
        { ref: 'xopc-e14', role: 'textbox', name: 'Last Name', states: [] },
        { ref: 'xopc-e15', role: 'combobox', name: 'Country/Region', states: [] },
        { ref: 'xopc-e16', role: 'textbox', name: 'Zip/Postal Code', states: [] },
        { ref: 'xopc-e19', role: 'textbox', name: 'Email', states: [] },
        { ref: 'xopc-e20', role: 'textbox', name: 'password', states: ['sensitive'] },
        { ref: 'xopc-e22', role: 'textbox', name: 'confirmPassword', states: ['disabled', 'sensitive'] },
        { ref: 'xopc-e31', role: 'button', name: 'Join Today', states: ['submit'] },
      ],
      textExcerpt: 'Join Marriott Bonvoy for Free. Already a Member? Activate online account.',
    });

    expect(isFillableSensitiveForm(signupObs)).toBe(true);
    expect(detectBrowserTakeoverBarrier(signupObs)).toBeUndefined();

    const formatted = formatBrowserObservation(signupObs);
    expect(formatted).not.toContain('Takeover hint (login)');
    expect(formatted).toContain('Form hint:');
    expect(formatted).toContain('request_secret(delivery="tool"');
  });
});

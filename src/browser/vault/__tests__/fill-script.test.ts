// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { credentialFillScript, totpFillScript } from '../fill-script.js';

function stubVisibleRect(el: HTMLElement) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ width: 200, height: 32, top: 10, left: 10, right: 210, bottom: 42 }),
  });
}

describe('fill-script (Shadow DOM & origin guards)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('fills username and password inside an open Shadow DOM login form', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const form = document.createElement('form');
    const user = document.createElement('input');
    user.type = 'email';
    user.autocomplete = 'username';
    const pass = document.createElement('input');
    pass.type = 'password';
    pass.autocomplete = 'current-password';
    stubVisibleRect(user);
    stubVisibleRect(pass);
    form.append(user, pass);
    shadow.append(form);
    document.body.append(host);

    const script = credentialFillScript(window.location.origin, {
      username: 'alice@example.com',
      password: 'SecretPassword!123',
    });
    const result = (0, eval)(script) as { filledUsername: boolean; filledPassword: boolean };
    expect(result).toEqual({ filledUsername: true, filledPassword: true });
    expect(user.value).toBe('alice@example.com');
    expect(pass.value).toBe('SecretPassword!123');
  });

  it('fills TOTP verification code inside an open Shadow DOM input', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const otp = document.createElement('input');
    otp.type = 'text';
    otp.autocomplete = 'one-time-code';
    stubVisibleRect(otp);
    shadow.append(otp);
    document.body.append(host);

    const script = totpFillScript(window.location.origin, '482910');
    const result = (0, eval)(script) as { filled: boolean };
    expect(result).toEqual({ filled: true });
    expect(otp.value).toBe('482910');
  });

  it('refuses cross-origin fill and never mutates registration new-password forms', () => {
    const form = document.createElement('form');
    const user = document.createElement('input');
    user.type = 'email';
    const pass = document.createElement('input');
    pass.type = 'password';
    pass.autocomplete = 'new-password';
    stubVisibleRect(user);
    stubVisibleRect(pass);
    form.append(user, pass);
    document.body.append(form);

    const wrongOrigin = (0, eval)(credentialFillScript('https://other.example', {
      username: 'alice@example.com',
      password: 'SecretPassword!123',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(wrongOrigin).toEqual({ filledUsername: false, filledPassword: false });

    const newPass = (0, eval)(credentialFillScript(window.location.origin, {
      username: 'alice@example.com',
      password: 'SecretPassword!123',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(newPass).toEqual({ filledUsername: false, filledPassword: false });
    expect(user.value).toBe('');
    expect(pass.value).toBe('');
  });

  it('fills credentials inside a same-origin iframe modal while skipping cross-origin iframes', () => {
    const iframe = document.createElement('iframe');
    stubVisibleRect(iframe);
    document.body.append(iframe);
    const frameDoc = iframe.contentDocument!;
    const form = frameDoc.createElement('form');
    const user = frameDoc.createElement('input');
    user.type = 'text';
    user.placeholder = '用户名/邮箱/手机号';
    const pass = frameDoc.createElement('input');
    pass.type = 'password';
    pass.placeholder = '密码';
    stubVisibleRect(user);
    stubVisibleRect(pass);
    form.append(user, pass);
    frameDoc.body.append(form);

    // Cross-origin iframe whose contentDocument access throws SecurityError is safely ignored.
    const foreignIframe = document.createElement('iframe');
    stubVisibleRect(foreignIframe);
    Object.defineProperty(foreignIframe, 'contentDocument', {
      configurable: true,
      get() { throw new DOMException('Blocked cross-origin frame', 'SecurityError'); },
    });
    document.body.prepend(foreignIframe);

    const result = (0, eval)(credentialFillScript(window.location.origin, {
      username: '13800001234',
      password: 'FramePassword!9',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(result).toEqual({ filledUsername: true, filledPassword: true });
    expect(user.value).toBe('13800001234');
    expect(pass.value).toBe('FramePassword!9');
  });
});

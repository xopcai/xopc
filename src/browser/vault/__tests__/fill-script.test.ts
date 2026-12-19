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
});

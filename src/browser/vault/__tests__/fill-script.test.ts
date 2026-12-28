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

  it('fills login forms that set autocomplete="new-password" as an anti-autofill workaround (e.g. 12306)', () => {
    document.body.innerHTML = `
      <div class="login-box">
        <ul class="login-hd">
          <li class="login-hd-code active"><a href="javascript:;">账号登录</a></li>
          <li class="login-hd-account"><a href="javascript:;">扫码登录</a></li>
        </ul>
        <div class="login-bd">
          <div class="login-account">
            <div class="login-item">
              <input type="text" class="input" id="J-userName" placeholder="用户名/邮箱/手机号" aria-label="请输入用户名或邮箱或手机号" autocomplete="off" />
            </div>
            <div class="login-item">
              <input type="password" class="input" id="J-password" placeholder="密码" aria-label="请输入密码" autocomplete="new-password" />
            </div>
            <div class="login-btn">
              <a id="J-login" href="javascript:;" class="btn btn-primary form-block">立即登录</a>
            </div>
            <div class="login-txt">
              <a href="https://kyfw.12306.cn/otn/regist/init" class="txt-primary">注册12306账号</a>
              <a href="https://kyfw.12306.cn/otn/view/find_my_password.html" class="txt-lighter">忘记密码？</a>
            </div>
          </div>
        </div>
      </div>
    `;
    const user = document.getElementById('J-userName') as HTMLInputElement;
    const pass = document.getElementById('J-password') as HTMLInputElement;
    stubVisibleRect(user);
    stubVisibleRect(pass);

    const result = (0, eval)(credentialFillScript(window.location.origin, {
      username: '18259127357',
      password: 'RailwayPassword!1',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(result).toEqual({ filledUsername: true, filledPassword: true });
    expect(user.value).toBe('18259127357');
    expect(pass.value).toBe('RailwayPassword!1');
  });

  it('still refuses explicit registration or password-reset forms using autocomplete="new-password"', () => {
    document.body.innerHTML = `
      <form id="register-form">
        <h2>注册账号</h2>
        <input type="text" id="reg-user" placeholder="手机号" />
        <input type="password" id="reg-pass" placeholder="设置密码" autocomplete="new-password" />
        <button type="submit">立即注册</button>
      </form>
    `;
    const user = document.getElementById('reg-user') as HTMLInputElement;
    const pass = document.getElementById('reg-pass') as HTMLInputElement;
    stubVisibleRect(user);
    stubVisibleRect(pass);

    const result = (0, eval)(credentialFillScript(window.location.origin, {
      username: '13800001234',
      password: 'SecretPassword!123',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(result).toEqual({ filledUsername: false, filledPassword: false });
    expect(user.value).toBe('');
    expect(pass.value).toBe('');
  });

  it('ignores tiny 1px honeypot password inputs when selecting the real login password field', () => {
    document.body.innerHTML = `
      <form class="login-form">
        <input type="password" id="honeypot" tabindex="-1" />
        <input type="text" id="user" placeholder="Username" />
        <input type="password" id="pass" placeholder="Password" autocomplete="new-password" />
        <button type="submit">Sign in</button>
      </form>
    `;
    const honeypot = document.getElementById('honeypot') as HTMLInputElement;
    const user = document.getElementById('user') as HTMLInputElement;
    const pass = document.getElementById('pass') as HTMLInputElement;
    Object.defineProperty(honeypot, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ width: 1, height: 1, top: 0, left: 0, right: 1, bottom: 1 }),
    });
    stubVisibleRect(user);
    stubVisibleRect(pass);

    const result = (0, eval)(credentialFillScript(window.location.origin, {
      username: 'alice',
      password: 'RealPassword!9',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(result).toEqual({ filledUsername: true, filledPassword: true });
    expect(honeypot.value).toBe('');
    expect(user.value).toBe('alice');
    expect(pass.value).toBe('RealPassword!9');
  });

  it('refuses a registration tab inside a shared login-modal wrapper even when fields use login-* classes', () => {
    document.body.innerHTML = `
      <div role="dialog" class="login-modal">
        <div class="tabs">
          <a href="javascript:;">账号登录</a>
          <a href="javascript:;" class="active">注册</a>
        </div>
        <div class="login-item">
          <input type="text" id="signup-user" placeholder="手机号" />
        </div>
        <div class="login-item">
          <input type="password" id="signup-pass" placeholder="密码" autocomplete="new-password" />
        </div>
        <button type="submit">注册</button>
      </div>
    `;
    const user = document.getElementById('signup-user') as HTMLInputElement;
    const pass = document.getElementById('signup-pass') as HTMLInputElement;
    stubVisibleRect(user);
    stubVisibleRect(pass);

    const result = (0, eval)(credentialFillScript(window.location.origin, {
      username: '13800001234',
      password: 'SecretPassword!123',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(result).toEqual({ filledUsername: false, filledPassword: false });
    expect(user.value).toBe('');
    expect(pass.value).toBe('');
  });

  it('preserves autocomplete attributes across retries, supports focusForSubmit, and ignores opacity:0 ancestor panels', () => {
    document.body.innerHTML = `
      <div class="tabs">
        <div class="tab-register" style="opacity: 0">
          <input type="password" id="hidden-reg-pass" />
        </div>
        <form class="tab-login">
          <input type="text" id="u" autocomplete="username" />
          <input type="password" id="p" autocomplete="current-password" />
        </form>
      </div>
    `;
    const hiddenPass = document.getElementById('hidden-reg-pass') as HTMLInputElement;
    const user = document.getElementById('u') as HTMLInputElement;
    const pass = document.getElementById('p') as HTMLInputElement;
    stubVisibleRect(hiddenPass);
    stubVisibleRect(user);
    stubVisibleRect(pass);

    const first = (0, eval)(credentialFillScript(window.location.origin, {
      username: 'first@example.com',
      password: 'Password!1',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(first).toEqual({ filledUsername: true, filledPassword: true });
    expect(user.getAttribute('autocomplete')).toBe('username');
    expect(pass.getAttribute('autocomplete')).toBe('current-password');

    const retry = (0, eval)(credentialFillScript(
      window.location.origin,
      { username: 'second@example.com', password: 'Password!2' },
      { focusForSubmit: true },
    )) as { filledUsername: boolean; filledPassword: boolean };
    expect(retry).toEqual({ filledUsername: true, filledPassword: true });
    expect(user.value).toBe('second@example.com');
    expect(pass.value).toBe('Password!2');
    expect(document.activeElement).toBe(pass);
  });

  it('fills segmented unfocused OTP inputs, label-only OTP inputs, and normalizes formatted codes', () => {
    document.body.innerHTML = `
      <form id="seg-form">
        <input type="tel" maxlength="1" name="otp-1" />
        <input type="tel" maxlength="1" name="otp-2" />
        <input type="tel" maxlength="1" name="otp-3" />
        <input type="tel" maxlength="1" name="otp-4" />
        <input type="tel" maxlength="1" name="otp-5" />
        <input type="tel" maxlength="1" name="otp-6" />
      </form>
    `;
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('#seg-form input'));
    for (const box of boxes) stubVisibleRect(box);

    const segResult = (0, eval)(totpFillScript(window.location.origin, '482 910')) as { filled: boolean };
    expect(segResult).toEqual({ filled: true });
    expect(boxes.map((b) => b.value).join('')).toBe('482910');

    // Label-only single input + retry (autocomplete preserved)
    document.body.innerHTML = `
      <form>
        <label for="c1">Verification code</label>
        <input id="c1" name="c1" type="text" autocomplete="one-time-code" />
      </form>
    `;
    const c1 = document.getElementById('c1') as HTMLInputElement;
    stubVisibleRect(c1);
    expect((0, eval)(totpFillScript(window.location.origin, '111-222'))).toEqual({ filled: true });
    expect(c1.value).toBe('111222');
    expect(c1.getAttribute('autocomplete')).toBe('one-time-code');
    expect((0, eval)(totpFillScript(window.location.origin, '333444', { focusForSubmit: true }))).toEqual({ filled: true });
    expect(c1.value).toBe('333444');
    expect(document.activeElement).toBe(c1);
  });

  it('refuses registration form with inactive ARIA Sign In tab and still fills visibility:visible child inside visibility:hidden ancestor', () => {
    document.body.innerHTML = `
      <div class="auth-card">
        <div role="tablist">
          <button type="button" role="tab" aria-selected="false">Sign In</button>
          <button type="button" role="tab" aria-selected="true">Create Account</button>
        </div>
        <form>
          <input type="text" id="r-u" placeholder="Email" />
          <input type="password" id="r-p" placeholder="Password" autocomplete="new-password" />
          <button type="button">Already have an account? Sign in</button>
        </form>
      </div>
    `;
    const regUser = document.getElementById('r-u') as HTMLInputElement;
    const regPass = document.getElementById('r-p') as HTMLInputElement;
    stubVisibleRect(regUser);
    stubVisibleRect(regPass);

    const refused = (0, eval)(credentialFillScript(window.location.origin, {
      username: 'new@example.com',
      password: 'NewPassword!1',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(refused).toEqual({ filledUsername: false, filledPassword: false });

    document.body.innerHTML = `
      <div style="visibility: hidden">
        <form style="visibility: visible">
          <input type="text" id="v-u" autocomplete="username" />
          <input type="password" id="v-p" autocomplete="current-password" />
        </form>
      </div>
    `;
    const vUser = document.getElementById('v-u') as HTMLInputElement;
    const vPass = document.getElementById('v-p') as HTMLInputElement;
    stubVisibleRect(vUser);
    stubVisibleRect(vPass);

    const filled = (0, eval)(credentialFillScript(window.location.origin, {
      username: 'vis@example.com',
      password: 'VisPassword!1',
    })) as { filledUsername: boolean; filledPassword: boolean };
    expect(filled).toEqual({ filledUsername: true, filledPassword: true });
    expect(vUser.value).toBe('vis@example.com');
    expect(vPass.value).toBe('VisPassword!1');
  });
});

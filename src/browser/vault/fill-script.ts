// Self-contained page expressions must not capture Node or bundler helpers.
// Leave focus alone: a programmatic focus opens the remote controller's keyboard.
const fillExpr = `((payload) => {
  if (window !== window.top || location.origin !== payload.origin) {
    return { filledUsername: false, filledPassword: false };
  }
  const isVisible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const setVal = (el, val) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return false;
    setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  };
  const allInputs = Array.from(document.querySelectorAll('input')).filter(isVisible);
  const passwordCandidates = allInputs.filter((el) => {
    const type = (el.getAttribute('type') || el.type || '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    return type === 'password' && !/new-password|one-time-code/.test(ac);
  });
  const passwordField = passwordCandidates.find((el) => el.autocomplete === 'current-password')
    || (passwordCandidates.length === 1 ? passwordCandidates[0] : undefined);
  if (!passwordField && allInputs.some(el => el.type === 'password' || el.autocomplete === 'new-password')) {
    return { filledUsername: false, filledPassword: false };
  }
  const scope = passwordField?.form || passwordField?.closest('form, [role="dialog"], main, section') || document;
  const scopeInputs = Array.from(scope.querySelectorAll('input')).filter(isVisible);
  const excludedUserRe = /captcha|verify|code|otp|sms|search|query|验证码|校验码|搜索/i;
  const preferredUserRe = /user|account|login|email|mail|phone|mobile|tel|^id$|账号|用户名|手机|邮箱/i;
  const userCandidates = scopeInputs.filter((el) => {
    if (el === passwordField) return false;
    const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
    if (!['text', 'email', 'tel', ''].includes(type)) return false;
    const meta = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete')].filter(Boolean).join(' ');
    return !excludedUserRe.test(meta);
  });
  const usernameField = userCandidates.find((el) => {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('username') || ac.includes('email') || ac.includes('tel') || el.type === 'email') return true;
    const meta = [el.name, el.id, el.placeholder, el.getAttribute('aria-label')].filter(Boolean).join(' ');
    return preferredUserRe.test(meta);
  }) || (passwordField
    ? userCandidates.filter((el) => Boolean(el.compareDocumentPosition(passwordField) & Node.DOCUMENT_POSITION_FOLLOWING)).at(-1)
    : undefined);

  const filledUsername = usernameField ? setVal(usernameField, payload.username) : false;
  const filledPassword = passwordField && passwordField.isConnected && passwordField.type === 'password' && isVisible(passwordField)
    ? setVal(passwordField, payload.password) : false;
  return { filledUsername, filledPassword };
})`;

export function credentialFillScript(origin: string, credentials: { username: string; password: string }) {
  return `${fillExpr}(${JSON.stringify({ origin, username: credentials.username, password: credentials.password })})`;
}

const totpExpr = `((payload) => {
  if (window !== window.top || location.origin !== payload.origin) {
    return { filled: false };
  }
  const isVisible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const setVal = (el, val) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return false;
    setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  };
  const allInputs = Array.from(document.querySelectorAll('input')).filter(isVisible).filter((el) => {
    const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
    return ['text', 'tel', 'number', 'password', ''].includes(type);
  });
  // Support segmented 6/8-box OTP inputs (maxlength=1) first.
  const singleCharBoxes = allInputs.filter((el) => Number(el.getAttribute('maxlength')) === 1);
  if (singleCharBoxes.length === payload.code.length
    && singleCharBoxes.every(el => el.form === singleCharBoxes[0].form)
    && singleCharBoxes.some(el => el.autocomplete === 'one-time-code' || el.inputMode === 'numeric' || el === document.activeElement)) {
    const group = singleCharBoxes.slice(0, payload.code.length);
    let ok = true;
    for (let i = 0; i < payload.code.length; i += 1) {
      ok = setVal(group[i], payload.code[i]) && ok;
    }
    return { filled: ok };
  }
  const otpRe = /one-time-code|otp|totp|2fa|mfa|auth.?code|verify|verification|token|验证码|动态码|动态口令|安全码/i;
  const candidates = allInputs.filter(el => (el.maxLength < 0 || el.maxLength >= payload.code.length)
    && !/current-password|new-password|cc-|username/.test(el.autocomplete));
  const target = candidates.find((el) => (el.getAttribute('autocomplete') || '').toLowerCase().includes('one-time-code'))
    || candidates.find((el) => {
      const meta = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete')].filter(Boolean).join(' ');
      return otpRe.test(meta);
    })
    || candidates.find(el => el === document.activeElement && el.inputMode === 'numeric' && el.maxLength === payload.code.length);
  return { filled: target ? setVal(target, payload.code) : false };
})`;

export function totpFillScript(origin: string, code: string) {
  return `${totpExpr}(${JSON.stringify({ origin, code })})`;
}

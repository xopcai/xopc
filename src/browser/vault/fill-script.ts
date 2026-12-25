// Self-contained page expressions must not capture Node or bundler helpers.
// Leave focus alone: a programmatic focus opens the remote controller's keyboard.
const fillExpr = `((payload) => {
  if (location.origin !== payload.origin) {
    return { filledUsername: false, filledPassword: false };
  }
  if (window !== window.top) {
    try {
      if (window.top.location.origin !== payload.origin) {
        return { filledUsername: false, filledPassword: false };
      }
    } catch {
      return { filledUsername: false, filledPassword: false };
    }
  }
  const isVisible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const collectInputs = (root, depth = 0, out = []) => {
    if (!root || depth > 6) return out;
    const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.tagName === 'INPUT' && isVisible(node)) out.push(node);
      if (node.shadowRoot) collectInputs(node.shadowRoot, depth + 1, out);
      if (node.tagName === 'IFRAME' && isVisible(node)) {
        const sandboxAttr = node.getAttribute('sandbox');
        if (sandboxAttr !== null && !/\ballow-same-origin\b/i.test(sandboxAttr)) continue;
        try {
          const doc = node.contentDocument;
          const docOrigin = doc?.location?.origin;
          const inheritsParent = doc?.location?.href === 'about:blank'
            && doc.defaultView?.parent?.location?.origin === payload.origin;
          if (doc && (docOrigin === payload.origin || inheritsParent)) {
            collectInputs(doc, depth + 1, out);
          }
        } catch {}
      }
    }
    return out;
  };
  const setVal = (el, val) => {
    const win = el.ownerDocument?.defaultView || window;
    const proto = (win.HTMLInputElement || HTMLInputElement).prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    try { el.setAttribute('autocomplete', 'off'); } catch {}
    const Evt = win.Event || Event;
    setter.call(el, val);
    el.dispatchEvent(new Evt('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Evt('change', { bubbles: true, composed: true }));
    return true;
  };
  const allInputs = collectInputs(document);
  const passwordCandidates = allInputs.filter((el) => {
    const type = (el.getAttribute('type') || el.type || '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    return type === 'password' && !/new-password|one-time-code/.test(ac);
  });
  const passwordField = passwordCandidates.find((el) => (el.getAttribute('autocomplete') || '').toLowerCase().includes('current-password'))
    || (passwordCandidates.length === 1 ? passwordCandidates[0] : undefined);
  if (!passwordField && allInputs.some(el => el.type === 'password' || el.autocomplete === 'new-password')) {
    return { filledUsername: false, filledPassword: false };
  }
  const ownerDoc = passwordField?.ownerDocument || document;
  const scope = passwordField?.form
    || passwordField?.closest('form, [role="dialog"], main, section')
    || (passwordField?.getRootNode && passwordField.getRootNode() instanceof (ownerDoc.defaultView?.ShadowRoot || ShadowRoot) ? passwordField.getRootNode() : ownerDoc);
  const scopeInputs = collectInputs(scope);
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
  if (location.origin !== payload.origin) {
    return { filled: false };
  }
  if (window !== window.top) {
    try {
      if (window.top.location.origin !== payload.origin) {
        return { filled: false };
      }
    } catch {
      return { filled: false };
    }
  }
  const isVisible = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const collectInputs = (root, depth = 0, out = []) => {
    if (!root || depth > 6) return out;
    const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.tagName === 'INPUT' && isVisible(node)) out.push(node);
      if (node.shadowRoot) collectInputs(node.shadowRoot, depth + 1, out);
      if (node.tagName === 'IFRAME' && isVisible(node)) {
        const sandboxAttr = node.getAttribute('sandbox');
        if (sandboxAttr !== null && !/\ballow-same-origin\b/i.test(sandboxAttr)) continue;
        try {
          const doc = node.contentDocument;
          const docOrigin = doc?.location?.origin;
          const inheritsParent = doc?.location?.href === 'about:blank'
            && doc.defaultView?.parent?.location?.origin === payload.origin;
          if (doc && (docOrigin === payload.origin || inheritsParent)) {
            collectInputs(doc, depth + 1, out);
          }
        } catch {}
      }
    }
    return out;
  };
  const setVal = (el, val) => {
    const win = el.ownerDocument?.defaultView || window;
    const proto = (win.HTMLInputElement || HTMLInputElement).prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter) return false;
    try { el.setAttribute('autocomplete', 'off'); } catch {}
    const Evt = win.Event || Event;
    setter.call(el, val);
    el.dispatchEvent(new Evt('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Evt('change', { bubbles: true, composed: true }));
    return true;
  };
  const allInputs = collectInputs(document).filter((el) => {
    const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
    return ['text', 'tel', 'number', 'password', ''].includes(type);
  });
  const isActive = (el) => {
    const doc = el.ownerDocument || document;
    return el === doc.activeElement || (el.getRootNode && el.getRootNode().activeElement === el);
  };
  // Support segmented 6/8-box OTP inputs (maxlength=1) first.
  const singleCharBoxes = allInputs.filter((el) => Number(el.getAttribute('maxlength')) === 1);
  if (singleCharBoxes.length === payload.code.length
    && singleCharBoxes.every(el => el.form === singleCharBoxes[0].form)
    && singleCharBoxes.some(el => (el.getAttribute('autocomplete') || '').toLowerCase().includes('one-time-code') || el.inputMode === 'numeric' || isActive(el))) {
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
    || candidates.find(el => isActive(el) && el.inputMode === 'numeric' && el.maxLength === payload.code.length);
  return { filled: target ? setVal(target, payload.code) : false };
})`;

export function totpFillScript(origin: string, code: string) {
  return `${totpExpr}(${JSON.stringify({ origin, code })})`;
}

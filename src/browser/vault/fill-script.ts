// Self-contained page expressions must not capture Node or bundler helpers.
// Leave focus alone: a programmatic focus opens the remote controller's keyboard.
const fillExpr = String.raw`((payload) => {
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
    if (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)') return false;
    let cur = el.parentElement;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return false;
      const pWin = cur.ownerDocument?.defaultView || window;
      const pStyle = pWin.getComputedStyle(cur);
      if (pStyle.display === 'none' || Number(pStyle.opacity) === 0) return false;
      cur = cur.parentElement;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 4 && rect.height >= 4;
  };
  const isControlHidden = (el) => {
    const win = el.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return true;
    let cur = el.parentElement;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return true;
      const pWin = cur.ownerDocument?.defaultView || window;
      const pStyle = pWin.getComputedStyle(cur);
      if (pStyle.display === 'none' || Number(pStyle.opacity) === 0) return true;
      cur = cur.parentElement;
    }
    return false;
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
    const Evt = win.Event || Event;
    setter.call(el, val);
    el.dispatchEvent(new Evt('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Evt('change', { bubbles: true, composed: true }));
    return val === '' ? el.value === '' : el.value.length > 0;
  };
  const getInputMeta = (el) => {
    const labelTexts = [];
    if (el.labels) {
      for (let i = 0; i < el.labels.length; i += 1) {
        const txt = el.labels[i]?.textContent?.trim();
        if (txt) labelTexts.push(txt);
      }
    }
    return [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), ...labelTexts].filter(Boolean).join(' ');
  };
  const isLoginNewPasswordField = (candidate) => {
    const meta = getInputMeta(candidate);
    const nonLoginPassRe = /new.?pass|confirm|repeat|retype|re.?enter|create.?pass|set.?pass|reset.?pass|change.?pass|update.?pass|register|sign.?up|新密码|确认密码|重复密码|再次输入|设置密码|创建密码|修改密码|重置密码|原密码|旧密码/i;
    if (nonLoginPassRe.test(meta)) return false;

    const ownerDoc = candidate.ownerDocument || document;
    const ownerLoc = ownerDoc.defaultView?.location;
    const locPaths = [
      ((location.pathname || '') + ' ' + (location.hash || '')).toLowerCase(),
      ownerLoc && ownerLoc !== location
        ? ((ownerLoc.pathname || '') + ' ' + (ownerLoc.hash || '')).toLowerCase()
        : '',
    ].filter(Boolean);
    const nonLoginUrlRe = /(?:^|[\/_.-])(register|regist|signup|sign-up|join|create-account|reset-?password|change-?password|forgot-?password|find.?my.?password|set-?password|update-?password|modify-?password)(?:$|[\/_.-])/i;
    if (locPaths.some((p) => nonLoginUrlRe.test(p))) return false;

    const loginUrlRe = /(?:^|[\/_.-])(login|signin|sign-in|log-in|auth|sso|passport|oauth|cas|session)(?:$|[\/_.-])/i;
    const rootNode = candidate.getRootNode?.();
    const docRoot = rootNode && rootNode.nodeType === 11 && 'host' in rootNode ? rootNode : ownerDoc;
    const container = candidate.form
      || candidate.closest('form, [role="dialog"], main, section')
      || docRoot;
    const containerMeta = container && container.nodeType === 1
      ? [container.id, typeof container.className === 'string' ? container.className : '', container.getAttribute?.('action'), container.getAttribute?.('aria-label')].filter(Boolean).join(' ')
      : '';
    const nonLoginContainerRe = /register|regist|signup|sign-?up|create-?account|reset-?pass|change-?pass|forgot-?pass|set-?pass/i;
    if (nonLoginContainerRe.test(containerMeta)) return false;

    const loginActionRe = /登录|登入|sign\s*in|log\s*in|\blogin\b|\bsignin\b/i;
    const secondaryLoginSwitchRe = /back\s*to\s*(?:log\s*in|sign\s*in|login)|already\s*have\s*an?\s*account|返回登录|去登录|已有账[号户]/i;
    const nonLoginActionRe = /register|sign\s*up|create\s*account|reset\s*password|change\s*password|update\s*password|set\s*password|注册|重置密码|修改密码|找回密码|设置新密码|确认修改/i;
    let hasLoginControl = false;
    let hasNonLoginControl = false;
    const controls = container?.querySelectorAll
      ? container.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"], a[class*="btn" i], a[class*="submit" i], h1, h2, h3, [role="heading"], [role="tab"][aria-selected="true"], .active')
      : [];
    for (let i = 0; i < controls.length; i += 1) {
      const ctrl = controls[i];
      if (isControlHidden(ctrl)) continue;
      if (ctrl.getAttribute?.('role') === 'tab' && ctrl.getAttribute?.('aria-selected') === 'false') continue;
      const text = (ctrl.tagName === 'INPUT' ? ctrl.value : ctrl.textContent || '').trim();
      if (!text || text.length > 80) continue;
      if (secondaryLoginSwitchRe.test(text)) continue;
      if (loginActionRe.test(text)) hasLoginControl = true;
      else if (nonLoginActionRe.test(text)) hasNonLoginControl = true;
    }
    if (hasNonLoginControl && !hasLoginControl) return false;

    return hasLoginControl
      || locPaths.some((p) => loginUrlRe.test(p))
      || /login|signin|sign-in|log-in/i.test(containerMeta)
      || loginActionRe.test(ownerDoc.title || document.title || '');
  };
  const allInputs = collectInputs(document);
  const allPasswordInputs = allInputs.filter((el) => {
    const type = (el.getAttribute('type') || el.type || '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    return type === 'password' && !/\bone-time-code\b/.test(ac);
  });
  const standardPasswordCandidates = allPasswordInputs.filter((el) => {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    return !/\bnew-password\b/.test(ac);
  });
  let passwordField = standardPasswordCandidates.find((el) => (el.getAttribute('autocomplete') || '').toLowerCase().includes('current-password'))
    || (standardPasswordCandidates.length === 1 && allPasswordInputs.length === 1 ? standardPasswordCandidates[0] : undefined);
  // Many login pages (e.g. 12306, enterprise SSOs) set autocomplete="new-password"
  // solely to suppress browser autofill popups. Accept a single such field only when
  // page/form cues confirm login context and exclude registration/password-change forms.
  if (!passwordField && standardPasswordCandidates.length === 0 && allPasswordInputs.length === 1) {
    if (isLoginNewPasswordField(allPasswordInputs[0])) {
      passwordField = allPasswordInputs[0];
    }
  }
  if (!passwordField && allInputs.some(el => el.type === 'password' || /\bnew-password\b/i.test(el.getAttribute('autocomplete') || el.autocomplete || ''))) {
    return { filledUsername: false, filledPassword: false };
  }
  const ownerDoc = passwordField?.ownerDocument || document;
  const rootNode = passwordField?.getRootNode?.();
  const fallbackScope = rootNode && rootNode.nodeType === 11 && 'host' in rootNode ? rootNode : ownerDoc;
  const primaryScope = passwordField?.form
    || passwordField?.closest('form, [role="dialog"], main, section')
    || fallbackScope;
  const excludedUserRe = /captcha|verify|code|otp|sms|search|query|验证码|校验码|搜索/i;
  const preferredUserRe = /user|account|login|email|mail|phone|mobile|tel|^id$|账号|用户名|手机|邮箱/i;
  const findUserCandidates = (scopeRoot) => collectInputs(scopeRoot).filter((el) => {
    if (el === passwordField) return false;
    const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
    if (!['text', 'email', 'tel', ''].includes(type)) return false;
    const meta = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete')].filter(Boolean).join(' ');
    return !excludedUserRe.test(meta);
  });
  let userCandidates = findUserCandidates(primaryScope);
  if (userCandidates.length === 0 && !passwordField?.form && primaryScope !== fallbackScope) {
    userCandidates = findUserCandidates(fallbackScope);
  }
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
  if (payload.focusForSubmit) {
    const focusTarget = filledPassword ? passwordField : filledUsername ? usernameField : undefined;
    try { focusTarget?.focus?.(); } catch {}
  }
  return { filledUsername, filledPassword };
})`;

export function credentialFillScript(
  origin: string,
  credentials: { username: string; password: string },
  options?: { focusForSubmit?: boolean },
) {
  return `${fillExpr}(${JSON.stringify({
    origin,
    username: credentials.username,
    password: credentials.password,
    ...(options?.focusForSubmit ? { focusForSubmit: true } : {}),
  })})`;
}

const totpExpr = String.raw`((payload) => {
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
    if (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)') return false;
    let cur = el.parentElement;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return false;
      const pWin = cur.ownerDocument?.defaultView || window;
      const pStyle = pWin.getComputedStyle(cur);
      if (pStyle.display === 'none' || Number(pStyle.opacity) === 0) return false;
      cur = cur.parentElement;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 4 && rect.height >= 4;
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
    const Evt = win.Event || Event;
    setter.call(el, val);
    el.dispatchEvent(new Evt('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Evt('change', { bubbles: true, composed: true }));
    return val === '' ? el.value === '' : el.value.length > 0;
  };
  const allInputs = collectInputs(document).filter((el) => {
    const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
    return ['text', 'tel', 'number', 'password', ''].includes(type);
  });
  const isActive = (el) => {
    const doc = el.ownerDocument || document;
    return el === doc.activeElement || (el.getRootNode && el.getRootNode().activeElement === el);
  };
  const normalizedCode = String(payload.code || '').replace(/[\s-]+/g, '');
  if (!normalizedCode) return { filled: false };
  const getOtpMeta = (el) => {
    const labelTexts = [];
    if (el.labels) {
      for (let i = 0; i < el.labels.length; i += 1) {
        const txt = el.labels[i]?.textContent?.trim();
        if (txt) labelTexts.push(txt);
      }
    }
    return [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete'), ...labelTexts].filter(Boolean).join(' ');
  };
  const otpRe = /one-time-code|otp|totp|2fa|mfa|auth.?code|verify|verification|token|验证码|动态码|动态口令|安全码/i;
  // Support segmented 6/8-box OTP inputs (maxlength=1) first.
  const singleCharBoxes = allInputs.filter((el) => Number(el.getAttribute('maxlength')) === 1);
  if (singleCharBoxes.length === normalizedCode.length
    && singleCharBoxes.every(el => el.form === singleCharBoxes[0].form)
    && singleCharBoxes.some((el) => {
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
      const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
      return ac.includes('one-time-code')
        || el.inputMode === 'numeric'
        || type === 'tel'
        || type === 'number'
        || isActive(el)
        || otpRe.test(getOtpMeta(el));
    })) {
    const group = singleCharBoxes.slice(0, normalizedCode.length);
    let ok = true;
    for (let i = 0; i < normalizedCode.length; i += 1) {
      ok = setVal(group[i], normalizedCode[i]) && ok;
    }
    if (ok && payload.focusForSubmit) {
      try { group[group.length - 1]?.focus?.(); } catch {}
    }
    return { filled: ok };
  }
  const candidates = allInputs.filter(el => (el.maxLength < 0 || el.maxLength >= normalizedCode.length)
    && !/current-password|new-password|cc-|username/.test((el.getAttribute('autocomplete') || el.autocomplete || '').toLowerCase()));
  const target = candidates.find((el) => (el.getAttribute('autocomplete') || '').toLowerCase().includes('one-time-code'))
    || candidates.find((el) => otpRe.test(getOtpMeta(el)))
    || candidates.find(el => isActive(el) && el.inputMode === 'numeric' && el.maxLength === normalizedCode.length);
  const filled = target ? setVal(target, normalizedCode) : false;
  if (filled && payload.focusForSubmit) {
    try { target?.focus?.(); } catch {}
  }
  return { filled };
})`;

export function totpFillScript(
  origin: string,
  code: string,
  options?: { focusForSubmit?: boolean },
) {
  return `${totpExpr}(${JSON.stringify({
    origin,
    code,
    ...(options?.focusForSubmit ? { focusForSubmit: true } : {}),
  })})`;
}

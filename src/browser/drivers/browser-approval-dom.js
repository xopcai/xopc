// Runs in Chromium via Playwright element evaluation. Keep this function self-contained.
export function inspectBrowserApprovalTarget(element, options) {
  if (!element.isConnected || window !== window.top || element.matches(':disabled')) return undefined;
  const marker = `${location.href}|${performance.timeOrigin}`;
  if (options.action === 'upload') {
    if (!(element instanceof HTMLInputElement) || element.type !== 'file') return undefined;
    return { kind: 'upload', marker, action: element.form?.action || location.href,
      origin: location.origin, name: element.name, accept: element.accept, multiple: element.multiple };
  }
  if (!(element instanceof HTMLButtonElement || element instanceof HTMLInputElement) || element.type !== 'submit') return undefined;
  const form = element.form;
  if (!form || form.noValidate || element.formNoValidate) return undefined;
  const target = (element.getAttribute('formtarget') ?? form.target).toLowerCase();
  const method = (element.getAttribute('formmethod') ?? form.method).toLowerCase();
  const enctype = element.getAttribute('formenctype') ?? form.enctype;
  if (method !== 'post' || target && target !== '_self' || enctype !== 'application/x-www-form-urlencoded') return undefined;
  const url = new URL(element.hasAttribute('formaction') ? element.formAction : form.action, location.href);
  const label = (element.getAttribute('aria-label') || element.textContent || (element instanceof HTMLInputElement ? element.value : '')).trim();
  const sensitive = /(?:password|passcode|passwd|otp|mfa|credential|secret|credit.card|card.number|cc-number|cc-csc|cvv|payment|checkout|purchase|transfer|invoice|delete|remove|send|publish|登录|密码|验证码|支付|购买|结算|转账|删除|发送|发布)/i;
  if (url.origin !== location.origin || sensitive.test(`${label} ${url.pathname}`)) return undefined;
  const summary = [];
  const entries = [];
  const normalize = value => value.replace(/\r\n|\r|\n/g, '\r\n');
  for (const field of Array.from(form.elements)) {
    if (field.matches(':disabled')) continue;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement || field instanceof HTMLButtonElement)) continue;
    if (field instanceof HTMLButtonElement && field !== element) continue;
    if (field instanceof HTMLInputElement && ['button', 'image', 'reset', 'submit'].includes(field.type) && field !== element) continue;
    if (field instanceof HTMLInputElement && ['checkbox', 'radio'].includes(field.type) && !field.checked) continue;
    if (field instanceof HTMLInputElement && ['file', 'password'].includes(field.type)) return undefined;
    const name = field.name;
    if (!name) continue;
    const hidden = field instanceof HTMLInputElement && field.type === 'hidden';
    if (hidden && !/^(?:_?csrf(?:_?token)?|authenticity_token|__RequestVerificationToken)$/i.test(name)) return undefined;
    if (!hidden && (sensitive.test(name) || 'autocomplete' in field && sensitive.test(field.autocomplete))) return undefined;
    const values = field instanceof HTMLSelectElement
      ? Array.from(field.selectedOptions).filter(option => !option.disabled && !option.closest('optgroup:disabled')).map(option => option.value)
      : [field.value];
    for (const value of values) {
      if (name.length > 80 || value.length > 512 || entries.length === 12) return undefined;
      entries.push([normalize(name), normalize(value)]);
      if (!hidden) summary.push([name, value]);
    }
  }
  if (!summary.length) return undefined;
  const body = new URLSearchParams(entries).toString();
  if (options.approvedBody !== undefined) {
    if (body !== options.approvedBody || url.href !== options.approvedAction || !form.checkValidity()) return undefined;
    // Submit the exact approved body without invoking website submit or form-data handlers.
    const submission = document.createElement('form');
    submission.method = 'post';
    submission.action = url.href;
    submission.hidden = true;
    for (const [name, value] of entries) {
      const control = document.createElement('input');
      control.type = 'hidden';
      control.name = name;
      control.value = value;
      submission.append(control);
    }
    document.body.append(submission);
    HTMLFormElement.prototype.submit.call(submission);
  }
  return { kind: 'form', marker, action: url.href, label, body, summary };
}

import type { BrowserObservation } from '@xopcai/browser-control-contract';

export type BrowserAssistanceCategory =
  | 'login'
  | 'form'
  | 'captcha'
  | 'mfa'
  | 'payment'
  | 'confirmation'
  | 'other';

export interface BrowserLoginFormHints {
  hasPasswordInput: boolean;
  hasOtpInput: boolean;
  hasQrLoginCue: boolean;
}

export interface BrowserTakeoverBarrier {
  category: Exclude<BrowserAssistanceCategory, 'other'>;
  /** Short machine/prompt hint explaining what was detected on the page. */
  hint: string;
  /** Concise human-facing default reason when auto-triggering takeover. */
  defaultReasonZh: string;
  defaultReasonEn: string;
}

const LOGIN_URL_RE = /(?:^|[/?#._-])(?:login|signin|sign-in|log-in|passport|sso|oauth|authorize|auth\/login|account\/login|cas\/login|resources\/login)(?:$|[/?#._-])/i;
const CAPTCHA_URL_RE = /(?:captcha|challenge|verify|turnstile|arkose|geetest|waf-verify|security-check)/i;
const PAYMENT_URL_RE = /(?:^|[/?#._-])(?:checkout|payment|pay|cashier|billing\/pay|order\/pay|alipay|wxpay)(?:$|[/?#._-])/i;

const CAPTCHA_TEXT_RE = /\b(?:recaptcha|hcaptcha|turnstile|cloudflare|verify you are human|human verification|security check|i am not a robot|slide to verify|complete the puzzle)\b|(?:人机验证|安全验证|拖动滑块|滑动拼图|滑块验证|点击验证|图形验证码|请完成验证)/i;
const MFA_TEXT_RE = /\b(?:two-factor|2fa|multi-factor|mfa|verification code|one-time password|otp|authenticator app|sms code|passkey)\b|(?:双重验证|二次验证|短信验证码|手机验证码|动态口令|身份验证器|输入验证码)/i;
const LOGIN_TEXT_RE = /\b(?:sign in|log in|login|forgot password|scan qr code|qr login|account login)\b|(?:扫码登录|账号登录|密码登录|用户登录|手机登录|微信登录|请登录|登录账号|立即登录|忘记密码)/i;
const PAYMENT_TEXT_RE = /\b(?:credit card|debit card|card number|cvv|cvc|place order|pay now|complete payment|billing address)\b|(?:立即支付|确认支付|付款方式|银行卡号|支付密码|微信支付|支付宝支付|收银台)/i;

const PASSWORD_NODE_RE = /\b(?:password|passwd|passcode)\b|(?:密码)/i;
const CONFIRM_PASSWORD_NODE_RE = /\b(?:confirm\s*[-_]?password|re-?enter\s*[-_]?password|repeat\s*[-_]?password|new\s*[-_]?password)\b|(?:确认密码|再次输入密码|新密码)/i;
const OTP_NODE_RE = /\b(?:otp|one-time|verification code|sms code|2fa|auth code)\b|(?:短信验证码|动态码|验证码)/i;
const QR_LOGIN_NODE_RE = /(?:扫码登录|二维码登录|scan.*qr|qr.*login|微信扫码|app扫码)/i;
const LOGIN_SUBMIT_RE = /^(?:sign in|log in|login|continue with|登录|立即登录|确认登录|下一步)$/i;
const PAYMENT_NODE_RE = /\b(?:card number|cvv|cvc|expiry|expiration|pay now|place order|confirm payment)\b|(?:立即支付|确认付款|确认支付|银行卡号|支付密码)/i;

const ASSISTANT_TAKEOVER_ZH_RE = /(?:请|需要你|麻烦你|请你).{0,24}(?:浏览器|预览|页面|标签页)?.{0,24}(?:登录|扫码|输入账号|输入密码|完成验证|验证码|滑块|支付|付款|确认|授权|接管|手动操作)|(?:登录|扫码|验证|付款|支付|操作)(?:完成|好|成功)后(?:告诉我|通知我|回复我|点击|交还|再继续)|(?:在(?:内置)?浏览器(?:预览)?(?:界面|窗口|标签页)?中(?:完成)?(?:登录|扫码|验证|操作|支付|确认))/i;
const ASSISTANT_TAKEOVER_EN_RE = /(?:please|need you to).{0,32}(?:sign in|log in|login|scan the qr|complete (?:the )?(?:login|sign-in|captcha|verification|2fa|mfa|payment|checkout)|enter your (?:password|credentials|verification code|otp)|take over|take control)|(?:once|after|when)\s+you(?:'ve| have)?\s+(?:signed in|logged in|completed (?:the )?(?:login|verification|captcha|payment)|finished).{0,32}(?:let me know|tell me|hand back|return control)/i;
const ASSISTANT_BARRIER_BLOCKER_RE = /(?:需要(?:先)?(?:登录|扫码|验证|付款|支付|授权|确认)|无法(?:继续|查看|访问|查询|操作).{0,24}(?:登录|验证|验证码|权限)|未登录|登录页|滑块|验证码|二次验证|人机验证|requires?\s+(?:you\s+to\s+)?(?:sign\s*in|log\s*in|login|authentication|verification|captcha|2fa|mfa|payment)|blocked\s+by\s+(?:login|captcha|verification|paywall)|cannot\s+(?:continue|proceed|access).{0,24}(?:login|sign\s*in|verification|captcha))/i;

interface ObservationFormSignals extends BrowserLoginFormHints {
  passwordInputCount: number;
  nonPasswordInputCount: number;
  hasConfirmPassword: boolean;
  hasLoginSubmit: boolean;
  hasPaymentControl: boolean;
}

function inspectObservationFormSignals(observation: BrowserObservation): ObservationFormSignals {
  const nodes = observation.nodes ?? [];
  let passwordInputCount = 0;
  let nonPasswordInputCount = 0;
  let hasConfirmPassword = false;
  let hasOtpInput = false;
  let hasQrLoginCue = false;
  let hasLoginSubmit = false;
  let hasPaymentControl = false;

  for (const node of nodes) {
    const label = `${node.name ?? ''} ${node.description ?? ''}`.trim();
    const isInput = node.role === 'textbox' || node.role === 'searchbox' || node.role === 'spinbutton';
    const isFormControl = isInput || node.role === 'combobox';
    if (isInput && (node.states.includes('sensitive') || PASSWORD_NODE_RE.test(label))) {
      if (OTP_NODE_RE.test(label)) {
        hasOtpInput = true;
      } else {
        passwordInputCount += 1;
        if (CONFIRM_PASSWORD_NODE_RE.test(label)) hasConfirmPassword = true;
      }
    } else if (isInput && OTP_NODE_RE.test(label)) {
      hasOtpInput = true;
    } else if (isFormControl && node.role !== 'searchbox') {
      nonPasswordInputCount += 1;
    }
    if (QR_LOGIN_NODE_RE.test(label)) hasQrLoginCue = true;
    if ((node.role === 'button' || node.role === 'link') && LOGIN_SUBMIT_RE.test(node.name?.trim() ?? '')) {
      hasLoginSubmit = true;
    }
    if (PAYMENT_NODE_RE.test(label)) hasPaymentControl = true;
  }

  return {
    hasPasswordInput: passwordInputCount > 0,
    passwordInputCount,
    nonPasswordInputCount,
    hasConfirmPassword: hasConfirmPassword || passwordInputCount >= 2,
    hasOtpInput,
    hasQrLoginCue,
    hasLoginSubmit,
    hasPaymentControl,
  };
}

/**
 * Return true when the page looks like a multi-field form with sensitive input(s)
 * (e.g. account creation, onboarding, password setup) rather than a simple login wall.
 */
export function isFillableSensitiveForm(observation?: BrowserObservation): boolean {
  if (!observation) return false;
  const signals = inspectObservationFormSignals(observation);
  if (!signals.hasPasswordInput) return false;
  const isMultiFieldForm = signals.hasConfirmPassword || signals.nonPasswordInputCount >= 3;
  if (!isMultiFieldForm) return false;
  const loginUrl = LOGIN_URL_RE.test(observation.url || '');
  return !signals.hasQrLoginCue && !(loginUrl && signals.hasLoginSubmit);
}

/**
 * Inspect a browser observation for safe structural login/OTP/QR form hints
 * used to decide whether inline chat Vault login or OTP entry can be offered.
 */
export function detectBrowserLoginFormHints(observation?: BrowserObservation): BrowserLoginFormHints | undefined {
  if (!observation) return undefined;
  const { hasPasswordInput, hasOtpInput, hasQrLoginCue } = inspectObservationFormSignals(observation);
  const combined = `${observation.title || ''}\n${(observation.textExcerpt || '').slice(0, 2000)}`;
  return {
    hasPasswordInput,
    hasOtpInput,
    hasQrLoginCue: hasQrLoginCue || /扫码登录|二维码|scan.*qr/i.test(combined),
  };
}

/**
 * Detect whether a live browser observation is sitting on a user-action barrier
 * (login wall, CAPTCHA/anti-bot check, MFA/OTP prompt, or payment checkout).
 */
export function detectBrowserTakeoverBarrier(observation?: BrowserObservation): BrowserTakeoverBarrier | undefined {
  if (!observation) return undefined;
  const url = observation.url || '';
  const title = observation.title || '';
  const excerpt = (observation.textExcerpt || '').slice(0, 2000);
  const combined = `${title}\n${excerpt}`;
  const {
    hasPasswordInput,
    hasOtpInput,
    hasQrLoginCue,
    hasLoginSubmit,
    hasPaymentControl,
  } = inspectObservationFormSignals(observation);
  const multiFieldSensitiveForm = isFillableSensitiveForm(observation);

  // 1. CAPTCHA / anti-bot challenge
  if (CAPTCHA_URL_RE.test(url) && CAPTCHA_TEXT_RE.test(combined)) {
    return {
      category: 'captcha',
      hint: 'CAPTCHA or anti-bot verification detected on this page.',
      defaultReasonZh: '当前页面需要完成人机安全验证，完成后助手会自动继续。',
      defaultReasonEn: 'Security verification is required on this page. Complete it to continue.',
    };
  }
  if (CAPTCHA_TEXT_RE.test(combined) && !hasPasswordInput && !hasQrLoginCue) {
    return {
      category: 'captcha',
      hint: 'CAPTCHA or anti-bot verification detected on this page.',
      defaultReasonZh: '当前页面需要完成安全验证，完成后助手会自动继续。',
      defaultReasonEn: 'Security verification is required on this page. Complete it to continue.',
    };
  }

  // 2. Payment / checkout confirmation
  if ((PAYMENT_URL_RE.test(url) && (hasPaymentControl || PAYMENT_TEXT_RE.test(combined)))
    || (hasPaymentControl && PAYMENT_TEXT_RE.test(combined))) {
    return {
      category: 'payment',
      hint: 'Payment or checkout confirmation detected on this page.',
      defaultReasonZh: '当前页面涉及支付或订单结算，请亲自核对并完成确认。',
      defaultReasonEn: 'Payment or checkout confirmation is required. Review and complete it yourself.',
    };
  }

  // 3. MFA / OTP verification (distinct from initial password login)
  if ((hasOtpInput && !hasPasswordInput) || (MFA_TEXT_RE.test(combined) && !hasPasswordInput && !hasQrLoginCue)) {
    return {
      category: 'mfa',
      hint: 'Multi-factor authentication or verification code prompt detected.',
      defaultReasonZh: '当前页面需要输入二次验证或动态验证码，完成后助手会自动继续。',
      defaultReasonEn: 'A verification code or 2FA step is required. Complete it to continue.',
    };
  }

  // 4. Login / QR sign-in wall (do not misclassify multi-field forms with new/confirm password inputs as login walls)
  const loginUrl = LOGIN_URL_RE.test(url);
  const loginText = LOGIN_TEXT_RE.test(combined);
  if (
    !multiFieldSensitiveForm
    && (
      loginUrl
      || hasPasswordInput
      || (hasQrLoginCue && loginText)
      || (hasLoginSubmit && loginText)
    )
  ) {
    const qrMention = hasQrLoginCue || /扫码登录|二维码|scan.*qr/i.test(combined);
    return {
      category: 'login',
      hint: qrMention
        ? 'Account login page (with QR/password sign-in) detected.'
        : 'Account login page detected.',
      defaultReasonZh: qrMention
        ? '需要登录账号。你可以直接扫码，或点击「去登录」手动输入，完成后会自动继续。'
        : '需要登录账号。点击「去登录」完成后，助手会自动继续原任务。',
      defaultReasonEn: qrMention
        ? 'Sign-in is required. Scan the QR code directly or click "Sign in" to continue.'
        : 'Sign-in is required. Click "Sign in" to complete it and continue automatically.',
    };
  }

  return undefined;
}

/**
 * Infer a structured assistance category from explicit parameter, reason text, URL, or observation.
 */
export function inferTakeoverCategory(params: {
  category?: BrowserAssistanceCategory;
  reason?: string;
  url?: string;
  observation?: BrowserObservation;
}): BrowserAssistanceCategory {
  if (params.category) return params.category;
  const text = `${params.reason ?? ''} ${params.url ?? ''}`;
  if (/(?:pay|payment|checkout|billing|purchase|order|支付|付款|结算|下单|收银台)/i.test(text)) return 'payment';
  if (/(?:captcha|recaptcha|hcaptcha|turnstile|cloudflare|anti-bot|滑块|拼图|人机验证|图形验证)/i.test(text)) return 'captcha';
  if (/(?:mfa|2fa|two-factor|otp|sms|verification code|passkey|二次验证|双重验证|短信验证|动态口令|手机验证码)/i.test(text)) return 'mfa';
  if (/(?:login|log in|sign in|signin|sign up|signup|account|qr|password|登录|扫码|账号|密码|注册)/i.test(text)) return 'login';
  if (/(?:fill|form|note|remark|填写|表单|备注|补充)/i.test(text)) return 'form';
  if (/(?:confirm|approve|review|authorization|consent|确认|授权|审批|同意)/i.test(text)) return 'confirmation';
  return detectBrowserTakeoverBarrier(params.observation)?.category ?? 'other';
}

/**
 * Detect whether the assistant's plain-text reply is instructing the user to
 * manually log in, scan a QR code, verify, or operate the open browser.
 */
export function detectAssistantTakeoverIntent(text?: string): boolean {
  if (!text) return false;
  const normalized = text.trim();
  if (!normalized || normalized.length > 4000) return false;
  return ASSISTANT_TAKEOVER_ZH_RE.test(normalized) || ASSISTANT_TAKEOVER_EN_RE.test(normalized);
}

/**
 * Detect whether the assistant's reply indicates the task is blocked by a
 * login/CAPTCHA/MFA/payment wall (used together with page-level barrier detection
 * so pure inspection of a login page does not false-trigger auto-takeover).
 */
export function detectAssistantBarrierBlocker(text?: string): boolean {
  if (!text) return true;
  const normalized = text.trim();
  if (!normalized) return true;
  return ASSISTANT_BARRIER_BLOCKER_RE.test(normalized);
}

/**
 * Build a Muse-style assistant notice when a turn pauses on `request_user`.
 */
export function formatTakeoverNotice(params: {
  category?: BrowserAssistanceCategory;
  reason?: string;
  url?: string;
  language?: 'zh' | 'en';
}): string {
  const isZh = params.language
    ? params.language === 'zh'
    : !params.reason || /[\u4e00-\u9fff]/.test(params.reason);
  const category = params.category ?? inferTakeoverCategory({ reason: params.reason, url: params.url });
  const reason = params.reason?.trim();

  if (isZh) {
    const headline: Record<BrowserAssistanceCategory, string> = {
      login: '需要你登录账号',
      form: '需要你补充填写内容',
      captcha: '需要你完成安全验证',
      mfa: '需要你完成二次验证',
      payment: '需要你亲自确认支付',
      confirmation: '需要你亲自确认操作',
      other: '需要你操作当前网页',
    };
    const hostSuffix = safeHostLabel(params.url);
    const title = hostSuffix ? `${headline[category]}（${hostSuffix}）` : headline[category];
    const footerZh = category === 'login'
      ? '我已暂停操作并保留页面。你可以直接在上方安全卡片通过密码本（Vault）登录，或到浏览器完成后点击「交给助手继续」；请勿在聊天中发送密码或验证码。'
      : category === 'mfa'
        ? '我已暂停操作并保留页面。你可以直接在上方安全卡片填入验证码，或到浏览器完成后点击「交给助手继续」；请勿在聊天中发送密码或验证码。'
        : '我已暂停操作并保留页面。完成后点击「交给助手继续」，请勿在聊天中发送密码或验证码。';
    const parts = [
      `**${title}**`,
      reason && reason !== headline[category] ? reason : undefined,
      footerZh,
    ].filter(Boolean);
    return parts.join('\n\n');
  }

  const headlineEn: Record<BrowserAssistanceCategory, string> = {
    login: 'Sign in to continue',
    form: 'Complete the form to continue',
    captcha: 'Complete security verification',
    mfa: 'Complete 2FA verification',
    payment: 'Review and confirm payment',
    confirmation: 'Confirm this action',
    other: 'Your action is needed on this page',
  };
  const hostSuffix = safeHostLabel(params.url);
  const title = hostSuffix ? `${headlineEn[category]} (${hostSuffix})` : headlineEn[category];
  const footerEn = category === 'login'
    ? 'I’ve paused and kept the page open. Sign in directly in the secure Vault card above, or complete it in the browser and hand control back to continue. Keep passwords and codes out of chat.'
    : category === 'mfa'
      ? 'I’ve paused and kept the page open. Enter your verification code in the secure card above, or complete it in the browser and hand control back to continue. Keep passwords and codes out of chat.'
      : 'I’ve paused and kept the page open. When done, hand control back to continue. Keep passwords and codes out of chat.';
  const parts = [
    `**${title}**`,
    reason && reason !== headlineEn[category] ? reason : undefined,
    footerEn,
  ].filter(Boolean);
  return parts.join('\n\n');
}

function safeHostLabel(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.host : undefined;
  } catch {
    return undefined;
  }
}

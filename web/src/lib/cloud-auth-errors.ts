export interface CloudAuthErrorInput {
  code?: string | null;
  message?: string | null;
  status?: number;
  zh: boolean;
  fallback?: { zh: string; en: string };
}

/**
 * Maps Better Auth & Cloud Edge error codes / HTTP statuses into clear,
 * user-friendly localized copy (Chinese / English) so raw English API errors
 * such as "Too many attempts" or "Invalid OTP" never leak into the UI.
 */
export function localizeCloudAuthError(input: CloudAuthErrorInput): string {
  const { zh, status, fallback } = input;
  const normalizedCode = input.code?.trim().toUpperCase() ?? '';
  const rawMessage = input.message?.trim() ?? '';
  const lowerMessage = rawMessage.toLowerCase();

  if (normalizedCode === 'TOO_MANY_ATTEMPTS' || lowerMessage.includes('too many attempts')) {
    return zh
      ? '验证码错误次数过多，当前验证码已失效，请点击下方「重新发送」获取新验证码。'
      : 'Too many failed attempts. This code is no longer valid — please request a new code below.';
  }

  if (normalizedCode === 'OTP_EXPIRED' || lowerMessage.includes('otp expired')) {
    return zh
      ? '验证码已过期，请点击下方「重新发送」获取新验证码。'
      : 'This verification code has expired. Please request a new code below.';
  }

  if (normalizedCode === 'INVALID_OTP' || lowerMessage.includes('invalid otp')) {
    return zh
      ? '验证码不正确，请核对邮件中的最新 6 位数字后重试。'
      : 'Incorrect verification code. Please check the latest 6-digit code in your email.';
  }

  if (
    normalizedCode === 'EMAIL_RATE_LIMITED'
    || lowerMessage.includes('too many verification emails')
  ) {
    return zh
      ? '验证码发送过于频繁，请稍后再试（每分钟最多 1 次，每小时最多 3 次）。'
      : 'Too many verification emails requested. Please wait a moment and try again.';
  }

  if (
    normalizedCode === 'INVITE_RATE_LIMITED'
    || normalizedCode === 'RATE_LIMITED'
    || normalizedCode === 'TOO_MANY_REQUESTS'
    || status === 429
    || lowerMessage.includes('too many requests')
  ) {
    return zh
      ? '操作过于频繁，请稍后再试。'
      : 'Too many requests. Please wait a moment and try again.';
  }

  if (normalizedCode === 'INVALID_EMAIL') {
    return zh ? '请输入有效的邮箱地址。' : 'Please enter a valid email address.';
  }

  if (normalizedCode === 'INVITE_NOT_FOUND' || normalizedCode === 'INVALID_INVITE_CODE') {
    return zh ? '邀请码无效或已停用，请核对后重试。' : 'Invalid or inactive invite code.';
  }

  if (normalizedCode === 'INVITE_EXPIRED') {
    return zh ? '该邀请码已过期。' : 'This invite code has expired.';
  }

  if (normalizedCode === 'INVITE_EXHAUSTED') {
    return zh ? '该邀请码已被使用完毕。' : 'This invite code has already been used.';
  }

  if (normalizedCode === 'INVITE_EMAIL_MISMATCH') {
    return zh
      ? '该邀请码已绑定其他邮箱，请切换或使用对应邮箱。'
      : 'This invite code is reserved for another email address.';
  }

  if (normalizedCode === 'ACCESS_REVOKED') {
    return zh
      ? '当前账号的云端访问已被管理员暂停，如有疑问请联系支持团队。'
      : 'Your Cloud access has been suspended by an administrator.';
  }

  if (normalizedCode === 'OTP_SEND_FAILED') {
    return zh ? '验证码发送失败，请稍后重试。' : 'Failed to send verification code. Please try again.';
  }

  if (fallback) {
    return zh ? fallback.zh : fallback.en;
  }

  if (rawMessage && (!zh || /[^\x20-\x7E]/.test(rawMessage))) {
    return rawMessage;
  }

  return zh ? '请求失败，请稍后重试。' : 'Request failed. Please try again.';
}

export function extractAuthApiError(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== 'object') return {};
  const record = body as {
    code?: unknown;
    message?: unknown;
    error?: { code?: unknown; message?: unknown };
  };
  const code =
    typeof record.error?.code === 'string'
      ? record.error.code
      : typeof record.code === 'string'
        ? record.code
        : undefined;
  const message =
    typeof record.error?.message === 'string'
      ? record.error.message
      : typeof record.message === 'string'
        ? record.message
        : undefined;
  return { code, message };
}

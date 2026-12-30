export type MemorySensitivity = 'normal' | 'personal' | 'secret' | 'regulated';

/**
 * High-precision sensitivity classifier.
 * Only flags actual credential values (prefixed keys, PEM blocks, or key=value assignments),
 * avoiding false positives on normal engineering discussion (e.g. "JWT token expiry",
 * "password reset flow", "health check", "IP address").
 */
const SECRET_KEY_VALUE_RE = /\b(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|password|passwd|(?:access|auth|refresh|bot|session)[_-]?token|token|secret)\s*[:=]\s*['"]?[A-Za-z0-9._~+/!@#$%^&*()-]{6,}['"]?/i;
const SECRET_KEY_VALUE_REDACT_RE = /\b(api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|password|passwd|(?:access|auth|refresh|bot|session)[_-]?token|token|secret)\s*([:=])\s*['"]?[^\s,;]+['"]?/gi;

export function inferMemorySensitivity(content: string): MemorySensitivity {
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(content)
    || /\b(?:sk|gh[opsu]|xox[abprs]|glpat|npm|pypi)[-_][a-zA-Z0-9_-]{8,}\b/.test(content)
    || /\bAKIA[A-Z0-9]{12,}\b/.test(content)
    || /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i.test(content)
    || SECRET_KEY_VALUE_RE.test(content)
    || /(?:密钥|密码|私钥|访问令牌)\s*[：:=]\s*[A-Za-z0-9._~+/!@#$%^&*()-]{6,}/.test(content)
  ) {
    return 'secret';
  }
  if (
    /\b\d{3}-\d{2}-\d{4}\b/.test(content)
    || /\b(?:ssn|social security number|bank account number|credit card number)\s*[:=]/i.test(content)
    || /(?:身份证号?|银行卡号?|信用卡号?)\s*[：:=]?\s*\d{11,17}[\dXx]/.test(content)
    || /(?:医疗记录)\s*[：:=]/.test(content)
  ) {
    return 'regulated';
  }
  return /(?:家庭住址|家庭地址|我的生日|体检报告|病史|诊断结果|home address|date of birth|medical diagnosis)/i.test(content)
    ? 'personal'
    : 'normal';
}

export function redactSensitiveMemoryText(content: string): string {
  return content
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
    .replace(SECRET_KEY_VALUE_REDACT_RE, '$1$2[REDACTED]')
    .replace(/(密钥|密码|私钥|访问令牌)\s*([：:=])\s*[^\s，；]+/g, '$1$2[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|gh[opsu]|xox[abprs]|glpat|npm|pypi)[-_][a-zA-Z0-9_-]{8,}\b/g, '[REDACTED TOKEN]')
    .replace(/\bAKIA[A-Z0-9]{12,}\b/g, '[REDACTED ACCESS KEY]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED SSN]')
    .replace(/\b(ssn|social security number|bank account number|credit card number)\s*([:=])\s*['"]?[^\s,;]+['"]?/gi, '$1$2[REDACTED]')
    .replace(/(身份证号?|银行卡号?|信用卡号?)\s*[：:=]?\s*\d{11,17}[\dXx]/g, '$1=[REDACTED]')
    .replace(/(医疗记录)\s*([：:=])\s*[^\n]+/g, '$1$2[REDACTED]');
}

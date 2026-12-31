export type XopcBrowserInputPurpose =
  | 'account'
  | 'password'
  | 'new_password'
  | 'otp'
  | 'verification'
  | 'name'
  | 'phone'
  | 'email'
  | 'address'
  | 'id_number'
  | 'birth_date'
  | 'custom'
  | 'choice'
  | 'date';

export type XopcBrowserInputControl = 'text' | 'secret' | 'choice' | 'date';
export type XopcBrowserInputKeyboard = 'default' | 'number' | 'phone' | 'email' | 'url';
export type XopcBrowserInputCategory = 'credential' | 'personal_info';
export type XopcBrowserInputMode = 'form' | 'selection';
export type XopcBrowserInputFormStatus = 'init' | 'submitting' | 'filled' | 'invalid' | 'expired';
export type XopcBrowserInputFormOutcome = 'submitted' | 'not_filled' | 'stale' | 'cancelled';

export type XopcBrowserTakeoverKind = 'captcha' | 'login' | 'payment' | 'other';
export type XopcBrowserTakeoverPhase = 'pending' | 'controlling' | 'in_progress' | 'completed' | 'expired';
export type XopcBrowserTakeoverDriver = 'playwright' | 'desktop' | 'extension' | 'cdp' | 'remote' | 'device';

export interface XopcBrowserInputFieldDefinition {
  key: string;
  purpose: XopcBrowserInputPurpose;
  control: XopcBrowserInputControl;
  label: string;
  required: boolean;
  keyboard?: XopcBrowserInputKeyboard;
  maxLength?: number;
  options?: string[];
  prefill?: string;
}

export interface XopcBrowserInputPickedSummaryItem {
  label: string;
  hint: string;
  detail?: string;
}

export interface XopcBrowserInputFormView {
  formId: string;
  conversationId: string;
  runId: string;
  toolCallId: string;
  revision: number;
  title: string;
  message?: string;
  siteOrigin: string;
  siteHost: string;
  category: XopcBrowserInputCategory;
  mode: XopcBrowserInputMode;
  status: XopcBrowserInputFormStatus;
  outcome?: XopcBrowserInputFormOutcome;
  saveOffered: boolean;
  pickedSummary?: XopcBrowserInputPickedSummaryItem[];
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface XopcBrowserInputSavedAccountOption {
  itemId: string;
  revision: number;
  label: string;
  hint: string;
  hasTotp?: boolean;
  policy?: 'manual_only' | 'ask' | 'auto';
}

export interface XopcBrowserInputGenericCredentialOption {
  itemId: string;
  revision: number;
  title: string;
  accountHint?: string;
  website?: string;
  owner?: string;
  hasTotp?: boolean;
}

export interface XopcBrowserInputSelectionOption {
  optionId: string;
  hint: string;
  detail?: string;
  staged?: boolean;
}

export interface XopcBrowserInputSelectionPage {
  pageId: string;
  purpose: XopcBrowserInputPurpose;
  prompt: string;
  otherLabel: string;
  fieldKeys: string[];
  options: XopcBrowserInputSelectionOption[];
  staged?: XopcBrowserInputSelectionOption;
}

export interface XopcBrowserInputFormStartData {
  formId: string;
  revision: number;
  title: string;
  message?: string;
  siteOrigin: string;
  siteHost: string;
  category: XopcBrowserInputCategory;
  mode: XopcBrowserInputMode;
  saveOffered: boolean;
  sensitiveOrigin: boolean;
  expiresAt: number;
  fields: XopcBrowserInputFieldDefinition[];
  savedAccountsPrompt?: string;
  savedAccounts?: XopcBrowserInputSavedAccountOption[];
  vaultCredentials?: XopcBrowserInputGenericCredentialOption[];
  selectionIntro?: string;
  selectionPages?: XopcBrowserInputSelectionPage[];
}

export interface XopcBrowserTakeoverView {
  assistanceId: string;
  conversationId: string;
  runId: string;
  toolCallId: string;
  revision: number;
  kind: XopcBrowserTakeoverKind;
  title: string;
  message: string;
  amountText?: string;
  phase: XopcBrowserTakeoverPhase;
  site?: string;
  url?: string;
  driver?: XopcBrowserTakeoverDriver;
  browserSessionId: string;
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface XopcBrowserInteractionsPayload {
  inputForms: XopcBrowserInputFormView[];
  takeovers: XopcBrowserTakeoverView[];
}

export interface XopcBrowserInputSelectionChoice {
  pageId: string;
  optionId: string;
}

export interface XopcBrowserInputSubmitDirectPayload {
  mode: 'direct';
  values: Record<string, string>;
  saveToVault?: boolean;
}

export interface XopcBrowserInputSubmitSavedPayload {
  mode: 'saved';
  itemId: string;
  expectedRevision?: number;
  isTotp?: boolean;
}

export interface XopcBrowserInputSubmitBindPayload {
  mode: 'bind_credential';
  credentialId: string;
  expectedRevision?: number;
}

export interface XopcBrowserInputSubmitSelectionsPayload {
  mode: 'selections';
  selections: XopcBrowserInputSelectionChoice[];
}

export type XopcBrowserInputSubmitPayload =
  | XopcBrowserInputSubmitDirectPayload
  | XopcBrowserInputSubmitSavedPayload
  | XopcBrowserInputSubmitBindPayload
  | XopcBrowserInputSubmitSelectionsPayload;

export interface XopcBrowserInputSubmitFieldStatus {
  key: string;
  status: 'filled' | 'answered' | 'not_filled';
}

export interface XopcBrowserInputSubmitResponse {
  state: 'submitted' | 'not_filled' | 'stale';
  view: XopcBrowserInputFormView;
  fields: XopcBrowserInputSubmitFieldStatus[];
  pickerAnswers?: Record<string, string>;
}

export interface XopcBrowserInputStageResponse {
  pageId: string;
  optionId: string;
  hint: string;
}

export interface XopcBrowserTakeoverOpenResponse {
  takeover: XopcBrowserTakeoverView;
}

export interface XopcBrowserTakeoverDismissResponse {
  takeover: XopcBrowserTakeoverView | null;
}

export interface XopcBrowserTakeoverCompleteResponse {
  takeover: XopcBrowserTakeoverView;
}

export type XopcBrowserInputValidationCode =
  | 'required'
  | 'invalid_email'
  | 'invalid_date'
  | 'invalid_choice'
  | 'value_too_long'
  | 'invalid_chars';

export interface XopcBrowserInputFieldValidationResult {
  ok: boolean;
  code?: XopcBrowserInputValidationCode;
  message?: string;
}

export interface XopcBrowserInputValidationFieldLike {
  purpose: XopcBrowserInputPurpose;
  required?: boolean;
  maxLength?: number;
  options?: string[];
}

export class XopcBrowserInteractionApiError extends Error {
  code: string;
  status: number;
  fieldKey?: string;

  constructor(code: string, message: string, status: number, fieldKey?: string) {
    super(message);
    this.name = 'XopcBrowserInteractionApiError';
    this.code = code;
    this.status = status;
    this.fieldKey = fieldKey;
  }
}

interface XopcInteractionHttpErrorLike {
  status?: number;
  body?: string;
  message?: string;
}

interface XopcInteractionErrorObject {
  code?: string;
  message?: string;
}

interface XopcInteractionErrorEnvelope {
  ok?: boolean;
  code?: string;
  fieldKey?: string;
  error?: string | XopcInteractionErrorObject;
}

const SIMPLE_EMAIL_RE: RegExp = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_RE: RegExp = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const HEX_TABLE: string[] = [
  '0', '1', '2', '3', '4', '5', '6', '7',
  '8', '9', 'a', 'b', 'c', 'd', 'e', 'f',
];

export function isTerminalBrowserInputStatus(status: XopcBrowserInputFormStatus): boolean {
  return status === 'filled' || status === 'expired' || status === 'invalid';
}

export function isActiveBrowserTakeoverPhase(phase: XopcBrowserTakeoverPhase): boolean {
  return phase === 'pending' || phase === 'controlling' || phase === 'in_progress';
}

/**
 * Revision-guarded upsert for `browser_input_form` views.
 * Never overwrites a newer revision with a stale one.
 */
export function upsertBrowserInputForm(
  current: XopcBrowserInputFormView[],
  incoming: XopcBrowserInputFormView,
): XopcBrowserInputFormView[] {
  if (!incoming || !incoming.formId) return current;
  const index = current.findIndex((item: XopcBrowserInputFormView): boolean => item.formId === incoming.formId);
  if (index < 0) {
    return current.concat([incoming]);
  }
  const existing = current[index];
  if (existing.revision > incoming.revision) {
    return current;
  }
  if (existing.phase === 'completed' && incoming.phase !== 'completed' && incoming.phase !== 'expired') {
    return current;
  }
  const next = current.slice();
  next[index] = incoming;
  return next;
}

/**
 * Revision-guarded upsert for `browser_takeover` views.
 * Never overwrites a newer revision with a stale one.
 */
export function upsertBrowserTakeover(
  current: XopcBrowserTakeoverView[],
  incoming: XopcBrowserTakeoverView,
): XopcBrowserTakeoverView[] {
  if (!incoming || !incoming.assistanceId) return current;
  const index = current.findIndex((item: XopcBrowserTakeoverView): boolean => item.assistanceId === incoming.assistanceId);
  if (index < 0) {
    return current.concat([incoming]);
  }
  const existing = current[index];
  if (existing.revision > incoming.revision) {
    return current;
  }
  if (existing.phase === 'completed' && incoming.phase !== 'completed' && incoming.phase !== 'expired') {
    return current;
  }
  const next = current.slice();
  next[index] = incoming;
  return next;
}

/**
 * Shared client + server validation for `browser_request_input` field values.
 * Preserves whitespace on `account`, `password`, and `new_password`.
 */
export function validateBrowserInputFieldValue(
  field: XopcBrowserInputValidationFieldLike,
  rawValue: string,
): XopcBrowserInputFieldValidationResult {
  if (typeof rawValue !== 'string' || rawValue.includes('\0')) {
    return { ok: false, code: 'invalid_chars', message: 'Input contains invalid characters.' };
  }
  const preserveWhitespace = field.purpose === 'password'
    || field.purpose === 'new_password'
    || field.purpose === 'account';
  const effective = preserveWhitespace ? rawValue : rawValue.trim();

  if (effective.length === 0) {
    if (field.required === false) return { ok: true };
    return { ok: false, code: 'required', message: 'This field is required.' };
  }

  if (rawValue.length > 4096) {
    return { ok: false, code: 'value_too_long', message: 'Value exceeds the maximum length of 4096 characters.' };
  }
  if (field.maxLength !== undefined && rawValue.length > field.maxLength) {
    return {
      ok: false,
      code: 'value_too_long',
      message: 'Value exceeds the maximum length of ' + field.maxLength.toString() + ' characters.',
    };
  }

  if (field.purpose === 'email') {
    const trimmed = rawValue.trim();
    const parts = trimmed.split('@');
    const domain = parts.length === 2 ? parts[1] : '';
    if (
      parts.length !== 2
      || !SIMPLE_EMAIL_RE.test(trimmed)
      || trimmed !== rawValue
      || /[\r\n\s]/.test(trimmed)
      || domain.startsWith('.')
      || domain.endsWith('.')
      || domain.includes('..')
    ) {
      return { ok: false, code: 'invalid_email', message: 'Enter a valid email address.' };
    }
  }

  if (field.purpose === 'date') {
    const trimmed = rawValue.trim();
    if (!ISO_DATE_RE.test(trimmed)) {
      return { ok: false, code: 'invalid_date', message: 'Enter a valid date (YYYY-MM-DD).' };
    }
  }

  if (field.purpose === 'choice') {
    if (!field.options || !field.options.includes(rawValue)) {
      return { ok: false, code: 'invalid_choice', message: 'Select one of the available options.' };
    }
  }

  return { ok: true };
}

export function localizedBrowserInputValidationError(
  code?: XopcBrowserInputValidationCode,
  zh: boolean = true,
  fallback?: string,
): string {
  switch (code) {
    case 'required':
      return zh ? '请填写此项。' : 'This field is required.';
    case 'invalid_email':
      return zh ? '请输入有效的电子邮箱地址。' : 'Enter a valid email address.';
    case 'invalid_date':
      return zh ? '请输入有效的日期 (YYYY-MM-DD)。' : 'Enter a valid date (YYYY-MM-DD).';
    case 'invalid_choice':
      return zh ? '请从可选项中选择。' : 'Select one of the available options.';
    case 'value_too_long':
      return zh ? '输入内容超出长度限制。' : 'Input exceeds the maximum length.';
    case 'invalid_chars':
      return zh ? '输入包含无效字符。' : 'Input contains invalid characters.';
    default:
      return fallback || (zh ? '输入格式无效。' : 'Invalid input.');
  }
}

/**
 * Generates an RFC 4122 UUID v4 string for `Idempotency-Key` headers.
 */
export function generateUuidV4(): string {
  const bytes: number[] = [];
  for (let i = 0; i < 16; i++) {
    bytes.push(Math.floor(Math.random() * 256) & 0xff);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  let out = '';
  for (let i = 0; i < 16; i++) {
    if (i === 4 || i === 6 || i === 8 || i === 10) out += '-';
    const b = bytes[i];
    out += HEX_TABLE[(b >> 4) & 0x0f] + HEX_TABLE[b & 0x0f];
  }
  return out;
}

export function browserInputValuesFromMap(source: Map<string, string>): Record<string, string> {
  const pairs: string[] = [];
  source.forEach((value: string, key: string): void => {
    pairs.push(JSON.stringify(key) + ':' + JSON.stringify(value));
  });
  if (pairs.length === 0) return {};
  return JSON.parse('{' + pairs.join(',') + '}') as Record<string, string>;
}

export function parseBrowserInteractionApiError(error: Error): XopcBrowserInteractionApiError | undefined {
  if (error instanceof XopcBrowserInteractionApiError) return error;
  const httpLike = error as XopcInteractionHttpErrorLike;
  const status = typeof httpLike.status === 'number' ? httpLike.status : 0;
  if (typeof httpLike.body === 'string' && httpLike.body.trim().length > 0) {
    try {
      const parsed = JSON.parse(httpLike.body) as XopcInteractionErrorEnvelope;
      let code = typeof parsed.code === 'string' ? parsed.code : '';
      let message = '';
      if (typeof parsed.error === 'string') {
        message = parsed.error;
      } else if (parsed.error && typeof parsed.error === 'object') {
        if (!code && typeof parsed.error.code === 'string') code = parsed.error.code;
        if (typeof parsed.error.message === 'string') message = parsed.error.message;
      }
      const fieldKey = typeof parsed.fieldKey === 'string' ? parsed.fieldKey : undefined;
      if (code || message) {
        return new XopcBrowserInteractionApiError(
          code || 'REQUEST_FAILED',
          message || (code || ('HTTP_' + status.toString())),
          status,
          fieldKey,
        );
      }
    } catch (_) {
      // Fall through when error body is not JSON.
    }
  }
  return undefined;
}

export function formatBrowserInteractionError(error: Error, zh: boolean = true): string {
  const apiErr = parseBrowserInteractionApiError(error);
  if (apiErr) {
    if (
      apiErr.code === 'STALE_REF'
      || apiErr.code === 'FORM_EXPIRED'
      || apiErr.code === 'FORM_CLOSED'
      || apiErr.code === 'FORM_STALE'
      || apiErr.code === 'FORM_NOT_FOUND'
      || apiErr.status === 410
    ) {
      return zh
        ? '页面已变化或表单已过期，请让助手重试。'
        : 'The page changed or this request expired. Ask your assistant to retry.';
    }
    if (
      apiErr.code === 'VAULT_REVISION_CONFLICT'
      || apiErr.code === 'SAVED_ACCOUNT_UNAVAILABLE'
      || apiErr.code === 'SAVED_DETAIL_UNAVAILABLE'
    ) {
      return zh
        ? '保险箱中的条目已更新或被删除，请重新选择。'
        : 'That Vault entry changed or was removed. Please select again.';
    }
    if (apiErr.code === 'HUMAN_CONTROL_ACTIVE' || apiErr.code === 'SESSION_BUSY') {
      return zh
        ? '当前页面正在被手动操作或繁忙，请稍后再试。'
        : 'The browser page is busy or currently under manual control. Try again shortly.';
    }
    if (apiErr.code === 'TAKEOVER_CLOSED' || apiErr.code === 'TAKEOVER_NOT_FOUND') {
      return zh
        ? '该接管请求已结束或失效。'
        : 'This takeover request is no longer active.';
    }
    if (apiErr.code === 'VALUE_TOO_LONG') {
      return zh ? '输入内容超出长度限制。' : 'Input exceeds the maximum length.';
    }
    if (apiErr.message && !apiErr.message.startsWith('HTTP_')) {
      return apiErr.message;
    }
  }
  const msg = error.message?.trim() ?? '';
  if (msg && !msg.startsWith('HTTP_')) return msg;
  return zh ? '操作失败，请稍后重试。' : 'Action failed. Please try again.';
}

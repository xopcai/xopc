import { randomBytes, timingSafeEqual } from 'node:crypto';

export type SecureFormFieldPurpose =
  | 'username'
  | 'password'
  | 'new_password'
  | 'otp'
  | 'verification'
  | 'email'
  | 'phone'
  | 'id_number'
  | 'card'
  | 'custom';

export interface SecureFormFieldSpec {
  ref: string;
  purpose: SecureFormFieldPurpose;
  label?: string;
  prefill?: string;
  maxLength?: number;
  required?: boolean;
}

export interface IssuedSecureFormField {
  ref: string;
  handle: string;
  purpose: SecureFormFieldPurpose;
  label?: string;
  maxLength: number;
  required: boolean;
}

export interface IssuedSecureForm {
  formId: string;
  fillToken: string;
  sessionId: string;
  origin: string;
  documentUrl: string;
  scriptExecuted: boolean;
  fields: IssuedSecureFormField[];
  submitHandle?: string;
  submitRef?: string;
  createdAtMs: number;
  expiresAtMs: number;
  used: boolean;
  stale: boolean;
  recordedOperation?: {
    operationId: string;
    stage: 'not_started' | 'filled' | 'submitted';
  };
}

export type SecureFormValidationErrorCode =
  | 'FORM_TOKEN_INVALID'
  | 'FORM_STALE'
  | 'FORM_REQUEST_INVALID'
  | 'INVALID_EMAIL'
  | 'VALUE_TOO_LONG'
  | 'MISSING_REQUIRED_FIELD';

export class SecureFormError extends Error {
  constructor(
    readonly code: SecureFormValidationErrorCode,
    message: string,
    readonly fieldHandle?: string,
  ) {
    super(message);
    this.name = 'SecureFormError';
  }
}

const MAX_FORM_FIELDS = 8;
const MAX_VALUE_LENGTH = 4096;
const DEFAULT_FORM_TTL_MS = 30 * 60 * 1000;
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function randomPrefixedToken(prefix: string, bytes: number): string {
  return `${prefix}${randomBytes(bytes).toString('base64url')}`;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Validate a single secure-form value before touching the page.
 * Enforces NUL-byte, length, and purpose-specific syntax constraints (e.g. email)
 * without ever echoing the raw secret in error messages.
 */
export function validateSecureFormFieldValue(
  purpose: SecureFormFieldPurpose,
  value: string,
  maxLength = -1,
  fieldHandle?: string,
): void {
  if (value.includes('\0')) {
    throw new SecureFormError('FORM_REQUEST_INVALID', 'Field value contains an invalid NUL character.', fieldHandle);
  }
  if (value.length > MAX_VALUE_LENGTH) {
    throw new SecureFormError('VALUE_TOO_LONG', 'Field value exceeds maximum allowed length.', fieldHandle);
  }
  if (maxLength > 0 && value.length > maxLength) {
    throw new SecureFormError('VALUE_TOO_LONG', `Field value exceeds control maxLength (${maxLength}).`, fieldHandle);
  }
  if (purpose === 'email') {
    const trimmed = value.trim();
    if (!trimmed || /\s/.test(trimmed) || !BASIC_EMAIL_RE.test(trimmed)) {
      throw new SecureFormError('INVALID_EMAIL', 'Please enter a valid email address.', fieldHandle);
    }
  }
}

/**
 * Manages single-use, document-bound generic secure forms (beyond login/OTP:
 * email, phone, identity verification, bank card details, and custom fields).
 */
export class SecureFormManager {
  private readonly activeBySession = new Map<string, IssuedSecureForm>();

  issue(params: {
    sessionId: string;
    origin: string;
    documentUrl: string;
    scriptExecuted?: boolean;
    fields: readonly SecureFormFieldSpec[];
    submitRef?: string;
    nowMs?: number;
    ttlMs?: number;
  }): IssuedSecureForm {
    if (params.fields.length === 0 || params.fields.length > MAX_FORM_FIELDS) {
      throw new SecureFormError(
        'FORM_REQUEST_INVALID',
        `Secure form requires between 1 and ${MAX_FORM_FIELDS} fields.`,
      );
    }
    const nowMs = params.nowMs ?? Date.now();
    const ttlMs = params.ttlMs ?? DEFAULT_FORM_TTL_MS;

    // Deduplicate identical refs onto the same opaque handle.
    const handleByRef = new Map<string, string>();
    const issuedFields: IssuedSecureFormField[] = params.fields.map((field) => {
      const ref = field.ref.trim();
      if (!ref) {
        throw new SecureFormError('FORM_REQUEST_INVALID', 'Each secure form field requires a non-empty ref.');
      }
      let handle = handleByRef.get(ref);
      if (!handle) {
        handle = randomPrefixedToken('h_', 24);
        handleByRef.set(ref, handle);
      }
      return {
        ref,
        handle,
        purpose: field.purpose,
        ...(field.label ? { label: field.label.trim().slice(0, 80) } : {}),
        maxLength: typeof field.maxLength === 'number' && field.maxLength > 0 ? field.maxLength : -1,
        required: field.required !== false,
      };
    });

    const scriptExecuted = Boolean(params.scriptExecuted);
    const form: IssuedSecureForm = {
      formId: randomPrefixedToken('sf_', 16),
      fillToken: randomPrefixedToken('ft_', 32),
      sessionId: params.sessionId,
      origin: params.origin,
      documentUrl: params.documentUrl,
      scriptExecuted,
      fields: issuedFields,
      ...(params.submitRef?.trim()
        ? { submitRef: params.submitRef.trim(), submitHandle: randomPrefixedToken('h_', 24) }
        : {}),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      used: false,
      stale: scriptExecuted,
    };

    // Issuing a new form invalidates any previous form on the same session.
    this.activeBySession.set(params.sessionId, form);
    return form;
  }

  markSessionStale(sessionId: string): void {
    const form = this.activeBySession.get(sessionId);
    if (form) form.stale = true;
  }

  getActive(sessionId: string): IssuedSecureForm | undefined {
    return this.activeBySession.get(sessionId);
  }

  /**
   * Validate a fill request against token, staleness, idempotency, origin/document binding,
   * and per-field syntax rules. Returns the resolved `{ ref, value }` pairs ready for isolated fill.
   */
  prepareFill(params: {
    sessionId: string;
    fillToken: string;
    operationId: string;
    currentOrigin: string;
    currentDocumentUrl: string;
    valuesByHandle: ReadonlyArray<{ handle: string; value: string }>;
    submitHandle?: string;
    nowMs?: number;
  }):
    | { replay: true; stage: 'not_started' | 'filled' | 'submitted' }
    | {
        replay: false;
        resolvedFields: Array<{ ref: string; handle: string; purpose: SecureFormFieldPurpose; value: string }>;
        submitRef?: string;
      } {
    const nowMs = params.nowMs ?? Date.now();
    const form = this.activeBySession.get(params.sessionId);
    if (!form || !params.fillToken || !constantTimeEquals(form.fillToken, params.fillToken)) {
      throw new SecureFormError('FORM_TOKEN_INVALID', 'Invalid or missing secure form token.');
    }
    const opId = params.operationId.trim();
    if (!opId) {
      throw new SecureFormError('FORM_REQUEST_INVALID', 'operationId is required for secure form fill.');
    }
    if (form.recordedOperation?.operationId === opId) {
      return { replay: true, stage: form.recordedOperation.stage };
    }
    if (form.used || form.stale || form.scriptExecuted || nowMs >= form.expiresAtMs) {
      throw new SecureFormError('FORM_STALE', 'Secure form is already used, expired, or stale.');
    }
    if (params.currentOrigin !== form.origin || params.currentDocumentUrl !== form.documentUrl) {
      form.stale = true;
      throw new SecureFormError('FORM_STALE', 'Page navigated away since secure form was issued.');
    }
    if (params.valuesByHandle.length === 0 || params.valuesByHandle.length > MAX_FORM_FIELDS) {
      throw new SecureFormError('FORM_REQUEST_INVALID', 'Invalid number of secure form field values.');
    }

    const fieldByHandle = new Map(form.fields.map((f) => [f.handle, f]));
    const seenHandles = new Set<string>();
    const resolvedFields: Array<{ ref: string; handle: string; purpose: SecureFormFieldPurpose; value: string }> = [];

    for (const item of params.valuesByHandle) {
      if (seenHandles.has(item.handle)) {
        throw new SecureFormError('FORM_STALE', 'Duplicate field handle in secure form request.', item.handle);
      }
      seenHandles.add(item.handle);
      const spec = fieldByHandle.get(item.handle);
      if (!spec) {
        throw new SecureFormError('FORM_STALE', 'Field handle does not belong to this secure form.', item.handle);
      }
      if (!item.value) {
        throw new SecureFormError('FORM_REQUEST_INVALID', 'Field value cannot be empty.', item.handle);
      }
      validateSecureFormFieldValue(spec.purpose, item.value, spec.maxLength, item.handle);
      resolvedFields.push({
        ref: spec.ref,
        handle: spec.handle,
        purpose: spec.purpose,
        value: item.value,
      });
    }

    for (const spec of form.fields) {
      if (spec.required && !seenHandles.has(spec.handle)) {
        throw new SecureFormError('MISSING_REQUIRED_FIELD', 'A required secure form field was omitted.', spec.handle);
      }
    }

    let submitRef: string | undefined;
    if (params.submitHandle) {
      if (!form.submitHandle || !constantTimeEquals(form.submitHandle, params.submitHandle)) {
        throw new SecureFormError('FORM_STALE', 'Submit handle does not belong to this secure form.');
      }
      submitRef = form.submitRef;
    }

    form.used = true;
    form.recordedOperation = { operationId: opId, stage: 'not_started' };
    return { replay: false, resolvedFields, submitRef };
  }

  recordFillOutcome(sessionId: string, operationId: string, stage: 'not_started' | 'filled' | 'submitted'): void {
    const form = this.activeBySession.get(sessionId);
    if (form && form.recordedOperation?.operationId === operationId) {
      form.recordedOperation.stage = stage;
    }
  }

  clear(sessionId?: string): void {
    if (sessionId) {
      this.activeBySession.delete(sessionId);
    } else {
      this.activeBySession.clear();
    }
  }
}

/**
 * Self-contained isolated-world script to fill arbitrary origin-bound form controls
 * by CSS selector / data-ref while forcing `autocomplete="off"` on every touched control.
 */
export function secureFormFillScript(
  origin: string,
  entries: ReadonlyArray<{ selector: string; value: string }>,
): string {
  const expr = `((payload) => {
    if (location.origin !== payload.origin) {
      return { ok: false, filledCount: 0 };
    }
    const setControlValue = (el, val) => {
      if (!el || el.disabled || el.readOnly) return false;
      const win = el.ownerDocument?.defaultView || window;
      const tag = (el.tagName || '').toUpperCase();
      const proto = tag === 'TEXTAREA'
        ? (win.HTMLTextAreaElement || HTMLTextAreaElement).prototype
        : (win.HTMLInputElement || HTMLInputElement).prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (!setter) return false;
      try { el.setAttribute('autocomplete', 'off'); } catch {}
      const Evt = win.Event || Event;
      setter.call(el, val);
      el.dispatchEvent(new Evt('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Evt('change', { bubbles: true, composed: true }));
      return true;
    };
    let filledCount = 0;
    for (const item of payload.entries) {
      const target = document.querySelector(item.selector);
      if (setControlValue(target, item.value)) filledCount += 1;
    }
    return { ok: filledCount === payload.entries.length, filledCount };
  })`;
  return `${expr}(${JSON.stringify({ origin, entries })})`;
}

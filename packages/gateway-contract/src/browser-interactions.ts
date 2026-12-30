import { z } from 'zod';

import type { BrowserActivityDriver } from './browser-activity.js';

export const BROWSER_INPUT_PURPOSES = [
  'account',
  'password',
  'new_password',
  'otp',
  'verification',
  'name',
  'phone',
  'email',
  'address',
  'id_number',
  'birth_date',
  'custom',
  'choice',
  'date',
] as const;

export const BrowserInputPurposeSchema = z.enum(BROWSER_INPUT_PURPOSES);
export type BrowserInputPurpose = z.infer<typeof BrowserInputPurposeSchema>;

export const BrowserInputControlSchema = z.enum(['text', 'secret', 'choice', 'date']);
export type BrowserInputControl = z.infer<typeof BrowserInputControlSchema>;

export const BrowserInputKeyboardSchema = z.enum(['default', 'number', 'phone', 'email', 'url']);
export type BrowserInputKeyboard = z.infer<typeof BrowserInputKeyboardSchema>;

export const BrowserInputCategorySchema = z.enum(['credential', 'personal_info']);
export type BrowserInputCategory = z.infer<typeof BrowserInputCategorySchema>;

export const BrowserInputModeSchema = z.enum(['form', 'selection']);
export type BrowserInputMode = z.infer<typeof BrowserInputModeSchema>;

export const BrowserInputFormStatusSchema = z.enum(['init', 'submitting', 'filled', 'invalid', 'expired']);
export type BrowserInputFormStatus = z.infer<typeof BrowserInputFormStatusSchema>;

export const BrowserInputFormOutcomeSchema = z.enum(['submitted', 'not_filled', 'stale', 'cancelled']);
export type BrowserInputFormOutcome = z.infer<typeof BrowserInputFormOutcomeSchema>;

export const BrowserInputFieldDefinitionSchema = z.object({
  key: z.string().min(1).max(32),
  purpose: BrowserInputPurposeSchema,
  control: BrowserInputControlSchema,
  label: z.string().min(1).max(60),
  required: z.boolean(),
  keyboard: BrowserInputKeyboardSchema.optional(),
  maxLength: z.number().int().positive().max(4096).optional(),
  options: z.array(z.string().min(1).max(60)).min(2).max(12).optional(),
  /** Only populated for non-secret account prefills; never for passwords or OTPs. */
  prefill: z.string().max(320).optional(),
});
export type BrowserInputFieldDefinition = z.infer<typeof BrowserInputFieldDefinitionSchema>;

export const BrowserInputPickedSummaryItemSchema = z.object({
  label: z.string().min(1).max(80),
  hint: z.string().min(1).max(200),
  detail: z.string().max(120).optional(),
});
export type BrowserInputPickedSummaryItem = z.infer<typeof BrowserInputPickedSummaryItemSchema>;

export const BrowserInputFormViewSchema = z.object({
  formId: z.string().min(1).max(160),
  conversationId: z.string().min(1).max(160),
  runId: z.string().min(1).max(160),
  toolCallId: z.string().min(1).max(160),
  revision: z.number().int().positive(),
  title: z.string().min(1).max(120),
  message: z.string().max(400).optional(),
  siteOrigin: z.string().min(1).max(256),
  siteHost: z.string().min(1).max(256),
  category: BrowserInputCategorySchema,
  mode: BrowserInputModeSchema,
  status: BrowserInputFormStatusSchema,
  outcome: BrowserInputFormOutcomeSchema.optional(),
  saveOffered: z.boolean(),
  pickedSummary: z.array(BrowserInputPickedSummaryItemSchema).max(8).optional(),
  expiresAt: z.number().int().positive(),
  createdAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
});
export type BrowserInputFormView = z.infer<typeof BrowserInputFormViewSchema>;

export const BrowserTakeoverKindSchema = z.enum(['captcha', 'login', 'payment', 'other']);
export type BrowserTakeoverKind = z.infer<typeof BrowserTakeoverKindSchema>;

export const BrowserTakeoverPhaseSchema = z.enum(['pending', 'controlling', 'in_progress', 'completed', 'expired']);
export type BrowserTakeoverPhase = z.infer<typeof BrowserTakeoverPhaseSchema>;

export const BrowserTakeoverViewSchema = z.object({
  assistanceId: z.string().min(1).max(160),
  conversationId: z.string().min(1).max(160),
  runId: z.string().min(1).max(160),
  toolCallId: z.string().min(1).max(160),
  revision: z.number().int().positive(),
  kind: BrowserTakeoverKindSchema,
  title: z.string().min(1).max(120),
  message: z.string().min(1).max(400),
  amountText: z.string().max(32).optional(),
  phase: BrowserTakeoverPhaseSchema,
  site: z.string().max(256).optional(),
  url: z.string().max(2048).optional(),
  driver: z.enum(['playwright', 'desktop', 'extension', 'cdp', 'remote', 'device']).optional() as z.ZodOptional<z.ZodType<BrowserActivityDriver>>,
  browserSessionId: z.string().min(1).max(160),
  expiresAt: z.number().int().positive(),
  createdAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
});
export type BrowserTakeoverView = z.infer<typeof BrowserTakeoverViewSchema>;

export const BROWSER_VAULT_PERSONAL_DETAIL_KINDS = [
  'name',
  'phone',
  'email',
  'address',
  'id_number',
  'birth_date',
  'custom',
] as const;

export const BrowserVaultPersonalDetailKindSchema = z.enum(BROWSER_VAULT_PERSONAL_DETAIL_KINDS);
export type BrowserVaultPersonalDetailKind = z.infer<typeof BrowserVaultPersonalDetailKindSchema>;

export const BrowserVaultItemKindSchema = z.enum(['login', 'credential', 'personal_info']);
export type BrowserVaultItemKind = z.infer<typeof BrowserVaultItemKindSchema>;

export const BrowserInputSavedAccountOptionSchema = z.object({
  itemId: z.string().min(1).max(120),
  revision: z.number().int().positive(),
  label: z.string().min(1).max(120),
  hint: z.string().min(1).max(200),
  hasTotp: z.boolean().optional(),
  policy: z.enum(['manual_only', 'ask', 'auto']).optional(),
});
export type BrowserInputSavedAccountOption = z.infer<typeof BrowserInputSavedAccountOptionSchema>;

export const BrowserInputGenericCredentialOptionSchema = z.object({
  itemId: z.string().min(1).max(120),
  revision: z.number().int().positive(),
  title: z.string().min(1).max(120),
  accountHint: z.string().max(200).optional(),
  website: z.string().max(256).optional(),
  owner: z.string().max(32).optional(),
  hasTotp: z.boolean().optional(),
});
export type BrowserInputGenericCredentialOption = z.infer<typeof BrowserInputGenericCredentialOptionSchema>;

export const BrowserInputSelectionOptionSchema = z.object({
  optionId: z.string().min(1).max(160),
  hint: z.string().min(1).max(240),
  detail: z.string().max(120).optional(),
  staged: z.boolean().optional(),
});
export type BrowserInputSelectionOption = z.infer<typeof BrowserInputSelectionOptionSchema>;

export const BrowserInputSelectionPageSchema = z.object({
  pageId: z.string().min(1).max(64),
  purpose: BrowserInputPurposeSchema,
  prompt: z.string().min(1).max(200),
  otherLabel: z.string().min(1).max(80),
  fieldKeys: z.array(z.string().min(1).max(32)).min(1).max(4),
  options: z.array(BrowserInputSelectionOptionSchema).max(20),
  staged: BrowserInputSelectionOptionSchema.optional(),
});
export type BrowserInputSelectionPage = z.infer<typeof BrowserInputSelectionPageSchema>;

export const BrowserInputFormStartDataSchema = z.object({
  formId: z.string().min(1).max(160),
  revision: z.number().int().positive(),
  title: z.string().min(1).max(120),
  message: z.string().max(400).optional(),
  siteOrigin: z.string().min(1).max(256),
  siteHost: z.string().min(1).max(256),
  category: BrowserInputCategorySchema,
  mode: BrowserInputModeSchema,
  saveOffered: z.boolean(),
  sensitiveOrigin: z.boolean(),
  expiresAt: z.number().int().positive(),
  fields: z.array(BrowserInputFieldDefinitionSchema).min(1).max(8),
  savedAccountsPrompt: z.string().max(240).optional(),
  savedAccounts: z.array(BrowserInputSavedAccountOptionSchema).max(10).optional(),
  vaultCredentials: z.array(BrowserInputGenericCredentialOptionSchema).max(10).optional(),
  selectionIntro: z.string().max(240).optional(),
  selectionPages: z.array(BrowserInputSelectionPageSchema).max(8).optional(),
});
export type BrowserInputFormStartData = z.infer<typeof BrowserInputFormStartDataSchema>;

const CREDENTIAL_PURPOSES = new Set<BrowserInputPurpose>([
  'account',
  'password',
  'new_password',
  'otp',
  'verification',
]);

const SAVEABLE_PERSONAL_PURPOSES = new Set<BrowserInputPurpose>([
  'name',
  'phone',
  'email',
  'address',
]);

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

export function classifyBrowserInputCategory(purposes: readonly BrowserInputPurpose[]): BrowserInputCategory {
  return purposes.some((purpose) => CREDENTIAL_PURPOSES.has(purpose)) ? 'credential' : 'personal_info';
}

export function isBrowserInputSaveOffered(fields: readonly { purpose: BrowserInputPurpose }[]): boolean {
  if (fields.length === 0) return false;
  const purposes = fields.map((f) => f.purpose);
  if (purposes.includes('otp') || purposes.includes('verification')) return false;
  const hasPassword = purposes.includes('password') || purposes.includes('new_password');
  const hasAccount = purposes.includes('account');
  if (hasPassword && hasAccount) return true;
  if (purposes.every((p) => SAVEABLE_PERSONAL_PURPOSES.has(p))) return true;
  return false;
}

export function defaultControlForPurpose(purpose: BrowserInputPurpose): BrowserInputControl {
  if (purpose === 'password' || purpose === 'new_password') return 'secret';
  if (purpose === 'choice') return 'choice';
  if (purpose === 'date') return 'date';
  return 'text';
}

export function defaultKeyboardForPurpose(purpose: BrowserInputPurpose): BrowserInputKeyboard | undefined {
  switch (purpose) {
    case 'otp':
      return 'number';
    case 'phone':
      return 'phone';
    case 'email':
      return 'email';
    case 'password':
    case 'new_password':
    case 'choice':
    case 'date':
      return undefined;
    default:
      return 'default';
  }
}

export interface BrowserInputFieldValidationResult {
  ok: boolean;
  code?: 'required' | 'invalid_email' | 'invalid_date' | 'invalid_choice' | 'value_too_long' | 'invalid_chars';
  message?: string;
}

/**
 * Shared client + server validation for `browser_request_input` field values.
 * Never trims `account`, `password`, or `new_password` because whitespace may be significant.
 */
export function validateBrowserInputFieldValue(
  field: {
    purpose: BrowserInputPurpose;
    required?: boolean;
    maxLength?: number;
    options?: readonly string[];
  },
  rawValue: string,
): BrowserInputFieldValidationResult {
  if (typeof rawValue !== 'string' || rawValue.includes('\0')) {
    return { ok: false, code: 'invalid_chars', message: 'Input contains invalid characters.' };
  }
  const preserveWhitespace = field.purpose === 'password' || field.purpose === 'new_password' || field.purpose === 'account';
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
      message: `Value exceeds the maximum length of ${field.maxLength} characters.`,
    };
  }

  if (field.purpose === 'email') {
    const trimmed = rawValue.trim();
    const parts = trimmed.split('@');
    if (
      parts.length !== 2
      || !SIMPLE_EMAIL_RE.test(trimmed)
      || trimmed !== rawValue
      || /[\r\n\s]/.test(trimmed)
      || parts[1]!.startsWith('.')
      || parts[1]!.endsWith('.')
      || parts[1]!.includes('..')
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

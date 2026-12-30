import { randomBytes, randomUUID } from 'node:crypto';
import {
  classifyBrowserInputCategory,
  defaultControlForPurpose,
  defaultKeyboardForPurpose,
  isBrowserInputSaveOffered,
  isSensitiveFinancialOrigin,
  validateBrowserInputFieldValue,
  type BrowserInputCategory,
  type BrowserInputFieldDefinition,
  type BrowserInputFormOutcome,
  type BrowserInputFormStartData,
  type BrowserInputFormStatus,
  type BrowserInputFormView,
  type BrowserInputGenericCredentialOption,
  type BrowserInputMode,
  type BrowserInputPickedSummaryItem,
  type BrowserInputPurpose,
  type BrowserInputSavedAccountOption,
  type BrowserInputSelectionOption,
  type BrowserInputSelectionPage,
  type BrowserVaultPersonalDetailKind,
} from '@xopcai/gateway-contract';

import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import {
  findSessionInputByRunId,
  insertSessionInput,
} from '../storage/sqlite/session-input-repository.js';
import { browserDelegateContext } from './subagent-registry.js';
import {
  maskPersonalInfoValue,
  maskVaultUsername,
  type BrowserVaultService,
} from './vault/browser-vault.js';

const DEFAULT_FORM_TTL_MS = 30 * 60_000;

export class BrowserInputFormError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = 'BrowserInputFormError';
  }
}

export interface BrowserInputFormRecord {
  formId: string;
  conversationId: string;
  transcriptId: string;
  originRunId: string;
  toolCallId: string;
  browserSessionId: string;
  siteOrigin: string;
  siteHost: string;
  title: string;
  message?: string;
  category: BrowserInputCategory;
  mode: BrowserInputMode;
  saveOffered: boolean;
  fields: BrowserInputFieldDefinition[];
  preferOwner?: string;
  forSomeoneElse: boolean;
  status: BrowserInputFormStatus;
  outcome?: BrowserInputFormOutcome;
  pickedSummary?: BrowserInputPickedSummaryItem[];
  idempotencyKey?: string;
  revision: number;
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

interface StagedPageSecret {
  optionId: string;
  values: Record<string, string>;
  saveToVault: boolean;
  hint: string;
}

export interface BrowserInputFormRuntimeMemory {
  fillToken: string;
  fieldHandles: Map<string, string>;
  submitHandle?: string;
  resumeId?: string;
  browserTarget?: 'builtin' | 'chrome';
  toolSurface?: 'browser' | 'mcp';
  stagedPages: Map<string, StagedPageSecret>;
  idempotentReplies: Map<string, BrowserInputFormSubmitOutcome>;
  terminalAtMs?: number;
}

export interface BrowserInputFormSubmitOutcome {
  state: 'submitted' | 'not_filled' | 'stale';
  view: BrowserInputFormView;
  fields: Array<{ key: string; status: 'filled' | 'answered' | 'not_filled' }>;
  pickerAnswers?: Record<string, string>;
}

const formMemories = new Map<string, BrowserInputFormRuntimeMemory>();
const TERMINAL_REPLY_RETENTION_MS = 5 * 60_000;

function pruneExpiredFormMemories(nowMs = Date.now()): void {
  for (const [id, mem] of formMemories.entries()) {
    if (mem.terminalAtMs !== undefined && nowMs - mem.terminalAtMs >= TERMINAL_REPLY_RETENTION_MS) {
      mem.idempotentReplies.clear();
      formMemories.delete(id);
    }
  }
}

function toFormView(row: BrowserInputFormRecord, nowMs = Date.now()): BrowserInputFormView {
  const effectiveStatus: BrowserInputFormStatus =
    row.status === 'init' && nowMs >= row.expiresAt ? 'expired' : row.status;
  return {
    formId: row.formId,
    conversationId: row.conversationId,
    runId: row.originRunId,
    toolCallId: row.toolCallId,
    revision: row.revision,
    title: row.title,
    ...(row.message ? { message: row.message } : {}),
    siteOrigin: row.siteOrigin,
    siteHost: row.siteHost,
    category: row.category,
    mode: row.mode,
    status: effectiveStatus,
    ...(row.outcome ? { outcome: row.outcome } : {}),
    saveOffered: row.saveOffered,
    ...(row.pickedSummary?.length ? { pickedSummary: row.pickedSummary } : {}),
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

interface RawFormRow {
  form_id: string;
  conversation_id: string;
  transcript_id: string;
  origin_run_id: string;
  tool_call_id: string;
  browser_session_id: string;
  site_origin: string;
  site_host: string;
  title: string;
  message: string | null;
  category: BrowserInputCategory;
  mode: BrowserInputMode;
  save_offered: number;
  fields_json: string;
  prefer_owner: string | null;
  for_someone_else: number;
  status: BrowserInputFormStatus;
  outcome: BrowserInputFormOutcome | null;
  picked_summary_json: string | null;
  idempotency_key: string | null;
  revision: number;
  expires_at_ms: number;
  created_at_ms: number;
  updated_at_ms: number;
}

function hydrateRow(raw: RawFormRow): BrowserInputFormRecord {
  return {
    formId: raw.form_id,
    conversationId: raw.conversation_id,
    transcriptId: raw.transcript_id,
    originRunId: raw.origin_run_id,
    toolCallId: raw.tool_call_id,
    browserSessionId: raw.browser_session_id,
    siteOrigin: raw.site_origin,
    siteHost: raw.site_host,
    title: raw.title,
    ...(raw.message ? { message: raw.message } : {}),
    category: raw.category,
    mode: raw.mode,
    saveOffered: raw.save_offered === 1,
    fields: JSON.parse(raw.fields_json) as BrowserInputFieldDefinition[],
    ...(raw.prefer_owner ? { preferOwner: raw.prefer_owner } : {}),
    forSomeoneElse: raw.for_someone_else === 1,
    status: raw.status,
    ...(raw.outcome ? { outcome: raw.outcome } : {}),
    ...(raw.picked_summary_json
      ? { pickedSummary: JSON.parse(raw.picked_summary_json) as BrowserInputPickedSummaryItem[] }
      : {}),
    ...(raw.idempotency_key ? { idempotencyKey: raw.idempotency_key } : {}),
    revision: raw.revision,
    expiresAt: raw.expires_at_ms,
    createdAt: raw.created_at_ms,
    updatedAt: raw.updated_at_ms,
  };
}

export function getBrowserInputFormMemory(formId: string): BrowserInputFormRuntimeMemory | undefined {
  pruneExpiredFormMemories();
  return formMemories.get(formId);
}

/**
 * Atomically transitions an open form from `init` -> `submitting` to prevent
 * concurrent double-submit races on the same browser form.
 */
export function claimBrowserInputFormSubmission(formId: string): 'claimed' | 'submitting' | 'closed' | 'not_found' {
  if (!isXopcDatabaseOpen()) return 'not_found';
  return runSqliteWriteTransaction((db) => {
    const row = db
      .prepare('SELECT status, expires_at_ms FROM browser_input_forms WHERE form_id = ?')
      .get(formId) as { status: BrowserInputFormStatus; expires_at_ms: number } | undefined;
    if (!row) return 'not_found';
    if (row.status === 'submitting') return 'submitting';
    if (row.status !== 'init' || Date.now() >= row.expires_at_ms) return 'closed';
    const res = db
      .prepare(`UPDATE browser_input_forms SET status = 'submitting', updated_at_ms = ? WHERE form_id = ? AND status = 'init'`)
      .run(Date.now(), formId);
    return res.changes > 0 ? 'claimed' : 'submitting';
  });
}

/** Reverts `submitting` -> `init` if pre-fill validation or Vault resolution fails before touching the webpage. */
export function releaseBrowserInputFormSubmission(formId: string): void {
  if (!isXopcDatabaseOpen()) return;
  runSqliteWriteTransaction((db) => {
    db.prepare(
      `UPDATE browser_input_forms SET status = 'init', updated_at_ms = ? WHERE form_id = ? AND status = 'submitting'`,
    ).run(Date.now(), formId);
  });
}

export function clearBrowserInputFormMemory(formId: string): void {
  const mem = formMemories.get(formId);
  if (mem) {
    mem.stagedPages.clear();
    mem.fieldHandles.clear();
    formMemories.delete(formId);
  }
}

export function getBrowserInputForm(formId: string): BrowserInputFormRecord | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const row = getSqliteDatabase()
    .prepare('SELECT * FROM browser_input_forms WHERE form_id = ?')
    .get(formId) as RawFormRow | undefined;
  return row ? hydrateRow(row) : undefined;
}

export function getBrowserInputFormView(formId: string): BrowserInputFormView | undefined {
  const record = getBrowserInputForm(formId);
  return record ? toFormView(record) : undefined;
}

export function listBrowserInputFormsForConversation(conversationId: string, limit = 30): BrowserInputFormView[] {
  if (!isXopcDatabaseOpen()) return [];
  const rows = getSqliteDatabase()
    .prepare(
      'SELECT * FROM browser_input_forms WHERE conversation_id = ? ORDER BY created_at_ms DESC LIMIT ?',
    )
    .all(conversationId, Math.max(1, Math.min(100, limit))) as unknown as RawFormRow[];
  return rows.map((row) => toFormView(hydrateRow(row)));
}

export function getActiveBrowserInputForm(conversationId: string): BrowserInputFormRecord | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const db = getSqliteDatabase();
  const transcriptId = readCurrentTranscriptId(db, conversationId);
  if (!transcriptId) return undefined;
  const row = db
    .prepare(
      `SELECT * FROM browser_input_forms
       WHERE conversation_id = ? AND transcript_id = ? AND status IN ('init', 'submitting')
       ORDER BY created_at_ms DESC LIMIT 1`,
    )
    .get(conversationId, transcriptId) as RawFormRow | undefined;
  if (!row) return undefined;
  const record = hydrateRow(row);
  if (record.status === 'init' && Date.now() >= record.expiresAt) return undefined;
  return record;
}

export function isBrowserInputFormSuspended(conversationId: string, runId: string): boolean {
  const active = getActiveBrowserInputForm(conversationId);
  return Boolean(active && active.originRunId === runId && (active.status === 'init' || active.status === 'submitting'));
}

export interface CreateBrowserInputFormParams {
  conversationId: string;
  runId: string;
  toolCallId: string;
  browserSessionId: string;
  siteOrigin: string;
  title: string;
  message?: string;
  fields: BrowserInputFieldDefinition[];
  mode: BrowserInputMode;
  preferOwner?: string;
  forSomeoneElse?: boolean;
  fillToken: string;
  fieldHandles: ReadonlyMap<string, string>;
  submitHandle?: string;
  browserTarget?: 'builtin' | 'chrome';
  toolSurface?: 'browser' | 'mcp';
  ttlMs?: number;
}

export function createBrowserInputForm(params: CreateBrowserInputFormParams): {
  record: BrowserInputFormRecord;
  view: BrowserInputFormView;
  supersededViews: BrowserInputFormView[];
} {
  if (!isXopcDatabaseOpen()) {
    throw new BrowserInputFormError('FORM_UNAVAILABLE', 'Database is unavailable for secure browser input.', 503);
  }
  const siteHost = (() => {
    try {
      return new URL(params.siteOrigin).hostname.replace(/^www\./, '');
    } catch {
      return params.siteOrigin;
    }
  })();
  const category = classifyBrowserInputCategory(params.fields.map((f) => f.purpose));
  const saveOffered = isBrowserInputSaveOffered(params.fields);
  const delegate = browserDelegateContext.getStore();

  return runSqliteWriteTransaction((db) => {
    const transcriptId = readCurrentTranscriptId(db, params.conversationId);
    if (!transcriptId) {
      throw new BrowserInputFormError('CONVERSATION_NOT_FOUND', 'Browser input requires a saved conversation.', 409);
    }
    const now = Date.now();
    // Atomically supersede any previous open form in this conversation.
    const openRows = db
      .prepare(
        `SELECT * FROM browser_input_forms
         WHERE conversation_id = ? AND status = 'init'`,
      )
      .all(params.conversationId) as unknown as RawFormRow[];
    const supersededViews: BrowserInputFormView[] = [];
    for (const prevRaw of openRows) {
      const prev = hydrateRow(prevRaw);
      const nextRev = prev.revision + 1;
      db.prepare(
        `UPDATE browser_input_forms
         SET status = 'expired', outcome = 'stale', revision = ?, updated_at_ms = ?
         WHERE form_id = ?`,
      ).run(nextRev, now, prev.formId);
      clearBrowserInputFormMemory(prev.formId);
      supersededViews.push(
        toFormView({
          ...prev,
          status: 'expired',
          outcome: 'stale',
          revision: nextRev,
          updatedAt: now,
        }),
      );
    }

    const formId = `bform_${randomUUID().replace(/-/g, '')}`;
    const expiresAt = now + (params.ttlMs ?? DEFAULT_FORM_TTL_MS);
    const record: BrowserInputFormRecord = {
      formId,
      conversationId: params.conversationId,
      transcriptId,
      originRunId: params.runId,
      toolCallId: params.toolCallId,
      browserSessionId: params.browserSessionId,
      siteOrigin: params.siteOrigin,
      siteHost,
      title: params.title,
      ...(params.message ? { message: params.message } : {}),
      category,
      mode: params.mode,
      saveOffered,
      fields: params.fields,
      ...(params.preferOwner ? { preferOwner: params.preferOwner } : {}),
      forSomeoneElse: Boolean(params.forSomeoneElse),
      status: 'init',
      revision: 1,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };

    db.prepare(
      `INSERT INTO browser_input_forms (
        form_id, conversation_id, transcript_id, origin_run_id, tool_call_id,
        browser_session_id, site_origin, site_host, title, message,
        category, mode, save_offered, fields_json, prefer_owner, for_someone_else,
        status, outcome, picked_summary_json, idempotency_key, revision,
        expires_at_ms, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?, ?, ?)`,
    ).run(
      record.formId,
      record.conversationId,
      record.transcriptId,
      record.originRunId,
      record.toolCallId,
      record.browserSessionId,
      record.siteOrigin,
      record.siteHost,
      record.title,
      record.message ?? null,
      record.category,
      record.mode,
      record.saveOffered ? 1 : 0,
      JSON.stringify(record.fields),
      record.preferOwner ?? null,
      record.forSomeoneElse ? 1 : 0,
      record.status,
      record.expiresAt,
      record.createdAt,
      record.updatedAt,
    );

    formMemories.set(formId, {
      fillToken: params.fillToken,
      fieldHandles: new Map(params.fieldHandles),
      ...(params.submitHandle ? { submitHandle: params.submitHandle } : {}),
      ...(delegate?.resumeId ? { resumeId: delegate.resumeId } : {}),
      ...(params.browserTarget ? { browserTarget: params.browserTarget } : {}),
      ...(params.toolSurface ? { toolSurface: params.toolSurface } : {}),
      stagedPages: new Map(),
      idempotentReplies: new Map(),
    });

    return { record, view: toFormView(record), supersededViews };
  });
}

export function expireBrowserInputFormsForConversation(
  conversationId: string,
  outcome: BrowserInputFormOutcome = 'cancelled',
): BrowserInputFormView[] {
  if (!isXopcDatabaseOpen()) return [];
  return runSqliteWriteTransaction((db) => {
    const now = Date.now();
    const rows = db
      .prepare(
        `SELECT * FROM browser_input_forms
         WHERE conversation_id = ? AND status IN ('init', 'submitting')`,
      )
      .all(conversationId) as unknown as RawFormRow[];
    const views: BrowserInputFormView[] = [];
    for (const raw of rows) {
      const prev = hydrateRow(raw);
      const nextRev = prev.revision + 1;
      const nextStatus: BrowserInputFormStatus = outcome === 'stale' ? 'invalid' : 'expired';
      db.prepare(
        `UPDATE browser_input_forms
         SET status = ?, outcome = ?, revision = ?, updated_at_ms = ?
         WHERE form_id = ?`,
      ).run(nextStatus, outcome, nextRev, now, prev.formId);
      clearBrowserInputFormMemory(prev.formId);
      views.push(
        toFormView({
          ...prev,
          status: nextStatus,
          outcome,
          revision: nextRev,
          updatedAt: now,
        }),
      );
    }
    return views;
  });
}

const PERSONAL_PURPOSE_SET = new Set<BrowserVaultPersonalDetailKind>([
  'name',
  'phone',
  'email',
  'address',
  'id_number',
  'birth_date',
  'custom',
]);

function personalDetailLabel(kind: BrowserVaultPersonalDetailKind, zh: boolean, customLabel?: string): string {
  if (customLabel?.trim()) return customLabel.trim();
  const map: Record<BrowserVaultPersonalDetailKind, [string, string]> = {
    name: ['姓名', 'Name'],
    phone: ['手机号', 'Phone number'],
    email: ['邮箱', 'Email'],
    address: ['地址', 'Address'],
    id_number: ['证件号码', 'ID number'],
    birth_date: ['出生日期', 'Date of birth'],
    custom: ['信息', 'Information'],
  };
  return map[kind][zh ? 0 : 1];
}

export function buildBrowserInputFormStartData(
  record: BrowserInputFormRecord,
  vault: BrowserVaultService | undefined,
  options?: { zh?: boolean },
): BrowserInputFormStartData {
  const zh = options?.zh ?? true;
  const mem = formMemories.get(record.formId);
  const sensitiveOrigin = isSensitiveFinancialOrigin(record.siteOrigin);
  const purposes = record.fields.map((f) => f.purpose);
  const isOtpOnly = purposes.length === 1 && purposes[0] === 'otp';
  const hasLoginFields = purposes.includes('password') || purposes.includes('new_password');

  let savedAccounts: BrowserInputSavedAccountOption[] | undefined;
  let savedAccountsPrompt: string | undefined;
  let vaultCredentials: BrowserInputGenericCredentialOption[] | undefined;
  let selectionIntro: string | undefined;
  let selectionPages: BrowserInputSelectionPage[] | undefined;

  if (record.category === 'credential' && vault) {
    if (isOtpOnly) {
      const totpMatches = vault.matchOrigin(record.siteOrigin).filter((item) => item.hasTotp).slice(0, 5);
      if (totpMatches.length > 0) {
        savedAccounts = totpMatches.map((entry) => ({
          itemId: entry.id,
          revision: entry.revision,
          label: entry.label,
          hint: entry.usernameHint,
          hasTotp: true,
          policy: entry.policy,
        }));
        savedAccountsPrompt = zh
          ? `${record.siteHost} 需要动态验证码。已找到保存的 2FA 账号，要直接填入哪一个？`
          : `${record.siteHost} requires a 2FA code. Choose a saved authenticator account:`;
      }
    } else if (hasLoginFields) {
      const siteLogins = vault.matchOrigin(record.siteOrigin).slice(0, 5);
      const genericCreds = vault.matchGenericCredentialsForOrigin(record.siteOrigin, 5);
      if (siteLogins.length > 0) {
        savedAccounts = siteLogins.map((entry) => ({
          itemId: entry.id,
          revision: entry.revision,
          label: entry.label,
          hint: entry.usernameHint,
          hasTotp: entry.hasTotp,
          policy: entry.policy,
        }));
      }
      if (genericCreds.length > 0) {
        vaultCredentials = genericCreds.map((entry) => ({
          itemId: entry.id,
          revision: entry.revision,
          title: entry.title,
          ...(entry.accountHint ? { accountHint: entry.accountHint } : {}),
          ...(entry.website ? { website: entry.website } : {}),
          owner: entry.owner,
          hasTotp: entry.hasTotp,
        }));
      }
      if ((savedAccounts && savedAccounts.length > 0) || (vaultCredentials && vaultCredentials.length > 0)) {
        savedAccountsPrompt = zh
          ? `${record.siteHost} 需要登录。你之前存过账号，要使用哪个登录？`
          : `${record.siteHost} requires sign-in. Which saved account would you like to use?`;
      }
    }
  } else if (record.category === 'personal_info' && vault) {
    // Build match lists first; if at least one field has Vault/staged candidates, include EVERY
    // form field as a page so mixed forms (some saved + some unstored) never silently drop required fields.
    let hasAnyCandidate = false;
    const perField = record.fields.map((field) => {
      const isPersonal = PERSONAL_PURPOSE_SET.has(field.purpose as BrowserVaultPersonalDetailKind);
      const detailKind = isPersonal ? (field.purpose as BrowserVaultPersonalDetailKind) : undefined;
      const matches = detailKind
        ? vault.matchPersonalInfo(detailKind, {
            preferOwner: record.preferOwner,
            forSomeoneElse: record.forSomeoneElse,
            limit: 8,
          })
        : [];
      const staged = mem?.stagedPages.get(field.key);
      if (matches.length > 0 || staged) hasAnyCandidate = true;
      return { field, detailKind, matches, staged };
    });

    if (hasAnyCandidate) {
      const pages: BrowserInputSelectionPage[] = perField.map(({ field, detailKind, matches, staged }) => {
        const label = detailKind ? personalDetailLabel(detailKind, zh, field.label) : field.label;
        const pageOptions: BrowserInputSelectionOption[] = field.purpose === 'choice' && field.options?.length
          ? field.options.map((opt) => ({
              optionId: `choice:${opt}`,
              hint: opt,
            }))
          : matches.map((entry) => ({
              optionId: `vault:${entry.id}:r${entry.revision}`,
              hint: entry.valueHint,
              ...(entry.owner ? { detail: entry.owner } : {}),
            }));
        const stagedOption: BrowserInputSelectionOption | undefined = staged
          ? {
              optionId: staged.optionId,
              hint: staged.hint,
              detail: staged.saveToVault
                ? (zh ? '本次新填（将存入保险箱）' : 'New entry (will save to Vault)')
                : (zh ? '本次临时使用' : 'One-time use'),
              staged: true,
            }
          : undefined;
        const prompt = pageOptions.length > 0
          ? (field.purpose === 'choice'
            ? (zh ? `请选择${label}：` : `Choose ${label.toLowerCase()}:`)
            : (zh ? `你之前存过${label}，要使用哪一个？` : `Which saved ${label.toLowerCase()} would you like to use?`))
          : (zh ? `保险箱中尚未保存${label}，请填写：` : `No saved ${label.toLowerCase()} yet. Please enter it:`);
        const otherLabel = pageOptions.length > 0
          ? (zh ? `使用其他${label}` : `Use another ${label.toLowerCase()}`)
          : (zh ? `填写${label}` : `Enter ${label.toLowerCase()}`);
        return {
          pageId: field.key,
          purpose: field.purpose,
          prompt,
          otherLabel,
          fieldKeys: [field.key],
          options: pageOptions,
          ...(stagedOption ? { staged: stagedOption } : {}),
        };
      });
      selectionPages = pages;
      const fieldNames = pages.map((p) => {
        const f = record.fields.find((item) => item.key === p.pageId);
        return f?.label || p.pageId;
      });
      selectionIntro = zh
        ? `${record.siteHost} 需要你填写${fieldNames.join('、')}。`
        : `${record.siteHost} asks for your ${fieldNames.join(', ')}.`;
    }
  }

  const effectiveMode: BrowserInputMode =
    (savedAccounts && savedAccounts.length > 0)
    || (vaultCredentials && vaultCredentials.length > 0)
    || (selectionPages && selectionPages.length > 0)
      ? 'selection'
      : 'form';

  return {
    formId: record.formId,
    revision: record.revision,
    title: record.title,
    ...(record.message ? { message: record.message } : {}),
    siteOrigin: record.siteOrigin,
    siteHost: record.siteHost,
    category: record.category,
    mode: effectiveMode,
    saveOffered: record.saveOffered,
    sensitiveOrigin,
    expiresAt: record.expiresAt,
    fields: record.fields,
    ...(savedAccountsPrompt ? { savedAccountsPrompt } : {}),
    ...(savedAccounts ? { savedAccounts } : {}),
    ...(vaultCredentials ? { vaultCredentials } : {}),
    ...(selectionIntro ? { selectionIntro } : {}),
    ...(selectionPages ? { selectionPages } : {}),
  };
}

export function stageBrowserInputFormPage(
  formId: string,
  params: { pageId: string; values: Record<string, string>; saveToVault?: boolean },
): { pageId: string; optionId: string; hint: string } {
  const record = getBrowserInputForm(formId);
  if (!record) throw new BrowserInputFormError('FORM_NOT_FOUND', 'Form not found.', 404);
  if (record.status !== 'init' || Date.now() >= record.expiresAt) {
    throw new BrowserInputFormError('FORM_CLOSED', 'This form is no longer active.', 409);
  }
  const mem = formMemories.get(formId);
  if (!mem) {
    throw new BrowserInputFormError('FORM_EXPIRED', 'Browser form session expired.', 409);
  }
  const field = record.fields.find((item) => item.key === params.pageId);
  if (!field) {
    throw new BrowserInputFormError('INVALID_REQUEST', 'Unknown form page.', 400);
  }
  const rawVal = params.values[field.key] ?? '';
  const check = validateBrowserInputFieldValue(field, rawVal);
  if (!check.ok) {
    throw new BrowserInputFormError(
      check.code === 'value_too_long' ? 'VALUE_TOO_LONG' : 'INVALID_VALUES',
      check.message ?? 'Invalid input value.',
      400,
    );
  }
  const optionId = `staged.${randomBytes(8).toString('hex')}`;
  const detailKind = PERSONAL_PURPOSE_SET.has(field.purpose as BrowserVaultPersonalDetailKind)
    ? (field.purpose as BrowserVaultPersonalDetailKind)
    : 'custom';
  const hint = maskPersonalInfoValue(detailKind, rawVal);
  mem.stagedPages.set(params.pageId, {
    optionId,
    values: { [field.key]: rawVal },
    saveToVault: Boolean(params.saveToVault),
    hint,
  });
  return { pageId: params.pageId, optionId, hint };
}

export function markBrowserInputFormTerminal(
  formId: string,
  params: {
    status: 'filled' | 'invalid' | 'expired';
    outcome: BrowserInputFormOutcome;
    pickedSummary?: BrowserInputPickedSummaryItem[];
    idempotencyKey?: string;
    queueResume?: {
      filledFields: string[];
      stage: 'filled' | 'submitted';
      pickerAnswers?: Record<string, string>;
      savedNote?: string;
    };
  },
): BrowserInputFormView {
  if (!isXopcDatabaseOpen()) {
    throw new BrowserInputFormError('FORM_UNAVAILABLE', 'Database unavailable.', 503);
  }
  const mem = formMemories.get(formId);
  const view = runSqliteWriteTransaction((db) => {
    const raw = db
      .prepare('SELECT * FROM browser_input_forms WHERE form_id = ?')
      .get(formId) as RawFormRow | undefined;
    if (!raw) throw new BrowserInputFormError('FORM_NOT_FOUND', 'Form not found.', 404);
    const prev = hydrateRow(raw);
    const now = Date.now();
    const nextRev = prev.revision + 1;
    db.prepare(
      `UPDATE browser_input_forms
       SET status = ?, outcome = ?, picked_summary_json = ?, idempotency_key = COALESCE(?, idempotency_key),
           revision = ?, updated_at_ms = ?
       WHERE form_id = ?`,
    ).run(
      params.status,
      params.outcome,
      params.pickedSummary ? JSON.stringify(params.pickedSummary) : prev.pickedSummary ? JSON.stringify(prev.pickedSummary) : null,
      params.idempotencyKey ?? null,
      nextRev,
      now,
      formId,
    );

    if (params.queueResume && params.status === 'filled') {
      const original = findSessionInputByRunId(prev.conversationId, prev.originRunId);
      const targetHint = mem?.browserTarget ? `, browserTarget: "${mem.browserTarget}"` : '';
      const observeHint = mem?.toolSurface === 'mcp'
        ? `请先调用 xopc_browser_read({}) 或 xopc_browser_act({ code: "return await page.observe()"${targetHint} }) 核实当前网页最新状态，不要重复填写已完成字段，然后继续完成原任务。`
        : mem?.resumeId
          ? `使用 delegate_subagent(mode="browser", resumeId="${mem.resumeId}"${targetHint}) 恢复原浏览器任务，先调用 page.observe() 核实页面结果。`
          : `请先调用 browser({ code: "return await page.observe()"${targetHint} }) 核实当前网页最新状态，不要重复填写已完成字段，然后继续完成原任务。`;
      const pickerNote = params.queueResume.pickerAnswers && Object.keys(params.queueResume.pickerAnswers).length > 0
        ? ` 用户已选择的非直填控件值：${JSON.stringify(params.queueResume.pickerAnswers)}，请将其应用到对应页面控件。`
        : '';
      const saveNote = params.queueResume.savedNote ? ` ${params.queueResume.savedNote}` : '';
      const stageNote = params.queueResume.stage === 'submitted'
        ? '系统已将用户安全输入的字段填入网页并点击了提交按钮。'
        : '系统已将用户安全输入的字段填入网页（尚未点击提交按钮，请检查页面后继续操作）。';
      insertSessionInput({
        id: randomUUID(),
        conversationId: prev.conversationId,
        expectedTranscriptId: prev.transcriptId,
        clientMessageId: `browser-input:${prev.formId}`,
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        kind: 'browser_resume',
        content: `${stageNote}已填字段：${params.queueResume.filledFields.join('、') || prev.title}。${pickerNote}${saveNote}原目标：${original?.content ?? prev.title}。${observeHint}`,
        origin: { type: 'system', source: 'internal' },
        thinking: original?.thinking,
        taskRunId: original?.taskRunId,
        contextRefs: original?.contextRefs,
        contextSnapshots: original?.contextSnapshots,
      });
    }

    return toFormView({
      ...prev,
      status: params.status,
      outcome: params.outcome,
      ...(params.pickedSummary ? { pickedSummary: params.pickedSummary } : {}),
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
      revision: nextRev,
      updatedAt: now,
    });
  });

  // Wipe plaintext staged values and DOM handles immediately on terminal transition,
  // while keeping idempotent reply metadata briefly for network retry replays.
  if (mem) {
    mem.stagedPages.clear();
    mem.fieldHandles.clear();
    mem.terminalAtMs = Date.now();
  }
  pruneExpiredFormMemories();
  return view;
}

export function buildDefaultFieldDefinition(
  index: number,
  input: {
    purpose: BrowserInputPurpose;
    label?: string;
    required?: boolean;
    prefill?: string;
    options?: string[];
    maxLength?: number;
  },
  fallbackDomLabel?: string,
): BrowserInputFieldDefinition {
  const defaultLabels: Record<BrowserInputPurpose, string> = {
    account: '账号',
    password: '密码',
    new_password: '新密码',
    otp: '验证码',
    verification: '核身验证',
    name: '姓名',
    phone: '手机号',
    email: '邮箱',
    address: '地址',
    id_number: '证件号码',
    birth_date: '出生日期',
    custom: '信息',
    choice: '选择项',
    date: '日期',
  };
  const control = defaultControlForPurpose(input.purpose);
  const keyboard = defaultKeyboardForPurpose(input.purpose);
  const label = (input.label?.trim() || fallbackDomLabel?.trim() || defaultLabels[input.purpose]).slice(0, 60);
  const allowPrefill = input.purpose === 'account' || input.purpose === 'name' || input.purpose === 'email' || input.purpose === 'phone';
  return {
    key: `f${index}`,
    purpose: input.purpose,
    control,
    label,
    required: input.required !== false,
    ...(keyboard ? { keyboard } : {}),
    ...(input.maxLength && input.maxLength > 0 && input.maxLength <= 4096 ? { maxLength: input.maxLength } : {}),
    ...(input.options && input.options.length >= 2 ? { options: input.options } : {}),
    ...(allowPrefill && input.prefill?.trim() ? { prefill: input.prefill.trim().slice(0, 320) } : {}),
  };
}

export function buildPickedSummaryForDirectValues(
  fields: readonly BrowserInputFieldDefinition[],
  values: Readonly<Record<string, string>>,
): BrowserInputPickedSummaryItem[] {
  const summary: BrowserInputPickedSummaryItem[] = [];
  for (const field of fields) {
    const raw = values[field.key];
    if (!raw) continue;
    if (field.purpose === 'password' || field.purpose === 'new_password') {
      summary.push({ label: field.label, hint: '••••••••' });
    } else if (field.purpose === 'otp' || field.purpose === 'verification') {
      summary.push({ label: field.label, hint: '••••••' });
    } else if (field.purpose === 'account') {
      summary.push({ label: field.label, hint: maskVaultUsername(raw) });
    } else if (PERSONAL_PURPOSE_SET.has(field.purpose as BrowserVaultPersonalDetailKind)) {
      summary.push({ label: field.label, hint: maskPersonalInfoValue(field.purpose as BrowserVaultPersonalDetailKind, raw) });
    } else {
      summary.push({ label: field.label, hint: raw.slice(0, 60) });
    }
  }
  return summary;
}

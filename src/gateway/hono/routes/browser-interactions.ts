import { randomUUID } from 'node:crypto';
import { bodyLimit } from 'hono/body-limit';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  isSensitiveFinancialOrigin,
  validateBrowserInputFieldValue,
  type BrowserInputPickedSummaryItem,
  type BrowserVaultPersonalDetailKind,
} from '@xopcai/gateway-contract';

import {
  browserAssistance,
  BrowserAssistanceError,
  expireBrowserAssistanceIfNeeded,
  refreshBrowserAssistancePin,
  toBrowserTakeoverView,
  updateBrowserAssistancePhase,
} from '../../../browser/assistance.js';
import {
  BrowserInputFormError,
  buildBrowserInputFormStartData,
  buildPickedSummaryForDirectValues,
  claimBrowserInputFormSubmission,
  getBrowserInputForm,
  getBrowserInputFormMemory,
  getBrowserInputFormView,
  listBrowserInputFormsForConversation,
  markBrowserInputFormTerminal,
  releaseBrowserInputFormSubmission,
  stageBrowserInputFormPage,
  type BrowserInputFormSubmitOutcome,
} from '../../../browser/input-forms.js';
import { ManagedBrowserLiveError } from '../../../browser/managed-live-runtime.js';
import {
  BrowserVaultError,
  maskVaultUsername,
} from '../../../browser/vault/browser-vault.js';
import { stagedVaultSaves } from '../../../browser/vault/staged-save.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import { createLogger } from '../../../utils/logger.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const log = createLogger('Hono:BrowserInteractions');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const stagePageBodySchema = z.strictObject({
  pageId: z.string().min(1).max(64),
  values: z.record(z.string().min(1).max(32), z.string().max(4096)),
  saveToVault: z.boolean().optional(),
});

const submitFormBodySchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('direct'),
    values: z.record(z.string().min(1).max(32), z.string().max(4096)),
    saveToVault: z.boolean().optional(),
  }),
  z.strictObject({
    mode: z.literal('saved'),
    itemId: z.string().min(1).max(120),
    expectedRevision: z.number().int().positive().optional(),
    isTotp: z.boolean().optional(),
  }),
  z.strictObject({
    mode: z.literal('bind_credential'),
    credentialId: z.string().min(1).max(120),
    expectedRevision: z.number().int().positive().optional(),
  }),
  z.strictObject({
    mode: z.literal('selections'),
    selections: z.array(z.strictObject({
      pageId: z.string().min(1).max(64),
      optionId: z.string().min(1).max(160),
    })).min(1).max(8),
  }),
]);

const takeoverOpenBodySchema = z.strictObject({
  conversationId: z.string().min(1).max(160),
  clientId: z.string().min(1).max(160).optional(),
  autoAcquireControl: z.boolean().optional(),
});

const takeoverActionBodySchema = z.strictObject({
  conversationId: z.string().min(1).max(160),
  clientId: z.string().min(1).max(160).optional(),
});

const PERSONAL_KINDS = new Set<BrowserVaultPersonalDetailKind>([
  'name',
  'phone',
  'email',
  'address',
  'id_number',
  'birth_date',
  'custom',
]);

function preferZh(c: Context): boolean {
  const lang = c.req.header('accept-language')?.toLowerCase() ?? '';
  if (!lang) return true;
  return lang.includes('zh');
}

function setNoStore(c: Context): void {
  c.header('Cache-Control', 'no-store');
}

function hasChatScope(c: Context): boolean {
  const principal = getGatewayPrincipal(c);
  return hasGatewayScope(principal.scopes, 'sessions.read') && hasGatewayScope(principal.scopes, 'agents.run');
}

function parseVaultOptionId(optionId: string): { id: string; revision?: number } | null {
  if (!optionId.startsWith('vault:')) return null;
  const rest = optionId.slice('vault:'.length);
  const revIdx = rest.lastIndexOf(':r');
  if (revIdx > 0) {
    const id = rest.slice(0, revIdx);
    const rev = Number.parseInt(rest.slice(revIdx + 2), 10);
    if (id && Number.isInteger(rev) && rev > 0) return { id, revision: rev };
  }
  return rest ? { id: rest } : null;
}

export function registerBrowserInteractionRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;

  const publishForm = (conversationId: string, view: unknown) => {
    service.publishBrowserInteractionEvent?.(conversationId, 'browser_input_form', view);
  };

  const publishTakeover = (conversationId: string, view: unknown) => {
    service.publishBrowserInteractionEvent?.(conversationId, 'browser_takeover', view);
  };

  /** Hydrate active and historical browser input forms + active takeover for a conversation. */
  authenticated.get('/api/browser/conversations/:conversationId/interactions', (c) => {
    if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
    setNoStore(c);
    const conversationId = c.req.param('conversationId');
    const inputForms = listBrowserInputFormsForConversation(conversationId, 30);
    const activeWait = browserAssistance(conversationId);
    const takeovers = activeWait ? [toBrowserTakeoverView(activeWait)] : [];
    return c.json({ ok: true, payload: { inputForms, takeovers } });
  });

  /** Read-only peek for rendering Vault selection options without touching/invalidating the browser. */
  authenticated.post('/api/browser/input-forms/:formId/peek', strictRateLimitMiddleware, (c) => {
    if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
    setNoStore(c);
    const formId = c.req.param('formId');
    const record = getBrowserInputForm(formId);
    if (!record) return c.json({ ok: false, code: 'FORM_NOT_FOUND', error: 'Form not found.' }, 404);
    if (record.status !== 'init' || Date.now() >= record.expiresAt) {
      return c.json({ ok: false, code: 'FORM_EXPIRED', error: 'This form is no longer active.' }, 409);
    }
    const data = buildBrowserInputFormStartData(record, service.browserVault, { zh: preferZh(c) });
    return c.json({ ok: true, payload: data });
  });

  /** Start/open secure form modal: verifies the browser page and DOM handles are still valid. */
  authenticated.post('/api/browser/input-forms/:formId/start', strictRateLimitMiddleware, async (c) => {
    if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
    setNoStore(c);
    const formId = c.req.param('formId');
    const record = getBrowserInputForm(formId);
    if (!record) return c.json({ ok: false, code: 'FORM_NOT_FOUND', error: 'Form not found.' }, 404);
    if (record.status !== 'init' || Date.now() >= record.expiresAt) {
      return c.json({ ok: false, code: 'FORM_CLOSED', error: 'This form is no longer active.' }, 409);
    }
    const mem = getBrowserInputFormMemory(formId);
    if (!mem) {
      const view = markBrowserInputFormTerminal(formId, { status: 'invalid', outcome: 'stale' });
      publishForm(record.conversationId, view);
      return c.json({ ok: false, code: 'FORM_STALE', error: 'Browser session ended or expired.' }, 409);
    }

    const manager = service.getBrowserSessionManager?.(record.conversationId);
    if (manager && mem.fieldHandles.size > 0) {
      const verified = await manager.verifySecureForm(record.conversationId, mem.fillToken);
      if (!verified.ok) {
        if (verified.code === 'HUMAN_CONTROL_ACTIVE' || verified.code === 'SESSION_BUSY') {
          return c.json({ ok: false, code: verified.code, error: verified.message }, 409);
        }
        const view = markBrowserInputFormTerminal(formId, { status: 'invalid', outcome: 'stale' });
        publishForm(record.conversationId, view);
        return c.json({ ok: false, code: verified.code, error: verified.message }, 409);
      }
    }

    const data = buildBrowserInputFormStartData(record, service.browserVault, { zh: preferZh(c) });
    return c.json({ ok: true, payload: data });
  });

  /** Stage a single page of a multi-page personal_info selection card in memory (does not touch webpage). */
  authenticated.post(
    '/api/browser/input-forms/:formId/stage',
    strictRateLimitMiddleware,
    bodyLimit({ maxSize: 32 * 1024 }),
    async (c) => {
      if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
      setNoStore(c);
      const formId = c.req.param('formId');
      const parsed = stagePageBodySchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        return c.json({ ok: false, code: 'INVALID_REQUEST', error: 'Invalid stage request payload.' }, 400);
      }
      try {
        const result = stageBrowserInputFormPage(formId, parsed.data);
        return c.json({ ok: true, payload: result });
      } catch (error) {
        if (error instanceof BrowserInputFormError) {
          return c.json({ ok: false, code: error.code, error: error.message }, error.status as 400 | 404 | 409);
        }
        return c.json({ ok: false, code: 'STAGE_FAILED', error: 'Unable to stage form page.' }, 500);
      }
    },
  );

  /** Submit secure browser form (direct, saved Vault login/2FA, bind generic credential, or multi-page selections). */
  authenticated.post(
    '/api/browser/input-forms/:formId/submit',
    strictRateLimitMiddleware,
    bodyLimit({ maxSize: 64 * 1024 }),
    async (c) => {
      if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
      setNoStore(c);
      const formId = c.req.param('formId');
      const idempotencyKey = c.req.header('idempotency-key')?.trim() ?? '';
      if (!idempotencyKey || !UUID_RE.test(idempotencyKey)) {
        return c.json({ ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED', error: 'A valid UUID Idempotency-Key header is required.' }, 400);
      }

      const parsed = submitFormBodySchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) {
        return c.json({ ok: false, code: 'INVALID_REQUEST', error: 'Invalid submit payload.' }, 400);
      }

      const record = getBrowserInputForm(formId);
      if (!record) return c.json({ ok: false, code: 'FORM_NOT_FOUND', error: 'Form not found.' }, 404);

      const mem = getBrowserInputFormMemory(formId);
      const replayed = mem?.idempotentReplies.get(idempotencyKey);
      if (replayed) {
        return c.json({ ok: true, payload: replayed });
      }
      // Also support durable idempotent replay after memory cleanup or process restart.
      if (record.status === 'filled' && record.idempotencyKey === idempotencyKey) {
        const persistedView = getBrowserInputFormView(formId);
        if (persistedView) {
          return c.json({
            ok: true,
            payload: { state: 'submitted', view: persistedView, fields: [] } satisfies BrowserInputFormSubmitOutcome,
          });
        }
      }

      const claim = claimBrowserInputFormSubmission(formId);
      if (claim === 'submitting') {
        return c.json({ ok: false, code: 'FORM_SUBMITTING', error: 'This form submission is already in progress.' }, 409);
      }
      if (claim !== 'claimed') {
        return c.json({ ok: false, code: 'FORM_CLOSED', error: 'This form has already been completed or expired.' }, 409);
      }
      if (!mem) {
        const view = markBrowserInputFormTerminal(formId, { status: 'invalid', outcome: 'stale', idempotencyKey });
        publishForm(record.conversationId, view);
        return c.json({ ok: true, payload: { state: 'stale', view, fields: [] } satisfies BrowserInputFormSubmitOutcome });
      }

      let finalized = false;
      try {

      const vault = service.browserVault;
      const resolvedValues: Record<string, string> = {};
      let pickedSummary: BrowserInputPickedSummaryItem[] = [];
      let deferredLoginSave: { username: string; password: string } | undefined;
      const personalToSave: Array<{ detailKind: BrowserVaultPersonalDetailKind; value: string; fieldLabel?: string }> = [];
      let auditAction: 'fill_password' | 'fill_totp' | 'bind_credential' | 'fill_personal_info' = 'fill_password';
      let auditCredentialId: string | undefined;

      try {
        if (parsed.data.mode === 'direct') {
          for (const field of record.fields) {
            const raw = parsed.data.values[field.key] ?? '';
            const check = validateBrowserInputFieldValue(field, raw);
            if (!check.ok) {
              return c.json({
                ok: false,
                code: check.code === 'value_too_long' ? 'VALUE_TOO_LONG' : 'INVALID_VALUES',
                fieldKey: field.key,
                error: check.message ?? 'Invalid field value.',
              }, 400);
            }
            if (raw.length > 0) {
              resolvedValues[field.key] = raw;
            }
          }
          pickedSummary = buildPickedSummaryForDirectValues(record.fields, resolvedValues);
          if (parsed.data.saveToVault && record.saveOffered) {
            const accField = record.fields.find((f) => f.purpose === 'account');
            const passField = record.fields.find((f) => f.purpose === 'password' || f.purpose === 'new_password');
            if (accField && passField && resolvedValues[accField.key] && resolvedValues[passField.key]) {
              deferredLoginSave = {
                username: resolvedValues[accField.key]!,
                password: resolvedValues[passField.key]!,
              };
            } else if (record.category === 'personal_info') {
              for (const field of record.fields) {
                const val = resolvedValues[field.key];
                if (val && PERSONAL_KINDS.has(field.purpose as BrowserVaultPersonalDetailKind)) {
                  personalToSave.push({
                    detailKind: field.purpose as BrowserVaultPersonalDetailKind,
                    value: val,
                    fieldLabel: field.purpose === 'custom' ? field.label : undefined,
                  });
                }
              }
            }
          }
          auditAction = record.category === 'personal_info'
            ? 'fill_personal_info'
            : record.fields.some((f) => f.purpose === 'otp') ? 'fill_totp' : 'fill_password';
        } else if (parsed.data.mode === 'saved') {
          if (!vault) {
            return c.json({ ok: false, code: 'VAULT_UNAVAILABLE', error: 'Browser Vault is unavailable.' }, 503);
          }
          const meta = vault.getMeta(parsed.data.itemId);
          if (!meta || (parsed.data.expectedRevision !== undefined && meta.revision !== parsed.data.expectedRevision)) {
            return c.json({ ok: false, code: 'SAVED_ACCOUNT_UNAVAILABLE', error: 'The selected saved account changed or was deleted. Refresh options and pick again.' }, 400);
          }
          auditCredentialId = meta.id;
          if (parsed.data.isTotp || (record.fields.length === 1 && record.fields[0]?.purpose === 'otp')) {
            const totp = await vault.generateTotpForOriginAsync(meta.id, record.siteOrigin);
            const otpField = record.fields.find((f) => f.purpose === 'otp');
            if (otpField) resolvedValues[otpField.key] = totp.code;
            pickedSummary = [{ label: meta.label, hint: '2FA 动态码', detail: meta.usernameHint }];
            auditAction = 'fill_totp';
          } else {
            const resolved = await vault.resolveSecretForOriginAsync(meta.id, record.siteOrigin);
            for (const field of record.fields) {
              if (field.purpose === 'account') resolvedValues[field.key] = resolved.secret.username;
              else if (field.purpose === 'password' || field.purpose === 'new_password') resolvedValues[field.key] = resolved.secret.password;
            }
            pickedSummary = [{ label: meta.label, hint: meta.usernameHint, detail: record.siteHost }];
            auditAction = 'fill_password';
          }
        } else if (parsed.data.mode === 'bind_credential') {
          if (!vault) {
            return c.json({ ok: false, code: 'VAULT_UNAVAILABLE', error: 'Browser Vault is unavailable.' }, 503);
          }
          const bound = vault.bindGenericCredentialToOrigin(
            parsed.data.credentialId,
            record.siteOrigin,
            parsed.data.expectedRevision,
          );
          auditCredentialId = bound.credential.id;
          auditAction = 'bind_credential';
          for (const field of record.fields) {
            if (field.purpose === 'account' && bound.secret.account) resolvedValues[field.key] = bound.secret.account;
            else if ((field.purpose === 'password' || field.purpose === 'new_password') && bound.secret.password) {
              resolvedValues[field.key] = bound.secret.password;
            }
          }
          pickedSummary = [{
            label: bound.credential.title,
            hint: bound.credential.accountHint ?? maskVaultUsername(bound.secret.account ?? ''),
            detail: `已绑定 ${record.siteHost}`,
          }];
        } else {
          // Multi-page personal_info selections
          auditAction = 'fill_personal_info';
          for (const sel of parsed.data.selections) {
            const field = record.fields.find((f) => f.key === sel.pageId);
            if (!field) {
              return c.json({ ok: false, code: 'INVALID_REQUEST', error: `Unknown selection page ${sel.pageId}.` }, 400);
            }
            let value: string;
            let hint: string;
            let detail: string | undefined;

            if (sel.optionId.startsWith('staged.')) {
              const staged = mem.stagedPages.get(sel.pageId);
              if (!staged || staged.optionId !== sel.optionId) {
                return c.json({ ok: false, code: 'SAVED_DETAIL_UNAVAILABLE', error: 'A staged entry expired or changed. Please re-select.' }, 400);
              }
              value = staged.values[field.key] ?? '';
              hint = staged.hint;
              detail = staged.saveToVault ? '本次新填' : '临时使用';
              if (staged.saveToVault && PERSONAL_KINDS.has(field.purpose as BrowserVaultPersonalDetailKind)) {
                personalToSave.push({
                  detailKind: field.purpose as BrowserVaultPersonalDetailKind,
                  value,
                  fieldLabel: field.purpose === 'custom' ? field.label : undefined,
                });
              }
            } else if (sel.optionId.startsWith('choice:') && field.purpose === 'choice') {
              value = sel.optionId.slice('choice:'.length);
              hint = value;
            } else {
              const parsedOpt = parseVaultOptionId(sel.optionId);
              if (!parsedOpt || !vault) {
                return c.json({ ok: false, code: 'SAVED_DETAIL_UNAVAILABLE', error: 'Selected Vault entry is no longer available.' }, 400);
              }
              const resolved = vault.resolvePersonalInfoValue(parsedOpt.id, parsedOpt.revision);
              value = resolved.value;
              hint = resolved.meta.valueHint;
              detail = resolved.meta.owner;
            }

            // Re-validate resolved value (including stored Vault items) before touching the webpage.
            const check = validateBrowserInputFieldValue(field, value);
            if (!check.ok) {
              return c.json({
                ok: false,
                code: check.code === 'value_too_long' ? 'VALUE_TOO_LONG' : 'INVALID_VALUES',
                fieldKey: field.key,
                error: check.message ?? 'Selected value is invalid for this field.',
              }, 400);
            }
            resolvedValues[field.key] = value;
            pickedSummary.push({ label: field.label, hint, ...(detail ? { detail } : {}) });
          }

          // Ensure every required field in the form was answered.
          for (const field of record.fields) {
            if (field.required && resolvedValues[field.key] === undefined) {
              return c.json({
                ok: false,
                code: 'INVALID_VALUES',
                fieldKey: field.key,
                error: `Required field "${field.label}" is missing.`,
              }, 400);
            }
          }
        }
      } catch (error) {
        if (error instanceof BrowserVaultError) {
          const code = error.code === 'VAULT_ITEM_CHANGED' || error.code === 'VAULT_ENTRY_NOT_FOUND'
            ? (record.category === 'personal_info' ? 'SAVED_DETAIL_UNAVAILABLE' : 'SAVED_ACCOUNT_UNAVAILABLE')
            : error.code;
          return c.json({ ok: false, code, error: error.message }, error.status === 404 || error.status === 409 ? 400 : (error.status as 400 | 500 | 502 | 503));
        }
        return c.json({ ok: false, code: 'SUBMIT_FAILED', error: 'Unable to resolve credentials for this form.' }, 500);
      }

      // Separate DOM-fillable fields vs picker answers (`choice` / `date`).
      const fillOps: Array<{ handle: string; value: string; key: string }> = [];
      const pickerAnswers: Record<string, string> = {};
      for (const field of record.fields) {
        const value = resolvedValues[field.key];
        if (value === undefined) continue;
        if (field.purpose === 'choice' || field.purpose === 'date') {
          pickerAnswers[field.label] = value;
        } else {
          const handle = mem.fieldHandles.get(field.key);
          if (handle) fillOps.push({ handle, value, key: field.key });
        }
      }

      let fillStage: 'filled' | 'submitted' = 'filled';
      const filledKeys = new Set<string>();
      const manager = service.getBrowserSessionManager?.(record.conversationId);

      if (fillOps.length > 0) {
        if (!manager) {
          finalized = true;
          const view = markBrowserInputFormTerminal(formId, { status: 'invalid', outcome: 'stale', idempotencyKey });
          publishForm(record.conversationId, view);
          const reply: BrowserInputFormSubmitOutcome = { state: 'stale', view, fields: [] };
          mem.idempotentReplies.set(idempotencyKey, reply);
          return c.json({ ok: true, payload: reply });
        }

        const fillResult = await manager.fillSecureForm(record.conversationId, {
          fillToken: mem.fillToken,
          operationId: idempotencyKey,
          fields: fillOps.map((op) => ({ handle: op.handle, value: op.value })),
          ...(mem.submitHandle ? { submitHandle: mem.submitHandle } : {}),
        });

        if (!fillResult.ok) {
          log.warn(
            {
              formId,
              conversationId: record.conversationId,
              siteOrigin: record.siteOrigin,
              code: fillResult.code,
              errorMessage: fillResult.message,
            },
            `Browser input form fill failed (${fillResult.code}): ${fillResult.message}`,
          );
          if (fillResult.code === 'FORM_VALUE_TOO_LONG') {
            return c.json({ ok: false, code: 'VALUE_TOO_LONG', error: fillResult.message }, 400);
          }
          const outcome =
            fillResult.code === 'HUMAN_CONTROL_ACTIVE'
            || fillResult.code === 'SESSION_BUSY'
            || fillResult.code === 'FORM_OUTCOME_UNKNOWN'
              ? 'not_filled'
              : 'stale';
          finalized = true;
          const view = markBrowserInputFormTerminal(formId, { status: 'invalid', outcome, idempotencyKey });
          publishForm(record.conversationId, view);
          const reply: BrowserInputFormSubmitOutcome = { state: outcome, view, fields: [] };
          mem.idempotentReplies.set(idempotencyKey, reply);
          return c.json({ ok: true, payload: reply });
        }

        fillStage = fillResult.stage;
        for (const op of fillOps) filledKeys.add(op.key);
      }

      // Deferred login save (promote only after site login succeeds) & immediate save for opted-in personal info.
      let savedNote: string | undefined;
      if (deferredLoginSave) {
        const policy = isSensitiveFinancialOrigin(record.siteOrigin) ? 'manual_only' : 'ask';
        stagedVaultSaves.stage({
          conversationId: record.conversationId,
          assistanceId: formId,
          origin: record.siteOrigin,
          username: deferredLoginSave.username,
          password: deferredLoginSave.password,
          policy,
          actorKind: 'user',
        });
      }
      if (vault && personalToSave.length > 0) {
        let savedPersonalCount = 0;
        for (const item of personalToSave) {
          try {
            vault.createPersonalInfo({
              detailKind: item.detailKind,
              value: item.value,
              owner: record.forSomeoneElse ? undefined : (record.preferOwner || '我'),
              ...(item.fieldLabel ? { fieldLabel: item.fieldLabel } : {}),
            });
            savedPersonalCount += 1;
          } catch {
            // Ignore duplicates or vault-full errors without failing the webpage fill.
          }
        }
        if (savedPersonalCount > 0) {
          savedNote = '用户勾选的新个人信息已存入保险箱。';
        }
      }

      vault?.recordAudit({
        action: auditAction,
        origin: record.siteOrigin,
        ...(auditCredentialId ? { credentialId: auditCredentialId } : {}),
        actorKind: 'user',
        conversationId: record.conversationId,
        outcome: 'ok',
        detail: `Submitted browser_request_input (${parsed.data.mode}, ${fillStage})`,
      });

      const fieldStatuses = record.fields.map((f) => ({
        key: f.key,
        status: (
          filledKeys.has(f.key) ? 'filled'
            : (f.purpose === 'choice' || f.purpose === 'date') && resolvedValues[f.key] !== undefined ? 'answered'
              : 'not_filled'
        ) as 'filled' | 'answered' | 'not_filled',
      }));

      finalized = true;
      const view = markBrowserInputFormTerminal(formId, {
        status: 'filled',
        outcome: 'submitted',
        pickedSummary,
        idempotencyKey,
        queueResume: {
          filledFields: record.fields.filter((f) => filledKeys.has(f.key)).map((f) => f.label),
          stage: fillStage,
          ...(Object.keys(pickerAnswers).length > 0 ? { pickerAnswers } : {}),
          ...(savedNote ? { savedNote } : {}),
        },
      });
      publishForm(record.conversationId, view);
      service.kickBrowserInputResume?.(record.conversationId, record.originRunId);

      const reply: BrowserInputFormSubmitOutcome = {
        state: 'submitted',
        view,
        fields: fieldStatuses,
        ...(Object.keys(pickerAnswers).length > 0 ? { pickerAnswers } : {}),
      };
      mem.idempotentReplies.set(idempotencyKey, reply);
      return c.json({ ok: true, payload: reply });
      } finally {
        if (!finalized) {
          releaseBrowserInputFormSubmission(formId);
        }
      }
    },
  );

  /** One-step takeover open: acquires control directly when managed, or focuses Chrome extension tab. */
  authenticated.post('/api/browser/takeover/:assistanceId/open', strictRateLimitMiddleware, async (c) => {
    if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
    setNoStore(c);
    const assistanceId = c.req.param('assistanceId');
    const parsed = takeoverOpenBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, code: 'INVALID_REQUEST', error: 'conversationId is required.' }, 400);
    }
    const { conversationId, clientId, autoAcquireControl = true } = parsed.data;
    const wait = browserAssistance(conversationId);
    if (!wait || wait.id !== assistanceId || wait.status !== 'open') {
      return c.json({ ok: false, code: 'TAKEOVER_CLOSED', error: 'This takeover request is no longer active.' }, 409);
    }

    const expired = expireBrowserAssistanceIfNeeded(conversationId);
    if (expired) {
      const expiredView = toBrowserTakeoverView(expired);
      publishTakeover(conversationId, expiredView);
      return c.json({
        ok: false,
        code: 'TAKEOVER_EXPIRED',
        error: 'This takeover request has expired.',
        payload: { takeover: expiredView },
      }, 409);
    }

    const principal = getGatewayPrincipal(c);
    const actorKey = clientId ? `${principal.principalId}:${clientId}` : undefined;
    let activeWait = wait;
    if (
      !activeWait.checkpoint.extensionTab
      && typeof service.managedBrowserLive?.available === 'function'
      && !service.managedBrowserLive.available(conversationId)
      && typeof service.recoverManagedBrowserAssistance === 'function'
    ) {
      try {
        await service.recoverManagedBrowserAssistance(conversationId, assistanceId, actorKey, principal.deviceId);
        const latest = browserAssistance(conversationId);
        if (!latest || latest.id !== assistanceId || latest.status !== 'open') {
          return c.json({ ok: false, code: 'TAKEOVER_CLOSED', error: 'This takeover request is no longer active.' }, 409);
        }
        activeWait = latest;
      } catch (error) {
        if (error instanceof ManagedBrowserLiveError) {
          return c.json({ ok: false, code: error.code, error: error.message }, error.status as 409);
        }
        throw error;
      }
    }

    refreshBrowserAssistancePin(conversationId, assistanceId);
    const updated = updateBrowserAssistancePhase(conversationId, assistanceId, 'controlling') ?? activeWait;
    const view = toBrowserTakeoverView(updated);
    publishTakeover(conversationId, view);

    let controlStatus: unknown;
    if (autoAcquireControl && clientId && !updated.checkpoint.extensionTab) {
      try {
        controlStatus = await service.managedBrowserLive.takeover(
          conversationId,
          {
            actorKey: `${principal.principalId}:${clientId}`,
            principalId: principal.principalId,
            deviceId: principal.deviceId,
            deviceName: principal.kind === 'device' ? 'Mobile' : 'xopc',
          },
          updated.checkpoint.browserSessionId,
          assistanceId,
        );
      } catch (error) {
        if (!(error instanceof ManagedBrowserLiveError)) {
          // Best-effort auto-acquire; client falls back to panel takeover if needed.
        }
      }
    }

    return c.json({ ok: true, payload: { takeover: view, ...(controlStatus ? { controlStatus } : {}) } });
  });

  /** Dismiss takeover pane without completing: releases lease and updates capsule in-place to "Continue takeover". */
  authenticated.post('/api/browser/takeover/:assistanceId/dismiss', strictRateLimitMiddleware, async (c) => {
    if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
    setNoStore(c);
    const assistanceId = c.req.param('assistanceId');
    const parsed = takeoverActionBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, code: 'INVALID_REQUEST', error: 'conversationId is required.' }, 400);
    }
    const { conversationId, clientId } = parsed.data;
    const wait = browserAssistance(conversationId);
    if (!wait || wait.id !== assistanceId || wait.status !== 'open') {
      return c.json({ ok: true, payload: { takeover: wait ? toBrowserTakeoverView(wait) : null } });
    }

    if (clientId && !wait.checkpoint.extensionTab) {
      try {
        const principal = getGatewayPrincipal(c);
        service.managedBrowserLive.release(conversationId, `${principal.principalId}:${clientId}`);
      } catch {
        // Ignore if lease already expired.
      }
    }

    const updated = updateBrowserAssistancePhase(conversationId, assistanceId, 'in_progress') ?? wait;
    const view = toBrowserTakeoverView(updated);
    publishTakeover(conversationId, view);
    return c.json({ ok: true, payload: { takeover: view } });
  });

  /** Complete takeover and hand back to the assistant: releases lease, resumes run, updates capsule to "Completed". */
  authenticated.post('/api/browser/takeover/:assistanceId/complete', strictRateLimitMiddleware, async (c) => {
    if (!hasChatScope(c)) return c.json({ ok: false, error: 'Chat scope required.' }, 403);
    setNoStore(c);
    const assistanceId = c.req.param('assistanceId');
    const parsed = takeoverActionBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, code: 'INVALID_REQUEST', error: 'conversationId is required.' }, 400);
    }
    const { conversationId, clientId } = parsed.data;
    const wait = browserAssistance(conversationId);
    if (!wait || wait.id !== assistanceId) {
      return c.json({ ok: false, code: 'TAKEOVER_NOT_FOUND', error: 'Takeover request not found.' }, 404);
    }

    if (wait.status === 'open') {
      if (clientId && !wait.checkpoint.extensionTab) {
        try {
          const principal = getGatewayPrincipal(c);
          service.managedBrowserLive.handback(
            conversationId,
            `${principal.principalId}:${clientId}`,
            undefined,
            wait.checkpoint.browserSessionId,
            assistanceId,
            principal.deviceId,
          );
        } catch {
          // Proceed directly to resumeBrowserAssistance below if lease wasn't held.
        }
      }
      try {
        service.resumeBrowserAssistance(conversationId, assistanceId);
      } catch (error) {
        if (error instanceof BrowserAssistanceError) {
          return c.json({ ok: false, code: error.code, error: error.message }, error.status as 409);
        }
        throw error;
      }
    }

    const latest = browserAssistance(conversationId) ?? wait;
    const view = {
      ...toBrowserTakeoverView(latest),
      phase: 'completed' as const,
      revision: Math.max(latest.version, wait.version + 1),
    };
    publishTakeover(conversationId, view);
    return c.json({ ok: true, payload: { takeover: view } });
  });
}

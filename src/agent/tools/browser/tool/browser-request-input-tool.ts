import { randomUUID } from 'node:crypto';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';
import {
  BROWSER_INPUT_PURPOSES,
  classifyBrowserInputCategory,
  isSensitiveFinancialOrigin,
  type BrowserInputFieldDefinition,
  type BrowserInputFormView,
  type BrowserInputPurpose,
  type BrowserVaultPersonalDetailKind,
} from '@xopcai/gateway-contract';

import type { BrowserSessionManager, BrowserPreferredTarget } from '../../../../browser/engine/browser-session-manager.js';
import {
  buildDefaultFieldDefinition,
  createBrowserInputForm,
} from '../../../../browser/input-forms.js';
import type { BrowserVaultService } from '../../../../browser/vault/browser-vault.js';
import { getEmbeddedExecutionRunId } from '../../../embedded/execution-context.js';

const BrowserInputPurposeType = Type.Unsafe<BrowserInputPurpose>(
  Type.String({ enum: [...BROWSER_INPUT_PURPOSES] }),
);

export const BrowserRequestInputFieldSchema = Type.Object({
  ref: Type.Optional(Type.String({
    maxLength: 64,
    description: 'Fresh element ref from page.observe() (e.g. "@s2:e5"). Required for text/secret inputs; omit for choice/date picker questions.',
  })),
  purpose: BrowserInputPurposeType,
  label: Type.Optional(Type.String({
    minLength: 1,
    maxLength: 30,
    description: 'Human-readable field label (required for verification, custom, choice, and date).',
  })),
  required: Type.Optional(Type.Boolean()),
  prefill: Type.Optional(Type.String({
    maxLength: 320,
    description: 'Optional prefill for non-secret account/personal fields only; NEVER pass passwords or OTPs.',
  })),
  options: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40 }), {
    minItems: 2,
    maxItems: 12,
    description: 'Allowed options when purpose is "choice".',
  })),
}, { additionalProperties: false });

export const BrowserRequestInputSchema = Type.Object({
  title: Type.String({
    minLength: 1,
    maxLength: 80,
    description: 'Short user-language title for the input capsule/card (e.g. "登录顺丰同城", "填写联系信息").',
  }),
  message: Type.Optional(Type.String({
    maxLength: 240,
    description: 'Optional one-line note explaining why input is needed or why the previous attempt was rejected.',
  })),
  fields: Type.Array(BrowserRequestInputFieldSchema, {
    minItems: 1,
    maxItems: 8,
    description: '1 to 8 webpage fields in page order.',
  }),
  submitRef: Type.Optional(Type.String({
    maxLength: 64,
    description: 'Optional fresh ref of the login/verify submit button. Recommended for OTP; NEVER pass a payment, checkout, or order placement button.',
  })),
  retryReason: Type.Optional(Type.String({
    maxLength: 200,
    description: 'Reason the prior fill was rejected by the site. When set, silent auto-fill is disabled so the user can choose or edit.',
  })),
  preferOwner: Type.Optional(Type.String({
    maxLength: 32,
    description: 'Preferred personal-info Vault owner (e.g. "我", "妈妈").',
  })),
  forSomeoneElse: Type.Optional(Type.Boolean({
    description: 'Set true when filling personal details for someone else so self entries are not prioritized.',
  })),
  browserTarget: Type.Optional(Type.Union([
    Type.Literal('builtin'),
    Type.Literal('chrome'),
  ])),
}, { additionalProperties: false });

export type BrowserRequestInputParams = Static<typeof BrowserRequestInputSchema>;

export interface CreateBrowserRequestInputToolDeps {
  sessionManager: BrowserSessionManager;
  getTaskId: () => string;
  getVault?: () => BrowserVaultService | undefined;
  emitFormEvent?: (view: BrowserInputFormView) => void;
  toolSurface?: 'browser' | 'mcp';
}

const PERSONAL_DETAIL_SET = new Set<BrowserVaultPersonalDetailKind>([
  'name',
  'phone',
  'email',
  'address',
  'id_number',
  'birth_date',
  'custom',
]);

function isPickerField(purpose: BrowserInputPurpose): boolean {
  return purpose === 'choice' || purpose === 'date';
}

export function createBrowserRequestInputTool(
  deps: CreateBrowserRequestInputToolDeps,
): AgentTool<typeof BrowserRequestInputSchema, Record<string, unknown>> {
  return {
    name: 'browser_request_input',
    label: '🔑 Browser Request Input',
    description:
      'Collect website sign-in credentials, verification codes (OTP), identity-check answers, or missing personal details securely via Vault selection or a secure modal, and fill them directly into the active browser page without exposing plaintext to chat or the model. '
      + 'Always pass fresh element refs from the latest `page.observe()` call. '
      + 'If a low-risk non-financial site has a unique Vault login with `auto` policy (and no retryReason), the host fills it automatically without interrupting the user; otherwise the user selects from Vault or enters values securely. '
      + 'For QR sign-in, CAPTCHA/sliders, payment confirmation, Passkeys, or non-text interactive controls, use `browser_takeover` instead.',
    parameters: BrowserRequestInputSchema,

    async execute(toolCallId, rawParams) {
      const params = rawParams as BrowserRequestInputParams;
      const taskId = deps.getTaskId();
      const title = params.title.trim();
      const message = params.message?.trim() || undefined;
      if (!title || !Array.isArray(params.fields) || params.fields.length === 0) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'INVALID_REQUEST', message: 'title and at least one field are required.' }) }],
          details: { ok: false, error: 'INVALID_REQUEST' },
        };
      }

      // Validate field shapes before inspecting DOM.
      const domRefIndexes: number[] = [];
      const domRefs: string[] = [];
      for (let i = 0; i < params.fields.length; i += 1) {
        const f = params.fields[i]!;
        if (f.purpose === 'choice' && (!f.options || f.options.length < 2)) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'INVALID_REQUEST', message: 'choice field requires 2 to 12 options.' }) }],
            details: { ok: false, error: 'INVALID_REQUEST' },
          };
        }
        if ((f.purpose === 'verification' || f.purpose === 'custom' || f.purpose === 'choice' || f.purpose === 'date') && !f.label?.trim()) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'INVALID_REQUEST', message: `Field purpose "${f.purpose}" requires an explicit label.` }) }],
            details: { ok: false, error: 'INVALID_REQUEST' },
          };
        }
        if (!isPickerField(f.purpose)) {
          const ref = f.ref?.trim();
          if (!ref) {
            return {
              content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'INVALID_REQUEST', message: `Field "${f.purpose}" requires a fresh DOM ref from page.observe().` }) }],
              details: { ok: false, error: 'INVALID_REQUEST' },
            };
          }
          domRefIndexes.push(i);
          domRefs.push(ref);
        }
      }

      const snapshot = await deps.sessionManager.getActiveSessionSnapshot(taskId);
      if (!snapshot) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: 'BROWSER_TARGET_UNAVAILABLE',
              hint: 'No active browser session found. Open the target URL with `browser` first, call `page.observe()`, then invoke `browser_request_input`.',
            }),
          }],
          details: { ok: false, error: 'BROWSER_TARGET_UNAVAILABLE' },
        };
      }

      const inspected = await deps.sessionManager.inspectSecureForm(taskId, {
        refs: domRefs,
        ...(params.submitRef?.trim() ? { submitRef: params.submitRef.trim() } : {}),
      });
      if (!inspected.ok) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: inspected.code,
              message: inspected.message,
              ...(inspected.ref ? { ref: inspected.ref } : {}),
            }),
          }],
          details: { ok: false, error: inspected.code },
        };
      }

      const fieldDefs: BrowserInputFieldDefinition[] = [];
      const fieldHandles = new Map<string, string>();
      let domCursor = 0;
      for (let i = 0; i < params.fields.length; i += 1) {
        const rawField = params.fields[i]!;
        let domFact: typeof inspected.fields[number] | undefined;
        if (domRefIndexes[domCursor] === i) {
          domFact = inspected.fields[domCursor];
          domCursor += 1;
        }
        const def = buildDefaultFieldDefinition(
          i,
          {
            purpose: rawField.purpose,
            label: rawField.label,
            required: rawField.required,
            prefill: rawField.prefill,
            options: rawField.options,
            maxLength: domFact && domFact.maxLength > 0 ? domFact.maxLength : undefined,
          },
          domFact?.labelText,
        );
        fieldDefs.push(def);
        if (domFact) {
          fieldHandles.set(def.key, domFact.handle);
        }
      }

      const category = classifyBrowserInputCategory(fieldDefs.map((f) => f.purpose));
      const vault = deps.getVault?.();
      const siteOrigin = inspected.origin;

      // Preserve xopc's `auto` policy fast-path for low-risk non-financial sites
      // (with 120s anti-loop protection and retryReason downgrade).
      if (
        vault
        && category === 'credential'
        && !isSensitiveFinancialOrigin(siteOrigin)
        && !params.retryReason?.trim()
        && !deps.sessionManager.hasRecentAutoFill(taskId, siteOrigin, 120_000)
      ) {
        const autoMatches = vault.matchOrigin(siteOrigin).filter((entry) => entry.policy === 'auto');
        if (autoMatches.length === 1) {
          const entry = autoMatches[0]!;
          const purposes = fieldDefs.map((f) => f.purpose);
          const isOtpOnly = purposes.length === 1 && purposes[0] === 'otp';
          const isLoginFill = purposes.every((p) => p === 'account' || p === 'password')
            && purposes.includes('password');

          if (isOtpOnly && entry.hasTotp) {
            try {
              const totp = await vault.generateTotpForOriginAsync(entry.id, siteOrigin);
              const handle = fieldHandles.get(fieldDefs[0]!.key);
              if (handle) {
                const filled = await deps.sessionManager.fillSecureForm(taskId, {
                  fillToken: inspected.fillToken,
                  operationId: randomUUID(),
                  fields: [{ handle, value: totp.code }],
                  ...(inspected.submitHandle ? { submitHandle: inspected.submitHandle } : {}),
                });
                if (filled.ok) {
                  deps.sessionManager.recordAutoFill(taskId, siteOrigin);
                  vault.recordAudit({
                    action: 'auto_fill_totp',
                    origin: siteOrigin,
                    credentialId: entry.id,
                    actorKind: 'auto_policy',
                    conversationId: taskId,
                    outcome: 'ok',
                    detail: `Auto-filled 2FA via browser_request_input (${filled.stage})`,
                  });
                  const receipt = {
                    ok: true,
                    status: 'auto_filled',
                    stage: filled.stage,
                    category,
                    site: { origin: siteOrigin },
                    fields: fieldDefs.map((f) => ({ key: f.key, purpose: f.purpose, status: 'filled' })),
                    hint: 'Filled 2FA code via auto-policy Vault entry without interrupting the user. Inspect the page to confirm outcome.',
                  };
                  return {
                    content: [{ type: 'text', text: JSON.stringify(receipt) }],
                    details: receipt,
                  };
                }
              }
            } catch {
              // Fall through to interactive selection/form card on any auto-fill error.
            }
          } else if (isLoginFill) {
            try {
              const resolved = await vault.resolveSecretForOriginAsync(entry.id, siteOrigin);
              const fillOps: Array<{ handle: string; value: string }> = [];
              for (const def of fieldDefs) {
                const handle = fieldHandles.get(def.key);
                if (!handle) continue;
                if (def.purpose === 'account') fillOps.push({ handle, value: resolved.secret.username });
                else if (def.purpose === 'password') fillOps.push({ handle, value: resolved.secret.password });
              }
              if (fillOps.length > 0) {
                const filled = await deps.sessionManager.fillSecureForm(taskId, {
                  fillToken: inspected.fillToken,
                  operationId: randomUUID(),
                  fields: fillOps,
                  ...(inspected.submitHandle ? { submitHandle: inspected.submitHandle } : {}),
                });
                if (filled.ok) {
                  deps.sessionManager.recordAutoFill(taskId, siteOrigin);
                  vault.recordAudit({
                    action: 'auto_fill_password',
                    origin: siteOrigin,
                    credentialId: entry.id,
                    actorKind: 'auto_policy',
                    conversationId: taskId,
                    outcome: 'ok',
                    detail: `Auto-filled login via browser_request_input (${filled.stage})`,
                  });
                  const receipt = {
                    ok: true,
                    status: 'auto_filled',
                    stage: filled.stage,
                    category,
                    site: { origin: siteOrigin },
                    fields: fieldDefs.map((f) => ({ key: f.key, purpose: f.purpose, status: 'filled' })),
                    hint: 'Filled credentials via auto-policy Vault entry without interrupting the user. Call page.observe() to verify sign-in outcome.',
                  };
                  return {
                    content: [{ type: 'text', text: JSON.stringify(receipt) }],
                    details: receipt,
                  };
                }
              }
            } catch {
              // Fall through to interactive selection/form card on any auto-fill error.
            }
          }
        }
      }

      // Compute Vault match counts (counts & owner names only — never values or hints).
      let savedCount = 0;
      const savedOwners = new Set<string>();
      if (vault) {
        if (category === 'credential') {
          const isOtpOnly = fieldDefs.length === 1 && fieldDefs[0]!.purpose === 'otp';
          if (isOtpOnly) {
            savedCount = vault.matchOrigin(siteOrigin).filter((item) => item.hasTotp).length;
          } else if (fieldDefs.some((f) => f.purpose === 'password' || f.purpose === 'new_password')) {
            savedCount = vault.matchOrigin(siteOrigin).length + vault.matchGenericCredentialsForOrigin(siteOrigin).length;
          }
        } else {
          for (const f of fieldDefs) {
            if (!PERSONAL_DETAIL_SET.has(f.purpose as BrowserVaultPersonalDetailKind)) continue;
            const matches = vault.matchPersonalInfo(f.purpose as BrowserVaultPersonalDetailKind, {
              preferOwner: params.preferOwner,
              forSomeoneElse: params.forSomeoneElse,
            });
            if (matches.length > 0) {
              savedCount += 1;
              for (const m of matches) {
                if (m.owner) savedOwners.add(m.owner);
              }
            }
          }
        }
      }

      const mode = savedCount > 0 ? 'selection' : 'form';
      const runId = getEmbeddedExecutionRunId() ?? `run:${toolCallId}`;
      const preferredTarget: BrowserPreferredTarget | undefined = params.browserTarget;
      const browserTarget: 'builtin' | 'chrome' =
        preferredTarget === 'chrome' || snapshot.targetGroup === 'chrome' ? 'chrome' : 'builtin';

      const created = createBrowserInputForm({
        conversationId: taskId,
        runId,
        toolCallId,
        browserSessionId: snapshot.sessionId,
        siteOrigin,
        title,
        message,
        fields: fieldDefs,
        mode,
        preferOwner: params.preferOwner?.trim() || undefined,
        forSomeoneElse: params.forSomeoneElse,
        fillToken: inspected.fillToken,
        fieldHandles,
        submitHandle: inspected.submitHandle,
        browserTarget,
        toolSurface: deps.toolSurface ?? 'browser',
      });

      for (const oldView of created.supersededViews) {
        deps.emitFormEvent?.(oldView);
      }
      deps.emitFormEvent?.(created.view);

      const receipt = {
        ok: true,
        status: 'waiting' as const,
        kind: 'browser_input_form' as const,
        formId: created.view.formId,
        mode,
        category,
        site: { origin: siteOrigin, host: created.view.siteHost },
        savedCount,
        ...(savedOwners.size > 0 ? { savedOwners: [...savedOwners].slice(0, 8) } : {}),
        fields: fieldDefs.map((f) => ({ key: f.key, purpose: f.purpose, label: f.label, prefilled: Boolean(f.prefill) })),
        expiresAt: created.view.expiresAt,
      };
      return {
        content: [{
          type: 'text',
          text: `${JSON.stringify(receipt)}\nWaiting for the user to complete the secure browser input card. Keep your reply to 1 short sentence and end the current run now.`,
        }],
        details: {
          ...receipt,
          formView: created.view,
        },
      };
    },
  };
}

import { randomBytes } from 'node:crypto';
import type { ElementHandle, Page } from 'playwright-core';
import { browserVaultOrigin } from '@xopcai/gateway-contract';

import { createLogger } from '../../utils/logger.js';
import { parseElementRef, resolveElementRefHandle } from './page-observer.js';

const log = createLogger('SecureForm');

export interface SecureFormFieldFact {
  ref: string;
  handle: string;
  tag: string;
  type: string;
  autocomplete: string;
  maxLength: number;
  inputMode: string;
  visible: boolean;
  editable: boolean;
  frameOrigin: string;
  labelText: string;
}

export type SecureFormInspectResult =
  | {
      ok: true;
      origin: string;
      url: string;
      documentKey: string;
      fillToken: string;
      fields: SecureFormFieldFact[];
      submitHandle?: string;
      submitLabel?: string;
    }
  | {
      ok: false;
      code:
        | 'STALE_REF'
        | 'SCRIPT_EXECUTED_ON_PAGE'
        | 'REF_NOT_FOUND'
        | 'INVALID_CONTROL'
        | 'INSECURE_ORIGIN'
        | 'PAGE_CLOSED'
        | 'HIGH_RISK_SUBMIT';
      message: string;
      ref?: string;
    };

export type SecureFormVerifyResult =
  | { ok: true; origin: string; documentKey: string }
  | {
      ok: false;
      code: 'FORM_TOKEN_INVALID' | 'FORM_STALE' | 'HUMAN_CONTROL_ACTIVE' | 'SESSION_BUSY' | 'PAGE_CLOSED';
      message: string;
    };

export interface SecureFormFillRequest {
  fillToken: string;
  operationId: string;
  fields: Array<{ handle: string; value: string }>;
  submitHandle?: string;
}

export type SecureFormFillResult =
  | {
      ok: true;
      stage: 'filled' | 'submitted';
      fields: Array<{ handle: string; status: 'filled' }>;
    }
  | {
      ok: false;
      code:
        | 'FORM_TOKEN_INVALID'
        | 'FORM_STALE'
        | 'FORM_VALUE_TOO_LONG'
        | 'FORM_OUTCOME_UNKNOWN'
        | 'HUMAN_CONTROL_ACTIVE'
        | 'SESSION_BUSY'
        | 'PAGE_CLOSED';
      message: string;
    };

interface StoredFieldBinding {
  ref: string;
  handle: string;
  tag: string;
  type: string;
  maxLength: number;
  element: ElementHandle;
}

interface StoredSubmitBinding {
  ref: string;
  handle: string;
  label: string;
  element: ElementHandle;
}

interface ActiveSecureForm {
  fillToken: string;
  documentKey: string;
  origin: string;
  fields: Map<string, StoredFieldBinding>;
  submit?: StoredSubmitBinding;
  used: boolean;
  operations: Map<string, SecureFormFillResult>;
  createdAt: number;
}

interface PageState {
  epoch: number;
  lastDocumentKey: string;
  scriptTaintedDocuments: Set<string>;
  activeForm?: ActiveSecureForm;
}

const HIGH_RISK_SUBMIT_RE =
  /(?:pay\s*now|place\s*order|confirm\s*(?:payment|order|purchase|transfer)|complete\s*purchase|submit\s*order|立即支付|确认支付|立即付款|提交订单|确认下单|确认转账|立即购买)/i;

function normalizeDocumentKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

function randomToken(prefix: string, bytes: number): string {
  return `${prefix}${randomBytes(bytes).toString('base64url')}`;
}

function safePageUrl(page: Page): string {
  try {
    return page.url();
  } catch {
    return '';
  }
}

async function disposeForm(form: ActiveSecureForm | undefined): Promise<void> {
  if (!form) return;
  const handles: ElementHandle[] = [...form.fields.values()].map((f) => f.element);
  if (form.submit) handles.push(form.submit.element);
  await Promise.all(handles.map((h) => h.dispose().catch(() => {})));
}

/**
 * In-memory, host-only manager for snapshot epochs, script-taint tracking, and
 * handle-bound secure form inspection/filling (`browser_request_input`).
 */
export class PageSecureFormManager {
  private readonly states = new WeakMap<Page, PageState>();

  private getState(page: Page): PageState {
    let state = this.states.get(page);
    if (!state) {
      state = {
        epoch: 0,
        lastDocumentKey: normalizeDocumentKey(safePageUrl(page)),
        scriptTaintedDocuments: new Set<string>(),
      };
      this.states.set(page, state);
    }
    const currentDoc = normalizeDocumentKey(safePageUrl(page));
    if (currentDoc && state.lastDocumentKey && currentDoc !== state.lastDocumentKey) {
      state.lastDocumentKey = currentDoc;
      state.epoch += 1;
      void disposeForm(state.activeForm);
      state.activeForm = undefined;
    }
    return state;
  }

  getCurrentEpoch(page: Page): number {
    return this.getState(page).epoch;
  }

  nextObservationEpoch(page: Page): number {
    const state = this.getState(page);
    state.epoch += 1;
    state.lastDocumentKey = normalizeDocumentKey(safePageUrl(page));
    return state.epoch;
  }

  advanceEpochOnMutation(page: Page): void {
    const state = this.getState(page);
    state.epoch += 1;
    state.lastDocumentKey = normalizeDocumentKey(safePageUrl(page));
  }

  markScriptExecuted(page: Page): void {
    const state = this.getState(page);
    const docKey = normalizeDocumentKey(safePageUrl(page));
    if (docKey) {
      state.scriptTaintedDocuments.add(docKey);
      if (state.scriptTaintedDocuments.size > 512) {
        const first = state.scriptTaintedDocuments.values().next().value;
        if (first) state.scriptTaintedDocuments.delete(first);
      }
    }
    state.epoch += 1;
  }

  isDocumentScriptTainted(page: Page): boolean {
    const state = this.getState(page);
    const docKey = normalizeDocumentKey(safePageUrl(page));
    return Boolean(docKey && state.scriptTaintedDocuments.has(docKey));
  }

  async clearPage(page: Page): Promise<void> {
    const state = this.states.get(page);
    if (!state) return;
    await disposeForm(state.activeForm);
    state.activeForm = undefined;
  }

  async inspect(
    page: Page,
    params: { refs: readonly string[]; submitRef?: string },
  ): Promise<SecureFormInspectResult> {
    if (page.isClosed()) {
      return { ok: false, code: 'PAGE_CLOSED', message: 'Browser page is closed.' };
    }
    const url = safePageUrl(page);
    const origin = browserVaultOrigin(url);
    if (!origin) {
      return {
        ok: false,
        code: 'INSECURE_ORIGIN',
        message: 'Secure form input requires an HTTPS page (or localhost). Use browser_takeover on non-HTTPS pages.',
      };
    }

    const state = this.getState(page);
    const documentKey = normalizeDocumentKey(url);
    if (state.scriptTaintedDocuments.has(documentKey)) {
      return {
        ok: false,
        code: 'SCRIPT_EXECUTED_ON_PAGE',
        message:
          'Custom script executed on this document before requesting secure input. Reload the page cleanly and take a fresh page.observe(), or use browser_takeover instead.',
      };
    }

    const currentEpoch = state.epoch;
    const allRefsToCheck = [...params.refs, ...(params.submitRef ? [params.submitRef] : [])];
    for (const rawRef of allRefsToCheck) {
      const parsed = parseElementRef(rawRef);
      if (parsed.epoch !== undefined && currentEpoch > 0 && parsed.epoch < currentEpoch) {
        return {
          ok: false,
          code: 'STALE_REF',
          ref: rawRef,
          message: `Reference "${rawRef}" is stale (current snapshot epoch is s${currentEpoch}). Call page.observe() to refresh refs.`,
        };
      }
    }

    const resolvedFields = new Map<string, StoredFieldBinding>();
    const fieldFacts: SecureFormFieldFact[] = [];
    const acquiredHandles: ElementHandle[] = [];

    try {
      for (const rawRef of params.refs) {
        let el: ElementHandle;
        try {
          el = await resolveElementRefHandle(page, rawRef);
        } catch {
          await Promise.all(acquiredHandles.map((h) => h.dispose().catch(() => {})));
          return {
            ok: false,
            code: 'REF_NOT_FOUND',
            ref: rawRef,
            message: `Element ref "${rawRef}" could not be resolved. Call page.observe() to refresh refs.`,
          };
        }
        acquiredHandles.push(el);

        const meta = await el.evaluate((node: unknown) => {
          const input = node as {
            tagName?: string;
            type?: string;
            autocomplete?: string;
            maxLength?: number;
            inputMode?: string;
            disabled?: boolean;
            readOnly?: boolean;
            isContentEditable?: boolean;
            isConnected?: boolean;
            getAttribute?: (name: string) => string | null;
            labels?: ArrayLike<{ textContent?: string }>;
            ownerDocument?: { location?: { origin?: string } };
          };
          const tag = (input.tagName || '').toLowerCase();
          const effectiveType = tag === 'input' ? ((input.type || 'text').toLowerCase()) : tag;
          const attrMax = input.getAttribute?.('maxlength');
          const parsedMax = attrMax !== null && attrMax !== undefined && /^\d+$/.test(attrMax)
            ? Number.parseInt(attrMax, 10)
            : (typeof input.maxLength === 'number' && input.maxLength > 0 ? input.maxLength : -1);
          const labelText = (
            input.getAttribute?.('aria-label')
            || (input.labels && input.labels.length > 0 ? input.labels[0]?.textContent : '')
            || input.getAttribute?.('placeholder')
            || input.getAttribute?.('name')
            || ''
          ).trim().slice(0, 60);
          return {
            tag,
            type: effectiveType,
            autocomplete: (input.autocomplete || input.getAttribute?.('autocomplete') || '').trim(),
            maxLength: parsedMax,
            inputMode: (input.inputMode || input.getAttribute?.('inputmode') || '').trim(),
            editable: !input.disabled && !input.readOnly && (tag === 'input' || tag === 'textarea' || Boolean(input.isContentEditable)),
            connected: input.isConnected !== false,
            frameOrigin: input.ownerDocument?.location?.origin || '',
            labelText,
          };
        });

        const visible = await el.isVisible().catch(() => false);
        if (!meta.connected || !visible || !meta.editable) {
          await Promise.all(acquiredHandles.map((h) => h.dispose().catch(() => {})));
          return {
            ok: false,
            code: 'INVALID_CONTROL',
            ref: rawRef,
            message: `Element "${rawRef}" is not a visible editable input control.`,
          };
        }

        const handle = randomToken('h_', 18);
        resolvedFields.set(handle, {
          ref: rawRef,
          handle,
          tag: meta.tag,
          type: meta.type,
          maxLength: meta.maxLength,
          element: el,
        });
        fieldFacts.push({
          ref: rawRef,
          handle,
          tag: meta.tag,
          type: meta.type,
          autocomplete: meta.autocomplete,
          maxLength: meta.maxLength,
          inputMode: meta.inputMode,
          visible,
          editable: meta.editable,
          frameOrigin: meta.frameOrigin || origin,
          labelText: meta.labelText,
        });
      }

      let submitBinding: StoredSubmitBinding | undefined;
      if (params.submitRef) {
        let submitEl: ElementHandle;
        try {
          submitEl = await resolveElementRefHandle(page, params.submitRef);
        } catch {
          await Promise.all(acquiredHandles.map((h) => h.dispose().catch(() => {})));
          return {
            ok: false,
            code: 'REF_NOT_FOUND',
            ref: params.submitRef,
            message: `Submit button ref "${params.submitRef}" could not be resolved. Call page.observe() to refresh refs.`,
          };
        }
        acquiredHandles.push(submitEl);
        const submitLabel = await submitEl.evaluate((node: unknown) => {
          const el = node as { innerText?: string; textContent?: string; value?: string; getAttribute?: (k: string) => string | null };
          return (el.getAttribute?.('aria-label') || el.innerText || el.value || el.textContent || '').trim().slice(0, 80);
        }).catch(() => '');

        if (HIGH_RISK_SUBMIT_RE.test(submitLabel)) {
          await Promise.all(acquiredHandles.map((h) => h.dispose().catch(() => {})));
          return {
            ok: false,
            code: 'HIGH_RISK_SUBMIT',
            ref: params.submitRef,
            message: `Submit button "${submitLabel}" appears to place an order or initiate payment. Omit submitRef or use browser_takeover(kind="payment") instead.`,
          };
        }

        submitBinding = {
          ref: params.submitRef,
          handle: randomToken('h_', 18),
          label: submitLabel,
          element: submitEl,
        };
      }

      await disposeForm(state.activeForm);
      const fillToken = randomToken('ft_', 24);
      state.activeForm = {
        fillToken,
        documentKey,
        origin,
        fields: resolvedFields,
        ...(submitBinding ? { submit: submitBinding } : {}),
        used: false,
        operations: new Map(),
        createdAt: Date.now(),
      };

      return {
        ok: true,
        origin,
        url,
        documentKey,
        fillToken,
        fields: fieldFacts,
        ...(submitBinding ? { submitHandle: submitBinding.handle, submitLabel: submitBinding.label } : {}),
      };
    } catch (error) {
      await Promise.all(acquiredHandles.map((h) => h.dispose().catch(() => {})));
      return {
        ok: false,
        code: 'REF_NOT_FOUND',
        message: error instanceof Error ? error.message : 'Failed to inspect secure form fields.',
      };
    }
  }

  async verify(page: Page, fillToken: string): Promise<SecureFormVerifyResult> {
    if (page.isClosed()) {
      return { ok: false, code: 'PAGE_CLOSED', message: 'Browser page has closed.' };
    }
    const state = this.getState(page);
    const form = state.activeForm;
    if (!form || form.fillToken !== fillToken) {
      return { ok: false, code: 'FORM_TOKEN_INVALID', message: 'Secure form token is invalid or expired.' };
    }
    if (form.used) {
      return { ok: false, code: 'FORM_STALE', message: 'This secure form has already been used.' };
    }
    const currentDoc = normalizeDocumentKey(safePageUrl(page));
    if (currentDoc !== form.documentKey || state.scriptTaintedDocuments.has(currentDoc)) {
      return { ok: false, code: 'FORM_STALE', message: 'The webpage changed since this form was requested.' };
    }
    for (const binding of form.fields.values()) {
      const intact = await binding.element.evaluate((node: unknown) => {
        const el = node as { isConnected?: boolean; disabled?: boolean; readOnly?: boolean };
        return el.isConnected !== false && !el.disabled && !el.readOnly;
      }).catch(() => false);
      const visible = intact && (await binding.element.isVisible().catch(() => false));
      if (!visible) {
        return { ok: false, code: 'FORM_STALE', message: 'A target input field is no longer visible or editable.' };
      }
    }
    return { ok: true, origin: form.origin, documentKey: form.documentKey };
  }

  async fill(
    page: Page,
    req: SecureFormFillRequest,
    hooks?: { onEnterProtectedState?: (values: readonly string[]) => void },
  ): Promise<SecureFormFillResult> {
    if (page.isClosed()) {
      return { ok: false, code: 'PAGE_CLOSED', message: 'Browser page has closed.' };
    }
    const state = this.getState(page);
    const form = state.activeForm;
    if (!form || form.fillToken !== req.fillToken) {
      return { ok: false, code: 'FORM_TOKEN_INVALID', message: 'Secure form token is invalid or expired.' };
    }
    const replay = form.operations.get(req.operationId);
    if (replay) return replay;
    if (form.used) {
      return { ok: false, code: 'FORM_STALE', message: 'This secure form has already been used.' };
    }

    const check = await this.verify(page, req.fillToken);
    if (!check.ok) {
      return {
        ok: false,
        code: check.code === 'PAGE_CLOSED' ? 'PAGE_CLOSED' : check.code === 'FORM_TOKEN_INVALID' ? 'FORM_TOKEN_INVALID' : 'FORM_STALE',
        message: check.message,
      };
    }

    const seenHandles = new Set<string>();
    const resolvedOps: Array<{ binding: StoredFieldBinding; value: string }> = [];
    for (const item of req.fields) {
      if (seenHandles.has(item.handle)) {
        return { ok: false, code: 'FORM_STALE', message: 'Duplicate field handle in fill request.' };
      }
      seenHandles.add(item.handle);
      const binding = form.fields.get(item.handle);
      if (!binding) {
        return { ok: false, code: 'FORM_STALE', message: 'Field handle does not belong to this form.' };
      }
      if (binding.maxLength > 0 && item.value.length > binding.maxLength) {
        return {
          ok: false,
          code: 'FORM_VALUE_TOO_LONG',
          message: `Value exceeds the webpage field limit of ${binding.maxLength} characters.`,
        };
      }
      resolvedOps.push({ binding, value: item.value });
    }

    form.used = true;
    hooks?.onEnterProtectedState?.(resolvedOps.map((op) => op.value));

    const filledElements: ElementHandle[] = [];
    const fieldResults: Array<{ handle: string; status: 'filled' }> = [];

    try {
      for (const { binding, value } of resolvedOps) {
        // Prevent Chromium from saving filled values in form/session history.
        await binding.element.evaluate((node: unknown) => {
          const el = node as { setAttribute?: (k: string, v: string) => void; value?: string; dispatchEvent?: (e: Event) => boolean };
          el.setAttribute?.('autocomplete', 'off');
        }).catch(() => {});

        await binding.element.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
        await binding.element.focus();
        // Clear any existing content cleanly without passing plaintext into JS evaluation.
        await binding.element.evaluate((node: unknown) => {
          const el = node as { tagName?: string; value?: string; textContent?: string; select?: () => void };
          if ((el.tagName || '').toUpperCase() === 'INPUT' || (el.tagName || '').toUpperCase() === 'TEXTAREA') {
            el.select?.();
          }
        }).catch(() => {});
        await page.keyboard.press('Backspace').catch(() => {});
        await binding.element.evaluate((node: unknown) => {
          const el = node as {
            tagName?: string;
            value?: string;
            focus?: () => void;
            ownerDocument?: { activeElement?: unknown };
            dispatchEvent?: (e: Event) => boolean;
          };
          const tag = (el.tagName || '').toUpperCase();
          if ((tag === 'INPUT' || tag === 'TEXTAREA') && el.value) {
            const g = globalThis as unknown as {
              HTMLTextAreaElement?: { prototype?: object };
              HTMLInputElement?: { prototype?: object };
            };
            const proto = tag === 'TEXTAREA' ? g.HTMLTextAreaElement?.prototype : g.HTMLInputElement?.prototype;
            const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
            if (setter) setter.call(el, '');
            else el.value = '';
            el.dispatchEvent?.(new Event('input', { bubbles: true }));
          }
          if (el.ownerDocument?.activeElement !== el) {
            el.focus?.();
          }
        }).catch(() => {});

        await page.keyboard.insertText(value);
        filledElements.push(binding.element);
        fieldResults.push({ handle: binding.handle, status: 'filled' });
      }

      let stage: 'filled' | 'submitted' = 'filled';
      const wantSubmit = req.submitHandle && form.submit && form.submit.handle === req.submitHandle;
      if (wantSubmit && form.submit) {
        const submitEl = form.submit.element;
        const deadline = Date.now() + 1500;
        let ready = false;
        while (Date.now() < deadline) {
          const enabled = await submitEl.evaluate((node: unknown) => {
            const el = node as { isConnected?: boolean; disabled?: boolean; getAttribute?: (k: string) => string | null };
            return el.isConnected !== false && !el.disabled && el.getAttribute?.('aria-disabled') !== 'true';
          }).catch(() => false);
          if (enabled && (await submitEl.isVisible().catch(() => false))) {
            ready = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (ready) {
          await submitEl.click({ timeout: 4000 });
          stage = 'submitted';
        }
      }

      const result: SecureFormFillResult = { ok: true, stage, fields: fieldResults };
      form.operations.set(req.operationId, result);
      return result;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.warn(
        {
          err,
          origin: form.origin,
          fieldCount: resolvedOps.length,
          filledCount: filledElements.length,
          hasSubmit: Boolean(req.submitHandle && form.submit),
          errorMessage,
        },
        `Secure form fill failed: ${errorMessage}`,
      );
      // Best-effort clear partially filled controls.
      for (const el of filledElements) {
        await el.evaluate((node: unknown) => {
          const input = node as { value?: string; dispatchEvent?: (e: Event) => boolean };
          if ('value' in input) {
            input.value = '';
            input.dispatchEvent?.(new Event('input', { bubbles: true }));
          }
        }).catch(() => {});
      }
      const unknownResult: SecureFormFillResult = {
        ok: false,
        code: 'FORM_OUTCOME_UNKNOWN',
        message: 'Secure form fill did not finish cleanly. Check the page before retrying.',
      };
      form.operations.set(req.operationId, unknownResult);
      return unknownResult;
    }
  }
}

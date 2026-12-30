import * as Dialog from '@radix-ui/react-dialog';
import {
  validateBrowserInputFieldValue,
  type BrowserInputFieldDefinition,
} from '@xopcai/gateway-contract';
import { Eye, EyeOff, KeyRound, Loader2, Lock, ShieldAlert, UserRound, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';

import {
  BrowserInteractionApiError,
  stageBrowserInputFormPage,
  submitBrowserInputForm,
} from './browser-interaction-api';
import {
  useBrowserInteractionStore,
  type BrowserInputModalSession,
} from './browser-interaction-store';

function localizedValidationError(
  code: ReturnType<typeof validateBrowserInputFieldValue>['code'],
  zh: boolean,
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
    default:
      return fallback ?? (zh ? '输入格式无效。' : 'Invalid input.');
  }
}

function inputModeForField(field: BrowserInputFieldDefinition): 'text' | 'numeric' | 'tel' | 'email' | 'url' | undefined {
  switch (field.keyboard) {
    case 'number':
      return 'numeric';
    case 'phone':
      return 'tel';
    case 'email':
      return 'email';
    case 'url':
      return 'url';
    default:
      return undefined;
  }
}

function DirectOrStageFormBody({
  session,
  onClose,
}: {
  session: Extract<BrowserInputModalSession, { kind: 'direct_form' | 'stage_page' }>;
  onClose: () => void;
}) {
  const upsertInputForm = useBrowserInteractionStore((state) => state.upsertInputForm);
  const { data, zh } = session;

  const visibleFields = useMemo(() => {
    if (session.kind === 'direct_form') return data.fields;
    const page = data.selectionPages?.find((p) => p.pageId === session.pageId);
    if (!page) return data.fields;
    const keySet = new Set(page.fieldKeys);
    return data.fields.filter((f) => keySet.has(f.key));
  }, [data.fields, data.selectionPages, session]);

  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const field of visibleFields) {
      initial[field.key] = field.prefill ?? '';
    }
    return initial;
  });
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveToVault, setSaveToVault] = useState(
    () => Boolean(data.saveOffered && !data.sensitiveOrigin),
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const idempotencyKeyRef = useRef<string | null>(null);

  // Reset per-attempt idempotency key when values or save flag change so retries
  // after transient network failures replay cleanly without risking stale keys on edits.
  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [values, saveToVault]);

  // Wipe secret state on unmount.
  useEffect(() => {
    return () => {
      setValues({});
      setRevealed({});
      idempotencyKeyRef.current = null;
    };
  }, []);

  const inputClass =
    'w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setFormError('');

    const nextErrors: Record<string, string> = {};
    for (const field of visibleFields) {
      const check = validateBrowserInputFieldValue(field, values[field.key] ?? '');
      if (!check.ok) {
        nextErrors[field.key] = localizedValidationError(check.code, zh, check.message);
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setSubmitting(true);
    try {
      if (session.kind === 'direct_form') {
        idempotencyKeyRef.current ??= crypto.randomUUID();
        const res = await submitBrowserInputForm(
          session.formId,
          {
            mode: 'direct',
            values,
            saveToVault: data.saveOffered ? saveToVault : false,
          },
          idempotencyKeyRef.current,
        );
        upsertInputForm(res.view);
        session.onSubmitted?.(res);
      } else {
        const res = await stageBrowserInputFormPage(session.formId, {
          pageId: session.pageId,
          values,
          saveToVault: data.saveOffered ? saveToVault : false,
        });
        session.onStaged?.(res);
      }
      setValues({});
      onClose();
    } catch (err) {
      if (err instanceof BrowserInteractionApiError && err.fieldKey) {
        setFieldErrors((prev) => ({ ...prev, [err.fieldKey!]: err.message }));
      } else {
        setFormError(
          err instanceof Error && err.message
            ? err.message
            : (zh ? '提交失败，请检查后重试。' : 'Submission failed. Please try again.'),
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(event)} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
        <div className="flex items-start gap-2 rounded-xl border border-edge-subtle bg-surface-inset/70 px-3 py-2 text-xs text-fg-muted">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden />
          <span>
            {zh
              ? `内容将直接安全填入 ${data.siteHost}，不会进入模型上下文或聊天记录。`
              : `Values are filled directly into ${data.siteHost} and never sent to the model.`}
          </span>
        </div>

        {visibleFields.map((field) => {
          const val = values[field.key] ?? '';
          const err = fieldErrors[field.key];
          const isSecret = field.control === 'secret';
          const isVisible = Boolean(revealed[field.key]);

          return (
            <div key={field.key} className="space-y-1">
              <label
                htmlFor={`browser-input-field-${field.key}`}
                className="flex items-center justify-between text-xs font-medium text-fg"
              >
                <span>
                  {field.label}
                  {field.required ? <span className="ml-0.5 text-danger">*</span> : null}
                </span>
              </label>

              {field.control === 'choice' && field.options?.length ? (
                <PopoverSelect
                  id={`browser-input-field-${field.key}`}
                  ariaLabel={field.label}
                  value={val}
                  allowEmpty={!field.required}
                  placeholder={zh ? '请选择' : 'Select an option'}
                  options={field.options.map((opt) => ({ value: opt, label: opt }))}
                  onChange={(next) => {
                    setValues((prev) => ({ ...prev, [field.key]: next }));
                    if (err) setFieldErrors((prev) => {
                      const copy = { ...prev };
                      delete copy[field.key];
                      return copy;
                    });
                  }}
                />
              ) : isSecret ? (
                <div className="relative">
                  <input
                    id={`browser-input-field-${field.key}`}
                    type={isVisible ? 'text' : 'password'}
                    autoComplete="off"
                    maxLength={field.maxLength ?? 4096}
                    value={val}
                    onChange={(event) => {
                      const next = event.target.value;
                      setValues((prev) => ({ ...prev, [field.key]: next }));
                      if (err) setFieldErrors((prev) => {
                        const copy = { ...prev };
                        delete copy[field.key];
                        return copy;
                      });
                    }}
                    className={`${inputClass} pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => setRevealed((prev) => ({ ...prev, [field.key]: !prev[field.key] }))}
                    aria-label={isVisible ? (zh ? '隐藏密码' : 'Hide value') : (zh ? '显示密码' : 'Show value')}
                    className="absolute right-2 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                  >
                    {isVisible ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
                  </button>
                </div>
              ) : (
                <input
                  id={`browser-input-field-${field.key}`}
                  type={field.control === 'date' ? 'date' : field.purpose === 'email' ? 'email' : 'text'}
                  inputMode={inputModeForField(field)}
                  autoComplete="off"
                  maxLength={field.maxLength ?? 4096}
                  value={val}
                  onChange={(event) => {
                    const next = event.target.value;
                    setValues((prev) => ({ ...prev, [field.key]: next }));
                    if (err) setFieldErrors((prev) => {
                      const copy = { ...prev };
                      delete copy[field.key];
                      return copy;
                    });
                  }}
                  className={inputClass}
                />
              )}

              {err ? <p role="alert" className="text-[11px] text-danger">{err}</p> : null}
            </div>
          );
        })}

        {data.saveOffered ? (
          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-edge-subtle bg-surface-base px-3 py-2.5 text-xs text-fg">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(event) => setSaveToVault(event.target.checked)}
              className="mt-0.5 shrink-0 accent-accent"
            />
            <span className="leading-snug">
              <span className="block font-medium">
                {zh ? '加密保存到保险箱，下次可一键选用' : 'Save encrypted to Vault for next time'}
              </span>
              {data.sensitiveOrigin ? (
                <span className="mt-0.5 block text-[11px] text-fg-muted">
                  {zh ? '敏感/金融站点仅限人工确认填入。' : 'Sensitive sites always require manual confirmation.'}
                </span>
              ) : null}
            </span>
          </label>
        ) : null}
      </div>

      <footer className="shrink-0 border-t border-edge-subtle px-4 py-3">
        {formError ? <p role="alert" className="mb-2 text-xs text-danger">{formError}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={submitting} onClick={onClose}>
            {zh ? '取消' : 'Cancel'}
          </Button>
          <Button type="submit" variant="primary" disabled={submitting} className="gap-1.5">
            {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {session.kind === 'stage_page'
              ? (zh ? '确认此项' : 'Use this value')
              : (zh ? '填入并继续' : 'Fill & continue')}
          </Button>
        </div>
      </footer>
    </form>
  );
}

function BindCredentialBody({
  session,
  onClose,
}: {
  session: Extract<BrowserInputModalSession, { kind: 'bind_credential' }>;
  onClose: () => void;
}) {
  const upsertInputForm = useBrowserInteractionStore((state) => state.upsertInputForm);
  const { credential, siteHost, zh } = session;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await submitBrowserInputForm(session.formId, {
        mode: 'bind_credential',
        credentialId: credential.itemId,
        expectedRevision: credential.revision,
      });
      upsertInputForm(res.view);
      session.onBound?.(res);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : (zh ? '绑定并填入失败，请重试。' : 'Could not bind and fill credential. Please try again.'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4 text-xs">
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-3 text-fg">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <div className="space-y-1">
            <p className="font-medium">
              {zh ? '请核对当前网站域名以防钓鱼' : 'Verify the website domain before binding'}
            </p>
            <p className="text-fg-muted">
              {zh
                ? `确认后，将把保险箱中的「${credential.title}」绑定至 ${siteHost} 并直接填入当前页面。`
                : `Confirming will bind "${credential.title}" from Vault to ${siteHost} and fill it directly into this page.`}
            </p>
          </div>
        </div>

        <div className="space-y-2 rounded-xl border border-edge-subtle bg-surface-base p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-fg-subtle">{zh ? '目标网站' : 'Target site'}</span>
            <span className="font-mono font-medium text-fg">{siteHost}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-fg-subtle">{zh ? '保险箱条目' : 'Vault entry'}</span>
            <span className="font-medium text-fg">{credential.title}</span>
          </div>
          {credential.accountHint ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-fg-subtle">{zh ? '账号' : 'Account'}</span>
              <span className="text-fg">{credential.accountHint}</span>
            </div>
          ) : null}
          {credential.website ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-fg-subtle">{zh ? '登记网址' : 'Recorded website'}</span>
              <span className="text-fg-muted">{credential.website}</span>
            </div>
          ) : null}
        </div>
      </div>

      <footer className="shrink-0 border-t border-edge-subtle px-4 py-3">
        {error ? <p role="alert" className="mb-2 text-xs text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={submitting} onClick={onClose}>
            {zh ? '取消' : 'Cancel'}
          </Button>
          <Button type="button" variant="primary" disabled={submitting} onClick={() => void handleConfirm()} className="gap-1.5">
            {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {zh ? '确认绑定并填入' : 'Bind & fill'}
          </Button>
        </div>
      </footer>
    </div>
  );
}

/**
 * Surface-level Radix Dialog host mounted outside the virtualized message list
 * so scrolling chat rows never unmounts an in-progress form or leaks secret drafts.
 */
export function BrowserInputModalHost({ conversationId }: { conversationId: string | null | undefined }) {
  const modal = useBrowserInteractionStore((state) => state.modal);
  const closeModal = useBrowserInteractionStore((state) => state.closeModal);

  const normalizedConversationId = conversationId ?? null;
  const prevConversationIdRef = useRef<string | null>(normalizedConversationId);

  useEffect(() => {
    const prev = prevConversationIdRef.current;
    prevConversationIdRef.current = normalizedConversationId;
    if (prev !== normalizedConversationId && prev !== null && modal?.conversationId === prev) {
      closeModal();
    }
  }, [closeModal, modal, normalizedConversationId]);

  const open = Boolean(modal && normalizedConversationId && modal.conversationId === normalizedConversationId);

  const title = modal
    ? modal.kind === 'bind_credential'
      ? (modal.zh ? '确认绑定保险箱账号' : 'Confirm Vault binding')
      : modal.kind === 'stage_page'
        ? modal.pageTitle
        : modal.data.title
    : '';

  const subtitle = modal
    ? modal.kind === 'bind_credential'
      ? modal.siteHost
      : modal.data.siteHost
    : '';

  const isCredential = modal
    ? modal.kind === 'bind_credential' || modal.data.category === 'credential'
    : true;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeModal();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content
          data-browser-input-modal-host=""
          className="fixed left-1/2 top-1/2 z-[71] flex h-[min(78vh,34rem)] w-[min(92vw,28rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-panel shadow-elevated focus:outline-none"
        >
          {modal ? (
            <>
              <header className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                    {isCredential ? <KeyRound className="size-4" aria-hidden /> : <UserRound className="size-4" aria-hidden />}
                  </span>
                  <div className="min-w-0">
                    <Dialog.Title className="truncate text-sm font-semibold text-fg">{title}</Dialog.Title>
                    <Dialog.Description className="truncate text-xs text-fg-muted">{subtitle}</Dialog.Description>
                  </div>
                </div>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    aria-label={modal.zh ? '关闭' : 'Close'}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </Dialog.Close>
              </header>

              {modal.kind === 'bind_credential' ? (
                <BindCredentialBody
                  key={`${modal.formId}:bind:${modal.credential.itemId}`}
                  session={modal}
                  onClose={() => closeModal(modal.formId)}
                />
              ) : (
                <DirectOrStageFormBody
                  key={`${modal.formId}:${modal.kind}:${modal.kind === 'stage_page' ? modal.pageId : 'direct'}`}
                  session={modal}
                  onClose={() => closeModal(modal.formId)}
                />
              )}
            </>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import type {
  BrowserInputFormStartData,
  BrowserInputFormView,
  BrowserInputGenericCredentialOption,
  BrowserInputSavedAccountOption,
  BrowserInputSelectionOption,
} from '@xopcai/gateway-contract';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';

import {
  BrowserInteractionApiError,
  peekBrowserInputForm,
  startBrowserInputForm,
  submitBrowserInputForm,
} from './browser-interaction-api';
import { useBrowserInteractionStore } from './browser-interaction-store';

function formatApiError(err: unknown, zh: boolean): string {
  if (err instanceof BrowserInteractionApiError) {
    if (err.code === 'STALE_REF' || err.code === 'FORM_EXPIRED') {
      return zh ? '页面已变化或表单已过期，请让助手重试。' : 'The page changed or this request expired. Ask your assistant to retry.';
    }
    if (err.code === 'VAULT_REVISION_CONFLICT') {
      return zh ? '保险箱中的账号已更新，请重新选择。' : 'That Vault entry changed. Please select again.';
    }
    if (err.message) return err.message;
  }
  return err instanceof Error && err.message
    ? err.message
    : (zh ? '操作失败，请稍后重试。' : 'Action failed. Please try again.');
}

export function BrowserInputCard({
  form,
  readonly = false,
  zh,
}: {
  form: BrowserInputFormView;
  readonly?: boolean;
  zh: boolean;
}) {
  const upsertInputForm = useBrowserInteractionStore((state) => state.upsertInputForm);
  const openModal = useBrowserInteractionStore((state) => state.openModal);

  const [peekData, setPeekData] = useState<BrowserInputFormStartData | null>(null);
  const [peeking, setPeeking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Multi-page personal info selection state.
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedByPage, setSelectedByPage] = useState<Record<string, string>>({});
  const [stagedByPage, setStagedByPage] = useState<Record<string, BrowserInputSelectionOption>>({});

  const isCredential = form.category === 'credential';
  const isInit = form.status === 'init';
  const isFilled = form.status === 'filled';
  const isExpired = form.status === 'expired' || form.status === 'invalid';

  const loadPeek = useCallback(async () => {
    if (!isInit || form.mode !== 'selection' || readonly) return;
    setPeeking(true);
    setError('');
    try {
      const data = await peekBrowserInputForm(form.formId);
      setPeekData(data);
      if (data.selectionPages?.length) {
        setSelectedByPage((prev) => {
          const next = { ...prev };
          for (const page of data.selectionPages!) {
            if (!next[page.pageId] && page.staged) {
              next[page.pageId] = page.staged.optionId;
            }
          }
          return next;
        });
      }
    } catch (err) {
      if (err instanceof BrowserInteractionApiError && (err.code === 'FORM_EXPIRED' || err.status === 410)) {
        upsertInputForm({ ...form, revision: form.revision + 1, status: 'expired' });
      } else {
        setError(formatApiError(err, zh));
      }
    } finally {
      setPeeking(false);
    }
  }, [form, isInit, readonly, upsertInputForm, zh]);

  useEffect(() => {
    if (isInit && form.mode === 'selection' && !readonly) {
      void loadPeek();
    }
  }, [form.formId, form.mode, isInit, loadPeek, readonly]);

  const handleOpenDirectForm = async () => {
    if (readonly || !isInit || starting) return;
    setStarting(true);
    setError('');
    try {
      const data = await startBrowserInputForm(form.formId);
      openModal({
        kind: 'direct_form',
        conversationId: form.conversationId,
        formId: form.formId,
        data,
        zh,
        onSubmitted: (res) => {
          upsertInputForm(res.view);
        },
      });
    } catch (err) {
      setError(formatApiError(err, zh));
    } finally {
      setStarting(false);
    }
  };

  const handleSelectSavedAccount = async (account: BrowserInputSavedAccountOption) => {
    if (readonly || !isInit || submittingId) return;
    setSubmittingId(account.itemId);
    setError('');
    try {
      const isTotp = Boolean(
        peekData?.fields.length === 1 && peekData.fields[0]?.purpose === 'otp',
      );
      const res = await submitBrowserInputForm(form.formId, {
        mode: 'saved',
        itemId: account.itemId,
        expectedRevision: account.revision,
        ...(isTotp ? { isTotp: true } : {}),
      });
      upsertInputForm(res.view);
    } catch (err) {
      setError(formatApiError(err, zh));
    } finally {
      setSubmittingId(null);
    }
  };

  const handlePickGenericCredential = (credential: BrowserInputGenericCredentialOption) => {
    if (readonly || !isInit || submittingId) return;
    openModal({
      kind: 'bind_credential',
      conversationId: form.conversationId,
      formId: form.formId,
      siteHost: form.siteHost,
      credential,
      zh,
      onBound: (res) => {
        upsertInputForm(res.view);
      },
    });
  };

  const handleOpenStagePage = async (pageId: string, pageTitle: string) => {
    if (readonly || !isInit || starting) return;
    setStarting(true);
    setError('');
    try {
      const data = await startBrowserInputForm(form.formId);
      openModal({
        kind: 'stage_page',
        conversationId: form.conversationId,
        formId: form.formId,
        pageId,
        pageTitle,
        data,
        zh,
        onStaged: (res) => {
          const opt: BrowserInputSelectionOption = {
            optionId: res.optionId,
            hint: res.hint,
            staged: true,
          };
          setStagedByPage((prev) => ({ ...prev, [res.pageId]: opt }));
          setSelectedByPage((prev) => ({ ...prev, [res.pageId]: res.optionId }));
        },
      });
    } catch (err) {
      setError(formatApiError(err, zh));
    } finally {
      setStarting(false);
    }
  };

  const selectionPages = peekData?.selectionPages ?? [];
  const activePage = selectionPages[Math.min(pageIndex, Math.max(0, selectionPages.length - 1))];
  const allPagesSelected = useMemo(
    () => selectionPages.length > 0 && selectionPages.every((p) => Boolean(selectedByPage[p.pageId])),
    [selectedByPage, selectionPages],
  );

  const handleSubmitSelections = async () => {
    if (readonly || !isInit || submittingId || !allPagesSelected) return;
    setSubmittingId('selections');
    setError('');
    try {
      const selections = selectionPages.map((page) => ({
        pageId: page.pageId,
        optionId: selectedByPage[page.pageId]!,
      }));
      const res = await submitBrowserInputForm(form.formId, {
        mode: 'selections',
        selections,
      });
      upsertInputForm(res.view);
    } catch (err) {
      setError(formatApiError(err, zh));
    } finally {
      setSubmittingId(null);
    }
  };

  // Terminal states (filled / expired / invalid): compact pill summary.
  if (isFilled || isExpired) {
    const summaryText = form.pickedSummary?.map((item) => item.hint).filter(Boolean).join(' · ');
    return (
      <div className="max-w-full sm:w-fit sm:min-w-[18rem] sm:max-w-[30rem]">
        <div
          data-browser-input-card={form.formId}
          data-input-status={form.status}
          className={cn(
            'flex items-center justify-between gap-3 rounded-full border py-1.5 pl-2.5 pr-2',
            isFilled
              ? 'border-edge-subtle bg-surface-panel/75'
              : 'border-edge-subtle bg-surface-inset/70 opacity-75',
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-full',
                isFilled ? 'bg-emerald-500/12 text-success' : 'bg-surface-inset text-fg-subtle',
              )}
            >
              {isFilled ? (
                <CheckCircle2 className="size-3.5" aria-hidden />
              ) : isCredential ? (
                <KeyRound className="size-3.5" aria-hidden />
              ) : (
                <UserRound className="size-3.5" aria-hidden />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span className="truncate text-xs font-medium text-fg">{form.title}</span>
                {summaryText ? (
                  <span className="truncate text-[11px] text-fg-muted">{summaryText}</span>
                ) : (
                  <span className="truncate text-[11px] text-fg-subtle">{form.siteHost}</span>
                )}
              </div>
            </div>
          </div>
          {isFilled ? (
            <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 text-xs font-medium text-success">
              <CheckCircle2 className="size-3.5" aria-hidden />
              {zh ? '已填写' : 'Filled'}
            </span>
          ) : (
            <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-surface-inset px-2.5 text-xs font-medium text-fg-subtle">
              <Clock className="size-3" aria-hidden />
              {zh ? '已失效' : 'Expired'}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Form mode (no Vault match or cold start): compact single-row pill.
  if (form.mode === 'form') {
    return (
      <div className="max-w-full sm:w-fit sm:min-w-[18rem] sm:max-w-[30rem]">
        <div
          data-browser-input-card={form.formId}
          data-input-mode="form"
          data-input-status={form.status}
          className="flex items-center justify-between gap-3 rounded-full border border-edge bg-surface-panel py-1.5 pl-2.5 pr-1.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
              {isCredential ? <KeyRound className="size-3.5" aria-hidden /> : <UserRound className="size-3.5" aria-hidden />}
            </span>
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate text-xs font-medium text-fg">{form.title}</span>
              <span className="truncate text-[11px] text-fg-subtle">{form.siteHost}</span>
            </div>
          </div>
          <Button
            type="button"
            variant="primary"
            disabled={readonly || starting}
            onClick={() => void handleOpenDirectForm()}
            className="h-7 shrink-0 gap-1.5 rounded-full px-3 text-xs font-medium"
          >
            {starting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {zh ? '去填写' : 'Fill in'}
          </Button>
        </div>
        {form.message ? (
          <p className="mt-1 pl-3 text-[11px] leading-snug text-fg-muted">{form.message}</p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-1 pl-3 text-[11px] text-danger">{error}</p>
        ) : null}
      </div>
    );
  }

  // Selection mode (Vault matches available): inline numbered selection card.
  const savedAccounts = peekData?.savedAccounts ?? [];
  const vaultCredentials = peekData?.vaultCredentials ?? [];

  return (
    <div
      data-browser-input-card={form.formId}
      data-input-mode="selection"
      data-input-status={form.status}
      className="w-full max-w-[28rem] rounded-2xl border border-edge bg-surface-panel p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
            {isCredential ? <KeyRound className="size-3.5" aria-hidden /> : <UserRound className="size-3.5" aria-hidden />}
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-fg">{form.title}</p>
            <p className="truncate text-[11px] text-fg-subtle">{form.siteHost}</p>
          </div>
        </div>

        {!isCredential && selectionPages.length > 1 ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={pageIndex <= 0}
              onClick={() => setPageIndex((idx) => Math.max(0, idx - 1))}
              aria-label={zh ? '上一项' : 'Previous'}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-35"
            >
              <ChevronLeft className="size-3.5" aria-hidden />
            </button>
            <span className="text-[11px] font-medium tabular-nums text-fg-muted">
              {pageIndex + 1} / {selectionPages.length}
            </span>
            <button
              type="button"
              disabled={pageIndex >= selectionPages.length - 1}
              onClick={() => setPageIndex((idx) => Math.min(selectionPages.length - 1, idx + 1))}
              aria-label={zh ? '下一项' : 'Next'}
              className="inline-flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-35"
            >
              <ChevronRight className="size-3.5" aria-hidden />
            </button>
          </div>
        ) : null}
      </div>

      {peeking && !peekData ? (
        <div className="mt-3 space-y-2" aria-busy="true">
          <Skeleton className="h-9 w-full rounded-xl" />
          <Skeleton className="h-9 w-full rounded-xl" />
        </div>
      ) : isCredential ? (
        <div className="mt-2.5 space-y-2">
          {peekData?.savedAccountsPrompt ? (
            <p className="text-xs text-fg-muted">{peekData.savedAccountsPrompt}</p>
          ) : null}

          {savedAccounts.length > 0 ? (
            <div className="space-y-1.5">
              {savedAccounts.map((account, idx) => {
                const busy = submittingId === account.itemId;
                return (
                  <button
                    key={account.itemId}
                    type="button"
                    disabled={readonly || Boolean(submittingId)}
                    onClick={() => void handleSelectSavedAccount(account)}
                    className="flex w-full items-center justify-between gap-2.5 rounded-xl border border-edge-subtle bg-surface-base px-3 py-2 text-left transition-colors hover:border-accent/50 hover:bg-surface-hover disabled:opacity-55"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-inset text-[11px] font-medium tabular-nums text-fg-muted">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-fg">{account.label}</span>
                          {account.hasTotp ? (
                            <span className="inline-flex h-4 items-center rounded-full bg-accent/10 px-1.5 text-[10px] font-medium text-accent">
                              2FA
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-[11px] text-fg-muted">{account.hint}</p>
                      </div>
                    </div>
                    {busy ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-accent" aria-hidden />
                    ) : (
                      <span className="shrink-0 text-[11px] font-medium text-accent">
                        {zh ? '填入' : 'Fill'}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : null}

          {vaultCredentials.length > 0 ? (
            <div className="space-y-1.5 pt-1">
              <p className="flex items-center gap-1 text-[11px] font-medium text-fg-subtle">
                <ShieldCheck className="size-3" aria-hidden />
                {zh ? '从保险箱选择（需确认绑定当前网站）' : 'From Vault (confirm binding to this site)'}
              </p>
              {vaultCredentials.map((cred, idx) => (
                <button
                  key={cred.itemId}
                  type="button"
                  disabled={readonly || Boolean(submittingId)}
                  onClick={() => handlePickGenericCredential(cred)}
                  className="flex w-full items-center justify-between gap-2.5 rounded-xl border border-edge-subtle bg-surface-inset/50 px-3 py-2 text-left transition-colors hover:border-accent/50 hover:bg-surface-hover disabled:opacity-55"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-base text-[11px] font-medium tabular-nums text-fg-muted">
                      {savedAccounts.length + idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-fg">{cred.title}</p>
                      <p className="truncate text-[11px] text-fg-muted">
                        {[cred.accountHint, cred.website, cred.owner].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] font-medium text-fg-muted">
                    {zh ? '确认绑定' : 'Bind'}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          <button
            type="button"
            disabled={readonly || starting || Boolean(submittingId)}
            onClick={() => void handleOpenDirectForm()}
            className="flex w-full items-center justify-between rounded-xl border border-dashed border-edge px-3 py-2 text-left text-xs text-fg-muted transition-colors hover:border-accent/50 hover:bg-surface-hover hover:text-fg disabled:opacity-55"
          >
            <span className="inline-flex items-center gap-2">
              <Plus className="size-3.5" aria-hidden />
              {zh ? '使用其他账号登录' : 'Use another account'}
            </span>
            {starting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          </button>
        </div>
      ) : activePage ? (
        <div className="mt-2.5 space-y-2">
          <p className="text-xs text-fg-muted">{activePage.prompt}</p>
          <div className="space-y-1.5">
            {[
              ...activePage.options,
              ...(stagedByPage[activePage.pageId]
                ? [stagedByPage[activePage.pageId]!]
                : activePage.staged
                  ? [activePage.staged]
                  : []),
            ].map((option, idx) => {
              const selected = selectedByPage[activePage.pageId] === option.optionId;
              return (
                <button
                  key={option.optionId}
                  type="button"
                  disabled={readonly || Boolean(submittingId)}
                  onClick={() => setSelectedByPage((prev) => ({ ...prev, [activePage.pageId]: option.optionId }))}
                  className={cn(
                    'flex w-full items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors',
                    selected
                      ? 'border-accent bg-accent/8'
                      : 'border-edge-subtle bg-surface-base hover:border-edge-strong hover:bg-surface-hover',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        'inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium tabular-nums',
                        selected ? 'bg-accent text-on-accent' : 'bg-surface-inset text-fg-muted',
                      )}
                    >
                      {selected ? <Check className="size-3" aria-hidden /> : idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-fg">{option.hint}</p>
                      {option.detail ? (
                        <p className="truncate text-[11px] text-fg-subtle">{option.detail}</p>
                      ) : option.staged ? (
                        <p className="truncate text-[11px] text-accent">
                          {zh ? '本次临时填写' : 'Entered for this form'}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {activePage.purpose !== 'choice' ? (
            <button
              type="button"
              disabled={readonly || starting || Boolean(submittingId)}
              onClick={() => void handleOpenStagePage(activePage.pageId, activePage.prompt)}
              className={cn(
                'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors disabled:opacity-55',
                activePage.options.length === 0 && !stagedByPage[activePage.pageId] && !activePage.staged
                  ? 'border border-accent/50 bg-accent/8 font-medium text-accent hover:bg-accent/12'
                  : 'border border-dashed border-edge text-fg-muted hover:border-accent/50 hover:bg-surface-hover hover:text-fg',
              )}
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="size-3.5" aria-hidden />
                {activePage.otherLabel}
              </span>
              {starting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            </button>
          ) : null}

          <div className="flex items-center justify-between gap-2 border-t border-edge-subtle pt-2.5">
            <span className="text-[11px] text-fg-subtle">
              {zh
                ? `已选 ${Object.keys(selectedByPage).filter((id) => selectionPages.some((p) => p.pageId === id)).length} / ${selectionPages.length}`
                : `Selected ${Object.keys(selectedByPage).filter((id) => selectionPages.some((p) => p.pageId === id)).length} / ${selectionPages.length}`}
            </span>
            <div className="flex items-center gap-1.5">
              {pageIndex < selectionPages.length - 1 ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={!selectedByPage[activePage.pageId]}
                  onClick={() => setPageIndex((idx) => Math.min(selectionPages.length - 1, idx + 1))}
                  className="h-7 rounded-full px-3 text-xs font-medium"
                >
                  {zh ? '下一个' : 'Next'}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  disabled={readonly || !allPagesSelected || Boolean(submittingId)}
                  onClick={() => void handleSubmitSelections()}
                  className="h-7 gap-1.5 rounded-full px-3 text-xs font-medium"
                >
                  {submittingId === 'selections' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                  {zh ? '提交并填入' : 'Fill & submit'}
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex justify-end">
          <Button
            type="button"
            variant="primary"
            disabled={readonly || starting}
            onClick={() => void handleOpenDirectForm()}
            className="h-7 gap-1.5 rounded-full px-3 text-xs font-medium"
          >
            {starting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {zh ? '去填写' : 'Fill in'}
          </Button>
        </div>
      )}

      {error ? (
        <p role="alert" className="mt-2 text-xs text-danger">{error}</p>
      ) : null}
    </div>
  );
}

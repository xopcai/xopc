import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, KeyRound, Loader2, Pencil, ShieldAlert, X } from 'lucide-react';
import {
  CLARIFICATION_ANSWER_LIMIT,
  normalizeClarificationSubmission,
  readApprovalRemovalTargets,
  type ApprovalCommand,
  type ClarificationPresentation,
  type ClarificationSubmission,
} from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { MarkdownView } from '@/features/chat/markdown/markdown-view';
import type { ChatMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { ClarificationChoice } from '../clarification/clarification-choice';
import { ClarificationWizard } from '../clarification/clarification-wizard';

export type ClarifyPromptState = ClarificationPresentation & {
  conversationId?: string;
  requestId: string;
  kind: 'input' | 'approval';
  question: string;

  version: number;
  createdAt: number;
  expiresAt?: number;
  serverTime?: number;
};

type ClarifyPromptView = ClarificationPresentation & Pick<ClarifyPromptState,
  'requestId' | 'question' | 'expiresAt' | 'serverTime' | 'conversationId'>
  & Partial<Pick<ClarifyPromptState, 'kind' | 'version' | 'createdAt'>>
  & { durable?: boolean };

export type ClarifyPromptCopy = Pick<ChatMessages,
  'clarifyRegionAria' | 'clarifyResumeHint' | 'clarifyDurableNote' | 'clarifyApprovalTimeout'
  | 'clarifyChoicesGroupAria' | 'clarifyCustomLabel' | 'clarifyPlaceholder' | 'clarifySend'
  | 'clarifyAgentDecide' | 'clarifyCancel'
  | 'clarifyTimeRemaining' | 'clarifyQuickHint' | 'clarifyCompose' | 'clarifySupplement'
  | 'clarifyRecommended' | 'clarifyClearChoice' | 'clarifyKeyboardHint' | 'clarifyApprovalTitle'
  | 'clarifyApprove' | 'clarifyApproveForSession' | 'clarifyDeny' | 'clarifyOperation' | 'clarifyTarget' | 'clarifyImpact'
  | 'clarifyRunCommand' | 'clarifyRemoveFiles' | 'clarifyRemoveImpact' | 'clarifyCommand'
  | 'clarifyWorkingDirectory' | 'clarifyRemovalTargets' | 'clarifyPreviewTruncated'
  | 'clarifyNetworkImpact' | 'clarifyOutsideWorkspace' | 'clarifySessionScope'
  | 'clarifyDetails' | 'clarifyOnce' | 'clarifyExpired' | 'clarifyAnswerTooLong' | 'clarifySubmitting'
  | 'clarifyCollapse' | 'clarifyExpand' | 'clarifyPendingLabel' | 'clarifyParamsCount'>;

export type ClarifyPromptProps = {
  prompt: ClarifyPromptView | null;
  focusRequestKey?: string;
  submitting: boolean;
  submitError: string | null;
  labels: ClarifyPromptCopy;
  onSubmit: (submission: ClarificationSubmission) => void | Promise<void>;
  onAgentDecide?: () => void | Promise<void>;
  onCancel: () => void | Promise<void>;
};

const COUNTER_THRESHOLD = 6400;

export function ClarifyPrompt(props: ClarifyPromptProps) {
  if (props.prompt?.schemaVersion === 2 && props.prompt.kind !== 'approval') {
    return <ClarificationWizard key={`${props.prompt.requestId}:${props.prompt.version}`} {...props} />;
  }
  return props.prompt ? <ClarifyPromptBody key={props.prompt.requestId} {...props} prompt={props.prompt} /> : null;
}

function ClarifyPromptBody({
  prompt,
  focusRequestKey,
  submitting,
  submitError,
  labels,
  onSubmit,
  onAgentDecide,
  onCancel,
}: Omit<ClarifyPromptProps, 'prompt'> & { prompt: ClarifyPromptView }) {
  const [draft, setDraft] = useState('');
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [denyGuidanceOpen, setDenyGuidanceOpen] = useState(false);
  const [denyGuidance, setDenyGuidance] = useState('');
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const sending = useRef(false);
  const region = useRef<HTMLElement>(null);
  const errorRegion = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [clockOffset] = useState(() => (prompt.serverTime ? prompt.serverTime - Date.now() : 0));
  const remaining = prompt.expiresAt === undefined
    ? null
    : Math.max(0, Math.ceil((prompt.expiresAt - now - clockOffset) / 1000));
  const expired = remaining === 0;
  const disabled = submitting || busy || expired;
  const approval = prompt.kind === 'approval';
  const choices = prompt.choiceDetails ?? [];
  const compose = editing || !choices.length;
  const trimmedLength = draft.trim().length;
  const tooLong = trimmedLength > CLARIFICATION_ANSWER_LIMIT;
  const inputId = `clarify-answer-${prompt.requestId}`;
  const errorId = `clarify-error-${prompt.requestId}`;
  const hintId = `clarify-hint-${prompt.requestId}`;
  const recommended = prompt.recommendedChoiceId;

  useEffect(() => {
    if (focusRequestKey) {
      setCollapsed(false);
      region.current?.scrollIntoView?.({ block: 'nearest' });
    }
    region.current?.focus({ preventScroll: Boolean(focusRequestKey) });
  }, [focusRequestKey]);
  useEffect(() => {
    if (submitError || localError) errorRegion.current?.focus();
  }, [submitError, localError]);
  useEffect(() => { if (editing) input.current?.focus(); }, [editing]);
  useEffect(() => {
    if (!prompt.expiresAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [prompt.expiresAt]);
  useEffect(() => {
    if (!input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${Math.min(160, input.current.scrollHeight)}px`;
  }, [draft]);

  const submit = async (submission: ClarificationSubmission) => {
    if (disabled || sending.current) return;
    sending.current = true;
    setBusy(true);
    setLocalError('');
    try {
      normalizeClarificationSubmission(prompt, submission);
      await onSubmit(submission);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const pick = (id: string) => {
    if (disabled) return;
    if (editing || draft.trim()) {
      setSelected(id);
      return;
    }
    setSelected(id);
    void submit({ response: { choiceId: id } });
  };

  const sendDraft = () => {
    if (tooLong || (!selected && !draft.trim())) return;
    void submit({
      response: {
        ...(selected ? { choiceId: selected } : {}),
        ...(draft.trim() ? { text: draft.trim() } : {}),
      },
    });
  };

  const formattedRemaining = remaining !== null
    ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    : null;
  const urgentCountdown = remaining !== null && remaining > 0 && remaining <= 60;

  if (collapsed && !approval) {
    return (
      <section
        ref={region}
        tabIndex={-1}
        data-clarification-id={prompt.requestId}
        aria-label={labels.clarifyRegionAria}
        className={cn(
          'mb-3 flex items-center gap-2.5 rounded-2xl border border-edge bg-surface-overlay px-3.5 py-2.5 text-sm text-fg shadow-surface outline-none',
          interaction.focusRingPanel,
        )}
      >
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" />
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{prompt.question}</span>
        <Button variant="tonal" className="h-8 rounded-lg px-3 text-xs" onClick={() => setCollapsed(false)}>
          {labels.clarifyExpand}
          <ChevronUp aria-hidden="true" className="size-3.5" />
        </Button>
      </section>
    );
  }

  if (approval) {
    const presentation = prompt.approval;
    const params = presentation?.argumentsPreview;
    const legacyCommand = params?.cmd ?? params?.command;
    const command: ApprovalCommand | undefined = presentation?.command ?? (typeof legacyCommand === 'string' && legacyCommand.trim() ? {
      text: legacyCommand,
      workingDirectory: typeof params?.cwd === 'string' ? params.cwd : undefined,
      removalTargets: readApprovalRemovalTargets(legacyCommand),
    } : undefined);
    const extraParams = Object.fromEntries(Object.entries(params ?? {}).filter(([key]) =>
      !command || !['cmd', 'command', 'cwd'].includes(key)));
    const paramCount = Object.keys(extraParams).length;
    const removesFiles = command?.removalTargets !== undefined;
    const title = command
      ? removesFiles ? labels.clarifyRemoveFiles : labels.clarifyRunCommand
      : presentation?.operation || prompt.question;
    const detailRows = ([
      [labels.clarifyRemovalTargets, command?.removalTargets?.join('\n')],
      [labels.clarifyTarget, !command ? presentation?.target : undefined],
      [labels.clarifyWorkingDirectory, command?.workingDirectory],
      [labels.clarifyImpact, removesFiles ? labels.clarifyRemoveImpact : !command ? presentation?.impact : undefined],
    ] as const).filter(([, value]) => Boolean(value));
    const rememberScope = prompt.approval?.rememberScope;
    const canApproveSession = Boolean(
      rememberScope
      && prompt.approval?.riskTier !== 'tier3'
      && (!prompt.approval?.allowedDecisions || prompt.approval.allowedDecisions.includes('approve_session')),
    );
    const isHighRisk = removesFiles || presentation?.riskTier === 'tier3';
    const zh = useLocaleStore.getState().language === 'zh';
    const rawOp = prompt.approval?.operation;
    const isVaultFillApproval = rawOp === 'Fill saved login';
    const isBrowserApproval = isVaultFillApproval || rawOp === 'Open website' || rawOp === 'Submit form' || rawOp === 'Upload files';
    const browserOpTitle = isVaultFillApproval
      ? (zh ? '确认使用密码本填入' : 'Confirm password book autofill')
      : rawOp === 'Open website'
        ? (zh ? '确认打开网页' : 'Confirm opening website')
        : rawOp === 'Submit form'
          ? (zh ? '确认提交网页表单' : 'Confirm form submission')
          : rawOp === 'Upload files'
            ? (zh ? '确认上传文件' : 'Confirm file upload')
            : title;
    const approveBtnLabel = isVaultFillApproval
      ? (zh ? '允许本次填入' : 'Allow fill once')
      : isBrowserApproval
        ? (zh ? '允许这次' : 'Allow once')
        : labels.clarifyApprove;
    const denyBtnLabel = isVaultFillApproval
      ? (zh ? '我自己填' : 'I will fill it')
      : isBrowserApproval
        ? (zh ? '取消' : 'Cancel')
        : labels.clarifyDeny;

    return (
      <section
        ref={region}
        tabIndex={-1}
        data-clarification-id={prompt.requestId}
        aria-label={labels.clarifyApprovalTitle}
        aria-busy={submitting || busy}
        className={cn(
          'mb-3 flex max-h-[min(32rem,62dvh)] min-h-0 flex-col overflow-hidden rounded-2xl border bg-surface-overlay text-sm text-fg shadow-elevated dark:shadow-surface outline-none',
          isBrowserApproval ? 'border-warning-solid/40' : 'border-edge',
          interaction.focusRingPanel,
        )}
      >
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-xl',
                  isHighRisk
                    ? 'bg-danger-soft text-danger-fg'
                    : 'bg-warning-soft text-warning-fg',
                )}
              >
                {isVaultFillApproval ? <KeyRound className="size-4" /> : <ShieldAlert className="size-4" />}
              </span>
              <div className="min-w-0">
                <p className="text-xs font-medium text-fg-muted">
                  {isBrowserApproval ? (zh ? '确认后继续' : 'Confirm to continue') : labels.clarifyApprovalTitle}
                </p>
                <h3 className="break-words text-[15px] font-semibold leading-snug text-fg">
                  {browserOpTitle}
                </h3>
              </div>
            </div>
            {formattedRemaining !== null ? (
              <span
                role="status"
                className={cn(
                  'shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums',
                  expired
                    ? 'bg-danger-soft text-danger-fg'
                    : urgentCountdown
                      ? 'bg-warning-soft text-warning-fg'
                      : 'bg-surface-grouped text-fg-muted',
                )}
              >
                {expired ? labels.clarifyExpired : labels.clarifyTimeRemaining.replace('{{time}}', formattedRemaining)}
              </span>
            ) : null}
          </div>

          {!command && presentation?.rationale ? (
            <p className="text-sm leading-relaxed text-fg-muted">{presentation.rationale}</p>
          ) : !command && presentation?.operation && prompt.question.trim() !== presentation.operation.trim() ? (
            <MarkdownView content={prompt.question} compact className="text-sm text-fg-muted" />
          ) : null}

          {detailRows.length > 0 ? (
            <dl className="space-y-2">
              {detailRows.map(([label, value]) => (
                <div key={label} className="grid min-w-0 gap-0.5 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-3">
                  <dt className="text-xs font-medium leading-5 text-fg-muted">{label}</dt>
                  <dd className={cn('min-w-0 whitespace-pre-wrap text-[13px] leading-5 [overflow-wrap:anywhere]',
                    label === labels.clarifyRemovalTargets && 'font-medium text-fg')}>{value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          {command ? (
            <div className="overflow-hidden rounded-xl border border-edge-subtle bg-surface-grouped">
              <div className="border-b border-edge-subtle px-3 py-1.5 text-xs font-medium text-fg-muted">{labels.clarifyCommand}</div>
              <pre tabIndex={0} aria-label={labels.clarifyCommand} className="max-h-32 overflow-auto whitespace-pre-wrap px-3 py-2.5 font-mono text-[13px] leading-relaxed text-fg [overflow-wrap:anywhere] focus-visible:outline-accent">
                {command.text}
              </pre>
              {command.truncated ? <p className="border-t border-edge-subtle px-3 py-2 text-xs text-warning-fg">{labels.clarifyPreviewTruncated}</p> : null}
            </div>
          ) : null}
          {command?.outsideWorkspace ? <p className="text-xs text-fg-muted">{labels.clarifyOutsideWorkspace}</p> : null}
          {command?.mayAccessNetwork ? <p className="text-xs text-fg-muted">{labels.clarifyNetworkImpact}</p> : null}

          {paramCount > 0 ? (
            <div>
              <button type="button" aria-expanded={paramsOpen} onClick={() => setParamsOpen(prev => !prev)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-xs font-medium text-fg-muted hover:text-fg focus-visible:outline-accent">
                <ChevronRight aria-hidden="true" className={cn('size-3.5', paramsOpen && 'rotate-90')} />
                {labels.clarifyDetails}
                <span className="font-normal text-fg-subtle">{labels.clarifyParamsCount.replace('{{count}}', String(paramCount))}</span>
              </button>
              {paramsOpen ? (
                <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-inset p-3 font-mono text-xs text-fg-muted [overflow-wrap:anywhere]">
                  {JSON.stringify(extraParams, null, 2)}
                </pre>
              ) : null}
            </div>
          ) : null}

          {denyGuidanceOpen ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={denyGuidance}
                disabled={disabled}
                onChange={(event) => setDenyGuidance(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    const text = denyGuidance.trim();
                    void submit({ decision: 'deny', ...(text ? { response: { text } } : {}) });
                  }
                }}
                placeholder={labels.clarifyPlaceholder}
                className="h-9 min-w-0 flex-1 rounded-xl border border-edge bg-surface-panel px-3 text-xs text-fg outline-none focus:border-accent"
              />
              <Button
                variant="tonal"
                className="h-9 shrink-0 rounded-xl px-3 text-xs"
                disabled={disabled}
                onClick={() => {
                  const text = denyGuidance.trim();
                  void submit({ decision: 'deny', ...(text ? { response: { text } } : {}) });
                }}
              >
                {labels.clarifyDeny}
              </Button>
            </div>
          ) : null}

          {submitError || localError ? (
            <div ref={errorRegion} tabIndex={-1} id={errorId} role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger-fg">
              {submitError || localError}
            </div>
          ) : null}

        </div>
        <div className="shrink-0 space-y-2 border-t border-edge-subtle px-3.5 py-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="text-xs text-fg-muted">
              {command && canApproveSession ? labels.clarifySessionScope : labels.clarifyOnce}
            </span>
            {!denyGuidanceOpen ? (
              <button type="button" disabled={disabled} onClick={() => setDenyGuidanceOpen(true)}
                className="min-h-8 text-xs text-fg-muted underline decoration-edge underline-offset-2 hover:text-fg disabled:opacity-50">
                {labels.clarifyCompose}
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" className="h-9 flex-1 rounded-lg px-4 text-xs font-medium sm:flex-none"
              disabled={disabled} onClick={() => void submit({ decision: 'approve' })}>
              {submitting || busy ? (
                <><Loader2 aria-hidden="true" className="size-3.5 animate-spin" />{labels.clarifySubmitting}</>
              ) : approveBtnLabel}
            </Button>
            <Button variant="secondary" className="h-9 flex-1 rounded-lg px-4 text-xs font-medium text-fg-muted hover:text-fg sm:flex-none"
              disabled={disabled} onClick={() => {
                const text = denyGuidance.trim();
                void submit({ decision: 'deny', ...(text ? { response: { text } } : {}) });
                if (isVaultFillApproval && prompt.conversationId) {
                  useRightWorkspaceStore.getState().openBrowserPreview(prompt.conversationId, 'managed');
                }
              }}>
              {denyBtnLabel}
            </Button>
            {canApproveSession && rememberScope ? (
              <Button variant="tonal" className="h-9 basis-full rounded-lg text-xs font-medium sm:basis-auto"
                disabled={disabled} title={rememberScope.label} onClick={() => void submit({ decision: 'approve_session' })}>
                {labels.clarifyApproveForSession}
              </Button>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      ref={region}
      tabIndex={-1}
      data-clarification-id={prompt.requestId}
      aria-label={labels.clarifyRegionAria}
      aria-busy={submitting || busy}
      onKeyDown={event => {
        if (disabled || !choices.length) return;
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const digit = Number(event.key);
        if (digit >= 1 && digit <= Math.min(9, choices.length)) {
          event.preventDefault();
          pick(choices[digit - 1].id);
        }
      }}
      className={cn(
        'mb-3 flex max-h-[min(34rem,72dvh)] min-h-0 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay text-sm text-fg shadow-elevated dark:shadow-surface outline-none',
        interaction.focusRingPanel,
      )}
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pt-4 pb-3.5">
        <div className="flex items-start justify-between gap-2">
          <MarkdownView content={prompt.question} compact className="min-w-0 flex-1 text-[15px] leading-snug text-fg [&_p]:font-medium" />
          <div className="flex shrink-0 items-center gap-1.5">
            {formattedRemaining !== null ? (
              <span
                role="status"
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums',
                  expired ? 'bg-danger-soft text-danger-fg' : 'bg-surface-grouped text-fg-muted',
                )}
              >
                {expired ? labels.clarifyExpired : labels.clarifyTimeRemaining.replace('{{time}}', formattedRemaining)}
              </span>
            ) : null}
            <button
              type="button"
              aria-label={labels.clarifyCollapse}
              onClick={() => setCollapsed(true)}
              className="inline-flex size-7 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronDown aria-hidden="true" className="size-4" />
            </button>
          </div>
        </div>

        {choices.length > 0 ? (
          <div
            role="group"
            aria-label={labels.clarifyChoicesGroupAria}
            className="max-h-72 space-y-2 overflow-y-auto py-0.5"
          >
            {choices.map((choice, index) => (
              <ClarificationChoice
                key={choice.id}
                {...choice}
                index={index}
                recommended={recommended === choice.id}
                recommendedLabel={labels.clarifyRecommended}
                selected={selected === choice.id}
                disabled={disabled}
                onClick={() => pick(choice.id)}
              />
            ))}
            <button
              type="button"
              disabled={disabled}
              aria-expanded={compose}
              aria-controls={inputId}
              onClick={() => setEditing(prev => !prev)}
              className={cn(
                'flex min-h-11 w-full items-center gap-3 rounded-xl border border-dashed border-edge bg-surface-grouped/60 px-3.5 py-2.5 text-left text-sm text-fg-muted',
                'transition-[border-color,background-color,color] duration-150',
                'hover:border-edge-strong hover:bg-surface-hover/55 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                'disabled:pointer-events-none disabled:opacity-50',
              )}
            >
              <Pencil aria-hidden="true" className="size-3.5 shrink-0 text-fg-subtle sm:ml-0.5" />
              <span className="min-w-0 flex-1 truncate">
                {selected ? labels.clarifySupplement : labels.clarifyCustomLabel}
              </span>
              <ChevronRight
                aria-hidden="true"
                className={cn('size-4 shrink-0 text-fg-subtle transition-transform duration-150', compose && 'rotate-90')}
              />
            </button>
          </div>
        ) : null}

        {compose ? (
          <form className="space-y-2" onSubmit={event => { event.preventDefault(); sendDraft(); }}>
            {selected && choices.length > 0 ? (
              <div className="flex items-center justify-between text-xs text-fg-muted">
                <span className="truncate">{choices.find(c => c.id === selected)?.label}</span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setSelected(undefined)}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-xs text-fg-subtle hover:bg-surface-hover hover:text-fg"
                >
                  <X aria-hidden="true" className="size-3" />
                  {labels.clarifyClearChoice}
                </button>
              </div>
            ) : null}
            <label htmlFor={inputId} className="sr-only">
              {selected ? labels.clarifySupplement : labels.clarifyCustomLabel}
            </label>
            <textarea
              id={inputId}
              ref={input}
              value={draft}
              rows={2}
              disabled={disabled}
              placeholder={selected ? labels.clarifySupplement : labels.clarifyPlaceholder}
              aria-invalid={tooLong}
              aria-describedby={`${hintId}${submitError || localError ? ` ${errorId}` : ''}`}
              onChange={event => {
                setDraft(event.target.value);
                if (event.target.value) setEditing(true);
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  sendDraft();
                }
              }}
              className="max-h-40 min-h-16 w-full resize-none overflow-y-auto rounded-xl border border-edge bg-surface-panel px-3.5 py-2.5 text-sm text-fg placeholder:text-fg-subtle transition-colors hover:border-edge-strong focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 dark:bg-surface-inset/50 disabled:opacity-50"
            />
            {tooLong || trimmedLength >= COUNTER_THRESHOLD ? (
              <div id={hintId} className={cn('flex justify-between text-xs', tooLong ? 'text-danger-fg' : 'text-fg-subtle')}>
                <span>{tooLong ? labels.clarifyAnswerTooLong : ''}</span>
                <span aria-live={tooLong ? 'polite' : 'off'} className="tabular-nums">
                  {trimmedLength}/{CLARIFICATION_ANSWER_LIMIT}
                </span>
              </div>
            ) : <span id={hintId} className="sr-only">{labels.clarifyKeyboardHint}</span>}
          </form>
        ) : null}

        {submitError || localError ? (
          <div ref={errorRegion} tabIndex={-1} id={errorId} role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger-fg">
            {submitError || localError}
          </div>
        ) : null}
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-edge-subtle px-4 py-2.5">
        <div className="flex items-center gap-1">
          {onAgentDecide ? (
            <Button variant="ghost" className="h-8 rounded-lg px-2.5 text-xs" disabled={disabled} onClick={() => void onAgentDecide()}>
              {labels.clarifyAgentDecide}
            </Button>
          ) : null}
          <Button variant="ghost" className="h-8 rounded-lg px-2.5 text-xs text-fg-subtle hover:text-fg" disabled={submitting || busy} onClick={() => void onCancel()}>
            {labels.clarifyCancel}
          </Button>
        </div>
        {compose || submitting || busy ? (
          <Button
            variant="primary"
            className="h-8 rounded-lg px-3.5 text-xs"
            disabled={disabled || tooLong || (!selected && !draft.trim())}
            onClick={sendDraft}
          >
            {submitting || busy ? (
              <>
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                {labels.clarifySubmitting}
              </>
            ) : labels.clarifySend}
          </Button>
        ) : null}
      </footer>
    </section>
  );
}

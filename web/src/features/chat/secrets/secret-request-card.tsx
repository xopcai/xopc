import type { SecretRequestView, SecretSubmissionPayload } from '@xopcai/gateway-contract';
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Minus,
  ShieldCheck,
} from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { useLocaleStore } from '@/stores/locale-store';

import {
  buildSecretSubmissionPayload,
  canSubmitSecretRequest,
  canUseSecretReference,
  isOnePasswordReference,
  secretRequestDisplayState,
  secretRequestInputs,
  secretRequestLink,
  secretRequestPrivacyNote,
  secretRequestValue,
  type SecretRequestInput,
  type SecretRequestLabels,
} from './secret-request-utils';
import type { SecretRequestSubmitResult } from './use-chat-secret-requests';

export type SecretRequestCardProps = {
  request: SecretRequestView;
  submitting?: boolean;
  submitError?: string | null;
  disabled?: boolean;
  labels?: SecretRequestLabels;
  onSubmit: (payload: SecretSubmissionPayload) => Promise<SecretRequestSubmitResult>;
  onClearError?: (requestId: string) => void;
};

export function SecretRequestCard({
  request,
  submitting = false,
  submitError = null,
  disabled = false,
  labels: labelsProp,
  onSubmit,
  onClearError,
}: SecretRequestCardProps) {
  const language = useLocaleStore((s) => s.language);
  const labels = labelsProp ?? messages(language).chat.secretRequest;
  const display = secretRequestDisplayState(request, labels);

  if (display.kind === 'answered') {
    const Icon = display.outcome === 'saved' ? Check : Minus;
    return (
      <div
        data-secret-request-id={request.requestId}
        data-secret-request-status={request.status}
        className="flex min-w-0 items-center gap-2 rounded-xl border border-edge-subtle bg-surface-panel/70 px-3 py-2 text-xs text-fg-muted"
      >
        <Icon className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {request.label} · {display.label}
        </span>
      </div>
    );
  }

  return (
    <PendingSecretRequestForm
      key={request.requestId}
      request={request}
      submitting={submitting}
      submitError={submitError}
      disabled={disabled}
      labels={labels}
      onSubmit={onSubmit}
      onClearError={onClearError}
    />
  );
}

function PendingSecretRequestForm({
  request,
  submitting,
  submitError,
  disabled,
  labels,
  onSubmit,
  onClearError,
}: {
  request: SecretRequestView;
  submitting: boolean;
  submitError: string | null;
  disabled: boolean;
  labels: SecretRequestLabels;
  onSubmit: (payload: SecretSubmissionPayload) => Promise<SecretRequestSubmitResult>;
  onClearError?: (requestId: string) => void;
}) {
  const formId = useId();
  const errorId = useId();
  const privacyId = useId();

  const multiple = Boolean(request.fields && request.fields.length > 0);
  const referenceSupported = canUseSecretReference(request);
  const [sourceMode, setSourceMode] = useState<'direct' | 'one_password'>('direct');
  const effectiveSourceMode = referenceSupported ? sourceMode : 'direct';

  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [reference, setReference] = useState('');
  const [localSubmitting, setLocalSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const busy = disabled || submitting || localSubmitting;
  const inputs = secretRequestInputs(request, labels.defaultPlaceholder);
  const inputId = (index: number) => `${formId}-${index}`;
  const displayedError = localError ?? submitError;
  const describedBy = displayedError ? `${privacyId} ${errorId}` : privacyId;
  const canSave = canSubmitSecretRequest(request, values, effectiveSourceMode, reference);
  const link = secretRequestLink(request);

  const submitDirect = async () => {
    const payload = buildSecretSubmissionPayload(request, { type: 'save', values });
    if (!payload || inFlightRef.current || busy) return;
    inFlightRef.current = true;
    setLocalSubmitting(true);
    setLocalError(null);
    // Clear in-memory secret values before awaiting RPC so browsers do not prompt to save logins on unmount.
    const typedValues = values;
    setValues({});
    try {
      const result = await onSubmit(payload);
      if (!result.ok) {
        setValues(typedValues);
        if (result.error) setLocalError(result.error);
      }
    } catch {
      setValues(typedValues);
      setLocalError(labels.genericSubmitError);
    } finally {
      inFlightRef.current = false;
      setLocalSubmitting(false);
    }
  };

  const submitReference = async () => {
    if (!referenceSupported || inFlightRef.current || busy) return;
    if (!isOnePasswordReference(reference)) {
      setLocalError(labels.invalidReference);
      return;
    }
    const payload = buildSecretSubmissionPayload(request, {
      type: 'reference',
      reference,
    });
    if (!payload) {
      setLocalError(labels.invalidReference);
      return;
    }
    inFlightRef.current = true;
    setLocalSubmitting(true);
    setLocalError(null);
    const typedReference = reference;
    setReference('');
    try {
      const result = await onSubmit(payload);
      if (!result.ok) {
        setReference(typedReference);
        if (result.error) setLocalError(result.error);
      }
    } catch {
      setReference(typedReference);
      setLocalError(labels.genericSubmitError);
    } finally {
      inFlightRef.current = false;
      setLocalSubmitting(false);
    }
  };

  const handleDecline = async () => {
    if (inFlightRef.current || busy) return;
    inFlightRef.current = true;
    setLocalSubmitting(true);
    setLocalError(null);
    try {
      const result = await onSubmit({ action: 'decline' });
      if (!result.ok && result.error) {
        setLocalError(result.error);
      }
    } catch {
      setLocalError(labels.genericSubmitError);
    } finally {
      inFlightRef.current = false;
      setLocalSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (effectiveSourceMode === 'one_password') {
      void submitReference();
    } else {
      void submitDirect();
    }
  };

  const renderField = (input: SecretRequestInput, index: number) => (
    <SecretRequestFieldRow
      key={input.key}
      id={inputId(index)}
      input={input}
      label={multiple ? input.label : undefined}
      value={secretRequestValue(values, input.key)}
      disabled={busy}
      invalid={displayedError !== null}
      describedBy={describedBy}
      showSecretLabel={labels.showSecret}
      hideSecretLabel={labels.hideSecret}
      onChange={(nextValue) => {
        setValues((current) => ({ ...current, [input.key]: nextValue }));
        if (localError) setLocalError(null);
        if (submitError) onClearError?.(request.requestId);
      }}
    />
  );

  const saveButton = (
    <Button
      type="submit"
      variant="primary"
      className="h-9 shrink-0 rounded-xl px-3.5 text-xs"
      disabled={busy || !canSave}
    >
      {submitting || localSubmitting ? (
        <>
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          <span>{labels.saving}</span>
        </>
      ) : (
        labels.saveSecurely
      )}
    </Button>
  );

  return (
    <form
      data-secret-request-id={request.requestId}
      data-secret-request-status="pending"
      autoComplete="off"
      onSubmit={handleSubmit}
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest('input, button, a, [role="dialog"]')) return;
        if (window.getSelection()?.isCollapsed === false) return;
        const emptyIndex = inputs.findIndex(
          (input) => !secretRequestValue(values, input.key).trim(),
        );
        document.getElementById(inputId(Math.max(emptyIndex, 0)))?.focus();
      }}
      className={cn(
        'mb-3 flex min-w-0 flex-col gap-3 rounded-2xl border border-edge bg-surface-overlay p-4 text-sm text-fg shadow-elevated outline-none',
        interaction.focusRingPanel,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        {multiple ? (
          <p className="text-sm font-medium text-fg">{request.label}</p>
        ) : (
          <label htmlFor={inputId(0)} className="text-sm font-medium text-fg">
            {request.label}
          </label>
        )}
        {request.reason.trim() ? (
          <p className="text-sm wrap-anywhere text-fg-muted">{request.reason}</p>
        ) : null}
      </div>

      {link !== null ? (
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <a
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-xs font-medium text-fg',
              'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            )}
          >
            <span>{labels.openHost.replace('{{host}}', link.host)}</span>
            <ExternalLink className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
          </a>
          {request.url !== undefined ? (
            <p className="font-mono text-xs break-all text-fg-muted">{request.url}</p>
          ) : null}
        </div>
      ) : null}

      {multiple ? (
        <div className="flex min-w-0 flex-col gap-2.5">{inputs.map(renderField)}</div>
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          {referenceSupported ? (
            <Select
              aria-label={labels.sourceSelectAria.replace('{{label}}', request.label)}
              value={effectiveSourceMode}
              disabled={busy}
              className="w-auto shrink-0"
              triggerClassName="h-9 min-w-[7.25rem]"
              onChange={(event) => {
                const next = event.target.value === 'one_password' ? 'one_password' : 'direct';
                setSourceMode(next);
                setLocalError(null);
                if (submitError) onClearError?.(request.requestId);
              }}
            >
              <SelectOption value="direct">{labels.valueSource}</SelectOption>
              <SelectOption value="one_password">{labels.onePasswordLabel}</SelectOption>
            </Select>
          ) : null}
          <div className="min-w-0 flex-1">
            {effectiveSourceMode === 'direct' ? (
              inputs.map(renderField)
            ) : (
              <input
                id={inputId(0)}
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-1p-ignore=""
                data-lpignore="true"
                data-bwignore=""
                placeholder={labels.referencePlaceholder}
                value={reference}
                disabled={busy}
                aria-invalid={displayedError !== null || undefined}
                aria-describedby={describedBy}
                onChange={(event) => {
                  setReference(event.currentTarget.value);
                  if (localError) setLocalError(null);
                  if (submitError) onClearError?.(request.requestId);
                }}
                className={cn(
                  'h-9 w-full min-w-0 rounded-lg border border-edge bg-surface-inset px-3 font-mono text-sm text-fg placeholder:text-fg-subtle',
                  'focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-50',
                )}
              />
            )}
          </div>
          {saveButton}
        </div>
      )}

      {displayedError ? (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {displayedError}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p
          id={privacyId}
          className="flex min-w-0 grow basis-52 items-center gap-1.5 text-xs text-fg-muted"
        >
          <ShieldCheck className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
          <span>{secretRequestPrivacyNote(request, labels)}</span>
        </p>
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            className="h-8 rounded-lg px-2.5 text-xs text-fg-subtle hover:text-fg"
            disabled={busy}
            onClick={() => void handleDecline()}
          >
            {labels.decline}
          </Button>
          {multiple ? saveButton : null}
        </div>
      </div>
    </form>
  );
}

function SecretRequestFieldRow({
  id,
  input,
  label,
  value,
  disabled,
  invalid,
  describedBy,
  showSecretLabel,
  hideSecretLabel,
  onChange,
}: {
  id: string;
  input: SecretRequestInput;
  label: string | undefined;
  value: string;
  disabled: boolean;
  invalid: boolean;
  describedBy: string;
  showSecretLabel: string;
  hideSecretLabel: string;
  onChange: (value: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const masked = input.secret && !revealed;

  const toggleRevealed = () => {
    const field = inputRef.current;
    const start = field?.selectionStart ?? null;
    const end = field?.selectionEnd ?? null;
    flushSync(() => setRevealed((current) => !current));
    // Force layout after switching type="password" <-> "text" so caret selection restores accurately.
    field?.getBoundingClientRect();
    if (field && start !== null && end !== null) {
      field.setSelectionRange(start, end);
    }
  };

  const control = (
    <div className="relative flex min-w-0 items-center">
      <input
        ref={inputRef}
        id={id}
        type={masked ? 'password' : 'text'}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore=""
        data-lpignore="true"
        data-bwignore=""
        placeholder={input.placeholder}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.currentTarget.value)}
        className={cn(
          'h-9 w-full min-w-0 rounded-lg border border-edge bg-surface-inset px-3 text-sm text-fg placeholder:text-fg-subtle',
          'focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:cursor-not-allowed disabled:opacity-50',
          input.secret && 'pr-9',
        )}
      />
      {input.secret ? (
        <button
          type="button"
          aria-label={(revealed ? hideSecretLabel : showSecretLabel).replace('{{label}}', input.label)}
          aria-pressed={revealed}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggleRevealed}
          className={cn(
            'absolute right-1.5 inline-flex size-7 items-center justify-center rounded-md text-fg-subtle',
            'hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            'disabled:pointer-events-none disabled:opacity-40',
          )}
        >
          {revealed ? (
            <EyeOff className="size-3.5" aria-hidden="true" />
          ) : (
            <Eye className="size-3.5" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );

  if (label === undefined) return control;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-fg-muted">
        {label}
      </label>
      {control}
    </div>
  );
}

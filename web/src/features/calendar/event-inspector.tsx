import type {
  CalendarEventCategory,
  CalendarEventCreateInput,
  CalendarEventStatus,
  CalendarEventUpdateInput,
  CalendarOccurrence,
  CalendarRecurrenceFreq,
} from '@xopcai/gateway-contract';
import {
  AlertTriangle,
  Bot,
  Check,
  ExternalLink,
  Globe,
  Loader2,
  MapPin,
  Repeat,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import { dispatchAppEvent } from '@/lib/app-events';
import { cn } from '@/lib/cn';
import { getBrowserTimezone } from './calendar-api';
import type { CalendarCopy } from './calendar-copy';
import {
  ALL_CATEGORIES,
  CATEGORY_STYLE,
  toLocalDateInputValue,
  toLocalDateTimeInputValue,
} from './calendar-utils';

export type InspectorDraft =
  | {
      mode: 'create';
      startAtMs: number;
      endAtMs: number;
      allDay?: boolean;
    }
  | {
      mode: 'edit';
      occurrence: CalendarOccurrence;
    };

export interface EventInspectorProps {
  draft: InspectorDraft;
  conflicts: CalendarOccurrence[];
  onClose: () => void;
  onCreate: (input: CalendarEventCreateInput) => Promise<void>;
  onUpdate: (eventId: string, patch: CalendarEventUpdateInput) => Promise<void>;
  onDelete: (
    eventId: string,
    options: { expectedRevision?: number; scope?: 'series' | 'occurrence'; occurrenceDate?: string },
  ) => Promise<void>;
  copy: CalendarCopy;
}

interface FormValues {
  title: string;
  startInput: string;
  endInput: string;
  allDay: boolean;
  category: CalendarEventCategory;
  status: CalendarEventStatus;
  recurrenceFreq: CalendarRecurrenceFreq | 'none';
  location: string;
  meetingUrl: string;
  source: string;
  sourceUrl: string;
  notes: string;
}

function buildFormValues(draft: InspectorDraft): FormValues {
  if (draft.mode === 'create') {
    const allDay = draft.allDay ?? false;
    return {
      title: '',
      startInput: allDay ? toLocalDateInputValue(draft.startAtMs) : toLocalDateTimeInputValue(draft.startAtMs),
      endInput: allDay ? toLocalDateInputValue(draft.startAtMs) : toLocalDateTimeInputValue(draft.endAtMs),
      allDay,
      category: 'meeting',
      status: 'confirmed',
      recurrenceFreq: 'none',
      location: '',
      meetingUrl: '',
      source: 'manual',
      sourceUrl: '',
      notes: '',
    };
  }
  const occ = draft.occurrence;
  const endDisplayMs = occ.allDay && occ.endAtMs > occ.startAtMs ? occ.endAtMs - 1 : occ.endAtMs;
  return {
    title: occ.title,
    startInput: occ.allDay ? toLocalDateInputValue(occ.startAtMs) : toLocalDateTimeInputValue(occ.startAtMs),
    endInput: occ.allDay ? toLocalDateInputValue(endDisplayMs) : toLocalDateTimeInputValue(occ.endAtMs),
    allDay: occ.allDay,
    category: occ.category,
    status: occ.status,
    recurrenceFreq: occ.recurrence?.freq ?? 'none',
    location: occ.location ?? '',
    meetingUrl: occ.meetingUrl ?? '',
    source: occ.source || 'manual',
    sourceUrl: occ.sourceUrl ?? '',
    notes: occ.notes ?? '',
  };
}

function inputToTimestamp(value: string, allDay: boolean): string {
  const trimmed = value.trim();
  if (!trimmed) return new Date().toISOString();
  if (allDay) return trimmed.slice(0, 10);
  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : trimmed;
}

export function EventInspector({
  draft,
  conflicts,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
  copy,
}: EventInspectorProps) {
  const [form, setForm] = useState<FormValues>(() => buildFormValues(draft));
  const [scope, setScope] = useState<'occurrence' | 'series'>('series');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const draftIdentity =
    draft.mode === 'create'
      ? `create:${draft.startAtMs}:${draft.endAtMs}:${draft.allDay ? 1 : 0}`
      : `edit:${draft.occurrence.occurrenceId}:${draft.occurrence.revision}`;
  const lastLoadedRef = useRef<string>(draftIdentity);

  useEffect(() => {
    if (lastLoadedRef.current !== draftIdentity) {
      lastLoadedRef.current = draftIdentity;
      setForm(buildFormValues(draft));
      setSaveState('idle');
      setErrorMessage(null);
      setConfirmingDelete(false);
    }
    if (draft.mode === 'create') {
      window.setTimeout(() => titleInputRef.current?.focus(), 30);
    }
  }, [draft, draftIdentity]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const categoryOptions: PopoverSelectOption[] = useMemo(
    () =>
      ALL_CATEGORIES.map((category) => ({
        value: category,
        label: copy.categories[category],
        icon: <span className={cn('size-2 rounded-full', CATEGORY_STYLE[category].dot)} />,
      })),
    [copy],
  );

  const statusOptions: PopoverSelectOption[] = useMemo(
    () => [
      { value: 'confirmed', label: copy.statuses.confirmed },
      { value: 'tentative', label: copy.statuses.tentative },
      { value: 'cancelled', label: copy.statuses.cancelled },
    ],
    [copy],
  );

  const recurrenceOptions: PopoverSelectOption[] = useMemo(
    () => [
      { value: 'none', label: copy.recurrence.none },
      { value: 'daily', label: copy.recurrence.daily },
      { value: 'weekdays', label: copy.recurrence.weekdays },
      { value: 'weekly', label: copy.recurrence.weekly },
      { value: 'monthly', label: copy.recurrence.monthly },
    ],
    [copy],
  );

  const scheduleAutosave = (nextForm: FormValues) => {
    if (draft.mode !== 'edit') return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(async () => {
      if (!nextForm.title.trim()) return;
      setSaveState('saving');
      setErrorMessage(null);
      try {
        const occ = draft.occurrence;
        const patch: CalendarEventUpdateInput = {
          title: nextForm.title.trim(),
          startAt: inputToTimestamp(nextForm.startInput, nextForm.allDay),
          endAt: inputToTimestamp(nextForm.endInput, nextForm.allDay),
          allDay: nextForm.allDay,
          timezone: occ.timezone || getBrowserTimezone(),
          category: nextForm.category,
          status: nextForm.status,
          location: nextForm.location.trim() || null,
          meetingUrl: nextForm.meetingUrl.trim() || null,
          source: nextForm.source.trim() || 'manual',
          sourceUrl: nextForm.sourceUrl.trim() || null,
          notes: nextForm.notes.trim() || null,
          recurrence:
            nextForm.recurrenceFreq === 'none'
              ? null
              : {
                  freq: nextForm.recurrenceFreq,
                  interval: occ.recurrence?.interval ?? 1,
                },
          expectedRevision: occ.revision,
          ...(occ.isRecurringInstance
            ? { scope, occurrenceDate: occ.occurrenceDate }
            : {}),
        };
        await onUpdate(occ.eventId, patch);
        setSaveState('saved');
      } catch (err) {
        setSaveState('error');
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    }, 450);
  };

  function updateField<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'allDay') {
        const isAllDay = value as boolean;
        const startMs = Date.parse(prev.startInput) || Date.now();
        const endMs = Date.parse(prev.endInput) || startMs + 60 * 60_000;
        next.startInput = isAllDay ? toLocalDateInputValue(startMs) : toLocalDateTimeInputValue(startMs);
        next.endInput = isAllDay
          ? toLocalDateInputValue(Math.max(startMs, endMs))
          : toLocalDateTimeInputValue(Math.max(startMs + 30 * 60_000, endMs));
      }
      scheduleAutosave(next);
      return next;
    });
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) {
      titleInputRef.current?.focus();
      return;
    }
    setSaveState('saving');
    setErrorMessage(null);
    try {
      await onCreate({
        title: form.title.trim(),
        startAt: inputToTimestamp(form.startInput, form.allDay),
        endAt: inputToTimestamp(form.endInput, form.allDay),
        allDay: form.allDay,
        timezone: getBrowserTimezone(),
        category: form.category,
        status: form.status,
        location: form.location.trim() || null,
        meetingUrl: form.meetingUrl.trim() || null,
        source: form.source.trim() || 'manual',
        sourceUrl: form.sourceUrl.trim() || null,
        notes: form.notes.trim() || null,
        recurrence:
          form.recurrenceFreq === 'none'
            ? null
            : { freq: form.recurrenceFreq, interval: 1 },
      });
      setSaveState('saved');
    } catch (err) {
      setSaveState('error');
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete() {
    if (draft.mode !== 'edit') return;
    setSaveState('saving');
    setErrorMessage(null);
    try {
      const occ = draft.occurrence;
      await onDelete(occ.eventId, {
        expectedRevision: occ.revision,
        ...(occ.isRecurringInstance ? { scope, occurrenceDate: occ.occurrenceDate } : {}),
      });
    } catch (err) {
      setSaveState('error');
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  const isEdit = draft.mode === 'edit';
  const occ = isEdit ? draft.occurrence : null;

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-edge-subtle bg-surface-panel sm:w-[340px]">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-4 py-3">
        <div className="flex items-center gap-2">
          <span className={cn('size-2.5 rounded-full', CATEGORY_STYLE[form.category].dot)} />
          <span className="text-xs font-semibold text-fg-muted">
            {isEdit ? copy.inspector.editEventTitle : copy.inspector.newEventTitle}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {isEdit && saveState === 'saving' ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-fg-subtle">
              <Loader2 className="size-3 animate-spin" />
              {copy.inspector.saving}
            </span>
          ) : null}
          {isEdit && saveState === 'saved' ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-success-fg">
              <Check className="size-3" />
              {copy.inspector.saved}
            </span>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.inspector.close}
            className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      {/* Form Content */}
      <form
        onSubmit={handleCreateSubmit}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {/* Title */}
          <input
            ref={titleInputRef}
            type="text"
            value={form.title}
            onChange={(e) => updateField('title', e.target.value)}
            placeholder={copy.inspector.titlePlaceholder}
            className="w-full rounded-lg bg-transparent text-base font-semibold text-fg placeholder:text-fg-disabled focus:outline-none"
          />

          {/* Quick Action Links (for existing events with meeting/source URL) */}
          {isEdit && (form.meetingUrl || form.sourceUrl) ? (
            <div className="flex flex-wrap items-center gap-2">
              {form.meetingUrl ? (
                <a
                  href={form.meetingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent-soft px-2.5 py-1.5 text-xs font-medium text-accent-fg transition-colors hover:opacity-90"
                >
                  <Video className="size-3.5" />
                  <span>{copy.inspector.joinMeeting}</span>
                </a>
              ) : null}
              {form.sourceUrl ? (
                <a
                  href={form.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-edge bg-surface-grouped px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                >
                  <ExternalLink className="size-3.5" />
                  <span>{copy.inspector.openSource}</span>
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Conflict Banner */}
          {conflicts.length > 0 ? (
            <div className="flex items-start gap-2 rounded-lg border border-warning-solid/30 bg-warning-soft px-3 py-2 text-xs text-warning-fg">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <div className="min-w-0">
                <div className="font-medium">{copy.inspector.conflictWarning}</div>
                <div className="mt-0.5 truncate opacity-90">
                  {conflicts.map((c) => c.title).join(' · ')}
                </div>
              </div>
            </div>
          ) : null}

          {/* Recurring Scope Selector */}
          {occ?.isRecurringInstance ? (
            <div className="rounded-lg bg-surface-grouped p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-fg-muted">
                <Repeat className="size-3" />
                <span>{copy.inspector.recurringScopeLabel}</span>
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-md bg-surface-inset p-0.5">
                {(['occurrence', 'series'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setScope(option)}
                    className={cn(
                      'rounded py-1 text-xs font-medium transition-colors',
                      scope === option
                        ? 'bg-surface-panel text-fg shadow-xs'
                        : 'text-fg-muted hover:text-fg',
                    )}
                  >
                    {option === 'occurrence'
                      ? copy.inspector.scopeOccurrence
                      : copy.inspector.scopeSeries}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* Time Block */}
          <div className="space-y-2.5 rounded-lg bg-surface-grouped/75 p-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-fg-muted">
                {copy.inspector.allDayLabel}
              </label>
              <input
                type="checkbox"
                checked={form.allDay}
                onChange={(e) => updateField('allDay', e.target.checked)}
                className="size-4 accent-accent"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-fg-subtle">
                {copy.inspector.startLabel}
              </label>
              <input
                type={form.allDay ? 'date' : 'datetime-local'}
                value={form.startInput}
                onChange={(e) => updateField('startInput', e.target.value)}
                className="w-full rounded-md border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-fg-subtle">
                {copy.inspector.endLabel}
              </label>
              <input
                type={form.allDay ? 'date' : 'datetime-local'}
                value={form.endInput}
                onChange={(e) => updateField('endInput', e.target.value)}
                className="w-full rounded-md border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-fg-subtle">
                {copy.inspector.repeatLabel}
              </label>
              <PopoverSelect
                value={form.recurrenceFreq}
                options={recurrenceOptions}
                placeholder={copy.inspector.repeatLabel}
                allowEmpty={false}
                onChange={(val) =>
                  updateField('recurrenceFreq', (val || 'none') as CalendarRecurrenceFreq | 'none')
                }
                ariaLabel={copy.inspector.repeatLabel}
                triggerClassName="h-8 text-xs"
              />
            </div>
          </div>

          {/* Category & Status */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-fg-subtle">
                {copy.inspector.categoryLabel}
              </label>
              <PopoverSelect
                value={form.category}
                options={categoryOptions}
                placeholder={copy.inspector.categoryLabel}
                allowEmpty={false}
                onChange={(val) => updateField('category', (val || 'work') as CalendarEventCategory)}
                ariaLabel={copy.inspector.categoryLabel}
                triggerClassName="h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-fg-subtle">
                {copy.inspector.statusLabel}
              </label>
              <PopoverSelect
                value={form.status}
                options={statusOptions}
                placeholder={copy.inspector.statusLabel}
                allowEmpty={false}
                onChange={(val) => updateField('status', (val || 'confirmed') as CalendarEventStatus)}
                ariaLabel={copy.inspector.statusLabel}
                triggerClassName="h-8 text-xs"
              />
            </div>
          </div>

          {/* Location & Meeting URL */}
          <div className="space-y-2.5">
            <div className="space-y-1">
              <label className="flex items-center gap-1 text-[11px] font-medium text-fg-subtle">
                <MapPin className="size-3" />
                {copy.inspector.locationLabel}
              </label>
              <input
                type="text"
                value={form.location}
                onChange={(e) => updateField('location', e.target.value)}
                placeholder={copy.inspector.locationPlaceholder}
                className="w-full rounded-md border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-disabled focus:border-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="flex items-center gap-1 text-[11px] font-medium text-fg-subtle">
                <Video className="size-3" />
                {copy.inspector.meetingUrlLabel}
              </label>
              <input
                type="url"
                value={form.meetingUrl}
                onChange={(e) => updateField('meetingUrl', e.target.value)}
                placeholder={copy.inspector.meetingUrlPlaceholder}
                className="w-full rounded-md border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-disabled focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          {/* Source Provenance */}
          <div className="space-y-2.5 border-t border-edge-subtle pt-3">
            <div className="space-y-1">
              <label className="flex items-center gap-1 text-[11px] font-medium text-fg-subtle">
                <Globe className="size-3" />
                {copy.inspector.sourceLabel}
              </label>
              <input
                type="text"
                value={form.source}
                onChange={(e) => updateField('source', e.target.value)}
                placeholder={copy.inspector.sourcePlaceholder}
                className="w-full rounded-md border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-disabled focus:border-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="flex items-center gap-1 text-[11px] font-medium text-fg-subtle">
                <ExternalLink className="size-3" />
                {copy.inspector.sourceUrlLabel}
              </label>
              <input
                type="url"
                value={form.sourceUrl}
                onChange={(e) => updateField('sourceUrl', e.target.value)}
                placeholder={copy.inspector.sourceUrlPlaceholder}
                className="w-full rounded-md border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-disabled focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          {/* Notes */}
          <div className="space-y-1 border-t border-edge-subtle pt-3">
            <label className="block text-[11px] font-medium text-fg-subtle">
              {copy.inspector.notesLabel}
            </label>
            <textarea
              rows={4}
              value={form.notes}
              onChange={(e) => updateField('notes', e.target.value)}
              placeholder={copy.inspector.notesPlaceholder}
              className="w-full resize-none rounded-md border border-edge bg-surface-panel px-2.5 py-2 text-xs leading-relaxed text-fg placeholder:text-fg-disabled focus:border-accent focus:outline-none"
            />
          </div>

          {/* Agent Provenance */}
          {occ?.createdBy === 'agent' ? (
            <div className="flex items-center justify-between rounded-lg bg-surface-grouped px-3 py-2 text-xs text-fg-muted">
              <span className="inline-flex items-center gap-1.5">
                <Bot className="size-3.5 text-accent-fg" />
                <span>{copy.inspector.createdByAgent}</span>
              </span>
              {occ.conversationId ? (
                <button
                  type="button"
                  onClick={() =>
                    dispatchAppEvent('navigate-to-chat', { conversationId: occ.conversationId! })
                  }
                  className="font-medium text-accent-fg hover:underline"
                >
                  {copy.inspector.openChat}
                </button>
              ) : null}
            </div>
          ) : null}

          {errorMessage ? (
            <p className="rounded-md bg-danger-soft px-2.5 py-2 text-xs text-danger-fg">
              {errorMessage}
            </p>
          ) : null}
        </div>

        {/* Fixed Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-edge-subtle px-4 py-3">
          {isEdit ? (
            confirmingDelete ? (
              <div className="flex w-full items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="px-2.5 py-1.5 text-xs"
                  onClick={() => setConfirmingDelete(false)}
                >
                  {copy.inspector.cancel}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="border-danger-solid/40 bg-danger-solid px-3 py-1.5 text-xs text-white hover:opacity-90"
                  onClick={handleDelete}
                  disabled={saveState === 'saving'}
                >
                  {copy.inspector.confirmDelete}
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setConfirmingDelete(true)}
                className="px-2.5 py-1.5 text-xs text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
              >
                <Trash2 className="size-3.5" />
                {copy.inspector.deleteAction}
              </Button>
            )
          ) : (
            <div className="flex w-full items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                className="px-2.5 py-1.5 text-xs"
                onClick={onClose}
              >
                {copy.inspector.cancel}
              </Button>
              <Button
                type="submit"
                variant="primary"
                className="px-3 py-1.5 text-xs"
                disabled={saveState === 'saving' || !form.title.trim()}
              >
                {saveState === 'saving' ? copy.inspector.creating : copy.inspector.createAction}
              </Button>
            </div>
          )}
        </div>
      </form>
    </aside>
  );
}

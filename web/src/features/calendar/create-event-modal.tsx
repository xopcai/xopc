import * as Dialog from '@radix-ui/react-dialog';
import type {
  CalendarEventCategory,
  CalendarEventCreateInput,
  CalendarEventStatus,
  CalendarRecurrenceFreq,
} from '@xopcai/gateway-contract';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Globe,
  MapPin,
  Repeat,
  Video,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import { cn } from '@/lib/cn';
import { getBrowserTimezone } from './calendar-api';
import type { CalendarCopy } from './calendar-copy';
import {
  ALL_CATEGORIES,
  CATEGORY_STYLE,
  formatTimeShort,
  toLocalDateInputValue,
} from './calendar-utils';

export interface CreateEventDraft {
  startAtMs: number;
  endAtMs: number;
  allDay?: boolean;
}

export interface CreateEventModalProps {
  draft: CreateEventDraft | null;
  onClose: () => void;
  onCreate: (input: CalendarEventCreateInput) => Promise<void>;
  copy: CalendarCopy;
}

interface FormValues {
  title: string;
  date: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD (used for all-day multi-day)
  startTime: string; // HH:MM
  endTime: string; // HH:MM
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

const DURATION_PRESETS = [
  { minutes: 30, label: '30m' },
  { minutes: 60, label: '1h' },
  { minutes: 120, label: '2h' },
] as const;

function buildInitialValues(draft: CreateEventDraft): FormValues {
  const allDay = draft.allDay ?? false;
  const startDate = toLocalDateInputValue(draft.startAtMs);
  const endDisplayMs = allDay && draft.endAtMs > draft.startAtMs ? draft.endAtMs - 1 : draft.endAtMs;
  const endDate = toLocalDateInputValue(Math.max(draft.startAtMs, endDisplayMs));
  return {
    title: '',
    date: startDate,
    endDate,
    startTime: formatTimeShort(draft.startAtMs),
    endTime: formatTimeShort(Math.max(draft.startAtMs + 15 * 60_000, draft.endAtMs)),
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

function parseLocalDateTimeMs(dateStr: string, timeStr: string): number {
  const parsed = new Date(`${dateStr}T${timeStr}`);
  return Number.isFinite(parsed.getTime()) ? parsed.getTime() : Date.now();
}

function addMinutesToTime(dateStr: string, timeStr: string, deltaMinutes: number): { endTime: string } {
  const startMs = parseLocalDateTimeMs(dateStr, timeStr);
  const endDate = new Date(startMs + deltaMinutes * 60_000);
  // Clamp at 23:59 if crossing midnight within single-day quick picker
  const startDay = toLocalDateInputValue(startMs);
  const endDay = toLocalDateInputValue(endDate.getTime());
  if (endDay !== startDay) {
    return { endTime: '23:59' };
  }
  return { endTime: formatTimeShort(endDate.getTime()) };
}

function activeDurationMinutes(dateStr: string, startTime: string, endTime: string): number | null {
  const diff = Math.round((parseLocalDateTimeMs(dateStr, endTime) - parseLocalDateTimeMs(dateStr, startTime)) / 60_000);
  return diff > 0 ? diff : null;
}

export function CreateEventModal({
  draft,
  onClose,
  onCreate,
  copy,
}: CreateEventModalProps) {
  const [form, setForm] = useState<FormValues>(() =>
    draft
      ? buildInitialValues(draft)
      : buildInitialValues({ startAtMs: Date.now(), endAtMs: Date.now() + 3600_000 }),
  );
  const [showMore, setShowMore] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!draft) return;
    setForm(buildInitialValues(draft));
    setShowMore(false);
    setSubmitting(false);
    setErrorMessage(null);
    const timer = window.setTimeout(() => titleInputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [draft]);

  const statusOptions: PopoverSelectOption[] = useMemo(
    () => [
      { value: 'confirmed', label: copy.statuses.confirmed },
      { value: 'tentative', label: copy.statuses.tentative },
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

  const currentDuration = !form.allDay
    ? activeDurationMinutes(form.date, form.startTime, form.endTime)
    : null;

  function updateField<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'date' && prev.endDate < (value as string)) {
        next.endDate = value as string;
      }
      if (key === 'startTime' && !prev.allDay) {
        const prevDur = activeDurationMinutes(prev.date, prev.startTime, prev.endTime) ?? 60;
        const { endTime } = addMinutesToTime(prev.date, value as string, prevDur);
        next.endTime = endTime;
      }
      return next;
    });
  }

  async function submitForm() {
    if (!form.title.trim() || submitting) {
      titleInputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    try {
      let startAt: string;
      let endAt: string;
      if (form.allDay) {
        startAt = form.date;
        endAt = form.endDate >= form.date ? form.endDate : form.date;
      } else {
        const startMs = parseLocalDateTimeMs(form.date, form.startTime);
        let endMs = parseLocalDateTimeMs(form.date, form.endTime);
        if (endMs <= startMs) {
          endMs = startMs + 30 * 60_000;
        }
        startAt = new Date(startMs).toISOString();
        endAt = new Date(endMs).toISOString();
      }

      await onCreate({
        title: form.title.trim(),
        startAt,
        endAt,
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
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void submitForm();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void submitForm();
    }
  }

  return (
    <Dialog.Root
      open={Boolean(draft)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={handleKeyDown}
          className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(28.5rem,calc(100dvh-2rem))] w-[min(31rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none"
        >
          {/* Fixed Minimal Header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle px-5 py-3">
            <div className="flex items-center gap-2">
              <span className={cn('size-2.5 rounded-full', CATEGORY_STYLE[form.category].dot)} />
              <Dialog.Title className="text-xs font-semibold text-fg-muted">
                {copy.inspector.newEventTitle}
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={copy.inspector.close}
                className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-4" />
              </button>
            </Dialog.Close>
          </div>

          {/* Scrollable Body */}
          <form onSubmit={handleFormSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {/* Prominent Title Input */}
              <input
                ref={titleInputRef}
                type="text"
                value={form.title}
                onChange={(e) => updateField('title', e.target.value)}
                placeholder={copy.inspector.titlePlaceholder}
                className="w-full border-b border-edge-subtle bg-transparent pb-2 text-lg font-semibold text-fg placeholder:text-fg-disabled focus:border-accent focus:outline-none"
              />

              {/* Compact Single-Row Time Bar */}
              <div className="space-y-2.5 rounded-lg bg-surface-grouped/75 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Clock className="size-3.5 shrink-0 text-fg-subtle" />
                  <input
                    type="date"
                    value={form.date}
                    onChange={(e) => updateField('date', e.target.value)}
                    aria-label={copy.inspector.startLabel}
                    className="h-8 rounded-md border border-edge bg-surface-panel px-2 text-xs tabular-nums text-fg focus:border-accent focus:outline-none"
                  />

                  {form.allDay ? (
                    <>
                      <span className="text-xs text-fg-subtle">–</span>
                      <input
                        type="date"
                        value={form.endDate}
                        min={form.date}
                        onChange={(e) => updateField('endDate', e.target.value)}
                        aria-label={copy.inspector.endLabel}
                        className="h-8 rounded-md border border-edge bg-surface-panel px-2 text-xs tabular-nums text-fg focus:border-accent focus:outline-none"
                      />
                    </>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="time"
                        value={form.startTime}
                        onChange={(e) => updateField('startTime', e.target.value)}
                        aria-label={copy.inspector.startLabel}
                        className="h-8 rounded-md border border-edge bg-surface-panel px-2 text-xs tabular-nums text-fg focus:border-accent focus:outline-none"
                      />
                      <span className="text-xs text-fg-subtle">–</span>
                      <input
                        type="time"
                        value={form.endTime}
                        onChange={(e) => updateField('endTime', e.target.value)}
                        aria-label={copy.inspector.endLabel}
                        className="h-8 rounded-md border border-edge bg-surface-panel px-2 text-xs tabular-nums text-fg focus:border-accent focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                {/* Quick Duration + All-day + Repeat Strip */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {!form.allDay
                    ? DURATION_PRESETS.map((preset) => (
                        <button
                          key={preset.minutes}
                          type="button"
                          onClick={() => {
                            const { endTime } = addMinutesToTime(form.date, form.startTime, preset.minutes);
                            updateField('endTime', endTime);
                          }}
                          className={cn(
                            'rounded-md px-2 py-1 text-[11px] font-medium tabular-nums transition-colors',
                            currentDuration === preset.minutes
                              ? 'bg-accent-soft text-accent-fg'
                              : 'bg-surface-panel text-fg-muted hover:bg-surface-hover hover:text-fg',
                          )}
                        >
                          {preset.label}
                        </button>
                      ))
                    : null}

                  <button
                    type="button"
                    onClick={() => updateField('allDay', !form.allDay)}
                    className={cn(
                      'rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                      form.allDay
                        ? 'bg-accent-soft text-accent-fg'
                        : 'bg-surface-panel text-fg-muted hover:bg-surface-hover hover:text-fg',
                    )}
                  >
                    {copy.allDay}
                  </button>

                  <div className="ml-auto min-w-[7.5rem]">
                    <PopoverSelect
                      value={form.recurrenceFreq}
                      options={recurrenceOptions}
                      placeholder={copy.inspector.repeatLabel}
                      allowEmpty={false}
                      onChange={(val) =>
                        updateField('recurrenceFreq', (val || 'none') as CalendarRecurrenceFreq | 'none')
                      }
                      ariaLabel={copy.inspector.repeatLabel}
                      triggerIcon={<Repeat className="size-3 shrink-0 text-fg-subtle" />}
                      triggerClassName="h-7 border-edge/80 bg-surface-panel px-2 text-[11px]"
                      contentClassName="z-[110] min-w-[10rem]"
                    />
                  </div>
                </div>
              </div>

              {/* Inline Category Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {ALL_CATEGORIES.map((cat) => {
                  const active = form.category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => updateField('category', cat)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                        active
                          ? 'border-edge-strong bg-surface-active text-fg'
                          : 'border-transparent bg-surface-grouped/80 text-fg-muted hover:bg-surface-hover hover:text-fg',
                      )}
                    >
                      <span className={cn('size-2 rounded-full', CATEGORY_STYLE[cat].dot)} />
                      <span>{copy.categories[cat]}</span>
                    </button>
                  );
                })}
              </div>

              {/* Lightweight Notes */}
              <textarea
                rows={2}
                value={form.notes}
                onChange={(e) => updateField('notes', e.target.value)}
                placeholder={copy.inspector.notesPlaceholder}
                className="w-full resize-none rounded-lg border border-edge bg-surface-panel px-3 py-2 text-xs leading-relaxed text-fg placeholder:text-fg-disabled focus:border-accent focus:outline-none"
              />

              {/* Progressive Disclosure for Optional Details */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowMore((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-fg-subtle transition-colors hover:text-fg"
                >
                  {showMore ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                  <span>{showMore ? copy.inspector.lessOptions : copy.inspector.moreOptions}</span>
                </button>

                {showMore ? (
                  <div className="mt-3 space-y-3 rounded-lg border border-edge-subtle bg-surface-grouped/50 p-3">
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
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

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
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
                          contentClassName="z-[110]"
                        />
                      </div>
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
                ) : null}
              </div>

              {errorMessage ? (
                <p className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger-fg">
                  {errorMessage}
                </p>
              ) : null}
            </div>

            {/* Fixed Minimal Footer */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-edge-subtle px-5 py-3">
              <span className="text-[11px] text-fg-subtle">{copy.inspector.submitHint}</span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="px-3 py-1.5 text-xs"
                  onClick={onClose}
                >
                  {copy.inspector.cancel}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  className="px-3.5 py-1.5 text-xs"
                  disabled={submitting || !form.title.trim()}
                >
                  {submitting ? copy.inspector.creating : copy.inspector.createAction}
                </Button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

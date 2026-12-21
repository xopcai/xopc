import { useEffect, useMemo, useState } from 'react';

import { DateTimePicker } from '@/components/ui/date-time-picker';
import { FormField as Field } from '@/components/ui/form-field';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { TimePicker } from '@/components/ui/time-picker';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

import {
  automationIntervalMs,
  convertAutomationIntervalValue,
  formatAutomationDuration,
  formatAutomationInterval,
  formatAutomationRelativeDateTime,
  type AutomationIntervalUnit,
} from './automation-display';
import {
  INTERVAL_PRESETS,
  type FormState,
  type TriggerMode,
} from './automation-form';
import { inputClass } from './automation-workspace-helpers';
import type { AutomationsMessages } from './automation-workspace.types';

export type ScheduleFieldMode = TriggerMode | 'weekdays';

export type AutomationScheduleFieldsValue = Pick<
  FormState,
  'onceAt' | 'time' | 'weekday' | 'intervalValue' | 'intervalUnit' | 'cronExpr'
>;

export type AutomationScheduleFieldsLayout = 'default' | 'stacked' | 'inline';

export interface AutomationScheduleFieldsProps {
  mode: ScheduleFieldMode;
  value: AutomationScheduleFieldsValue;
  onChange: (patch: Partial<FormState>) => void;
  labels: AutomationsMessages;
  language: StoredLanguage;
  disabled?: boolean;
  /**
   * - `default`: full-width form layout (`daily` & `weekly` use `sm:grid-cols-2`, `interval` uses `[1fr, 10rem]`).
   * - `stacked`: narrow dialog layout (`weekly` stacks vertically, `interval` uses `grid-cols-2` with compact unit labels).
   * - `inline`: renders bare grid children inside a parent `grid gap-3 sm:grid-cols-2` alongside the trigger selector.
   */
  layout?: AutomationScheduleFieldsLayout;
  /** Render interval presets and next-3-runs preview (used by full AutomationForm). */
  showIntervalPresets?: boolean;
  /** Mark cron/interval text inputs as HTML `required` for dialog form validation. */
  required?: boolean;
  cronLabel?: string;
  intervalLabel?: string;
  intervalUnitLabel?: string;
  className?: string;
}

const WEEKDAY_OPTIONS = [
  ['1', 'monday'],
  ['2', 'tuesday'],
  ['3', 'wednesday'],
  ['4', 'thursday'],
  ['5', 'friday'],
  ['6', 'saturday'],
  ['0', 'sunday'],
] as const;

export function AutomationScheduleFields({
  mode,
  value,
  onChange,
  labels,
  language,
  disabled = false,
  layout = 'default',
  showIntervalPresets = false,
  required = false,
  cronLabel,
  intervalLabel,
  intervalUnitLabel,
  className,
}: AutomationScheduleFieldsProps) {
  const zh = language === 'zh';
  const unitLabel = intervalUnitLabel ?? (zh ? '单位' : 'Unit');
  const [previewNow, setPreviewNow] = useState(() => Date.now());
  const showingIntervalPreview = mode === 'interval' && showIntervalPresets;

  useEffect(() => {
    if (!showingIntervalPreview) return;
    setPreviewNow(Date.now());
    const timer = window.setInterval(() => setPreviewNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [showingIntervalPreview]);

  const intervalMs = useMemo(
    () => (showingIntervalPreview ? automationIntervalMs(value.intervalValue, value.intervalUnit) : 0),
    [showingIntervalPreview, value.intervalUnit, value.intervalValue],
  );
  const intervalPreviewTimes = useMemo(
    () => (showingIntervalPreview
      ? [1, 2, 3].map((step) => formatAutomationRelativeDateTime(previewNow + intervalMs * step, language, previewNow))
      : []),
    [intervalMs, language, previewNow, showingIntervalPreview],
  );

  if (mode === 'once') {
    const picker = (
      <DateTimePicker
        label={labels.form.onceAt}
        disabled={disabled}
        value={value.onceAt}
        defaultTime={value.time}
        onChange={(onceAt) => onChange({ onceAt })}
      />
    );
    return layout === 'inline' ? picker : <div className={className}>{picker}</div>;
  }

  if (mode === 'daily' || mode === 'weekdays' || mode === 'weekly') {
    const timeField = (
      <Field label={labels.form.time}>
        <TimePicker
          disabled={disabled}
          value={value.time}
          onChange={(time) => onChange({ time })}
          ariaLabel={labels.form.time}
        />
      </Field>
    );
    const weekdayField = mode === 'weekly' ? (
      <Field label={labels.form.day}>
        <Select
          disabled={disabled}
          className={inputClass}
          value={value.weekday}
          onChange={(event) => onChange({ weekday: event.target.value })}
        >
          {WEEKDAY_OPTIONS.map(([id, key]) => (
            <SelectOption key={id} value={id}>{labels.weekdays[key]}</SelectOption>
          ))}
        </Select>
      </Field>
    ) : null;

    if (layout === 'inline') {
      return (
        <>
          {timeField}
          {weekdayField}
        </>
      );
    }

    return (
      <div className={cn('grid gap-3', layout === 'default' && 'sm:grid-cols-2', className)}>
        {timeField}
        {weekdayField}
      </div>
    );
  }

  if (mode === 'interval') {
    if (showIntervalPresets) {
      return (
        <div className={cn('grid gap-3 rounded-lg border border-edge-subtle bg-surface-base p-3', className)}>
          <Field label={intervalLabel ?? labels.form.intervalEvery}>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
              <input
                className={inputClass}
                type="number"
                required={required}
                disabled={disabled}
                min={60_000 / automationIntervalMs(1, value.intervalUnit)}
                step="any"
                inputMode="decimal"
                aria-label={intervalLabel ?? labels.form.intervalEvery}
                value={value.intervalValue}
                onChange={(event) => onChange({ intervalValue: event.target.value })}
              />
              <Select
                disabled={disabled}
                className={inputClass}
                aria-label={zh ? '间隔单位' : 'Interval unit'}
                value={value.intervalUnit}
                onChange={(event) => {
                  const intervalUnit = event.target.value as AutomationIntervalUnit;
                  onChange({
                    intervalValue: convertAutomationIntervalValue(value.intervalValue, value.intervalUnit, intervalUnit),
                    intervalUnit,
                  });
                }}
              >
                <SelectOption value="minute">{labels.form.intervalUnits.minute}</SelectOption>
                <SelectOption value="hour">{labels.form.intervalUnits.hour}</SelectOption>
                <SelectOption value="day">{labels.form.intervalUnits.day}</SelectOption>
                <SelectOption value="week">{labels.form.intervalUnits.week}</SelectOption>
              </Select>
            </div>
          </Field>
          <div>
            <div className="text-xs font-medium text-fg-muted">{labels.form.commonIntervals}</div>
            <div className="mt-2 flex flex-wrap gap-2">
              {INTERVAL_PRESETS.map((preset) => {
                const presetMs = automationIntervalMs(preset.value, preset.unit);
                const selected = presetMs === intervalMs;
                return (
                  <button
                    key={`${preset.value}:${preset.unit}`}
                    type="button"
                    disabled={disabled}
                    aria-pressed={selected}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-xs transition-colors',
                      selected
                        ? 'border-accent bg-accent/10 text-accent'
                        : 'border-edge-subtle text-fg-muted hover:border-edge hover:bg-surface-hover hover:text-fg',
                    )}
                    onClick={() => onChange({ intervalValue: preset.value, intervalUnit: preset.unit })}
                  >
                    {formatAutomationDuration(presetMs, language)}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="rounded-lg bg-surface-panel px-3 py-2.5">
            <div className="text-sm font-medium text-fg">{formatAutomationInterval(intervalMs, language)}</div>
            <div className="mt-1 text-xs leading-5 text-fg-muted">
              {labels.form.nextThreeRuns}：{intervalPreviewTimes.join(zh ? '、' : ', ')}
            </div>
            <div className="mt-1 text-xs leading-5 text-fg-subtle">{labels.form.fixedIntervalHint}</div>
          </div>
        </div>
      );
    }

    const compactUnits = layout === 'stacked';
    return (
      <div
        className={cn(
          'grid gap-3',
          compactUnits ? 'grid-cols-2' : 'sm:grid-cols-[minmax(0,1fr)_10rem]',
          className,
        )}
      >
        <Field label={intervalLabel ?? labels.form.intervalEvery}>
          <input
            className={inputClass}
            type="number"
            required={required}
            disabled={disabled}
            min="1"
            value={value.intervalValue}
            onChange={(event) => onChange({ intervalValue: event.target.value })}
          />
        </Field>
        <Field label={unitLabel}>
          <Select
            disabled={disabled}
            className={inputClass}
            value={value.intervalUnit}
            onChange={(event) => onChange({ intervalUnit: event.target.value as AutomationIntervalUnit })}
          >
            <SelectOption value="minute">{compactUnits ? (zh ? '分钟' : 'Minutes') : labels.form.intervalUnits.minute}</SelectOption>
            <SelectOption value="hour">{compactUnits ? (zh ? '小时' : 'Hours') : labels.form.intervalUnits.hour}</SelectOption>
            <SelectOption value="day">{compactUnits ? (zh ? '天' : 'Days') : labels.form.intervalUnits.day}</SelectOption>
            <SelectOption value="week">{compactUnits ? (zh ? '周' : 'Weeks') : labels.form.intervalUnits.week}</SelectOption>
          </Select>
        </Field>
      </div>
    );
  }

  if (mode === 'cron') {
    return (
      <div className={className}>
        <Field label={cronLabel ?? labels.form.expression}>
          <input
            required={required}
            disabled={disabled}
            className={inputClass}
            value={value.cronExpr}
            onChange={(event) => onChange({ cronExpr: event.target.value })}
          />
        </Field>
      </div>
    );
  }

  return null;
}

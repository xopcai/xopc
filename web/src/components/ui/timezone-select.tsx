import { useMemo, useState } from 'react';

import { PopoverSelect, type PopoverSelectOption } from './popover-select';

const FALLBACK_TIMEZONES = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Taipei',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Singapore',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
  'Pacific/Auckland',
];

type TimezoneEntry = {
  value: string;
  label: string;
  group: string;
  searchText: string;
};

let cachedEntries: TimezoneEntry[] | null = null;

function formatUtcOffset(timezone: string, referenceDate: Date): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'shortOffset',
    })
      .formatToParts(referenceDate)
      .find((item) => item.type === 'timeZoneName')?.value;
    if (!part) return '';
    return part === 'GMT' ? 'UTC+0' : part.replace(/^GMT/, 'UTC');
  } catch {
    return '';
  }
}

function buildEntry(timezone: string, referenceDate: Date): TimezoneEntry {
  const displayZone = timezone.replaceAll('_', ' ');
  const offset = formatUtcOffset(timezone, referenceDate);
  const label = offset && timezone !== 'UTC' ? `${displayZone} (${offset})` : displayZone;
  const gmtAlias = offset ? offset.replace(/^UTC/, 'GMT') : '';
  return {
    value: timezone,
    label,
    group: timezone.split('/')[0] || timezone,
    searchText: `${timezone} ${displayZone} ${offset} ${gmtAlias}`.toLowerCase(),
  };
}

export function getSupportedTimezones(): string[] {
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let supported: string[];
  try {
    supported = ['UTC', ...Intl.supportedValuesOf('timeZone')];
  } catch {
    supported = FALLBACK_TIMEZONES;
  }
  return [...new Set([...supported, ...(browserTz ? [browserTz] : [])])].sort();
}

function getBaseEntries(): TimezoneEntry[] {
  if (cachedEntries) return cachedEntries;
  const now = new Date();
  cachedEntries = getSupportedTimezones().map((tz) => buildEntry(tz, now));
  return cachedEntries;
}

export function TimezoneSelect({
  value,
  onChange,
  language,
  ariaLabel,
  placeholder,
  allowEmpty = false,
  emptyLabel,
  disabled,
  triggerClassName,
  contentClassName,
}: {
  value: string;
  onChange: (timezone: string) => void;
  language: 'zh' | 'en';
  ariaLabel?: string;
  placeholder?: string;
  allowEmpty?: boolean;
  emptyLabel?: string;
  disabled?: boolean;
  triggerClassName?: string;
  contentClassName?: string;
}) {
  const zh = language === 'zh';
  const [query, setQuery] = useState('');
  const trimmedValue = value.trim();

  const entries = useMemo(() => {
    const base = getBaseEntries();
    if (!trimmedValue || base.some((entry) => entry.value === trimmedValue)) return base;
    return [buildEntry(trimmedValue, new Date()), ...base];
  }, [trimmedValue]);

  const normalizedQuery = query.trim().toLowerCase().replaceAll('_', ' ');
  const options = useMemo<PopoverSelectOption[]>(() => {
    const matched = normalizedQuery
      ? entries.filter((entry) => entry.searchText.includes(normalizedQuery))
      : entries;
    return matched.map(({ value: tz, label, group }) => ({ value: tz, label, group }));
  }, [entries, normalizedQuery]);

  const selectedEntry = trimmedValue
    ? entries.find((entry) => entry.value === trimmedValue)
    : undefined;
  const resolvedPlaceholder = placeholder ?? (zh ? '选择时区' : 'Select timezone');

  return (
    <PopoverSelect
      ariaLabel={ariaLabel ?? (zh ? '时区' : 'Timezone')}
      value={trimmedValue}
      selectedLabel={selectedEntry?.label}
      placeholder={resolvedPlaceholder}
      allowEmpty={allowEmpty}
      emptyLabel={emptyLabel ?? (zh ? '默认时区' : 'Default timezone')}
      disabled={disabled}
      options={options}
      triggerClassName={triggerClassName}
      contentClassName={contentClassName}
      searchPlaceholder={zh ? '搜索时区、城市或 UTC 偏移' : 'Search timezone, city, or UTC offset'}
      searchValue={query}
      onSearchChange={setQuery}
      statusMessage={options.length === 0 ? (zh ? '没有匹配的时区' : 'No matching timezones') : undefined}
      onChange={(next) => {
        setQuery('');
        onChange(next);
      }}
    />
  );
}

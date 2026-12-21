type LocaleBucket = 'default' | 'en' | 'zh';

function localeBucket(locale: string | undefined): LocaleBucket {
  if (!locale) return 'default';
  return locale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

const mediumDateTimeFormatters: Record<LocaleBucket, Intl.DateTimeFormat> = {
  default: new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }),
  en: new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }),
  zh: new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }),
};

const mediumDateFormatters: Record<LocaleBucket, Intl.DateTimeFormat> = {
  default: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }),
  en: new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }),
  zh: new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }),
};

const shortMonthDateTimeFormatters: Record<LocaleBucket, Intl.DateTimeFormat> = {
  default: new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }),
  en: new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }),
  zh: new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }),
};

const numericDateTimeFormatters: Record<LocaleBucket, Intl.DateTimeFormat> = {
  default: new Intl.DateTimeFormat(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }),
  en: new Intl.DateTimeFormat('en-US', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }),
  zh: new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }),
};

const relativeTimeFormatters: Record<
  Exclude<LocaleBucket, 'default'>,
  Intl.RelativeTimeFormat
> = {
  en: new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' }),
  zh: new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' }),
};

export function formatMediumDateTime(
  value: Date | number,
  locale?: string,
): string {
  return mediumDateTimeFormatters[localeBucket(locale)].format(value);
}

export function formatMediumDate(value: Date | number, locale?: string): string {
  return mediumDateFormatters[localeBucket(locale)].format(value);
}

export function formatShortMonthDateTime(
  value: Date | number,
  locale?: string,
): string {
  return shortMonthDateTimeFormatters[localeBucket(locale)].format(value);
}

export function formatNumericDateTime(
  value: Date | number,
  locale?: string,
): string {
  return numericDateTimeFormatters[localeBucket(locale)].format(value);
}

const time24Format = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const shortMonthDayFormatters: Record<Exclude<LocaleBucket, 'default'>, Intl.DateTimeFormat> = {
  zh: new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }),
  en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }),
};

export function formatRelativeTime(
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  locale?: string,
): string {
  const bucket = localeBucket(locale);
  return relativeTimeFormatters[bucket === 'zh' ? 'zh' : 'en'].format(
    value,
    unit,
  );
}

export function formatRelativeTaskTime(
  timestamp: number,
  zh: boolean,
  dateInHeading = false,
  now = new Date(),
): string {
  if (dateInHeading || new Date(timestamp).toDateString() === now.toDateString()) {
    return time24Format.format(timestamp);
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (new Date(timestamp).toDateString() === yesterday.toDateString()) {
    return zh ? '昨天' : 'Yesterday';
  }
  return shortMonthDayFormatters[zh ? 'zh' : 'en'].format(timestamp);
}

export function formatScheduleDateTime(
  timestamp: number,
  zh: boolean,
  now = new Date(),
): string {
  if (new Date(timestamp).toDateString() === now.toDateString()) {
    return `${zh ? '今天' : 'Today'} ${time24Format.format(timestamp)}`;
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (new Date(timestamp).toDateString() === tomorrow.toDateString()) {
    return `${zh ? '明天' : 'Tomorrow'} ${time24Format.format(timestamp)}`;
  }
  return formatShortMonthDateTime(timestamp, zh ? 'zh' : 'en');
}

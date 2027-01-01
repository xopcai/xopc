const SHORT_ENGLISH_MONTHS: string[] = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

export interface XopcRecordingTimestampRef {
  clipIndex: number;
  seconds: number;
}

function padTwo(value: number): string {
  return value < 10 ? '0' + value.toString() : value.toString();
}

function sameCalendarDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

/** Formats a note timestamp into a calm, human-readable string without seconds. */
export function formatNoteTimestamp(timestamp: number, locale: string, now?: number): string {
  const target = new Date(timestamp);
  const current = new Date(now !== undefined ? now : Date.now());
  const isZh = locale.toLowerCase().startsWith('zh');
  const timeText = padTwo(target.getHours()) + ':' + padTwo(target.getMinutes());

  if (sameCalendarDay(target, current)) {
    return (isZh ? '今天 ' : 'Today ') + timeText;
  }

  const yesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1);
  if (sameCalendarDay(target, yesterday)) {
    return (isZh ? '昨天 ' : 'Yesterday ') + timeText;
  }

  const month = target.getMonth();
  const day = target.getDate();
  const year = target.getFullYear();

  if (year === current.getFullYear()) {
    if (isZh) return (month + 1).toString() + '月' + day.toString() + '日 ' + timeText;
    return SHORT_ENGLISH_MONTHS[month] + ' ' + day.toString() + ', ' + timeText;
  }

  if (isZh) return year.toString() + '年' + (month + 1).toString() + '月' + day.toString() + '日 ' + timeText;
  return SHORT_ENGLISH_MONTHS[month] + ' ' + day.toString() + ', ' + year.toString() + ' ' + timeText;
}

/** Counts readable characters in a note's Markdown body (excluding Markdown syntax & whitespace). */
export function countNoteCharacters(markdown: string): number {
  if (!markdown) return 0;
  const cleaned = markdown
    .replace(/\r\n?/g, '\n')
    .replace(/^```[^\n]*$/gm, '')
    .replace(/^~~~[^\n]*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\(xopc-attachment:\/\/notes\/[^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/==(?:\{(?:amber|mint|blue|purple|coral)\})?([^\n=]+?)==/g, '$1')
    .replace(/^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gim, '')
    .replace(/^\s*(?:#{1,6}\s+|[-+*]\s+\[[ xX]\]\s*|[-+*]\s+|\d+[.)]\s+|>\s?)/gm, '')
    .replace(/^\s*(?:---+|\*\*\*+|___+)\s*$/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, '');
  return cleaned.length;
}

/** Formats the secondary reading-mode metadata summary (creation time + character count). */
export function formatNoteMetaSummary(createdAt: number, markdown: string, locale: string, now?: number): string {
  const isZh = locale.toLowerCase().startsWith('zh');
  const createdText = formatNoteTimestamp(createdAt, locale, now);
  const count = countNoteCharacters(markdown);
  if (isZh) return '创建于 ' + createdText + ' · ' + count.toString() + ' 字';
  return 'Created ' + createdText + ' · ' + count.toString() + ' chars';
}

/** Returns true when the reading-mode header should surface the Find/Outline magnifying glass. */
export function shouldShowNoteSearchInHeader(markdown: string): boolean {
  const trimmed = markdown.trim();
  if (trimmed.length >= 240) return true;
  if (!trimmed) return false;
  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    if (/^#{1,6}\s+\S/.test(line)) return true;
  }
  return false;
}

/** Formats an inline voice recording timestamp anchor inserted while capturing a clip. */
export function formatRecordingTimestampRef(clipIndex: number, elapsedMs: number, zh: boolean): string {
  const safeClip = Math.max(1, Math.floor(clipIndex));
  const totalSeconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = padTwo(Math.floor((totalSeconds % 3600) / 60));
  const seconds = padTwo(totalSeconds % 60);
  const timeText = hours > 0 ? padTwo(hours) + ':' + minutes + ':' + seconds : minutes + ':' + seconds;
  return zh
    ? '[录音' + safeClip.toString() + ' · ' + timeText + ']'
    : '[Clip ' + safeClip.toString() + ' · ' + timeText + ']';
}

/** Parses an inline voice recording timestamp anchor back to 1-based clipIndex and seconds offset. */
export function parseRecordingTimestampRef(text: string): XopcRecordingTimestampRef | undefined {
  const match = /^\[(?:录音\s*(\d+)|Clip\s+(\d+))\s*[·•・]\s*(?:(\d+):)?(\d{1,2}):(\d{2})\]$/i.exec(text.trim());
  if (!match) return undefined;
  const clipRaw = match[1] ?? match[2] ?? '';
  const clipIndex = Number.parseInt(clipRaw, 10);
  const hours = match[3] ? Number.parseInt(match[3], 10) : 0;
  const minutes = Number.parseInt(match[4], 10);
  const secs = Number.parseInt(match[5], 10);
  if (!Number.isFinite(clipIndex) || clipIndex < 1) return undefined;
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(secs)) return undefined;
  if (secs >= 60 || (match[3] !== undefined && minutes >= 60)) return undefined;
  return { clipIndex, seconds: hours * 3600 + minutes * 60 + secs };
}

/** Normalizes a tag list by trimming whitespace, stripping leading `#`, and deduplicating case-insensitively. */
export function normalizeNoteTags(tags: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < tags.length; i++) {
    const cleaned = tags[i].trim().replace(/^#+/, '').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

/** Parses comma-separated tag input (ASCII `,` or Chinese `，`) and merges it cleanly into existing tags. */
export function mergeTagInput(existing: string[], rawInput: string): string[] {
  const base = normalizeNoteTags(existing);
  const raw = rawInput.trim();
  if (!raw) return base;
  const parts = raw.split(/[,，]/);
  return normalizeNoteTags(base.concat(parts));
}

import { parseUserTurnDocument, renderUserTurnDocument } from './user-turn-document.js';

/**
 * Maximum visual width (in terminal/UI columns: CJK/full-width = 2, ASCII = 1)
 * for auto-generated and provisional session titles (~22 CJK chars or ~44 ASCII chars).
 */
export const MAX_SESSION_TITLE_DISPLAY_WIDTH = 44;

const LEADING_SLASH_COMMAND_RE = /^\/([^/\s@]+)(?:@[^/\s]+)?(?:\s+([\s\S]*))?$/;
const RAW_URL_RE = /https?:\/\/[^\s<>()[\]"'`]+/gi;
const RAW_URL_TEST_RE = /https?:\/\/[^\s<>()[\]"'`]+/i;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi;
const ABS_FILE_PATH_RE = /(?:^|(?<=[\s(\["'`]))(?:\/(?:Users|home|tmp|var|opt|etc|srv|root|private|Volumes)\/[^\s"'`),;]+|[A-Za-z]:\\[^\s"'`),;]+)/g;

const TITLE_LABEL_PREFIX_RE = /^(?:(?:session\s+)?title|subject|topic|summary|会话标题|对话标题|标题|主题)\s*[:：\-—]\s*/i;
const TRAILING_PUNCTUATION_RE = /[。！？!?;；:：,，、\-—]+$/;
const TRAILING_PERIOD_RE = /(?<!\.)\.$/;

const TRIVIAL_GREETING_RE = /^(?:hi|hello|hey|yo|ok|okay|yes|no|sure|thanks|thank you|thx|continue|go on|test|ping|你好|您好|嗨|哈喽|在吗|在么|继续|好的|好|嗯|谢谢|测试|开始)$/i;

/** Estimate UI display width (CJK / fullwidth / emoji = 2, ASCII = 1). */
export function sessionTitleDisplayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (isWideCodePoint(code)) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

function isWideCodePoint(code: number): boolean {
  return (
    code >= 0x1100 && (
      code <= 0x115f
      || code === 0x2329
      || code === 0x232a
      || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
      || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe10 && code <= 0xfe19)
      || (code >= 0xfe30 && code <= 0xfe6f)
      || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6)
      || (code >= 0x1f300 && code <= 0x1faff)
      || (code >= 0x20000 && code <= 0x3fffd)
    )
  );
}

/** Truncate title cleanly to a maximum display width, respecting word boundaries for ASCII text. */
export function truncateSessionTitle(
  text: string,
  maxWidth = MAX_SESSION_TITLE_DISPLAY_WIDTH,
): string {
  const trimmed = text.trim();
  if (!trimmed || sessionTitleDisplayWidth(trimmed) <= maxWidth) return trimmed;

  const targetWidth = Math.max(4, maxWidth - 1);
  let width = 0;
  let cutIndex = 0;
  const chars = Array.from(trimmed);
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    const chWidth = isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (width + chWidth > targetWidth) break;
    width += chWidth;
    cutIndex += ch.length;
  }

  let slice = trimmed.slice(0, cutIndex);
  const nextChar = trimmed.slice(cutIndex, cutIndex + 1);
  // Avoid splitting an ASCII word in half when a nearby space boundary exists.
  if (/[A-Za-z0-9]/.test(nextChar) && /[A-Za-z0-9]$/.test(slice)) {
    const lastSpace = slice.lastIndexOf(' ');
    if (lastSpace > 0 && slice.length - lastSpace <= 14 && sessionTitleDisplayWidth(slice.slice(0, lastSpace)) >= Math.floor(targetWidth * 0.55)) {
      slice = slice.slice(0, lastSpace);
    }
  }

  slice = slice.replace(/[\s,，、:：;；\-—/]+$/, '').trimEnd();
  return `${slice || trimmed.slice(0, cutIndex).trimEnd()}…`;
}

function stripSurroundingPairs(input: string): string {
  let s = input.trim();
  const pairs: ReadonlyArray<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['‘', '’'],
    ['「', '」'],
    ['『', '』'],
    ['《', '》'],
    ['`', '`'],
  ];
  let changed = true;
  while (changed && s.length >= 2) {
    changed = false;
    for (const [open, close] of pairs) {
      if (s.startsWith(open) && s.endsWith(close)) {
        const inner = s.slice(open.length, s.length - close.length).trim();
        if (inner) {
          s = inner;
          changed = true;
        }
      }
    }
  }
  return s;
}

function stripInlineMarkdownForTitle(input: string): string {
  return input
    .replace(MARKDOWN_LINK_RE, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*+•]|>\s*|\d+[.)])\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeSessionTitle(
  raw: string,
  maxWidth = MAX_SESSION_TITLE_DISPLAY_WIDTH,
): string {
  let s = raw.trim();
  if (!s) return '';

  const lines = s.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  s = lines[0] ?? '';
  if (!s) return '';

  s = s.replace(TITLE_LABEL_PREFIX_RE, '').trim();
  s = stripInlineMarkdownForTitle(s);
  s = stripSurroundingPairs(s);
  s = s.replace(TITLE_LABEL_PREFIX_RE, '').trim();
  s = s.replace(TRAILING_PUNCTUATION_RE, '').replace(TRAILING_PERIOD_RE, '').trim();
  s = stripSurroundingPairs(s);
  s = s.replace(/\s+/g, ' ').trim();

  if (!s) return '';
  return truncateSessionTitle(s, maxWidth);
}

/** Strip leading reasoning blocks emitted as raw text by some model providers. */
export function sanitizeGeneratedSessionTitle(
  raw: string,
  maxWidth = MAX_SESSION_TITLE_DISPLAY_WIDTH,
): string {
  let s = raw.trim();

  while (s) {
    const opening = s.match(/^<\s*(think|analysis|reasoning)\s*>/i);
    if (!opening) break;

    const tag = opening[1]?.toLowerCase();
    if (!tag) return '';

    const remainder = s.slice(opening[0].length);
    const closing = new RegExp(`<\\s*\\/\\s*${tag}\\s*>`, 'i').exec(remainder);
    if (!closing) return '';

    s = remainder.slice(closing.index + closing[0].length).trim();
  }

  s = s.replace(/^(?:<\s*\/\s*(?:think|analysis|reasoning)\s*>\s*)+/i, '').trim();
  if (/^<\s*\/?\s*(?:think|analysis|reasoning)\s*>$/i.test(s)) return '';

  return sanitizeSessionTitle(s, maxWidth);
}

export function stripExpandedSkillBlockForTitle(text: string): string {
  const trimmed = text.trimStart();
  if (!/^##\s+Skill:\s*\S+/i.test(trimmed)) {
    return text;
  }

  const markerRe = /(?:^|\r?\n)\*\*Arguments\*\*:\s*/gi;
  let argsStart = -1;
  while (markerRe.exec(trimmed) !== null) {
    argsStart = markerRe.lastIndex;
  }

  if (argsStart !== -1) {
    const args = trimmed.slice(argsStart).trim();
    if (args) return args;
  }

  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? '';
  return firstLine.replace(/^##\s+Skill:\s*/i, '').trim();
}

export function stripSkillCommandForTitle(text: string): string {
  const trimmed = text.trimStart();
  const match = trimmed.match(/^\/skill:([^\s]+)(?:\s+([\s\S]*))?$/i);
  if (!match) {
    return text;
  }
  const args = match[2]?.trim();
  return args || match[1]?.trim() || text;
}

export function stripUserTurnDocumentTokens(text: string): string {
  const doc = parseUserTurnDocument(text);
  if (!doc) return text;
  return renderUserTurnDocument(doc, () => null);
}

function humanizeUrl(rawUrl: string): string {
  const trailingPunct = rawUrl.match(/[.,;:!?)}\]]+$/)?.[0] ?? '';
  const cleanUrl = trailingPunct ? rawUrl.slice(0, -trailingPunct.length) : rawUrl;
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
  } catch {
    return rawUrl;
  }

  const host = parsed.hostname.replace(/^www\./i, '');
  const segments = parsed.pathname.split('/').filter(Boolean);

  // GitHub PR / Issue / Commit / Discussions / Repo
  if (host === 'github.com' || host.endsWith('.github.com') || host.includes('github')) {
    if (segments.length >= 4) {
      const repo = segments[1]!;
      const kind = segments[2]!.toLowerCase();
      const id = segments[3]!;
      if (kind === 'pull' && /^\d+$/.test(id)) return `${repo} PR #${id}`;
      if (kind === 'issues' && /^\d+$/.test(id)) return `${repo} Issue #${id}`;
      if (kind === 'discussions' && /^\d+$/.test(id)) return `${repo} Discussion #${id}`;
      if (kind === 'commit' && /^[0-9a-f]{7,40}$/i.test(id)) return `${repo} ${id.slice(0, 7)}`;
    }
    if (segments.length === 2) {
      return `${segments[0]}/${segments[1]}`;
    }
  }

  // GitLab MR / Issue
  const dashIdx = segments.indexOf('-');
  if (dashIdx >= 1 && segments.length >= dashIdx + 3) {
    const repo = segments[dashIdx - 1]!;
    const kind = segments[dashIdx + 1]!.toLowerCase();
    const id = segments[dashIdx + 2]!;
    if (kind === 'merge_requests' && /^\d+$/.test(id)) return `${repo} MR !${id}`;
    if (kind === 'issues' && /^\d+$/.test(id)) return `${repo} Issue #${id}`;
  }

  // Jira / Linear / issue tracker key in path (e.g. /browse/ENG-123, /issue/ENG-123)
  for (let i = 0; i < segments.length - 1; i += 1) {
    const prev = segments[i]!.toLowerCase();
    const next = segments[i + 1]!;
    if ((prev === 'browse' || prev === 'issue' || prev === 'issues') && /^[A-Z][A-Z0-9]+-\d+$/.test(next)) {
      return next;
    }
  }

  if (segments.length === 0) return host;
  const tail = segments.slice(-2).join('/');
  const combined = `${host}/${tail}`;
  return combined.length <= 36 ? combined : `${host}/${segments[segments.length - 1]!}`;
}

function humanizeFilePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 1) return rawPath;
  const last = parts[parts.length - 1]!;
  const genericNames = new Set(['index.ts', 'index.tsx', 'index.js', 'main.ts', 'main.go', 'mod.rs', 'init.py', '__init__.py', 'README.md']);
  if (genericNames.has(last) && parts.length >= 2) {
    return `${parts[parts.length - 2]}/${last}`;
  }
  return last;
}

/** Humanize raw URLs and verbose absolute file paths in text for concise display titles. */
export function humanizeRawReferencesForTitle(text: string): string {
  return text
    .replace(MARKDOWN_LINK_RE, '$1')
    .replace(RAW_URL_RE, (url) => humanizeUrl(url))
    .replace(ABS_FILE_PATH_RE, (filePath) => humanizeFilePath(filePath));
}

function capitalizeLeadingAscii(text: string): string {
  if (!text) return text;
  const first = text[0]!;
  if (first >= 'a' && first <= 'z') {
    return first.toUpperCase() + text.slice(1);
  }
  return text;
}

/**
 * Turn a generic leading `/slash-command [args]` into a readable title phrase,
 * deduplicating tokens that already appear in the humanized arguments (e.g.
 * `/today-cloud-code-review https://github.com/org/today-cloud/pull/13841`
 * -> `Code review: today-cloud PR #13841`).
 */
function formatSlashCommandForTitle(text: string): string {
  const trimmed = text.trim();
  if (/^\/skill:/i.test(trimmed)) return trimmed;

  const match = LEADING_SLASH_COMMAND_RE.exec(trimmed);
  if (!match) return trimmed;

  const rawCommand = match[1] ?? '';
  const rawArgs = match[2]?.trim() ?? '';
  if (!rawCommand) return trimmed;

  const commandTokens = rawCommand
    .split(/[-_:./]+/)
    .map((token) => token.trim())
    .filter(Boolean);

  if (!rawArgs) {
    const label = commandTokens.join(' ') || rawCommand;
    return capitalizeLeadingAscii(label);
  }

  const humanizedArgs = humanizeRawReferencesForTitle(rawArgs);
  const argsLower = humanizedArgs.toLowerCase();
  const argsWordSet = new Set(
    argsLower.split(/[^a-z0-9\u4e00-\u9fff]+/i).filter(Boolean),
  );

  // Drop command tokens already present in the humanized args (e.g. repo name or "pr").
  const remainingTokens = commandTokens.filter((token) => {
    const lower = token.toLowerCase();
    return !argsWordSet.has(lower);
  });

  if (remainingTokens.length === 0) {
    return humanizedArgs;
  }

  const commandLabel = capitalizeLeadingAscii(remainingTokens.join(' '));
  return `${commandLabel}: ${humanizedArgs}`;
}

/**
 * Format cleaned user text into an immediate, concise, readable provisional title.
 * Expects caller to have already stripped platform-specific runtime envelopes if needed.
 */
export function formatReadableProvisionalTitle(cleanedUserText: string): string | null {
  const unwrapped = stripSkillCommandForTitle(
    stripExpandedSkillBlockForTitle(stripUserTurnDocumentTokens(cleanedUserText)),
  ).trim();
  if (!unwrapped) return null;

  const firstNonEmptyLine = unwrapped
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstNonEmptyLine) return null;

  const formatted = LEADING_SLASH_COMMAND_RE.test(firstNonEmptyLine) && !/^\/skill:/i.test(firstNonEmptyLine)
    ? formatSlashCommandForTitle(firstNonEmptyLine)
    : humanizeRawReferencesForTitle(firstNonEmptyLine);

  const sanitized = sanitizeSessionTitle(formatted);
  return sanitized.length > 0 ? sanitized : null;
}

/** Whether a user prompt has enough substance to trigger early LLM title generation at turn start. */
export function shouldGenerateEarlySessionTitle(rawUserText: string): boolean {
  const trimmed = stripSkillCommandForTitle(
    stripExpandedSkillBlockForTitle(stripUserTurnDocumentTokens(rawUserText)),
  ).trim();
  if (!trimmed) return false;
  if (TRIVIAL_GREETING_RE.test(trimmed)) return false;

  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed;
  if (LEADING_SLASH_COMMAND_RE.test(firstLine)) return true;
  if (RAW_URL_TEST_RE.test(trimmed)) return true;

  return sessionTitleDisplayWidth(trimmed) >= 8;
}

/**
 * Whether a user prompt is "opaque" (e.g. mainly a slash command + URL, bare URL, or very short),
 * meaning a post-turn LLM pass with the assistant's reply can produce a much more informative title.
 */
export function isOpaquePromptForTitle(rawUserText: string): boolean {
  const trimmed = stripUserTurnDocumentTokens(rawUserText).trim();
  if (!trimmed) return true;
  if (TRIVIAL_GREETING_RE.test(trimmed)) return true;

  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed;
  const withoutUrls = trimmed.replace(RAW_URL_RE, '').trim();

  // Prompt is mostly a URL or slash command + URL
  if (withoutUrls.length === 0) return true;
  if (LEADING_SLASH_COMMAND_RE.test(firstLine)) {
    const match = LEADING_SLASH_COMMAND_RE.exec(firstLine);
    const argsWithoutUrls = (match?.[2] ?? '').replace(RAW_URL_RE, '').trim();
    if (sessionTitleDisplayWidth(argsWithoutUrls) < 10) return true;
  }

  return sessionTitleDisplayWidth(withoutUrls) < 12;
}

/** Whether a title string looks like an unformatted raw slash command or raw URL dump. */
export function isRawUnrefinedTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return true;
  if (RAW_URL_TEST_RE.test(trimmed)) return true;
  return LEADING_SLASH_COMMAND_RE.test(trimmed);
}

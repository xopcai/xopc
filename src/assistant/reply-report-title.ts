const MAX_TITLE_CHARS = 36;

const GENERIC_REPORT_STEMS = new Set([
  'full-result',
  'full_result',
  'full result',
  'result',
  'report',
  'output',
  'summary',
  'index',
  'page',
  'document',
  'file',
  'task',
  'response',
  'answer',
  '完整结果',
  '完整的结果',
  '结果',
  '报告',
  '完整报告',
  '总结',
  '文档',
  '输出',
  '页面',
]);

const UUID_LIKE_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MACHINE_ID_RE = /^(?:task|run|req|delivery|reply|artifact)[-_:]?[0-9a-z-]{6,}$/i;

const ZH_PREFIX_RE = /^(?:(?:请|麻烦|帮我|帮忙|请你|可以帮我|能不能帮我|能否帮我|给我|替我|想要|我想让你|帮)\s*)+/u;
const ZH_ACTION_PREFIX_RE = /^(?:查一下|查询一下|搜一下|搜索一下|看一下|整理一下|总结一下|汇总一下|分析一下|写一份|生成一份|做一份|做一个|出一份|帮我查|帮我整理|帮我总结|帮我分析|帮我写|帮我做)\s*/u;
const EN_PREFIX_RE = /^(?:(?:please|kindly|can you|could you|would you|help me|i need you to|i want you to)\s+)+/i;
const EN_ACTION_PREFIX_RE = /^(?:check|look up|search for|find|summarize|compile|organize|analyze|analyse|write|generate|create|make|build|prepare|draft)\s+(?:a\s+|an\s+|the\s+|me\s+a\s+|me\s+an\s+|me\s+the\s+)?/i;

export interface AssistantReportTitleInput {
  report: string;
  taskTitle?: string;
  objective?: string;
  zh: boolean;
}

export interface AssistantReportTitle {
  displayTitle: string;
  fileName: string;
}

/** Remove inline Markdown formatting so titles stay plain and readable. */
export function stripInlineMarkdown(value: string): string {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
}

function normalizeStem(name: string): string {
  return name
    .trim()
    .replace(/\.[a-z0-9]{1,8}$/i, '')
    .replace(/[\s_-]+/g, ' ')
    .trim()
    .toLowerCase();
}

export function isGenericReportFileName(fileName: string): boolean {
  const stem = normalizeStem(fileName);
  if (!stem) return true;
  if (GENERIC_REPORT_STEMS.has(stem) || GENERIC_REPORT_STEMS.has(stem.replace(/\s+/g, ''))) return true;
  return UUID_LIKE_RE.test(stem) || MACHINE_ID_RE.test(stem);
}

function truncateTitle(value: string, maxChars = MAX_TITLE_CHARS): string {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  const sliced = chars.slice(0, maxChars).join('');
  // Prefer a clean word boundary for Latin/space-separated titles.
  if (!/[\u3400-\u9fff]/u.test(sliced)) {
    const lastSpace = sliced.lastIndexOf(' ');
    if (lastSpace >= Math.floor(maxChars * 0.6)) {
      return sliced.slice(0, lastSpace).trim();
    }
  }
  return sliced.trim();
}

export function sanitizeReportTitle(raw: string, stripConversationalPrefix = false): string {
  const firstLine = raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find(Boolean) ?? '';
  if (!firstLine) return '';

  let cleaned = stripInlineMarkdown(firstLine)
    .replace(/^#{1,6}\s+/u, '')
    .replace(/^(?:[-*+•]|\d+[.)、])\s+/u, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[/\\?%*:|"<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (stripConversationalPrefix) {
    // Keep only the first sentence/clause before taking conversational prefixes off.
    const sentence = cleaned.split(/[。！？!?；;\n]/u)[0]?.trim() ?? cleaned;
    cleaned = sentence
      .replace(ZH_PREFIX_RE, '')
      .replace(ZH_ACTION_PREFIX_RE, '')
      .replace(EN_PREFIX_RE, '')
      .replace(EN_ACTION_PREFIX_RE, '')
      .replace(/^(?:一下|一份|一个)\s*/u, '')
      .replace(/(?:给我|发给我|告诉我|看看|吗|呢|吧)+$/u, '')
      .trim();
  }

  cleaned = cleaned
    .replace(/^[《「『【(\[\s"'`.,;:!?，。！？、：；\-–—]+/u, '')
    .replace(/[》」』】)\]\s"'`.,;:!?，。！？、：；\-–—]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  return truncateTitle(cleaned);
}

/** Extract the first top-level Markdown heading near the start of a report. */
export function extractMarkdownH1(report: string): string | undefined {
  const lines = report.split(/\r?\n/u);
  let nonEmptySeen = 0;
  let inFence = false;
  let inFrontmatter = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (i === 0 && line === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === '---' || line === '...') inFrontmatter = false;
      continue;
    }
    if (/^(?:```|~~~)/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line) continue;

    const match = /^#\s+(.+?)\s*#*$/u.exec(line);
    if (match?.[1]) {
      const candidate = sanitizeReportTitle(match[1], false);
      if (candidate && !isGenericReportFileName(candidate)) return candidate;
    }

    nonEmptySeen += 1;
    if (nonEmptySeen >= 8) break;
  }

  return undefined;
}

/** Resolve a semantic, filesystem-safe HTML title and filename for a personal report. */
export function resolveAssistantReportTitle(input: AssistantReportTitleInput): AssistantReportTitle {
  const fallback = input.zh ? '整理报告' : 'Summary report';

  const candidates = [
    extractMarkdownH1(input.report),
    input.taskTitle ? sanitizeReportTitle(input.taskTitle, true) : undefined,
    input.objective ? sanitizeReportTitle(input.objective, true) : undefined,
  ];

  const chosen = candidates.find(
    (candidate): candidate is string =>
      Boolean(candidate) && Array.from(candidate!).length >= 2 && !isGenericReportFileName(candidate!),
  ) ?? fallback;

  return {
    displayTitle: chosen,
    fileName: `${chosen}.html`,
  };
}

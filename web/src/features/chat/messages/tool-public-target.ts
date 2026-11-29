import type { AssistantWorkLogItem } from '@/features/chat/messages/assistant-turn-view-model';
import type { ToolUseContent } from '@/features/chat/messages/messages.types';
import { classifyTool } from '@/features/chat/messages/tool-action-cluster';
import {
  extractCommandPreview,
  extractPathPreview,
  extractSearchQuery,
  extractUrlPreview,
} from '@/features/chat/messages/tool-input-preview';
import { extractEditDiff } from '@/features/chat/tool-results/extract-edit-diff';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import type { ToolCardLabels } from '@/features/chat/tool-results/tool-result-cards';

const SECRET_ASSIGNMENT_RE = /\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|AUTH|COOKIE|CREDENTIAL)[A-Z0-9_]*)\s*([:=])\s*(['"]?)(?!Bearer\b|Basic\b)([^\s'"]+)\3/gi;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const TOKEN_PREFIX_RE = /\b(?:sk|pk|ghp|gho|ghu|ghs|glpat|xox[baprs]|AIza)[A-Za-z0-9_-]{10,}\b/g;
const GENERIC_FILENAMES = new Set([
  'index.ts',
  'index.tsx',
  'index.js',
  'index.jsx',
  'index.mjs',
  'index.css',
  'index.html',
  'mod.ts',
  'main.ts',
  'main.tsx',
  'app.tsx',
  'page.tsx',
  'layout.tsx',
  'route.ts',
  'package.json',
  'tsconfig.json',
  'readme.md',
  'skill.md',
  'agents.md',
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizedToolId(name: string): string {
  return name.trim().toLowerCase().replace(/-/g, '_').split('__').at(-1)?.split('.').at(-1) ?? '';
}

function truncate(value: string, max: number): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= max) return singleLine;
  return `${singleLine.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Redact obvious credentials/tokens before showing any tool argument preview to users. */
export function redactPublicText(value: string): string {
  return value
    .replace(BEARER_RE, '$1 [redacted]')
    .replace(TOKEN_PREFIX_RE, '[redacted]')
    .replace(SECRET_ASSIGNMENT_RE, '$1$2[redacted]');
}

function compactFileTarget(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '').trim();
  if (!normalized) return '';
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return '';
  const base = segments.at(-1) ?? '';
  if (segments.length >= 2 && GENERIC_FILENAMES.has(base.toLowerCase())) {
    const parent = segments.at(-2) ?? '';
    if (parent && parent !== '.' && parent !== '..' && !parent.startsWith('Users')) {
      return truncate(`${parent}/${base}`, 52);
    }
  }
  return truncate(base, 52);
}

function compactUrlTarget(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
    return truncate(path ? `${host}${path}` : host, 56);
  } catch {
    return '';
  }
}

function extractNestedSearchQuery(input: unknown): string {
  const direct = extractSearchQuery(input);
  if (direct) return direct;
  const obj = asRecord(input);
  if (!obj) return '';
  if (Array.isArray(obj.search_query)) {
    const first = asRecord(obj.search_query[0]);
    if (typeof first?.q === 'string' && first.q.trim()) return first.q;
  }
  for (const key of ['pattern', 'name_pattern', 'file_pattern', 'qn_pattern', 'text'] as const) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key];
  }
  return '';
}

function extractNestedUrl(input: unknown): string {
  const direct = extractUrlPreview(input);
  if (direct) return direct;
  const obj = asRecord(input);
  if (!obj) return '';
  if (Array.isArray(obj.open)) {
    const first = asRecord(obj.open[0]);
    if (typeof first?.ref_id === 'string' && first.ref_id.trim()) return first.ref_id;
  }
  return '';
}

function extractCommandTarget(input: unknown): string {
  const raw = extractCommandPreview(input);
  if (!raw) return '';
  const firstLine = raw
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#')) ?? '';
  if (!firstLine) return '';
  return truncate(redactPublicText(firstLine), 56);
}

/**
 * Muse Layer-2 human-readable target object for a tool step (Subject-Verb-Object).
 * Privacy-safe: strips home paths, URL query strings, credentials, and raw payloads.
 */
export function getPublicToolTarget(block: Pick<ToolUseContent, 'name' | 'input' | 'activity'>): string {
  const id = normalizedToolId(block.name);
  const input = asRecord(block.input);

  if (id === 'xopc_use' && input) {
    for (const key of ['title', 'name', 'query', 'path'] as const) {
      const value = input[key];
      if (typeof value === 'string' && value.trim()) {
        return key === 'path'
          ? compactFileTarget(value)
          : truncate(redactPublicText(value), 48);
      }
    }
    return '';
  }

  if (id === 'computer_use' && input) {
    for (const key of ['app', 'appName', 'application', 'windowTitle'] as const) {
      const value = input[key];
      if (typeof value === 'string' && value.trim()) {
        return truncate(redactPublicText(value), 40);
      }
    }
    return '';
  }

  if (id === 'browser_use') {
    const url = extractNestedUrl(block.input);
    if (url) return compactUrlTarget(url);
    return '';
  }

  if (id === 'skill_view' || id === 'tool_manual' || id === 'tool_search') {
    return '';
  }

  const kind = classifyTool(block.name, block.activity);
  if (kind === 'readFile' || kind === 'editFile' || kind === 'writeFile' || kind === 'listDir') {
    const path = extractPathPreview(block.input);
    return path ? compactFileTarget(path) : '';
  }
  if (kind === 'webSearch' || kind === 'codeSearch' || kind === 'search') {
    const q = extractNestedSearchQuery(block.input);
    return q ? truncate(redactPublicText(q), 56) : '';
  }
  if (kind === 'fetchUrl' || kind === 'openUrl') {
    const url = extractNestedUrl(block.input);
    return url ? compactUrlTarget(url) : '';
  }
  if (kind === 'runCommand') {
    return extractCommandTarget(block.input);
  }
  return '';
}

function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCompactDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Compact inline result metrics shown directly on a Layer-2 step row. */
export function getPublicToolInlineMeta(
  block: ToolUseContent,
  cardLabels: ToolCardLabels,
): string | null {
  if (block.status === 'running' || block.activity?.status === 'running') return null;
  const kind = classifyTool(block.name, block.activity);
  const parsed = parseToolResult(block.result);
  const liveDetails = asRecord(block.details);
  const details = liveDetails ?? parsed.details ?? {};

  if (kind === 'editFile') {
    const diff = extractEditDiff(parsed);
    if (diff) {
      return cardLabels.diffStats
        .replace(/\{\{added\}\}/g, String(diff.added))
        .replace(/\{\{removed\}\}/g, String(diff.removed));
    }
    return null;
  }

  if (kind === 'readFile') {
    const match = parsed.text.match(/\[(\d+)\/(\d+) lines\]\s*$/);
    if (match) {
      const total = Number(match[2]);
      if (Number.isFinite(total) && total > 0) {
        return cardLabels.linesBadge.replace(/\{\{count\}\}/g, String(total));
      }
    }
    if (parsed.text) {
      const count = parsed.text.trimEnd().split('\n').length;
      if (count > 0) return cardLabels.linesBadge.replace(/\{\{count\}\}/g, String(count));
    }
    return null;
  }

  if (kind === 'writeFile') {
    const size = typeof details.size === 'number' ? formatCompactBytes(details.size) : '';
    return size || null;
  }

  if (kind === 'runCommand') {
    const parts: string[] = [];
    if (details.timedOut === true) {
      parts.push(cardLabels.timedOut);
    } else if (typeof details.exitCode === 'number' && Number.isFinite(details.exitCode) && details.exitCode !== 0) {
      parts.push(cardLabels.exitCodeNonZero.replace(/\{\{code\}\}/g, String(details.exitCode)));
    }
    if (typeof details.durationMs === 'number' && Number.isFinite(details.durationMs)) {
      parts.push(formatCompactDuration(details.durationMs));
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  return null;
}

/**
 * Plain-language failure / boundary explanation safe for non-developer users.
 * Never echoes arbitrary internal error strings verbatim; falls back to null when
 * no safe structured boundary/reason is recognized.
 */
export function getPublicToolFailureHint(
  block: ToolUseContent,
  language: 'zh' | 'en',
  cardLabels: ToolCardLabels,
): string | null {
  const parsed = parseToolResult(block.result);
  const liveDetails = asRecord(block.details);
  const details = liveDetails ?? parsed.details ?? {};
  const zh = language === 'zh';

  if (details.timedOut === true) return cardLabels.timedOut;
  if (typeof details.exitCode === 'number' && Number.isFinite(details.exitCode) && details.exitCode !== 0) {
    return cardLabels.exitCodeNonZero.replace(/\{\{code\}\}/g, String(details.exitCode));
  }

  const rawCode = [details.errorCode, details.reason, details.code, details.errorMessage, details.error]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toLowerCase();

  if (!rawCode) return null;
  if (/timeout|timed[_ -]?out|etimedout/.test(rawCode)) {
    return zh ? '操作超时，可重试或调整范围。' : 'Timed out. You can retry or narrow the scope.';
  }
  if (/permission|eacces|eperm|forbidden|denied/.test(rawCode)) {
    return zh ? '遇到权限限制，暂时无法访问该资源。' : 'Blocked by a permission boundary.';
  }
  if (/enoent|not[_ -]?found|no such file/.test(rawCode)) {
    return zh ? '未找到对应文件或目标。' : 'The target file or resource was not found.';
  }
  if (/rate[_ -]?limit|429|too many requests/.test(rawCode)) {
    return zh ? '请求过于频繁，稍后可重试。' : 'Rate limited. Please try again shortly.';
  }
  if (/auth|unauthoriz|login|credential|401/.test(rawCode)) {
    return zh ? '需要登录或重新授权后才能继续。' : 'Sign-in or authorization is required to continue.';
  }
  if (/econnrefused|enotfound|network|fetch failed|offline/.test(rawCode)) {
    return zh ? '网络连接失败，暂时无法访问。' : 'Network connection failed.';
  }
  return null;
}

export type PersonalAmbientStatus = {
  emoji: string;
  label: string;
};

/**
 * Muse Layer-1 casual status cue for Personal chat while tools are actively running.
 * Intentionally avoids developer jargon (e.g. raw tool names, file paths, or "read_file").
 */
export function getPersonalAmbientActivityStatus(
  items: AssistantWorkLogItem[],
  language: 'zh' | 'en',
): PersonalAmbientStatus | null {
  const runningTool = [...items]
    .reverse()
    .find(
      (item): item is ToolUseContent =>
        item.type === 'tool_use'
        && (item.status === 'running' || item.activity?.status === 'running'),
    );
  if (!runningTool) return null;

  const zh = language === 'zh';
  const id = normalizedToolId(runningTool.name);
  if (id === 'computer_use') {
    return { emoji: '💻', label: zh ? '正在操作电脑…' : 'Working on your computer…' };
  }
  if (id === 'phone_use') {
    return { emoji: '📱', label: zh ? '正在操作手机…' : 'Working on your phone…' };
  }
  if (id === 'browser_use') {
    return { emoji: '🌐', label: zh ? '正在浏览网页…' : 'Browsing the web…' };
  }
  if (id === 'image_generate') {
    return { emoji: '🎨', label: zh ? '正在绘制图片…' : 'Creating an image…' };
  }
  if (id === 'delegate_task' || id === 'personal_task') {
    return { emoji: '📋', label: zh ? '正在安排任务…' : 'Setting that up…' };
  }

  const kind = classifyTool(runningTool.name, runningTool.activity);
  switch (kind) {
    case 'webSearch':
      return { emoji: '🔍', label: zh ? '正在查资料…' : 'Looking that up…' };
    case 'memorySearch':
      return { emoji: '💭', label: zh ? '正在回忆相关背景…' : 'Recalling context…' };
    case 'fetchUrl':
    case 'openUrl':
      return { emoji: '🌐', label: zh ? '正在看网页…' : 'Checking a webpage…' };
    case 'readFile':
    case 'listDir':
    case 'codeSearch':
    case 'search':
      return { emoji: '📄', label: zh ? '正在查看资料…' : 'Checking materials…' };
    case 'editFile':
    case 'writeFile':
      return { emoji: '✏️', label: zh ? '正在整理内容…' : 'Preparing content…' };
    case 'runCommand':
      return { emoji: '⚙️', label: zh ? '正在处理中…' : 'Working on it…' };
    default:
      return null;
  }
}

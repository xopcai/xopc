import {
  resolveToolActivity,
  toolActivityId,
  type LiveExecutionPhase,
  type LiveExecutionStatus,
  type LiveExecutionStatusSource,
  type ToolActivity,
  type ToolActivityStatus,
} from '@xopcai/gateway-contract';

import { redactSensitiveOutput } from '../../utils/logger/redact.js';

export type LiveStatusLocale = 'zh' | 'en';

export interface LiveStatusProjectorOptions {
  userText?: string;
  locale?: LiveStatusLocale;
  hasImageAttachment?: boolean;
  hasAudioAttachment?: boolean;
  hasFileAttachment?: boolean;
}

export interface LiveStatusNarrationSnapshot {
  locale: LiveStatusLocale;
  userText: string;
  recentThinking: string;
  recentTools: string[];
  currentText: string;
  currentAmbientText: string;
  signalRevision: number;
}

type TurnArchetype =
  | 'repo'
  | 'debug'
  | 'compare'
  | 'build'
  | 'search'
  | 'write'
  | 'schedule'
  | 'general';

interface TurnIntentContext {
  repoSlug?: string;
  urlHost?: string;
  hasCodeBlock: boolean;
  hasImage: boolean;
  hasAudio: boolean;
  hasFile: boolean;
  archetype: TurnArchetype;
}

interface ActiveToolRecord {
  id: string;
  toolName: string;
  toolId: string;
  activity: ToolActivity;
  args: unknown;
  startedAtMs: number;
}

interface ProjectedStepSummary {
  label: string;
  ambientLabel?: string;
  target?: string;
}

interface ProjectedCopy {
  phase: LiveExecutionPhase;
  text: string;
  ambientText: string;
  carouselHints?: string[];
  ambientHints?: string[];
}

const INTERNAL_DISCOVERY_TOOLS = new Set([
  'tool_search',
  'toolsearch',
  'tool_manual',
  'skill_view',
  'xopc_discover',
]);

const SENSITIVE_NAME_RE =
  /(?:secret|password|passwd|token|api[_-]?key|credential|private|auth|cookie|\.env\b|\.pem\b|\.p12\b|\.key\b|\.ssh\b|id_rsa|id_ed25519)/i;

const CODE_FILE_EXT_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|swift|kt|kts|ets|py|go|rs|java|c|cc|cpp|h|hpp|cs|rb|php|vue|svelte|sql|sh|zsh|css|scss|html)$/i;
const DOC_FILE_EXT_RE = /\.(?:md|mdx|txt|rst|pdf|doc|docx|rtf|csv|xls|xlsx|ppt|pptx)$/i;
const CONFIG_FILE_EXT_RE = /\.(?:json|json5|yaml|yml|toml|xml|plist|gradle|ini|cfg|conf|lock)$/i;
const SAFE_FILE_EXT_RE = new RegExp(
  `${CODE_FILE_EXT_RE.source}|${DOC_FILE_EXT_RE.source}|${CONFIG_FILE_EXT_RE.source}`,
  'i',
);

const CJK_RE = /[\u4e00-\u9fff]/;
const LATIN_RE = /[A-Za-z]/;

const KNOWN_MCP_SERVICES: Readonly<Record<string, { zh: string; en: string }>> = {
  github: { zh: 'GitHub', en: 'GitHub' },
  gitlab: { zh: 'GitLab', en: 'GitLab' },
  notion: { zh: 'Notion', en: 'Notion' },
  linear: { zh: 'Linear', en: 'Linear' },
  jira: { zh: 'Jira', en: 'Jira' },
  slack: { zh: 'Slack', en: 'Slack' },
  figma: { zh: 'Figma', en: 'Figma' },
  dingtalk: { zh: '钉钉', en: 'DingTalk' },
  feishu: { zh: '飞书', en: 'Feishu' },
  lark: { zh: '飞书', en: 'Lark' },
  gdrive: { zh: 'Google 云端硬盘', en: 'Google Drive' },
  gdocs: { zh: 'Google 文档', en: 'Google Docs' },
  gsheets: { zh: 'Google 表格', en: 'Google Sheets' },
  gmail: { zh: 'Gmail', en: 'Gmail' },
  calendar: { zh: '日历', en: 'Calendar' },
  gcal: { zh: '日历', en: 'Google Calendar' },
  supabase: { zh: 'Supabase', en: 'Supabase' },
  vercel: { zh: 'Vercel', en: 'Vercel' },
  cloudflare: { zh: 'Cloudflare', en: 'Cloudflare' },
  stripe: { zh: 'Stripe', en: 'Stripe' },
  stitch: { zh: 'Stitch', en: 'Stitch' },
  context7: { zh: '技术文档', en: 'documentation' },
  playwright: { zh: '浏览器', en: 'browser' },
  chrome: { zh: '浏览器', en: 'Chrome' },
  filesystem: { zh: '本地文件', en: 'files' },
};

const KNOWN_WEBSITE_NAMES: Readonly<Record<string, { zh: string; en: string }>> = {
  'github.com': { zh: 'GitHub', en: 'GitHub' },
  'gitlab.com': { zh: 'GitLab', en: 'GitLab' },
  'gitee.com': { zh: 'Gitee', en: 'Gitee' },
  'stackoverflow.com': { zh: 'Stack Overflow', en: 'Stack Overflow' },
  'developer.apple.com': { zh: 'Apple 开发者文档', en: 'Apple Developer Docs' },
  'developer.android.com': { zh: 'Android 开发者文档', en: 'Android Developer Docs' },
  'developer.huawei.com': { zh: '华为开发者文档', en: 'Huawei Developer Docs' },
  'wikipedia.org': { zh: '维基百科', en: 'Wikipedia' },
  'zh.wikipedia.org': { zh: '维基百科', en: 'Wikipedia' },
  'en.wikipedia.org': { zh: 'Wikipedia', en: 'Wikipedia' },
  'zhihu.com': { zh: '知乎', en: 'Zhihu' },
  'juejin.cn': { zh: '掘金', en: 'Juejin' },
  'arxiv.org': { zh: 'arXiv 论文', en: 'arXiv' },
  'npmjs.com': { zh: 'npm', en: 'npm' },
};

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

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function stripTrailingPunctuation(text: string): string {
  return text.trim().replace(/[。！？.!?…,:：;；]+$/g, '').trim();
}

export function isSensitiveLiveStatusText(text: string): boolean {
  if (!text) return false;
  if (SENSITIVE_NAME_RE.test(text)) return true;
  if (/\b(?:sk|pk|ghp|gho|ghu|ghs|glpat|xox[baprs]|AIza)[A-Za-z0-9_-]{8,}\b/.test(text)) return true;
  return false;
}

function detectLocaleFromText(text: string | undefined, fallback: LiveStatusLocale = 'zh'): LiveStatusLocale {
  if (!text) return fallback;
  if (CJK_RE.test(text)) return 'zh';
  if (LATIN_RE.test(text)) return 'en';
  return fallback;
}

function extractRepoSlugFromText(text: string): string | undefined {
  const match = text.match(/https?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|gitee\.com)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (!match) return undefined;
  const owner = match[1];
  const repo = match[2].replace(/\.git$/i, '');
  if (!owner || !repo || isSensitiveLiveStatusText(owner) || isSensitiveLiveStatusText(repo)) return undefined;
  if (['settings', 'notifications', 'explore', 'marketplace', 'topics', 'login'].includes(owner.toLowerCase())) {
    return undefined;
  }
  return truncateText(`${owner}/${repo}`, 36);
}

function extractUrlHostFromText(text: string): string | undefined {
  const match = text.match(/https?:\/\/[^\s)>"'\]`]+/i);
  if (!match) return undefined;
  return cleanUrlHost(match[0]);
}

function cleanUrlHost(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || isSensitiveLiveStatusText(host)) {
      return undefined;
    }
    return truncateText(host, 32);
  } catch {
    return undefined;
  }
}

function friendlyHostLabel(host: string, locale: LiveStatusLocale): string {
  const known = KNOWN_WEBSITE_NAMES[host.toLowerCase()];
  if (known) return known[locale];
  return host;
}

function classifyTurnArchetype(text: string, repoSlug?: string): TurnArchetype {
  if (repoSlug) return 'repo';
  const trimmed = text.trim();
  if (!trimmed) return 'general';
  if (/(?:代码库|代码仓库|源码|架构|仓库|pull\s*request|\bpr\b|\brepo(?:sitory)?\b|\bcodebase\b)/i.test(trimmed)) {
    return 'repo';
  }
  if (/(?:报错|错误|异常|崩溃|失败|排查|定位|修复|为什么不|不能用|没生效|\bbug\b|\berror\b|\bcrash\b|\bdebug\b|\bfix\b|\bissue\b)/i.test(trimmed)) {
    return 'debug';
  }
  if (/(?:对比|比较|区别|差异|调研|评估|选型|哪个好|优缺点|\bcompare\b|\bversus\b|\bvs\.?\b|\bresearch\b|\bevaluate\b)/i.test(trimmed)) {
    return 'compare';
  }
  if (/(?:提醒|日程|安排|待办|会议|明天|下周|闹钟|定时|\bschedule\b|\bremind(?:er)?\b|\btodo\b|\bcalendar\b|\bmeeting\b)/i.test(trimmed)) {
    return 'schedule';
  }
  if (/(?:查一下|搜一下|搜索|最新|天气|新闻|价格|行情|官网|文档|\bsearch\b|\blatest\b|\bnews\b|\bweather\b|\blook\s*up\b)/i.test(trimmed)) {
    return 'search';
  }
  if (/(?:总结|概括|提炼|翻译|润色|改写|起草|周报|日报|邮件|\bsummar(?:ize|y)\b|\btranslate\b|\brewrite\b|\bdraft\b|\bpolish\b)/i.test(trimmed)) {
    return 'write';
  }
  if (/(?:实现|开发|重构|设计|优化|写一个|写段|方案|组件|接口|\bimplement\b|\bdesign\b|\brefactor\b|\bbuild\b|\bcreate\b)/i.test(trimmed)) {
    return 'build';
  }
  return 'general';
}

function extractSafeFileName(rawPath: string): { name: string; kind: 'code' | 'doc' | 'config' | 'other' } | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '').trim();
  if (!normalized || isSensitiveLiveStatusText(normalized)) return null;
  const base = normalized.split('/').filter(Boolean).at(-1) ?? '';
  if (!base || base.startsWith('.') || isSensitiveLiveStatusText(base)) return null;
  if (!SAFE_FILE_EXT_RE.test(base)) return null;
  const kind = CODE_FILE_EXT_RE.test(base)
    ? 'code'
    : DOC_FILE_EXT_RE.test(base)
      ? 'doc'
      : CONFIG_FILE_EXT_RE.test(base)
        ? 'config'
        : 'other';
  return { name: truncateText(base, 26), kind };
}

function extractSafeSearchQuery(args: unknown, locale: LiveStatusLocale): string {
  const input = asRecord(args);
  if (!input) return '';
  let raw = '';
  for (const key of ['query', 'q', 'search_term'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      raw = input[key];
      break;
    }
  }
  if (!raw && Array.isArray(input.search_query)) {
    const first = asRecord(input.search_query[0]);
    if (typeof first?.q === 'string') raw = first.q;
  }
  if (!raw) return '';
  const cleaned = redactSensitiveOutput(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned || isSensitiveLiveStatusText(cleaned) || cleaned.includes('[REDACTED')) return '';
  return truncateText(cleaned, locale === 'zh' ? 16 : 28);
}

function extractSafeUrl(args: unknown): string {
  const input = asRecord(args);
  if (!input) return '';
  for (const key of ['url', 'href', 'uri'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) return input[key];
  }
  if (Array.isArray(input.open)) {
    const first = asRecord(input.open[0]);
    if (typeof first?.ref_id === 'string') return first.ref_id;
  }
  return '';
}

function extractSafePath(args: unknown): string {
  const input = asRecord(args);
  if (!input) return '';
  for (const key of ['path', 'file_path', 'filepath', 'file', 'target_file'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) return input[key];
  }
  return '';
}

function extractCommandText(args: unknown): string {
  const input = asRecord(args);
  if (!input) return '';
  for (const key of ['command', 'cmd', 'shell'] as const) {
    if (typeof input[key] === 'string' && input[key].trim()) return input[key];
  }
  return '';
}

function stripLeadingPresentProgressive(text: string, locale: LiveStatusLocale): string {
  const cleaned = stripTrailingPunctuation(text);
  if (locale === 'zh') {
    return cleaned.replace(/^正在/, '').trim() || cleaned;
  }
  return cleaned;
}

function extractSafeCommandTarget(args: unknown): string | undefined {
  const raw = extractCommandText(args);
  if (!raw) return undefined;
  if (isSensitiveLiveStatusText(raw)) return undefined;
  const redacted = redactSensitiveOutput(raw);
  if (!redacted || redacted.includes('[REDACTED')) return undefined;
  const firstLine = redacted
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#'));
  if (!firstLine) return undefined;
  const firstSegment = firstLine.split(/\s*(?:&&|\|\||;|\||>|2>)\s*/)[0]?.trim() ?? '';
  if (!firstSegment) return undefined;
  // Reject env assignments or long opaque tokens so commands touching credentials never leak.
  if (/(?:^|\s)[A-Za-z_][A-Za-z0-9_]*=\S/.test(firstSegment)) return undefined;
  if (/[A-Za-z0-9+/=_-]{28,}/.test(firstSegment)) return undefined;
  if (/(?:\/etc\/|\/private\/|\/var\/|\.ssh\/|\.env\b)/i.test(firstSegment)) return undefined;
  const sanitized = firstSegment
    .replace(/\/(?:Users|home)\/[^/\s]+\//g, '~/')
    .replace(/\s+/g, ' ')
    .trim();
  if (!sanitized || isSensitiveLiveStatusText(sanitized)) return undefined;
  return truncateText(sanitized, 32);
}

function extractSafeCodeSearchTarget(args: unknown, locale: LiveStatusLocale): string | undefined {
  const direct = extractSafeSearchQuery(args, locale);
  if (direct) return direct;
  const input = asRecord(args);
  if (!input) return undefined;
  for (const key of ['pattern', 'name_pattern', 'file_pattern', 'glob'] as const) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) {
      const cleaned = redactSensitiveOutput(value).replace(/\s+/g, ' ').trim();
      if (cleaned && !isSensitiveLiveStatusText(cleaned) && !cleaned.includes('[REDACTED')) {
        return truncateText(cleaned, 28);
      }
    }
  }
  return undefined;
}

function extractToolOutcomeDetail(
  status: ToolActivityStatus,
  result: unknown,
  locale: LiveStatusLocale,
): string | undefined {
  const record = asRecord(result);
  const details = asRecord(record?.details);
  if (details?.timedOut === true) {
    return locale === 'zh' ? '已超时' : 'Timed out';
  }
  if (status === 'failed') {
    if (typeof details?.exitCode === 'number' && Number.isFinite(details.exitCode) && details.exitCode !== 0) {
      return locale === 'zh' ? `退出码 ${details.exitCode}` : `Exit ${details.exitCode}`;
    }
    return locale === 'zh' ? '执行失败' : 'Failed';
  }
  return undefined;
}

function extractMcpService(toolName: string): { service: string; actionName: string } | null {
  const normalized = toolName.trim().toLowerCase().replace(/-/g, '_');
  if (!normalized.includes('__')) return null;
  const parts = normalized.split('__').filter(Boolean);
  if (parts.length < 2) return null;
  const service = parts[0] === 'mcp' && parts.length >= 3 ? parts[1] : parts[0];
  const actionName = parts.at(-1) ?? '';
  if (!service || isSensitiveLiveStatusText(service)) return null;
  return { service, actionName };
}

function canonicalToolId(toolName: string): string {
  const raw = toolActivityId(toolName);
  if (raw.startsWith('sandbox_')) {
    return raw.slice('sandbox_'.length);
  }
  return raw;
}

function parseTurnContext(opts: LiveStatusProjectorOptions): TurnIntentContext {
  const text = opts.userText ?? '';
  const repoSlug = extractRepoSlugFromText(text);
  return {
    repoSlug,
    urlHost: extractUrlHostFromText(text),
    hasCodeBlock: text.includes('```'),
    hasImage: Boolean(opts.hasImageAttachment),
    hasAudio: Boolean(opts.hasAudioAttachment),
    hasFile: Boolean(opts.hasFileAttachment),
    archetype: classifyTurnArchetype(text, repoSlug),
  };
}

function dedupeHints(primary: string, hints: string[] | undefined): string[] | undefined {
  if (!hints?.length) return undefined;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of [primary, ...hints]) {
    const clean = stripTrailingPunctuation(truncateText(item, 44));
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 3) break;
  }
  return result.length > 1 ? result : undefined;
}

function sanitizeThinkingHeading(line: string, locale: LiveStatusLocale): string | null {
  const trimmed = line.trim();
  let inner = '';
  const mdHeading = trimmed.match(/^#{1,6}\s+(.+)$/);
  const boldHeading = trimmed.match(/^\*\*([^*]{3,80})\*\*[:：]?$/);
  if (mdHeading) inner = mdHeading[1];
  else if (boldHeading) inner = boldHeading[1];
  else return null;

  const cleaned = stripTrailingPunctuation(
    redactSensitiveOutput(inner)
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\d+[.)、]\s*/, '')
      .replace(/^(?:step|阶段|步骤)\s*\d+[:：.\s]*/i, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  if (!cleaned || isSensitiveLiveStatusText(cleaned) || cleaned.includes('[REDACTED')) return null;
  if (/[{}[\]<>\\/]/.test(cleaned)) return null;

  if (locale === 'zh') {
    if (!CJK_RE.test(cleaned)) return null;
    if (cleaned.length < 4 || cleaned.length > 22) return null;
    return cleaned.startsWith('正在') ? cleaned : `正在${cleaned}`;
  }
  if (CJK_RE.test(cleaned)) return null;
  if (cleaned.length < 6 || cleaned.length > 42) return null;
  return cleaned;
}

/**
 * Classifies unheaded or cross-language Chain-of-Thought cues (e.g. English CoT in a
 * Chinese session) into calm, human-readable progress milestones without leaking raw CoT.
 */
function inferThinkingMilestone(snippet: string, locale: LiveStatusLocale): ProjectedCopy | null {
  const clean = snippet.replace(/\s+/g, ' ').trim();
  if (clean.length < 24) return null;
  const zh = locale === 'zh';

  if (/(?:summariz|conclud|final\s+answer|draft\s+(?:the\s+)?(?:response|reply)|organiz(?:e|ing)\s+(?:the\s+)?(?:response|answer)|now\s+i\s+(?:can|will)\s+(?:write|respond|answer)|总结|汇总|整理回复|组织答案|得出结论)/i.test(clean)) {
    return zh
      ? { phase: 'responding', text: '正在组织回复要点', ambientText: '正在整理回复' }
      : { phase: 'responding', text: 'Organizing key points', ambientText: 'Putting together a reply' };
  }
  if (/(?:verify|validat|double[- ]?check|make\s+sure|edge\s+case|confirm\s+that|test\s+case|核对|验证|确认边界|检查遗漏)/i.test(clean)) {
    return zh
      ? { phase: 'verifying', text: '正在核对关键细节', ambientText: '正在核对细节' }
      : { phase: 'verifying', text: 'Verifying key details', ambientText: 'Double-checking details' };
  }
  if (/(?:compar|trade-?off|alternativ|weigh|approach|design\s+(?:a|the)|architect|对比|权衡|比较方案|设计思路|架构设计)/i.test(clean)) {
    return zh
      ? { phase: 'analyzing', text: '正在权衡分析方案', ambientText: '正在梳理方案' }
      : { phase: 'analyzing', text: 'Weighing the best approach', ambientText: 'Mapping out the approach' };
  }
  if (/(?:root\s+cause|debug|why\s+(?:is|does|did)|traceback|stack\s*trace|failing|bug|根因|排查|报错原因|定位问题)/i.test(clean)) {
    return zh
      ? { phase: 'analyzing', text: '正在推理问题根因', ambientText: '正在排查原因' }
      : { phase: 'analyzing', text: 'Tracing the root cause', ambientText: 'Looking into the cause' };
  }
  if (/(?:codebase|repository|module|function|implementation|source\s+code|代码库|仓库结构|核心模块|实现逻辑)/i.test(clean)) {
    return zh
      ? { phase: 'analyzing', text: '正在分析代码结构与实现', ambientText: '正在分析代码逻辑' }
      : { phase: 'analyzing', text: 'Analyzing code structure', ambientText: 'Reviewing the codebase' };
  }
  if (/(?:let\s+me\s+(?:check|look|search|find|inspect)|need\s+to\s+(?:check|find|look|search)|先看|查找|检索|了解一下)/i.test(clean)) {
    return zh
      ? { phase: 'searching', text: '正在梳理需要核查的内容', ambientText: '正在梳理要点' }
      : { phase: 'searching', text: 'Identifying what to check', ambientText: 'Gathering key context' };
  }
  return null;
}

function sanitizePlanStep(step: string, locale: LiveStatusLocale): { text: string; ambientText: string } | null {
  const cleaned = stripTrailingPunctuation(
    redactSensitiveOutput(step)
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\d+[.)、]\s*/, '')
      .replace(/^(?:step|阶段|步骤)\s*\d+[:：.\s]*/i, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  if (!cleaned || isSensitiveLiveStatusText(cleaned) || cleaned.includes('[REDACTED')) return null;
  if (locale === 'zh') {
    if (!CJK_RE.test(cleaned)) return null;
    const body = truncateText(cleaned, 22);
    const full = body.startsWith('正在') ? body : `正在${body}`;
    return { text: full, ambientText: truncateText(full, 18) };
  }
  const body = truncateText(cleaned, 40);
  return { text: body, ambientText: truncateText(body, 32) };
}

/**
 * Projects raw runtime execution signals (user intent, tool calls + args, plans,
 * thinking milestones, retries, fast-LLM narration) into concise, redacted,
 * human-readable LiveExecutionStatus payloads for both Ada (Layer-1) and work agents (Layer-2).
 */
export class LiveStatusProjector {
  private seq = 0;
  private locale: LiveStatusLocale;
  private userText: string;
  private context: TurnIntentContext;
  private activeTools = new Map<string, ActiveToolRecord>();
  private recentToolLabels: string[] = [];
  private lastSignature = '';
  private lastPostToolTransition?: { signature: string; emittedAt: number };
  private currentText = '';
  private currentAmbientText = '';
  private thinkingBuffer = '';
  private thinkingSegmentBuffer = '';
  private lastThinkingMilestone = '';
  private lastThinkingEmittedAt = 0;
  private responseStatusEmitted = false;
  private signalRevision = 0;

  constructor(opts: LiveStatusProjectorOptions = {}) {
    this.userText = (opts.userText ?? '').trim();
    this.locale = opts.locale ?? detectLocaleFromText(this.userText, 'zh');
    this.context = parseTurnContext(opts);
  }

  getLocale(): LiveStatusLocale {
    return this.locale;
  }

  /** Snapshot of redacted recent turn signals for optional async fast-LLM narration. */
  getNarrationSnapshot(): LiveStatusNarrationSnapshot {
    return {
      locale: this.locale,
      userText: truncateText(redactSensitiveOutput(this.userText), 320),
      recentThinking: truncateText(redactSensitiveOutput(this.thinkingBuffer.slice(-600)), 500),
      recentTools: this.recentToolLabels.slice(-5),
      currentText: this.currentText,
      currentAmbientText: this.currentAmbientText,
      signalRevision: this.signalRevision,
    };
  }

  /** Update intent context if the user message arrives as a stream event after start(). */
  observeUserMessage(text: string | undefined, media?: unknown): void {
    if (text && text.trim()) {
      this.userText = text.trim();
      this.locale = detectLocaleFromText(this.userText, this.locale);
      const repoSlug = extractRepoSlugFromText(this.userText);
      if (repoSlug) this.context.repoSlug = repoSlug;
      const urlHost = extractUrlHostFromText(this.userText);
      if (urlHost) this.context.urlHost = urlHost;
      if (this.userText.includes('```')) this.context.hasCodeBlock = true;
      this.context.archetype = classifyTurnArchetype(this.userText, this.context.repoSlug);
    }
    if (Array.isArray(media) && media.length > 0) {
      for (const item of media) {
        const rec = asRecord(item);
        const mime = typeof rec?.mimeType === 'string' ? rec.mimeType.toLowerCase() : '';
        const type = typeof rec?.type === 'string' ? rec.type.toLowerCase() : '';
        if (mime.startsWith('image/') || type === 'image') this.context.hasImage = true;
        else if (mime.startsWith('audio/') || type === 'audio' || type === 'voice') this.context.hasAudio = true;
        else this.context.hasFile = true;
      }
    }
  }

  onRunStart(): LiveExecutionStatus {
    this.responseStatusEmitted = false;
    return this.emit(this.buildOpener(), true, 'opener');
  }

  onToolStart(toolCallId: string, toolName: string, args: unknown, nowMs = Date.now()): LiveExecutionStatus | undefined {
    const id = canonicalToolId(toolName);
    if (INTERNAL_DISCOVERY_TOOLS.has(id)) {
      return undefined;
    }
    this.responseStatusEmitted = false;
    const activity = this.buildEnrichedToolActivity(toolName, id, args, 'running');
    this.activeTools.set(toolCallId, { id: toolCallId, toolName, toolId: id, activity, args, startedAtMs: nowMs });
    const projected = this.projectActiveTools();
    this.recentToolLabels = [...this.recentToolLabels.slice(-7), projected.text];
    this.signalRevision += 1;
    return this.emit(projected, false, 'tool');
  }

  onToolUpdate(toolCallId: string, toolName: string, args: unknown): LiveExecutionStatus | undefined {
    const existing = this.activeTools.get(toolCallId);
    if (!existing) return undefined;
    const nextToolName = toolName?.trim() || existing.toolName;
    const nextId = canonicalToolId(nextToolName);
    if (INTERNAL_DISCOVERY_TOOLS.has(nextId)) {
      return undefined;
    }
    const existingArgs = asRecord(existing.args);
    const incomingArgs = asRecord(args);
    const mergedArgs = existingArgs && incomingArgs
      ? { ...existingArgs, ...incomingArgs }
      : (args !== undefined ? args : existing.args);
    const activity = this.buildEnrichedToolActivity(nextToolName, nextId, mergedArgs, 'running');
    this.activeTools.set(toolCallId, {
      id: toolCallId,
      toolName: nextToolName,
      toolId: nextId,
      activity,
      args: mergedArgs,
      startedAtMs: existing.startedAtMs,
    });
    const projected = this.projectActiveTools();
    const status = this.emit(projected, false, 'tool');
    if (status) {
      this.recentToolLabels = [...this.recentToolLabels.slice(-7), projected.text];
      this.signalRevision += 1;
    }
    return status;
  }

  getActiveToolActivity(toolCallId: string): ToolActivity | undefined {
    return this.activeTools.get(toolCallId)?.activity;
  }

  /** Returns the redacted, human-readable ToolActivity for the given tool call. */
  projectToolActivity(
    toolCallId: string,
    toolName: string,
    args: unknown,
    status: ToolActivityStatus,
    meta?: { result?: unknown; durationMs?: number; nowMs?: number },
  ): ToolActivity {
    const existing = this.activeTools.get(toolCallId);
    const effectiveToolName = toolName?.trim() || existing?.toolName || 'unknown';
    const id = canonicalToolId(effectiveToolName);
    const effectiveArgs = args !== undefined ? args : existing?.args;
    const measuredDuration = typeof meta?.durationMs === 'number' && Number.isFinite(meta.durationMs) && meta.durationMs >= 0
      ? Math.round(meta.durationMs)
      : (status !== 'running' && existing
          ? Math.max(0, Math.round((meta?.nowMs ?? Date.now()) - existing.startedAtMs))
          : undefined);
    return this.buildEnrichedToolActivity(
      effectiveToolName,
      id,
      effectiveArgs,
      status,
      meta?.result,
      measuredDuration,
    );
  }

  onToolEnd(toolCallId: string, _isError: boolean, nowMs = Date.now()): LiveExecutionStatus | undefined {
    const finished = this.activeTools.get(toolCallId);
    if (!finished) return undefined;
    this.activeTools.delete(toolCallId);
    this.signalRevision += 1;

    if (this.activeTools.size > 0) {
      return this.emit(this.projectActiveTools(), false, 'tool');
    }
    const transition = this.buildPostToolTransition(finished);
    const signature = JSON.stringify(transition);
    if (
      this.lastPostToolTransition?.signature === signature
      && nowMs - this.lastPostToolTransition.emittedAt < 1_200
    ) {
      return undefined;
    }
    const status = this.emit(transition, false, 'transition');
    if (status) this.lastPostToolTransition = { signature, emittedAt: nowMs };
    return status;
  }

  onResponseStart(): LiveExecutionStatus | undefined {
    if (this.responseStatusEmitted || this.activeTools.size > 0) return undefined;
    this.responseStatusEmitted = true;
    const zh = this.locale === 'zh';
    if (this.context.repoSlug) {
      return this.emit(
        zh
          ? { phase: 'responding', text: `正在撰写 ${this.context.repoSlug} 分析结论`, ambientText: '正在整理回复' }
          : { phase: 'responding', text: `Writing ${this.context.repoSlug} summary`, ambientText: 'Writing reply' },
        false,
        'responding',
      );
    }
    return this.emit(
      zh
        ? { phase: 'responding', text: '正在整理回复', ambientText: '正在整理回复' }
        : { phase: 'responding', text: 'Writing reply', ambientText: 'Writing reply' },
      false,
      'responding',
    );
  }

  onPlanUpdated(steps: Array<{ title: string; status: string }>): LiveExecutionStatus | undefined {
    const active = steps.find((step) => step.status === 'in_progress');
    if (!active) return undefined;
    const projected = sanitizePlanStep(active.title, this.locale);
    if (!projected) return undefined;
    this.signalRevision += 1;
    return this.emit({
      phase: 'analyzing',
      text: projected.text,
      ambientText: projected.ambientText,
    }, false, 'plan');
  }

  onProgress(stage: string, publicSummary?: string): LiveExecutionStatus | undefined {
    const normalized = stage.trim().toLowerCase();
    if (normalized === 'model_retry' || normalized === 'model_fallback') {
      return this.emit(
        this.locale === 'zh'
          ? { phase: 'retrying', text: '正在重新连接模型', ambientText: '正在重新连接' }
          : { phase: 'retrying', text: 'Reconnecting to the model', ambientText: 'Reconnecting' },
        true,
        'retry',
      );
    }
    if (publicSummary && !isSensitiveLiveStatusText(publicSummary)) {
      const clean = stripTrailingPunctuation(truncateText(redactSensitiveOutput(publicSummary), 36));
      if (clean) {
        return this.emit({
          phase: 'analyzing',
          text: clean,
          ambientText: truncateText(clean, 24),
        }, false, 'narrator');
      }
    }
    return undefined;
  }

  onThinkingDelta(delta: string, nowMs = Date.now()): LiveExecutionStatus | undefined {
    if (!delta || this.activeTools.size > 0) return undefined;
    this.responseStatusEmitted = false;
    this.thinkingBuffer = (this.thinkingBuffer + delta).slice(-1600);
    this.thinkingSegmentBuffer = (this.thinkingSegmentBuffer + delta).slice(-420);
    if (this.thinkingSegmentBuffer.length >= 120) {
      this.signalRevision += 1;
    }

    // 1. Prefer explicit same-locale Markdown headings when available.
    if (delta.includes('\n')) {
      const lines = this.thinkingBuffer.split('\n');
      const completedLines = lines.slice(0, -1);
      for (let i = completedLines.length - 1; i >= 0; i--) {
        const heading = sanitizeThinkingHeading(completedLines[i], this.locale);
        if (!heading) continue;
        if (heading === this.lastThinkingMilestone) return undefined;
        if (nowMs - this.lastThinkingEmittedAt < 2000) return undefined;
        this.lastThinkingMilestone = heading;
        this.lastThinkingEmittedAt = nowMs;
        this.thinkingSegmentBuffer = '';
        return this.emit({
          phase: 'thinking',
          text: heading,
          ambientText: this.calmThinkingAmbient(heading),
        }, false, 'thinking');
      }
    }

    // 2. Fallback: infer human-readable milestone from English or unheaded CoT segments.
    const segmentReady = delta.includes('\n') || this.thinkingSegmentBuffer.length >= 140;
    if (!segmentReady || nowMs - this.lastThinkingEmittedAt < 2200) return undefined;
    const inferred = inferThinkingMilestone(this.thinkingSegmentBuffer, this.locale);
    if (!inferred || inferred.text === this.lastThinkingMilestone) return undefined;
    this.lastThinkingMilestone = inferred.text;
    this.lastThinkingEmittedAt = nowMs;
    this.thinkingSegmentBuffer = '';
    return this.emit(inferred, false, 'thinking');
  }

  /** Accepts a validated, redacted short phrase from the optional async fast-LLM narrator. */
  onNarratedStatus(params: { text: string; ambientText?: string; phase?: LiveExecutionPhase }): LiveExecutionStatus | undefined {
    const cleanText = stripTrailingPunctuation(truncateText(redactSensitiveOutput(params.text), 40));
    if (!cleanText || isSensitiveLiveStatusText(cleanText) || cleanText.includes('[REDACTED')) return undefined;
    const rawAmbient = params.ambientText ? redactSensitiveOutput(params.ambientText) : cleanText;
    const cleanAmbient = stripTrailingPunctuation(truncateText(rawAmbient, 24));
    if (!cleanAmbient || isSensitiveLiveStatusText(cleanAmbient) || cleanAmbient.includes('[REDACTED')) return undefined;
    return this.emit({
      phase: params.phase ?? 'analyzing',
      text: cleanText,
      ambientText: cleanAmbient,
    }, false, 'narrator');
  }

  resetThinkingBuffer(): void {
    this.thinkingBuffer = '';
    this.thinkingSegmentBuffer = '';
  }

  private emit(copy: ProjectedCopy, force: true, source: LiveExecutionStatusSource): LiveExecutionStatus;
  private emit(copy: ProjectedCopy, force: false, source: LiveExecutionStatusSource): LiveExecutionStatus | undefined;
  private emit(copy: ProjectedCopy, force: boolean, source: LiveExecutionStatusSource): LiveExecutionStatus | undefined {
    const text = stripTrailingPunctuation(truncateText(copy.text, 48));
    const ambientText = stripTrailingPunctuation(truncateText(copy.ambientText, 32));
    const status = {
      phase: copy.phase,
      source,
      text,
      ambientText,
      carouselHints: dedupeHints(text, copy.carouselHints),
      ambientHints: dedupeHints(ambientText, copy.ambientHints),
      locale: this.locale,
    };
    const signature = JSON.stringify(status);
    this.currentText = text;
    this.currentAmbientText = ambientText;
    if (!force && signature === this.lastSignature) return undefined;
    this.lastSignature = signature;
    return { seq: ++this.seq, ...status };
  }

  private calmThinkingAmbient(heading?: string): string {
    if (this.context.repoSlug) {
      return this.locale === 'zh' ? '正在分析代码仓库' : 'Analyzing the repository';
    }
    if (heading && this.locale === 'zh' && heading.length <= 14) {
      return heading;
    }
    return this.locale === 'zh' ? '正在梳理思路' : 'Thinking it through';
  }

  private buildOpener(): ProjectedCopy {
    const zh = this.locale === 'zh';
    if (this.context.repoSlug) {
      return zh
        ? {
            phase: 'analyzing',
            text: `正在分析代码仓库 ${this.context.repoSlug}`,
            ambientText: '正在分析代码仓库',
            carouselHints: ['正在梳理项目结构与核心模块', '正在理解你的分析重点'],
            ambientHints: ['正在梳理核心内容', '正在查看关键模块'],
          }
        : {
            phase: 'analyzing',
            text: `Analyzing repository ${this.context.repoSlug}`,
            ambientText: 'Analyzing the repository',
            carouselHints: ['Mapping project structure', 'Understanding your request'],
            ambientHints: ['Reviewing key details'],
          };
    }
    if (this.context.urlHost) {
      const host = friendlyHostLabel(this.context.urlHost, this.locale);
      return zh
        ? {
            phase: 'browsing',
            text: `正在查看 ${host} 链接内容`,
            ambientText: '正在查看链接内容',
            carouselHints: ['正在理解页面重点'],
            ambientHints: ['正在梳理页面要点'],
          }
        : {
            phase: 'browsing',
            text: `Checking ${host}`,
            ambientText: 'Checking the shared link',
            carouselHints: ['Reviewing page details'],
            ambientHints: ['Reviewing page details'],
          };
    }
    if (this.context.hasImage) {
      return zh
        ? {
            phase: 'reading',
            text: '正在查看你发送的图片',
            ambientText: '正在查看图片内容',
            carouselHints: ['正在识别图片细节'],
            ambientHints: ['正在理解图片细节'],
          }
        : { phase: 'reading', text: 'Viewing your image', ambientText: 'Viewing your image' };
    }
    if (this.context.hasAudio) {
      return zh
        ? { phase: 'understanding', text: '正在整理语音内容', ambientText: '正在听取你的语音' }
        : { phase: 'understanding', text: 'Processing voice input', ambientText: 'Listening to your voice note' };
    }
    if (this.context.hasFile) {
      return zh
        ? { phase: 'reading', text: '正在阅读你提供的文件', ambientText: '正在查看你发送的资料' }
        : { phase: 'reading', text: 'Reading your attachment', ambientText: 'Checking your file' };
    }
    if (this.context.hasCodeBlock) {
      return zh
        ? {
            phase: 'analyzing',
            text: '正在阅读你提供的代码',
            ambientText: '正在查看这段代码',
            carouselHints: ['正在分析代码逻辑'],
            ambientHints: ['正在分析关键逻辑'],
          }
        : { phase: 'analyzing', text: 'Reviewing your code', ambientText: 'Looking over your code' };
    }

    switch (this.context.archetype) {
      case 'repo':
        return zh
          ? {
              phase: 'analyzing',
              text: '正在分析代码与架构',
              ambientText: '正在分析代码架构',
              carouselHints: ['正在梳理核心模块与链路'],
              ambientHints: ['正在梳理核心内容'],
            }
          : {
              phase: 'analyzing',
              text: 'Analyzing code and architecture',
              ambientText: 'Analyzing the architecture',
              carouselHints: ['Mapping core modules'],
              ambientHints: ['Reviewing key modules'],
            };
      case 'debug':
        return zh
          ? {
              phase: 'analyzing',
              text: '正在定位问题原因',
              ambientText: '正在排查问题原因',
              carouselHints: ['正在梳理可能的触发链路'],
              ambientHints: ['正在核对细节'],
            }
          : {
              phase: 'analyzing',
              text: 'Investigating the issue',
              ambientText: 'Looking into the issue',
              carouselHints: ['Tracing likely root causes'],
              ambientHints: ['Checking key details'],
            };
      case 'compare':
        return zh
          ? {
              phase: 'analyzing',
              text: '正在调研并对比方案',
              ambientText: '正在对比相关方案',
              carouselHints: ['正在梳理核心差异'],
              ambientHints: ['正在整理要点'],
            }
          : {
              phase: 'analyzing',
              text: 'Comparing options and trade-offs',
              ambientText: 'Comparing the options',
              carouselHints: ['Identifying key differences'],
              ambientHints: ['Organizing key points'],
            };
      case 'build':
        return zh
          ? {
              phase: 'analyzing',
              text: '正在构思实现方案',
              ambientText: '正在构思方案',
              carouselHints: ['正在梳理关键设计细节'],
              ambientHints: ['正在整理思路'],
            }
          : {
              phase: 'analyzing',
              text: 'Designing the solution',
              ambientText: 'Working out the plan',
              carouselHints: ['Structuring key details'],
              ambientHints: ['Organizing approach'],
            };
      case 'search':
        return zh
          ? {
              phase: 'searching',
              text: '正在梳理检索方向',
              ambientText: '正在查找相关资料',
              carouselHints: ['正在准备获取最新信息'],
              ambientHints: ['正在整理相关信息'],
            }
          : {
              phase: 'searching',
              text: 'Preparing information lookup',
              ambientText: 'Looking up relevant info',
              carouselHints: ['Gathering current sources'],
              ambientHints: ['Checking latest details'],
            };
      case 'write':
        return zh
          ? {
              phase: 'analyzing',
              text: '正在提炼核心内容',
              ambientText: '正在整理内容',
              carouselHints: ['正在组织表达结构'],
              ambientHints: ['正在组织语言'],
            }
          : {
              phase: 'analyzing',
              text: 'Distilling key points',
              ambientText: 'Organizing the content',
              carouselHints: ['Structuring the draft'],
              ambientHints: ['Shaping the response'],
            };
      case 'schedule':
        return zh
          ? {
              phase: 'understanding',
              text: '正在核对你的安排',
              ambientText: '正在核对你的安排',
              carouselHints: ['正在整理日程与提醒细节'],
              ambientHints: ['正在确认时间与细节'],
            }
          : {
              phase: 'understanding',
              text: 'Checking your schedule details',
              ambientText: 'Checking your schedule',
              carouselHints: ['Reviewing timing and tasks'],
              ambientHints: ['Confirming the details'],
            };
      default:
        return zh
          ? {
              phase: 'understanding',
              text: '正在理解你的问题',
              ambientText: '正在理解你的问题',
              carouselHints: ['正在梳理思路'],
              ambientHints: ['正在梳理思路'],
            }
          : {
              phase: 'understanding',
              text: 'Understanding your request',
              ambientText: 'Understanding your request',
              carouselHints: ['Organizing approach'],
              ambientHints: ['Organizing thoughts'],
            };
    }
  }

  private buildPostToolTransition(finished: ActiveToolRecord): ProjectedCopy {
    const zh = this.locale === 'zh';
    if (this.context.repoSlug && ['web', 'navigation', 'code', 'file', 'command'].includes(finished.activity.category)) {
      return zh
        ? { phase: 'analyzing', text: `正在整合 ${this.context.repoSlug} 分析结果`, ambientText: '正在整理分析结果' }
        : { phase: 'analyzing', text: `Synthesizing ${this.context.repoSlug} findings`, ambientText: 'Organizing findings' };
    }
    if (finished.activity.category === 'web' || finished.activity.category === 'navigation') {
      return zh
        ? { phase: 'analyzing', text: '正在整理检索到的资料', ambientText: '正在整理查到的资料' }
        : { phase: 'analyzing', text: 'Synthesizing web findings', ambientText: 'Organizing what I found' };
    }
    if (finished.activity.category === 'code' || (finished.activity.category === 'file' && finished.activity.action === 'read')) {
      return zh
        ? { phase: 'analyzing', text: '正在梳理代码与分析结论', ambientText: '正在整理思路' }
        : { phase: 'analyzing', text: 'Analyzing what I read', ambientText: 'Putting it together' };
    }
    if (finished.activity.category === 'command') {
      return zh
        ? { phase: 'analyzing', text: '正在汇总执行结果', ambientText: '正在整理结果' }
        : { phase: 'analyzing', text: 'Reviewing execution results', ambientText: 'Wrapping up results' };
    }
    if (finished.activity.category === 'memory') {
      return zh
        ? { phase: 'thinking', text: '正在结合背景继续思考', ambientText: '正在整理回复' }
        : { phase: 'thinking', text: 'Connecting context', ambientText: 'Putting it together' };
    }
    return zh
      ? { phase: 'analyzing', text: '正在整理阶段结果', ambientText: '正在整理中' }
      : { phase: 'analyzing', text: 'Organizing next steps', ambientText: 'Putting it together' };
  }

  private projectActiveTools(): ProjectedCopy {
    const tools = [...this.activeTools.values()];
    if (tools.length === 1) {
      return this.projectSingleTool(tools[0]);
    }
    return this.projectParallelTools(tools);
  }

  private projectParallelTools(tools: ActiveToolRecord[]): ProjectedCopy {
    const zh = this.locale === 'zh';
    const categories = new Set(tools.map((t) => t.activity.category));
    const count = tools.length;

    if (categories.size === 1) {
      const only = tools[0].activity.category;
      if (only === 'file' || only === 'code') {
        return zh
          ? { phase: 'reading', text: `正在同步查阅 ${count} 份文件`, ambientText: '正在查看多份资料' }
          : { phase: 'reading', text: `Reviewing ${count} files in parallel`, ambientText: 'Checking multiple materials' };
      }
      if (only === 'web' || only === 'navigation') {
        return zh
          ? { phase: 'searching', text: `正在并行检索 ${count} 组网页资料`, ambientText: '正在多方查找资料' }
          : { phase: 'searching', text: `Searching ${count} web sources`, ambientText: 'Looking across sources' };
      }
      if (only === 'memory') {
        return zh
          ? { phase: 'reading', text: '正在检索相关背景与记忆', ambientText: '正在回忆相关背景' }
          : { phase: 'reading', text: 'Recalling relevant context', ambientText: 'Recalling context' };
      }
    }

    if (this.context.repoSlug) {
      return zh
        ? { phase: 'analyzing', text: `正在深度分析仓库 ${this.context.repoSlug}`, ambientText: '正在分析代码仓库' }
        : { phase: 'analyzing', text: `Analyzing repository ${this.context.repoSlug}`, ambientText: 'Analyzing the repository' };
    }

    return zh
      ? { phase: 'analyzing', text: `正在并行推进 ${count} 项分析步骤`, ambientText: '正在多方核对资料' }
      : { phase: 'analyzing', text: `Running ${count} steps in parallel`, ambientText: 'Checking multiple sources' };
  }

  private projectSingleTool(tool: ActiveToolRecord): ProjectedCopy {
    const zh = this.locale === 'zh';
    const id = tool.toolId;

    // 1. Creative, personal assistant & specialized built-in tools
    if (id === 'device_use') {
      return zh
        ? { phase: 'running', text: '正在连接并查看设备信息', ambientText: '正在查看设备信息' }
        : { phase: 'running', text: 'Checking connected device', ambientText: 'Checking your device' };
    }
    if (id === 'image_generate' || id === 'image_generation') {
      return zh
        ? { phase: 'creating', text: '正在生成图片', ambientText: '正在绘制图片' }
        : { phase: 'creating', text: 'Generating an image', ambientText: 'Creating an image' };
    }
    if (id === 'music_generation') {
      return zh
        ? { phase: 'creating', text: '正在创作音乐', ambientText: '正在创作音乐' }
        : { phase: 'creating', text: 'Composing music', ambientText: 'Creating music' };
    }
    if (id === 'video_draft' || id === 'video_generation') {
      return zh
        ? { phase: 'creating', text: '正在制作视频', ambientText: '正在制作视频' }
        : { phase: 'creating', text: 'Generating video', ambientText: 'Creating a video' };
    }
    if (id === 'text_to_speech') {
      return zh
        ? { phase: 'creating', text: '正在合成语音回复', ambientText: '正在生成语音' }
        : { phase: 'creating', text: 'Synthesizing voice audio', ambientText: 'Generating audio' };
    }
    if (id === 'delegate_task' || id === 'delegate_subagent' || id === 'invoke_subagent'
      || id === 'agent' || id === 'task') {
      return zh
        ? { phase: 'delegating', text: '正在委派专项处理任务', ambientText: '正在帮你安排处理' }
        : { phase: 'delegating', text: 'Delegating specialized work', ambientText: 'Setting that up' };
    }
    if (id === 'managed_job' || id === 'wait_async') {
      return zh
        ? { phase: 'delegating', text: '正在跟进后台任务进展', ambientText: '正在跟进处理进度' }
        : { phase: 'delegating', text: 'Checking background progress', ambientText: 'Following up on progress' };
    }
    if (id === 'read_task_result' || id === 'publish_task_result' || id === 'task_collaboration') {
      return zh
        ? { phase: 'reading', text: '正在核对任务执行结果', ambientText: '正在查看任务进展' }
        : { phase: 'reading', text: 'Reviewing task results', ambientText: 'Checking task progress' };
    }
    if (id === 'inbox') {
      return zh
        ? { phase: 'reading', text: '正在查看收件箱动态', ambientText: '正在查看新消息' }
        : { phase: 'reading', text: 'Checking inbox updates', ambientText: 'Checking your inbox' };
    }
    if (id === 'follow_up') {
      return zh
        ? { phase: 'reading', text: '正在查看跟进事项', ambientText: '正在查看你的关注事项' }
        : { phase: 'reading', text: 'Checking follow-up items', ambientText: 'Checking your follow-ups' };
    }
    if (id === 'automation') {
      return zh
        ? { phase: 'editing', text: '正在处理自动化规则', ambientText: '正在帮你安排自动化' }
        : { phase: 'editing', text: 'Updating automation workflow', ambientText: 'Setting up automation' };
    }
    if (id === 'chat_schedule') {
      return zh
        ? { phase: 'editing', text: '正在整理定时日程安排', ambientText: '正在核对日程安排' }
        : { phase: 'editing', text: 'Updating schedule settings', ambientText: 'Checking your schedule' };
    }
    if (id === 'session_search' || id === 'session_recall' || id === 'session_status') {
      return zh
        ? { phase: 'searching', text: '正在检索历史对话记录', ambientText: '正在回顾之前的对话' }
        : { phase: 'searching', text: 'Searching past conversations', ambientText: 'Recalling earlier chats' };
    }
    if (id === 'product_search' || id === 'data_batch') {
      return zh
        ? { phase: 'searching', text: '正在检索工作区记录', ambientText: '正在查找相关记录' }
        : { phase: 'searching', text: 'Searching workspace records', ambientText: 'Looking through records' };
    }
    if (id === 'review_workspace' || id === 'language_diagnostics' || id === 'code_intelligence' || id === 'workspace_checkpoint' || id === 'worktree_delivery') {
      return zh
        ? { phase: 'verifying', text: '正在审查代码与类型检查', ambientText: '正在检查代码质量' }
        : { phase: 'verifying', text: 'Reviewing code diagnostics', ambientText: 'Checking code quality' };
    }
    if (id === 'emit_a2ui_surface' || id === 'update_a2ui_surface') {
      return zh
        ? { phase: 'creating', text: '正在生成交互视图', ambientText: '正在整理展示内容' }
        : { phase: 'creating', text: 'Preparing interactive view', ambientText: 'Preparing visual layout' };
    }
    if (id === 'research_checkpoint') {
      return zh
        ? { phase: 'analyzing', text: '正在整理阶段调研结论', ambientText: '正在整理阶段进展' }
        : { phase: 'analyzing', text: 'Recording research findings', ambientText: 'Organizing findings' };
    }
    if (id === 'create_share' || id === 'publish_artifacts' || id === 'send_media' || id === 'send_message'
      || id === 'endpoint_export_artifact' || id === 'endpoint_import_artifact') {
      return zh
        ? { phase: 'editing', text: '正在准备输出结果与文件', ambientText: '正在整理输出内容' }
        : { phase: 'editing', text: 'Preparing output files', ambientText: 'Preparing your result' };
    }
    if (id === 'skill_install' || id === 'skill_manage' || id === 'skills_marketplace_search'
      || id === 'skills_list' || id === 'capability_catalog' || id === 'mcp_setup') {
      return zh
        ? { phase: 'searching', text: '正在检索扩展能力', ambientText: '正在准备所需能力' }
        : { phase: 'searching', text: 'Checking available capabilities', ambientText: 'Checking capabilities' };
    }
    if (id === 'clarify' || id === 'request_secret') {
      return zh
        ? { phase: 'waiting', text: '等待你的确认', ambientText: '等待你的确认' }
        : { phase: 'waiting', text: 'Waiting for your confirmation', ambientText: 'Waiting for your input' };
    }

    // 2. xopc workspace / notes / tasks / projects / progressive xopc_call
    if (id === 'xopc_use') {
      return this.projectXopcUseTool(tool.args);
    }
    if (id === 'xopc_call' || id.endsWith('__xopc_call')) {
      const cap = asRecord(tool.args)?.capability;
      if (typeof cap === 'string' && cap.trim()) {
        return this.projectXopcMcpTool(cap.trim().replaceAll('.', '_'));
      }
    }

    // 3. Memory & user context
    if (tool.activity.category === 'memory' || id.includes('memory') || id.includes('recall')) {
      return zh
        ? { phase: 'reading', text: '正在检索相关背景与记忆', ambientText: '正在回忆相关背景' }
        : { phase: 'reading', text: 'Recalling relevant context', ambientText: 'Recalling context' };
    }

    // 4. Web search
    if ((tool.activity.category === 'web' && tool.activity.action === 'search') || id.includes('web_search') || id === 'search_web') {
      const query = extractSafeSearchQuery(tool.args, this.locale);
      return zh
        ? {
            phase: 'searching',
            text: query ? `正在搜索「${query}」` : '正在联网检索资料',
            ambientText: '正在联网查资料',
            carouselHints: query ? ['正在筛选权威来源'] : undefined,
          }
        : {
            phase: 'searching',
            text: query ? `Searching "${query}"` : 'Searching the web',
            ambientText: 'Looking that up',
            carouselHints: query ? ['Reviewing relevant sources'] : undefined,
          };
    }

    // 5. Web fetch / Browser navigation
    if (
      id === 'browser' || id === 'browser_use'
      || tool.activity.category === 'web'
      || tool.activity.category === 'navigation'
      || ['web_fetch', 'web_extract', 'open_url', 'fetch_url'].includes(id)
    ) {
      const rawUrl = extractSafeUrl(tool.args);
      const repoFromUrl = rawUrl ? extractRepoSlugFromText(rawUrl) : undefined;
      const effectiveRepo = repoFromUrl ?? (rawUrl && this.context.repoSlug && rawUrl.includes(this.context.repoSlug) ? this.context.repoSlug : undefined);
      if (effectiveRepo) {
        return zh
          ? {
              phase: 'analyzing',
              text: `正在分析代码仓库 ${effectiveRepo}`,
              ambientText: '正在分析代码仓库',
              carouselHints: ['正在读取仓库结构与说明'],
              ambientHints: ['正在查看仓库详情'],
            }
          : {
              phase: 'analyzing',
              text: `Analyzing repository ${effectiveRepo}`,
              ambientText: 'Analyzing the repository',
              carouselHints: ['Inspecting repository files'],
            };
      }
      const host = rawUrl ? cleanUrlHost(rawUrl) : undefined;
      const hostLabel = host ? friendlyHostLabel(host, this.locale) : '';
      return zh
        ? {
            phase: 'browsing',
            text: hostLabel ? `正在浏览 ${hostLabel}` : '正在浏览网页内容',
            ambientText: '正在查看网页资料',
          }
        : {
            phase: 'browsing',
            text: hostLabel ? `Browsing ${hostLabel}` : 'Browsing a webpage',
            ambientText: 'Checking a webpage',
          };
    }

    // 6. Command execution (intent classification — never expose raw shell text)
    if (tool.activity.category === 'command' || ['exec_command', 'run_command', 'bash', 'shell'].includes(id)) {
      return this.projectCommandTool(tool.args);
    }

    // 7. Code search & directory listing
    if (tool.activity.category === 'code' || ['grep', 'find', 'glob', 'find_files', 'search_files'].includes(id)) {
      if (this.context.repoSlug) {
        return zh
          ? { phase: 'searching', text: `正在检索 ${this.context.repoSlug} 代码实现`, ambientText: '正在分析代码仓库' }
          : { phase: 'searching', text: `Searching ${this.context.repoSlug} codebase`, ambientText: 'Analyzing the repository' };
      }
      return zh
        ? { phase: 'searching', text: '正在检索代码库中的相关实现', ambientText: '正在查找相关代码' }
        : { phase: 'searching', text: 'Searching the codebase', ambientText: 'Looking through code' };
    }

    if (id === 'list_dir' || id === 'list_directory' || id === 'ls' || (tool.activity.category === 'file' && tool.activity.action === 'list')) {
      return zh
        ? { phase: 'reading', text: '正在梳理项目目录结构', ambientText: '正在梳理目录结构' }
        : { phase: 'reading', text: 'Exploring project structure', ambientText: 'Checking folder layout' };
    }

    // 8. File read
    if (
      (tool.activity.category === 'file' && tool.activity.action === 'read')
      || ['read_file', 'read_media', 'image'].includes(id)
    ) {
      if (id === 'read_media' || id === 'image') {
        return zh
          ? { phase: 'reading', text: '正在查看图片与媒体内容', ambientText: '正在查看图片内容' }
          : { phase: 'reading', text: 'Inspecting media content', ambientText: 'Checking media' };
      }
      const rawPath = extractSafePath(tool.args);
      const safeFile = rawPath ? extractSafeFileName(rawPath) : null;
      if (safeFile) {
        if (safeFile.kind === 'code') {
          return zh
            ? { phase: 'reading', text: `正在查阅 ${safeFile.name} 源码`, ambientText: '正在查阅相关代码' }
            : { phase: 'reading', text: `Reading ${safeFile.name}`, ambientText: 'Reading relevant code' };
        }
        if (safeFile.kind === 'doc') {
          return zh
            ? { phase: 'reading', text: `正在阅读 ${safeFile.name} 文档`, ambientText: '正在阅读参考文档' }
            : { phase: 'reading', text: `Reading ${safeFile.name}`, ambientText: 'Reading documentation' };
        }
        if (safeFile.kind === 'config') {
          return zh
            ? { phase: 'reading', text: `正在查看 ${safeFile.name} 配置`, ambientText: '正在查看项目配置' }
            : { phase: 'reading', text: `Checking ${safeFile.name}`, ambientText: 'Checking configuration' };
        }
      }
      return zh
        ? { phase: 'reading', text: '正在查阅相关文件内容', ambientText: '正在查看相关资料' }
        : { phase: 'reading', text: 'Reading relevant files', ambientText: 'Checking materials' };
    }

    // 9. File edit / write
    if (
      tool.activity.category === 'file'
      || ['write_file', 'edit_file', 'apply_patch'].includes(id)
    ) {
      const rawPath = extractSafePath(tool.args);
      const safeFile = rawPath ? extractSafeFileName(rawPath) : null;
      return zh
        ? {
            phase: 'editing',
            text: safeFile ? `正在更新 ${safeFile.name}` : '正在修改并整理文件',
            ambientText: '正在整理并更新内容',
          }
        : {
            phase: 'editing',
            text: safeFile ? `Updating ${safeFile.name}` : 'Updating files',
            ambientText: 'Preparing content',
          };
    }

    // 10. Planning
    if (tool.activity.category === 'planning'
      || ['update_plan', 'todo', 'todowrite', 'taskcreate', 'taskupdate', 'tasklist', 'taskget'].includes(id)) {
      return zh
        ? { phase: 'analyzing', text: '正在梳理执行步骤', ambientText: '正在规划处理方式' }
        : { phase: 'analyzing', text: 'Organizing execution steps', ambientText: 'Planning next steps' };
    }

    // 11. External MCP tools (e.g. mcp__github__list_pull_requests) & direct xopc.* capabilities
    const mcp = extractMcpService(tool.toolName);
    if (mcp) {
      return this.projectMcpTool(mcp.service, mcp.actionName);
    }
    const lowerToolName = tool.toolName.trim().toLowerCase().replace(/-/g, '_');
    if (lowerToolName.startsWith('xopc.') || lowerToolName.startsWith('xopc_')) {
      return this.projectXopcMcpTool(lowerToolName);
    }

    // 12. Generic fallback (never expose raw tool identifier)
    return zh
      ? { phase: 'running', text: '正在处理相关数据', ambientText: '正在处理中' }
      : { phase: 'running', text: 'Processing request data', ambientText: 'Working on it' };
  }

  private buildEnrichedToolActivity(
    toolName: string,
    toolId: string,
    args: unknown,
    status: ToolActivityStatus,
    result?: unknown,
    durationMs?: number,
  ): ToolActivity {
    const base = resolveToolActivity(toolName, status, result);
    if (INTERNAL_DISCOVERY_TOOLS.has(toolId)) {
      return { ...base, internal: true };
    }
    const summary = this.projectToolStepSummary(toolName, toolId, base, args);
    const detail = status !== 'running' ? extractToolOutcomeDetail(base.status, result, this.locale) : undefined;
    const ambientLabel = summary.ambientLabel && summary.ambientLabel !== summary.label
      ? summary.ambientLabel
      : undefined;
    return {
      ...base,
      label: summary.label,
      ...(ambientLabel ? { ambientLabel } : {}),
      ...(summary.target ? { target: summary.target } : {}),
      ...(detail ? { detail } : {}),
      ...(durationMs !== undefined && durationMs >= 100 ? { durationMs } : {}),
    };
  }

  private projectToolStepSummary(
    toolName: string,
    id: string,
    activity: ToolActivity,
    args: unknown,
  ): ProjectedStepSummary {
    const zh = this.locale === 'zh';

    // Web search: concise action + safe query target
    if ((activity.category === 'web' && activity.action === 'search') || id.includes('web_search') || id === 'search_web') {
      const query = extractSafeSearchQuery(args, this.locale);
      return {
        label: zh ? '联网检索' : 'Web search',
        ambientLabel: zh ? '联网查资料' : 'Look up info',
        target: query || undefined,
      };
    }

    // Web fetch / browser navigation
    if (
      id === 'browser' || id === 'browser_use'
      || activity.category === 'web'
      || activity.category === 'navigation'
      || ['web_fetch', 'web_extract', 'open_url', 'fetch_url'].includes(id)
    ) {
      const rawUrl = extractSafeUrl(args);
      const repoFromUrl = rawUrl ? extractRepoSlugFromText(rawUrl) : undefined;
      if (repoFromUrl) {
        return {
          label: zh ? '分析代码仓库' : 'Inspect repository',
          ambientLabel: zh ? '分析代码仓库' : 'Check repository',
          target: repoFromUrl,
        };
      }
      const host = rawUrl ? cleanUrlHost(rawUrl) : undefined;
      const hostLabel = host ? friendlyHostLabel(host, this.locale) : undefined;
      return {
        label: zh ? '浏览网页' : 'Browse webpage',
        ambientLabel: zh ? '查看网页资料' : 'Check webpage',
        target: hostLabel,
      };
    }

    // Command execution: rich intent classification + optional safe short command target
    if (activity.category === 'command' || ['exec_command', 'run_command', 'bash', 'shell'].includes(id)) {
      const projected = this.projectCommandTool(args);
      const target = extractSafeCommandTarget(args);
      return {
        label: stripLeadingPresentProgressive(projected.text, this.locale),
        ambientLabel: stripLeadingPresentProgressive(projected.ambientText, this.locale),
        target,
      };
    }

    // Code search
    if (activity.category === 'code' || ['grep', 'find', 'glob', 'find_files', 'search_files'].includes(id)) {
      return {
        label: zh ? '检索代码' : 'Search codebase',
        ambientLabel: zh ? '查找相关代码' : 'Look through code',
        target: extractSafeCodeSearchTarget(args, this.locale),
      };
    }

    // File read
    if (
      (activity.category === 'file' && activity.action === 'read')
      || ['read_file', 'read_media', 'image'].includes(id)
    ) {
      if (id === 'read_media' || id === 'image') {
        return {
          label: zh ? '查看图片与媒体' : 'Inspect media',
          ambientLabel: zh ? '查看图片内容' : 'Check media',
        };
      }
      const rawPath = extractSafePath(args);
      const safeFile = rawPath ? extractSafeFileName(rawPath) : null;
      if (safeFile) {
        const label = safeFile.kind === 'code'
          ? (zh ? '查阅源码' : 'Read code')
          : safeFile.kind === 'doc'
            ? (zh ? '阅读文档' : 'Read doc')
            : safeFile.kind === 'config'
              ? (zh ? '查看配置' : 'Check config')
              : (zh ? '查阅文件' : 'Read file');
        const ambientLabel = safeFile.kind === 'code'
          ? (zh ? '查阅相关代码' : 'Review code')
          : safeFile.kind === 'doc'
            ? (zh ? '阅读参考文档' : 'Read documentation')
            : safeFile.kind === 'config'
              ? (zh ? '查看项目配置' : 'Check configuration')
              : (zh ? '查看相关资料' : 'Check materials');
        return { label, ambientLabel, target: safeFile.name };
      }
      return {
        label: zh ? '查阅文件' : 'Read file',
        ambientLabel: zh ? '查看相关资料' : 'Check materials',
      };
    }

    // File edit / write
    if (activity.category === 'file' || ['write_file', 'edit_file', 'apply_patch'].includes(id)) {
      if (id === 'list_dir' || id === 'list_directory' || id === 'ls' || activity.action === 'list') {
        return {
          label: zh ? '梳理目录结构' : 'Explore folders',
          ambientLabel: zh ? '梳理目录结构' : 'Check folder layout',
        };
      }
      const rawPath = extractSafePath(args);
      const safeFile = rawPath ? extractSafeFileName(rawPath) : null;
      return {
        label: zh ? '更新文件' : 'Update file',
        ambientLabel: zh ? '整理并更新内容' : 'Update content',
        target: safeFile?.name,
      };
    }

    // xopc_use workspace tool
    if (id === 'xopc_use') {
      const projected = this.projectXopcUseTool(args);
      return {
        label: stripLeadingPresentProgressive(projected.text, this.locale),
        ambientLabel: stripLeadingPresentProgressive(projected.ambientText, this.locale),
      };
    }

    // All other built-in, MCP, and xopc.* tools reuse projectSingleTool without leading "正在"
    const projected = this.projectSingleTool({
      id: '',
      toolName,
      toolId: id,
      activity,
      args,
      startedAtMs: 0,
    });
    return {
      label: stripLeadingPresentProgressive(projected.text, this.locale),
      ambientLabel: stripLeadingPresentProgressive(projected.ambientText, this.locale),
    };
  }

  private projectCommandTool(args: unknown): ProjectedCopy {
    const zh = this.locale === 'zh';
    const cmd = extractCommandText(args).toLowerCase();

    if (/\b(?:vitest|jest|pytest|unittest|cargo\s+test|go\s+test|swift\s+test|xcodebuild[^\n]*test|gradlew[^\n]*test|pnpm\s+(?:run\s+)?test|npm\s+test)\b/.test(cmd)) {
      return zh
        ? { phase: 'verifying', text: '正在运行自动化测试', ambientText: '正在验证修改结果' }
        : { phase: 'verifying', text: 'Running automated tests', ambientText: 'Verifying changes' };
    }
    if (/\b(?:tsc|typecheck|type-check|eslint|swiftlint|ktlint|build|assemble|compile|vite|tsdown|cargo\s+(?:check|build))\b/.test(cmd)) {
      return zh
        ? { phase: 'verifying', text: '正在构建并检查代码', ambientText: '正在检查项目状态' }
        : { phase: 'verifying', text: 'Building and checking code', ambientText: 'Checking the project' };
    }
    if (/\bgit\s+(?:log|diff|status|show|blame|branch|rev-parse)\b/.test(cmd)) {
      return zh
        ? { phase: 'analyzing', text: '正在查看代码变更记录', ambientText: '正在查看最近的改动' }
        : { phase: 'analyzing', text: 'Reviewing git history', ambientText: 'Checking recent changes' };
    }
    if (/\bgit\s+(?:add|commit|checkout|switch|stash|rebase|merge|push|pull|cherry-pick)\b/.test(cmd)) {
      return zh
        ? { phase: 'editing', text: '正在同步代码分支与提交', ambientText: '正在整理代码变更' }
        : { phase: 'editing', text: 'Updating git state', ambientText: 'Organizing changes' };
    }
    if (/\b(?:git\s+clone|gh\s+repo|gh\s+pr|gh\s+issue|gh\s+api)\b/.test(cmd) || (this.context.repoSlug && /\b(?:git|gh|curl)\b/.test(cmd))) {
      return zh
        ? {
            phase: 'analyzing',
            text: this.context.repoSlug ? `正在分析代码仓库 ${this.context.repoSlug}` : '正在获取代码仓库信息',
            ambientText: '正在分析代码仓库',
          }
        : {
            phase: 'analyzing',
            text: this.context.repoSlug ? `Analyzing repository ${this.context.repoSlug}` : 'Inspecting repository data',
            ambientText: 'Analyzing the repository',
          };
    }
    if (/\b(?:rg|ripgrep|grep|git\s+grep)\b/.test(cmd)) {
      return zh
        ? { phase: 'searching', text: '正在检索代码库实现', ambientText: '正在查找相关内容' }
        : { phase: 'searching', text: 'Searching codebase', ambientText: 'Looking through files' };
    }
    if (/\b(?:find|fd|tree|ls)\b/.test(cmd)) {
      return zh
        ? { phase: 'searching', text: '正在查看目录与文件结构', ambientText: '正在查找相关内容' }
        : { phase: 'searching', text: 'Listing files and folders', ambientText: 'Looking through files' };
    }
    if (/\b(?:cat|head|tail|sed|awk|wc)\b/.test(cmd)) {
      return zh
        ? { phase: 'reading', text: '正在查看文件内容', ambientText: '正在查看相关资料' }
        : { phase: 'reading', text: 'Inspecting file output', ambientText: 'Checking materials' };
    }
    if (/\b(?:pnpm\s+install|npm\s+install|yarn\s+install|pip\s+install|brew\s+install|pod\s+install)\b/.test(cmd)) {
      return zh
        ? { phase: 'running', text: '正在准备运行依赖环境', ambientText: '正在准备环境' }
        : { phase: 'running', text: 'Preparing dependencies', ambientText: 'Setting up environment' };
    }
    if (/\b(?:curl|wget|http)\b/.test(cmd)) {
      return zh
        ? { phase: 'browsing', text: '正在获取在线接口数据', ambientText: '正在获取在线信息' }
        : { phase: 'browsing', text: 'Fetching remote data', ambientText: 'Fetching information' };
    }
    if (/\b(?:node|tsx|python|python3|ruby|bash|sh|zsh)\b/.test(cmd)) {
      return zh
        ? { phase: 'running', text: '正在运行脚本任务', ambientText: '正在处理中' }
        : { phase: 'running', text: 'Running script', ambientText: 'Working on it' };
    }
    return zh
      ? { phase: 'running', text: '正在执行分析与处理任务', ambientText: '正在处理中' }
      : { phase: 'running', text: 'Running analysis step', ambientText: 'Working on it' };
  }

  private projectXopcUseTool(args: unknown): ProjectedCopy {
    const zh = this.locale === 'zh';
    const input = asRecord(args);
    const mode = typeof input?.mode === 'string' ? input.mode.toLowerCase() : 'work';
    const command = typeof input?.command === 'string' ? input.command.toLowerCase() : '';
    const isInspect = [
      'list', 'get', 'compare', 'get_card', 'history', 'list_milestones', 'list_updates',
      'mail_sources', 'preview_edit', 'resolve_workspace',
    ].includes(command);
    const rawTitle = typeof input?.title === 'string' ? input.title : typeof input?.name === 'string' ? input.name : '';
    const safeTitle = rawTitle && !isSensitiveLiveStatusText(rawTitle) ? truncateText(redactSensitiveOutput(rawTitle), 14) : '';

    if (mode === 'note') {
      return zh
        ? {
            phase: isInspect ? 'reading' : 'editing',
            text: isInspect
              ? (safeTitle ? `正在查阅笔记「${safeTitle}」` : '正在查阅相关笔记')
              : (safeTitle ? `正在整理笔记「${safeTitle}」` : '正在整理并保存笔记'),
            ambientText: isInspect ? '正在查看你的笔记' : '正在帮你整理笔记',
          }
        : {
            phase: isInspect ? 'reading' : 'editing',
            text: isInspect
              ? (safeTitle ? `Checking note "${safeTitle}"` : 'Checking notes')
              : (safeTitle ? `Updating note "${safeTitle}"` : 'Updating notes'),
            ambientText: isInspect ? 'Checking your notes' : 'Updating your notes',
          };
    }
    if (mode === 'task' || mode === 'task_run') {
      return zh
        ? {
            phase: isInspect ? 'reading' : 'editing',
            text: isInspect ? '正在查看任务进展' : '正在更新任务安排',
            ambientText: isInspect ? '正在查看任务情况' : '正在帮你安排任务',
          }
        : {
            phase: isInspect ? 'reading' : 'editing',
            text: isInspect ? 'Checking task status' : 'Updating tasks',
            ambientText: isInspect ? 'Checking your tasks' : 'Setting up your task',
          };
    }
    if (mode === 'project') {
      return zh
        ? {
            phase: isInspect ? 'reading' : 'editing',
            text: isInspect ? '正在查看项目进展' : '正在更新项目信息',
            ambientText: isInspect ? '正在查看项目情况' : '正在整理项目进展',
          }
        : {
            phase: isInspect ? 'reading' : 'editing',
            text: isInspect ? 'Checking project status' : 'Updating project details',
            ambientText: isInspect ? 'Checking your project' : 'Updating project progress',
          };
    }
    return zh
      ? { phase: 'running', text: '正在整理工作区信息', ambientText: '正在处理你的请求' }
      : { phase: 'running', text: 'Checking workspace items', ambientText: 'Working on your request' };
  }

  private projectMcpTool(service: string, actionName: string): ProjectedCopy {
    const zh = this.locale === 'zh';
    if (service === 'xopc') {
      return this.projectXopcMcpTool(actionName);
    }
    const known = KNOWN_MCP_SERVICES[service];
    const label = known
      ? known[this.locale]
      : service.charAt(0).toUpperCase() + service.slice(1).replace(/_/g, ' ');
    const isWrite = /(?:create|add|write|update|edit|delete|remove|send|post|publish|submit|reply|comment)/i.test(actionName);
    const isSearch = /(?:search|find|query|grep)/i.test(actionName);

    if (isSearch) {
      return zh
        ? { phase: 'searching', text: `正在检索 ${label} 相关内容`, ambientText: `正在查找 ${label} 资料` }
        : { phase: 'searching', text: `Searching ${label}`, ambientText: `Looking in ${label}` };
    }
    if (isWrite) {
      return zh
        ? { phase: 'editing', text: `正在更新 ${label} 内容`, ambientText: `正在同步到 ${label}` }
        : { phase: 'editing', text: `Updating ${label}`, ambientText: `Syncing with ${label}` };
    }
    return zh
      ? { phase: 'reading', text: `正在从 ${label} 获取信息`, ambientText: `正在查看 ${label} 信息` }
      : { phase: 'reading', text: `Fetching data from ${label}`, ambientText: `Checking ${label}` };
  }

  private projectXopcMcpTool(actionName: string): ProjectedCopy {
    const zh = this.locale === 'zh';
    const normalized = actionName.toLowerCase();
    const isWrite = /(?:create|add|write|update|edit|patch|delete|remove|capture|propose|pause|resume|stop|act|emit|revise|start)/i.test(normalized);

    if (normalized.includes('note')) {
      return zh
        ? {
            phase: isWrite ? 'editing' : 'reading',
            text: isWrite ? '正在整理并保存笔记' : '正在查阅相关笔记',
            ambientText: isWrite ? '正在帮你整理笔记' : '正在查看你的笔记',
          }
        : {
            phase: isWrite ? 'editing' : 'reading',
            text: isWrite ? 'Updating notes' : 'Checking notes',
            ambientText: isWrite ? 'Updating your notes' : 'Checking your notes',
          };
    }
    if (normalized.includes('task')) {
      return zh
        ? {
            phase: isWrite ? 'editing' : 'reading',
            text: isWrite ? '正在更新任务安排' : '正在查看任务进展',
            ambientText: isWrite ? '正在帮你安排任务' : '正在查看任务情况',
          }
        : {
            phase: isWrite ? 'editing' : 'reading',
            text: isWrite ? 'Updating tasks' : 'Checking task status',
            ambientText: isWrite ? 'Setting up your task' : 'Checking your tasks',
          };
    }
    if (normalized.includes('project')) {
      return zh
        ? {
            phase: isWrite ? 'editing' : 'reading',
            text: isWrite ? '正在更新项目信息' : '正在查看项目进展',
            ambientText: isWrite ? '正在整理项目进展' : '正在查看项目情况',
          }
        : {
            phase: isWrite ? 'editing' : 'reading',
            text: isWrite ? 'Updating project details' : 'Checking project status',
            ambientText: isWrite ? 'Updating project progress' : 'Checking your project',
          };
    }
    if (normalized.includes('browser')) {
      return zh
        ? { phase: 'browsing', text: '正在浏览网页内容', ambientText: '正在查看网页资料' }
        : { phase: 'browsing', text: 'Browsing a webpage', ambientText: 'Checking a webpage' };
    }
    if (normalized.includes('schedule') || normalized.includes('calendar')) {
      return zh
        ? { phase: isWrite ? 'editing' : 'reading', text: '正在整理定时日程安排', ambientText: '正在核对日程安排' }
        : { phase: isWrite ? 'editing' : 'reading', text: 'Updating schedule settings', ambientText: 'Checking your schedule' };
    }
    if (normalized.includes('generate_image')) {
      return zh
        ? { phase: 'creating', text: '正在生成图片', ambientText: '正在绘制图片' }
        : { phase: 'creating', text: 'Generating an image', ambientText: 'Creating an image' };
    }
    if (normalized.includes('music_generation')) {
      return zh
        ? { phase: 'creating', text: '正在创作音乐', ambientText: '正在创作音乐' }
        : { phase: 'creating', text: 'Composing music', ambientText: 'Creating music' };
    }
    if (normalized.includes('video_draft')) {
      return zh
        ? { phase: 'creating', text: '正在制作视频', ambientText: '正在制作视频' }
        : { phase: 'creating', text: 'Generating video', ambientText: 'Creating a video' };
    }
    if (normalized.includes('media_tts') || normalized.endsWith('.tts') || normalized.endsWith('_tts')) {
      return zh
        ? { phase: 'creating', text: '正在合成语音回复', ambientText: '正在生成语音' }
        : { phase: 'creating', text: 'Synthesizing voice audio', ambientText: 'Generating audio' };
    }
    if (normalized.includes('media_send') || normalized.includes('artifacts_publish') || normalized.includes('share_create')) {
      return zh
        ? { phase: 'editing', text: '正在准备输出结果与文件', ambientText: '正在整理输出内容' }
        : { phase: 'editing', text: 'Preparing output files', ambientText: 'Preparing your result' };
    }
    if (normalized.includes('ui_surface') || normalized.includes('chat_preview')) {
      return zh
        ? { phase: 'creating', text: '正在生成交互视图', ambientText: '正在整理展示内容' }
        : { phase: 'creating', text: 'Preparing interactive view', ambientText: 'Preparing visual layout' };
    }
    if (normalized.includes('user_context') || normalized.includes('knowledge')) {
      return zh
        ? { phase: 'reading', text: '正在检索相关背景与记忆', ambientText: '正在回忆相关背景' }
        : { phase: 'reading', text: 'Recalling relevant context', ambientText: 'Recalling context' };
    }
    if (normalized.includes('automation')) {
      return zh
        ? { phase: isWrite ? 'editing' : 'reading', text: '正在处理自动化规则', ambientText: '正在帮你安排自动化' }
        : { phase: isWrite ? 'editing' : 'reading', text: 'Updating automation workflow', ambientText: 'Setting up automation' };
    }
    if (normalized.includes('session')) {
      return zh
        ? { phase: 'searching', text: '正在检索历史对话记录', ambientText: '正在回顾之前的对话' }
        : { phase: 'searching', text: 'Searching past conversations', ambientText: 'Recalling earlier chats' };
    }
    if (normalized.includes('file') || normalized.includes('workspace')) {
      return zh
        ? { phase: 'reading', text: '正在查阅工作区文件', ambientText: '正在查看相关资料' }
        : { phase: 'reading', text: 'Checking workspace files', ambientText: 'Checking materials' };
    }
    return zh
      ? { phase: 'running', text: '正在整理工作区信息', ambientText: '正在处理你的请求' }
      : { phase: 'running', text: 'Checking workspace items', ambientText: 'Working on your request' };
  }
}

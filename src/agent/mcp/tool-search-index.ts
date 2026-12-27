import { createHash } from 'node:crypto';

import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';

export type SearchableToolMetadata = {
  name: string;
  label?: string;
  description?: string;
  parameters?: unknown;
  namespace?: {
    name: string;
    aliases?: readonly string[];
    description?: string;
    instructions?: string;
  };
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
  deviceRole?: 'source' | 'selected' | 'other';
};

export type ToolEnrichmentRecord = {
  schemaHash: string;
  bilingualSummary?: string;
  syntheticQueries: string[];
  embedding?: number[];
  updatedAt: number;
};

export type RankedToolMatch = {
  name: string;
  score: number;
  exact: boolean;
  serverMatched: boolean;
};

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from',
  'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'with',
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '一个', '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好', '自己', '这', '一下', '帮我', '请',
]);

/**
 * Bidirectional Chinese <-> English & domain synonym clusters.
 * Any token matching a cluster expands to the cluster's canonical terms at discounted weight,
 * bridging Chinese user intent to English MCP tool metadata (and vice versa) with zero latency.
 */
const SYNONYM_CLUSTERS: readonly (readonly string[])[] = [
  // Actions / CRUD
  ['search', 'query', 'find', 'lookup', 'filter', 'list', 'browse', '搜索', '查询', '查找', '检索', '筛选', '列表', '查', '搜', '找'],
  ['get', 'fetch', 'read', 'view', 'show', 'inspect', 'detail', 'details', 'info', '获取', '读取', '查看', '详情', '信息'],
  ['create', 'add', 'new', 'insert', 'make', 'submit', 'draft', '创建', '新建', '新', '添加', '新增', '提交', '提', '起草', '建立'],
  ['update', 'edit', 'modify', 'patch', 'change', 'set', 'rename', '更新', '修改', '编辑', '更改', '设置', '重命名'],
  ['delete', 'remove', 'destroy', 'drop', 'archive', 'cancel', '删除', '移除', '归档', '取消'],
  ['send', 'post', 'reply', 'forward', 'notify', 'publish', 'share', '发送', '回复', '转发', '通知', '发布', '分享'],
  ['download', 'export', 'save', 'download_file', '下载', '导出', '保存'],
  ['upload', 'import', 'attach', '上传', '导入', '附件'],
  ['run', 'execute', 'trigger', 'invoke', 'start', '运行', '执行', '触发', '启动'],
  ['sync', 'refresh', 'pull', 'push', '同步', '刷新', '拉取', '推送'],
  ['comment', 'review', 'approve', 'reject', '评论', '批注', '评审', '审批', '同意', '拒绝'],

  // Communication & collaboration
  ['mail', 'email', 'inbox', 'gmail', 'outlook', 'mailbox', '邮件', '邮箱', '收件箱', '发信'],
  ['message', 'chat', 'dm', 'channel', 'thread', 'slack', 'im', 'conversation', '消息', '聊天', '群聊', '频道', '私信', '会话', '对话'],
  ['calendar', 'event', 'schedule', 'meeting', 'appointment', 'invite', 'slot', 'availability', '日程', '日历', '会议', '预约', '约会', '档期', '空闲'],
  ['minutes', 'transcript', 'recording', 'summary', '听记', '纪要', '会议纪要', '逐字稿', '录音', '摘要'],
  ['contact', 'user', 'member', 'person', 'people', 'profile', 'directory', 'department', 'org', '联系人', '通讯录', '用户', '成员', '人员', '员工', '部门', '组织'],

  // Docs, knowledge, notes, files
  ['doc', 'document', 'page', 'note', 'notes', 'wiki', 'knowledge', 'article', 'markdown', '文档', '笔记', '知识库', '页面', '文章'],
  ['file', 'folder', 'directory', 'drive', 'storage', 'attachment', 'blob', '文件', '文件夹', '目录', '云盘', '钉盘', '网盘', '附件'],
  ['table', 'database', 'db', 'sheet', 'spreadsheet', 'record', 'row', 'column', 'field', 'sql', 'base', 'aitable', '表格', '多维表', '电子表格', '数据库', '记录', '字段'],

  // Engineering & project management
  ['issue', 'bug', 'ticket', 'task', 'todo', 'story', 'epic', 'card', 'board', 'sprint', 'project', '工单', '缺陷', '任务', '待办', '项目', '看板', '迭代'],
  ['pr', 'pull', 'pull_request', 'mr', 'merge', 'commit', 'branch', 'repo', 'repository', 'code', 'diff', 'workflow', 'pipeline', '仓库', '分支', '提交', '代码', '合并请求', '流水线'],
  ['deploy', 'release', 'build', 'log', 'logs', 'metric', 'metrics', 'trace', 'alert', 'monitor', '部署', '发布', '构建', '日志', '指标', '监控', '告警'],

  // Ecosystem / brand aliases
  ['feishu', 'lark', '飞书'],
  ['wecom', 'wxwork', '企微', '企业微信'],
  ['dingtalk', 'ding', '钉钉'],
  ['weixin', 'wechat', '微信'],
  ['github', 'gh'],
  ['gitlab', 'glab'],

  // Device & media
  ['location', 'gps', 'geo', 'weather', 'nearby', '定位', '位置', '天气', '附近'],
  ['battery', 'power', 'device', 'phone', 'desktop', 'mac', 'companion', 'sandbox', '电量', '电池', '设备', '手机', '电脑', '桌面', '伴侣', '沙箱'],
  ['photo', 'image', 'picture', 'camera', 'screenshot', 'draw', 'illustration', '照片', '图片', '画图', '生图', '作图', '相册', '相机', '截图'],
  ['audio', 'music', 'song', 'voice', 'tts', 'speech', '音频', '音乐', '歌曲', '作曲', '语音', '朗读', '配音'],
  ['video', 'movie', 'clip', 'film', '视频', '短片', '影片'],
  ['clipboard', 'copy', 'paste', '剪贴板', '复制', '粘贴'],
  ['browser', 'web', 'url', 'website', 'webpage', 'tab', '浏览器', '网页', '网站', '链接'],
  ['payment', 'invoice', 'order', 'customer', 'crm', 'deal', 'contract', '支付', '账单', '发票', '订单', '客户', '合同'],

  // Workspace administration, scheduling, previews, skills & security
  ['settings', 'config', 'configuration', 'preference', 'avatar', 'theme', 'appearance', '设置', '配置', '偏好', '头像', '主题', '外观'],
  ['automation', 'cron', 'timer', 'reminder', 'watch', 'recurring', '定时', '提醒', '自动化', '周期', '轮询', '监控'],
  ['preview', 'html', 'ui', 'widget', 'a2ui', 'surface', 'chart', 'dashboard', '预览', '界面', '卡片', '图表', '仪表盘'],
  ['skill', 'skills', 'plugin', 'mcp', 'connector', 'marketplace', '技能', '插件', '连接器', '技能市场'],
  ['secret', 'password', 'token', 'credential', 'apikey', 'auth', 'oauth', '密钥', '密码', '凭据', '授权', '鉴权'],
  ['artifact', 'deliverable', 'share', 'link', 'worktree', '产物', '交付', '分享', '链接'],
];

const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });

const CJK_RUN_RE = /[\p{Script=Han}]+/gu;

/** Improved lightweight English stemmer (safe for technical identifiers). */
export function stemEnglishTerm(term: string): string {
  if (term.length <= 3) return term;
  if (term.length > 5 && term.endsWith('ies')) return `${term.slice(0, -3)}y`;
  if (term.length > 5 && term.endsWith('ing')) {
    const base = term.slice(0, -3);
    if (base.length >= 3) {
      if (/(.)\1$/.test(base) && !/(ss|ll|ff|zz)$/.test(base)) return base.slice(0, -1);
      return base;
    }
  }
  if (term.length > 5 && term.endsWith('ied')) return `${term.slice(0, -3)}y`;
  if (term.length > 4 && term.endsWith('ed') && !term.endsWith('eed')) {
    const base = term.slice(0, -2);
    if (base.length >= 3) {
      if (/(.)\1$/.test(base) && !/(ss|ll|ff|zz)$/.test(base)) return base.slice(0, -1);
      return base;
    }
  }
  if (term.length > 4 && /(ches|shes|sses|xes|zes)$/.test(term)) return term.slice(0, -2);
  if (term.length > 3 && term.endsWith('s') && !term.endsWith('ss') && !term.endsWith('us') && !term.endsWith('is')) {
    return term.slice(0, -1);
  }
  return term;
}

/**
 * Bilingual Unicode tokenizer supporting:
 * - camelCase / PascalCase / snake_case / kebab-case splitting
 * - English stemming
 * - CJK segmentation via Intl.Segmenter plus overlapping 2-gram fallback for long CJK chunks
 */
export function tokenizeBilingual(text: string): string[] {
  if (!text) return [];
  const normalized = text
    .normalize('NFKC')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

  if (!normalized) return [];

  const tokens: string[] = [];
  if (/^[a-z0-9 ]*$/.test(normalized)) {
    for (const raw of normalized.split(' ')) {
      if (!raw || STOP_WORDS.has(raw)) continue;
      tokens.push(stemEnglishTerm(raw));
    }
    return tokens;
  }

  for (const seg of wordSegmenter.segment(normalized)) {
    if (!seg.isWordLike) continue;
    const word = seg.segment.trim();
    if (!word || STOP_WORDS.has(word)) continue;
    if (/^[a-z0-9]+$/.test(word)) {
      tokens.push(stemEnglishTerm(word));
      continue;
    }
    tokens.push(word);
  }
  // Emit overlapping 2-grams over contiguous Han runs so compound Chinese phrases
  // (e.g. "查企微文档" -> "企微", "文档") recall reliably regardless of ICU segmentation.
  for (const match of normalized.matchAll(CJK_RUN_RE)) {
    const chars = Array.from(match[0]);
    if (chars.length < 2) continue;
    for (let i = 0; i < chars.length - 1; i++) {
      const gram = `${chars[i]}${chars[i + 1]}`;
      if (!STOP_WORDS.has(gram)) tokens.push(gram);
    }
  }
  return tokens;
}

// Build fast term -> cluster indices lookup map once at module load.
const TERM_TO_CLUSTERS = new Map<string, number[]>();
const NORMALIZED_CLUSTERS: string[][] = SYNONYM_CLUSTERS.map((cluster, clusterIdx) => {
  const normalizedTerms = new Set<string>();
  for (const entry of cluster) {
    for (const tok of tokenizeBilingual(entry)) {
      normalizedTerms.add(tok);
    }
  }
  const list = [...normalizedTerms];
  for (const tok of list) {
    const existing = TERM_TO_CLUSTERS.get(tok);
    if (existing) existing.push(clusterIdx);
    else TERM_TO_CLUSTERS.set(tok, [clusterIdx]);
  }
  return list;
});

/** Expand query terms with bilingual & domain synonyms (excluding the original terms). */
export function expandQuerySynonyms(terms: Iterable<string>): Set<string> {
  const base = new Set(terms);
  const expanded = new Set<string>();
  for (const term of base) {
    const clusters = TERM_TO_CLUSTERS.get(term);
    if (!clusters) continue;
    for (const idx of clusters) {
      for (const candidate of NORMALIZED_CLUSTERS[idx]!) {
        if (!base.has(candidate)) expanded.add(candidate);
      }
    }
  }
  return expanded;
}

export function normalizeIdentifier(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9_$]+/g, '_').replace(/^_+|_+$/g, '');
}

/** Extract original un-hashed MCP tool name from label (`server/orig_tool`) or description hint. */
export function extractOriginalMcpToolName(tool: Pick<SearchableToolMetadata, 'name' | 'label' | 'description'>): string | undefined {
  if (!tool.name.startsWith('mcp__')) return undefined;
  if (tool.label && tool.label.includes('/')) {
    const afterSlash = tool.label.split('/').slice(1).join('/').trim();
    if (afterSlash) return afterSlash;
  }
  const descMatch = /(?:^|\n)Original MCP tool name:\s*([^\r\n]+)/.exec(tool.description ?? '');
  if (descMatch?.[1]?.trim()) return descMatch[1].trim();
  const segments = tool.name.split('__');
  return segments.length >= 3 ? segments.slice(2).join('__') : undefined;
}

/** Extract canonical MCP server name (without `mcp__` prefix) when a tool belongs to an MCP server. */
export function extractMcpServerName(tool: Pick<SearchableToolMetadata, 'name' | 'label' | 'namespace'>): string | undefined {
  if (tool.namespace?.aliases?.[0]) return tool.namespace.aliases[0];
  if (tool.namespace?.name?.startsWith('mcp__')) return tool.namespace.name.slice('mcp__'.length);
  if (tool.name.startsWith('mcp__')) {
    const rest = tool.name.slice('mcp__'.length);
    const sep = rest.indexOf('__');
    return sep > 0 ? rest.slice(0, sep) : rest;
  }
  if (tool.label?.includes('/')) return tool.label.split('/')[0]?.trim() || undefined;
  return undefined;
}

/** Check whether a tool belongs to the requested server/namespace filter. */
export function matchesServerFilter(tool: SearchableToolMetadata, serverFilter: string): boolean {
  const rawFilter = serverFilter.trim().toLowerCase();
  if (!rawFilter) return true;
  const normalizedFilter = normalizeIdentifier(rawFilter);
  const strippedFilter = normalizedFilter.startsWith('mcp__')
    ? normalizedFilter.slice('mcp__'.length)
    : normalizedFilter;

  const candidates = new Set<string>();
  const addCandidate = (value?: string) => {
    if (!value) return;
    const norm = normalizeIdentifier(value);
    if (!norm) return;
    candidates.add(norm);
    if (norm.startsWith('mcp__')) candidates.add(norm.slice('mcp__'.length));
  };

  addCandidate(tool.namespace?.name);
  for (const alias of tool.namespace?.aliases ?? []) addCandidate(alias);
  addCandidate(extractMcpServerName(tool));

  if (candidates.has(normalizedFilter) || candidates.has(strippedFilter)) return true;

  // Allow prefix/substring match on long plugin server IDs (e.g. "web-clipper" matching "plugin_web_clipper_09c389...").
  if (strippedFilter.length >= 3) {
    for (const candidate of candidates) {
      if (candidate.includes(strippedFilter) || strippedFilter.includes(candidate)) return true;
    }
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveLocalRef(ref: string, root: unknown): unknown {
  if (!ref.startsWith('#/') || !isPlainObject(root)) return undefined;
  let current: unknown = root;
  for (const part of ref.slice(2).split('/')) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isPlainObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

function collectSchemaText(schema: unknown, root: unknown, parts: string[], seen: Set<unknown>, depth = 0): void {
  if (!isPlainObject(schema) || depth > 5 || parts.length > 80) return;
  if (typeof schema.$ref === 'string') {
    const target = resolveLocalRef(schema.$ref, root);
    if (isPlainObject(target) && !seen.has(target)) {
      seen.add(target);
      collectSchemaText(target, root, parts, seen, depth + 1);
    }
  }
  if (typeof schema.description === 'string' && schema.description.trim()) {
    parts.push(schema.description.slice(0, 240));
  }
  if (isPlainObject(schema.properties)) {
    for (const [propName, propSchema] of Object.entries(schema.properties)) {
      parts.push(propName);
      collectSchemaText(propSchema, root, parts, seen, depth + 1);
    }
  }
  if (schema.items) collectSchemaText(schema.items, root, parts, seen, depth + 1);
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const variants = schema[key];
    if (Array.isArray(variants)) {
      for (const variant of variants) collectSchemaText(variant, root, parts, seen, depth + 1);
    }
  }
}

export function computeToolSchemaHash(tool: Pick<SearchableToolMetadata, 'name' | 'label' | 'description' | 'parameters'>): string {
  return createHash('sha256')
    .update(JSON.stringify({
      name: tool.name,
      label: tool.label ?? '',
      description: tool.description ?? '',
      parameters: tool.parameters ?? null,
    }))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Deterministic, zero-latency bilingual synthetic enrichment derived from tool name,
 * original MCP name, description, and schema property names.
 */
export function synthesizeDeterministicToolEnrichment(tool: SearchableToolMetadata): ToolEnrichmentRecord {
  const originalName = extractOriginalMcpToolName(tool);
  const serverName = extractMcpServerName(tool);
  const schemaParts: string[] = [];
  collectSchemaText(tool.parameters, tool.parameters, schemaParts, new Set([tool.parameters]));

  const coreText = [
    tool.name,
    originalName ?? '',
    serverName ?? '',
    tool.description ?? '',
    schemaParts.slice(0, 12).join(' '),
  ].join(' ');

  const baseTerms = new Set(tokenizeBilingual(coreText));
  const synthetic = new Set<string>();
  for (const term of baseTerms) {
    const clusters = TERM_TO_CLUSTERS.get(term);
    if (!clusters) continue;
    for (const idx of clusters) {
      // Pick concise representative terms (both EN & ZH) from matched clusters.
      for (const candidate of NORMALIZED_CLUSTERS[idx]!) {
        if (!baseTerms.has(candidate)) synthetic.add(candidate);
      }
    }
  }

  return {
    schemaHash: computeToolSchemaHash(tool),
    syntheticQueries: [...synthetic].slice(0, 32),
    updatedAt: Date.now(),
  };
}

/**
 * Schema-hash keyed persistent enrichment cache backed by DurableState when the xopc SQLite DB is open,
 * with a clean in-memory fallback for tests or offline runners.
 */
const MAX_ENRICHMENT_MEMORY_ENTRIES = 2_000;

export class McpToolEnrichmentCache {
  private readonly memory = new Map<string, ToolEnrichmentRecord>();
  private readonly durable = new DurableState<ToolEnrichmentRecord>('mcp.tool_enrichment');

  private putMemory(toolName: string, record: ToolEnrichmentRecord): void {
    if (this.memory.size >= MAX_ENRICHMENT_MEMORY_ENTRIES && !this.memory.has(toolName)) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) this.memory.delete(oldest);
    }
    this.memory.set(toolName, record);
  }

  getOrSynthesize(tool: SearchableToolMetadata): ToolEnrichmentRecord {
    const schemaHash = computeToolSchemaHash(tool);
    const cached = this.get(tool.name, schemaHash);
    if (cached) return cached;
    const synthesized = synthesizeDeterministicToolEnrichment(tool);
    this.set(tool.name, synthesized);
    return synthesized;
  }

  get(toolName: string, expectedSchemaHash?: string): ToolEnrichmentRecord | undefined {
    const mem = this.memory.get(toolName);
    if (mem && (!expectedSchemaHash || mem.schemaHash === expectedSchemaHash)) return mem;
    if (!isXopcDatabaseOpen()) return undefined;
    try {
      const persisted = this.durable.get(toolName);
      if (persisted && (!expectedSchemaHash || persisted.schemaHash === expectedSchemaHash)) {
        this.putMemory(toolName, persisted);
        return persisted;
      }
    } catch {
      // Fall back silently if DB is read-only or shutting down.
    }
    return undefined;
  }

  set(toolName: string, record: ToolEnrichmentRecord): void {
    this.putMemory(toolName, record);
    if (!isXopcDatabaseOpen()) return;
    try {
      this.durable.set(toolName, record);
    } catch {
      // Best-effort persistence.
    }
  }

  /** Merge externally computed bilingual summary, synthetic queries, or embedding vector. */
  upsertExternalEnrichment(tool: SearchableToolMetadata, patch: {
    bilingualSummary?: string;
    syntheticQueries?: string[];
    embedding?: number[];
  }): ToolEnrichmentRecord {
    const base = this.getOrSynthesize(tool);
    const mergedQueries = [...new Set([...(patch.syntheticQueries ?? []), ...base.syntheticQueries])].slice(0, 48);
    const next: ToolEnrichmentRecord = {
      schemaHash: base.schemaHash,
      bilingualSummary: patch.bilingualSummary ?? base.bilingualSummary,
      syntheticQueries: mergedQueries,
      embedding: patch.embedding ?? base.embedding,
      updatedAt: Date.now(),
    };
    this.set(tool.name, next);
    return next;
  }
}

export const defaultMcpToolEnrichmentCache = new McpToolEnrichmentCache();

function exactIdentifiers(text: string): string[] {
  const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.filter(word => /\p{L}/u.test(word) && /\p{N}/u.test(word));
}

function isExactNameMatch(exactQuery: string, tool: SearchableToolMetadata): boolean {
  if (!exactQuery) return false;
  const normalizedName = normalizeIdentifier(tool.name);
  if (normalizedName === exactQuery || normalizedName.endsWith(`__${exactQuery}`)) return true;
  const original = extractOriginalMcpToolName(tool);
  if (original) {
    const normalizedOrig = normalizeIdentifier(original);
    if (normalizedOrig === exactQuery) return true;
    const server = extractMcpServerName(tool);
    if (server && normalizeIdentifier(`${server}__${original}`) === exactQuery) return true;
  }
  return false;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

type IndexedToolDoc = {
  tool: SearchableToolMetadata;
  nameTerms: Set<string>;
  localNameTerms: string[];
  descCounts: Map<string, number>;
  descLength: number;
  enrichmentTerms: Set<string>;
  schemaCounts: Map<string, number>;
  schemaLength: number;
  namespaceTerms: Set<string>;
  embedding?: number[];
  identifierSet: Set<string>;
};

function countTerms(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

function indexTool(tool: SearchableToolMetadata, cache: McpToolEnrichmentCache): IndexedToolDoc {
  const originalName = extractOriginalMcpToolName(tool);
  const serverName = extractMcpServerName(tool);
  const nameTokens = [
    ...tokenizeBilingual(tool.name),
    ...(originalName ? tokenizeBilingual(originalName) : []),
  ];
  const segments = tool.name.split('__');
  const localRaw = originalName ?? segments[segments.length - 1] ?? tool.name;
  const localNameTerms = [...new Set(tokenizeBilingual(localRaw))];

  const descTokens = tokenizeBilingual(tool.description ?? '');
  const descCounts = countTerms(descTokens);

  const schemaParts: string[] = [];
  collectSchemaText(tool.parameters, tool.parameters, schemaParts, new Set([tool.parameters]));
  const schemaTokens = tokenizeBilingual(schemaParts.join(' '));
  const schemaCounts = countTerms(schemaTokens);

  const enrichment = cache.getOrSynthesize(tool);
  const enrichmentTokens = tokenizeBilingual([
    enrichment.bilingualSummary ?? '',
    ...enrichment.syntheticQueries,
  ].join(' '));

  const namespaceText = [
    tool.namespace?.name ?? '',
    ...(tool.namespace?.aliases ?? []),
    serverName ?? '',
    tool.namespace?.description ?? '',
    tool.namespace?.instructions ?? '',
  ].join(' ');

  return {
    tool,
    nameTerms: new Set(nameTokens),
    localNameTerms,
    descCounts,
    descLength: descTokens.length,
    enrichmentTerms: new Set(enrichmentTokens),
    schemaCounts,
    schemaLength: schemaTokens.length,
    namespaceTerms: new Set(tokenizeBilingual(namespaceText)),
    embedding: enrichment.embedding,
    identifierSet: new Set(exactIdentifiers(`${tool.name} ${originalName ?? ''} ${tool.description ?? ''}`)),
  };
}

const indexedDocCache = new WeakMap<SearchableToolMetadata, { cache: McpToolEnrichmentCache; updatedAt: number; doc: IndexedToolDoc }>();

function getOrIndexTool(tool: SearchableToolMetadata, cache: McpToolEnrichmentCache): IndexedToolDoc {
  const existing = indexedDocCache.get(tool);
  if (existing && existing.cache === cache) {
    const current = cache.get(tool.name);
    if (!current || current.updatedAt === existing.updatedAt) {
      return existing.doc;
    }
  }
  const doc = indexTool(tool, cache);
  const record = cache.get(tool.name);
  indexedDocCache.set(tool, { cache, updatedAt: record?.updatedAt ?? 0, doc });
  return doc;
}

const NAME_WEIGHT = 3.5;
const DESC_WEIGHT = 1.6;
const ENRICHMENT_WEIGHT = 1.25;
const SCHEMA_WEIGHT = 0.7;
const NAMESPACE_WEIGHT = 0.65;
const SYNONYM_DISCOUNT = 0.55;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const RRF_K = 60;

export type HybridRankOptions = {
  limit: number;
  server?: string;
  queryEmbedding?: readonly number[];
  enrichmentCache?: McpToolEnrichmentCache;
};

/**
 * Multi-field BM25 + bilingual synonym expansion + optional vector RRF ranker.
 * Replaces rigid coverage-cliff ranking with smooth coverage weighting, elevated original
 * MCP names, server/namespace scoping, and cross-lingual recall.
 */
export function rankToolsHybrid(
  query: string,
  tools: readonly SearchableToolMetadata[],
  options: HybridRankOptions,
): RankedToolMatch[] {
  const { limit, server, queryEmbedding } = options;
  if (limit <= 0 || tools.length === 0) return [];

  const scoped = server ? tools.filter(tool => matchesServerFilter(tool, server)) : [...tools];
  if (scoped.length === 0) return [];

  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    // Empty query is only meaningful when scoped to a server (browse/list order).
    return scoped
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit)
      .map(tool => ({ name: tool.name, score: 1, exact: false, serverMatched: Boolean(server) }));
  }

  const cache = options.enrichmentCache ?? defaultMcpToolEnrichmentCache;
  const indexed = scoped.map(tool => getOrIndexTool(tool, cache));

  const primaryTerms = new Set(tokenizeBilingual(trimmedQuery));
  const expandedTerms = expandQuerySynonyms(primaryTerms);
  if (primaryTerms.size === 0 && !queryEmbedding?.length) return [];

  const allQueryTerms = new Set([...primaryTerms, ...expandedTerms]);
  const avgDescLen = indexed.reduce((sum, d) => sum + d.descLength, 0) / indexed.length || 1;
  const avgSchemaLen = indexed.reduce((sum, d) => sum + d.schemaLength, 0) / indexed.length || 1;

  const idf = new Map<string, number>();
  for (const term of allQueryTerms) {
    let df = 0;
    for (const doc of indexed) {
      if (
        doc.nameTerms.has(term)
        || doc.descCounts.has(term)
        || doc.enrichmentTerms.has(term)
        || doc.schemaCounts.has(term)
        || doc.namespaceTerms.has(term)
      ) {
        df++;
      }
    }
    idf.set(term, Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5)));
  }

  const exactQuery = normalizeIdentifier(trimmedQuery);
  const queryIdentifiers = new Set(exactIdentifiers(trimmedQuery));
  const fullNameBonus = [...primaryTerms].reduce((sum, term) => sum + (idf.get(term) ?? 0), 0);

  const deviceRoleScore = (tool: SearchableToolMetadata): number =>
    tool.deviceRole === 'source' ? 3 : tool.deviceRole === 'selected' ? 2 : tool.deviceRole === 'other' ? 0 : 1;

  const scored: Array<{
    name: string;
    lexicalScore: number;
    vectorScore: number;
    exact: boolean;
    identifierMatches: number;
    roleScore: number;
    index: number;
  }> = [];

  for (let i = 0; i < indexed.length; i++) {
    const doc = indexed[i]!;
    const descNorm = BM25_K1 * (1 - BM25_B + (BM25_B * doc.descLength) / avgDescLen);
    const schemaNorm = BM25_K1 * (1 - BM25_B + (BM25_B * doc.schemaLength) / avgSchemaLen);

    let score = 0;
    let primaryCovered = 0;
    let directNameOrDescHits = 0;

    const scoreFieldForTerm = (term: string, discount: number): number => {
      const termIdf = idf.get(term) ?? 0;
      if (termIdf === 0) return 0;
      const descCount = doc.descCounts.get(term) ?? 0;
      const schemaCount = doc.schemaCounts.get(term) ?? 0;
      const descPart = descCount > 0 ? DESC_WEIGHT * ((descCount * (BM25_K1 + 1)) / (descCount + descNorm)) : 0;
      const schemaPart = schemaCount > 0 ? SCHEMA_WEIGHT * ((schemaCount * (BM25_K1 + 1)) / (schemaCount + schemaNorm)) : 0;
      const namePart = doc.nameTerms.has(term) ? NAME_WEIGHT : 0;
      const enrichPart = doc.enrichmentTerms.has(term) ? ENRICHMENT_WEIGHT : 0;
      const nsPart = doc.namespaceTerms.has(term) ? NAMESPACE_WEIGHT : 0;
      const total = namePart + descPart + enrichPart + schemaPart + nsPart;
      if (discount === 1 && (namePart > 0 || descPart > 0)) directNameOrDescHits++;
      return termIdf * total * discount;
    };

    for (const term of primaryTerms) {
      const delta = scoreFieldForTerm(term, 1);
      if (delta > 0) {
        primaryCovered++;
        score += delta;
      }
    }

    for (const term of expandedTerms) {
      const delta = scoreFieldForTerm(term, SYNONYM_DISCOUNT);
      if (delta > 0) score += delta;
    }

    // Smooth coverage multiplier instead of rigid cliff sorting.
    if (score > 0 && primaryTerms.size > 1) {
      const coverageRatio = primaryCovered / primaryTerms.size;
      score *= 1 + 0.35 * coverageRatio;
    }
    if (directNameOrDescHits > 0) {
      score += 0.15 * directNameOrDescHits;
    }
    if (doc.localNameTerms.length > 0 && doc.localNameTerms.every(term => primaryTerms.has(term))) {
      score += fullNameBonus;
    }

    const vectorScore = queryEmbedding?.length && doc.embedding?.length
      ? Math.max(0, cosineSimilarity(queryEmbedding, doc.embedding))
      : 0;

    const exact = isExactNameMatch(exactQuery, doc.tool);
    if (!exact && score <= 0 && vectorScore < 0.25) continue;

    let identifierMatches = 0;
    for (const ident of queryIdentifiers) {
      if (doc.identifierSet.has(ident)) identifierMatches++;
    }

    scored.push({
      name: doc.tool.name,
      lexicalScore: score,
      vectorScore,
      exact,
      identifierMatches,
      roleScore: deviceRoleScore(doc.tool),
      index: i,
    });
  }

  if (scored.length === 0) return [];

  // Optional RRF fusion when vector scores are present.
  const hasVector = scored.some(item => item.vectorScore > 0);
  const finalScores = new Map<string, number>();
  if (hasVector) {
    const byLexical = [...scored].sort((a, b) => b.lexicalScore - a.lexicalScore || a.index - b.index);
    const byVector = [...scored].sort((a, b) => b.vectorScore - a.vectorScore || a.index - b.index);
    const lexRank = new Map(byLexical.map((item, idx) => [item.name, idx + 1]));
    const vecRank = new Map(byVector.map((item, idx) => [item.name, idx + 1]));
    for (const item of scored) {
      const rrf = (item.lexicalScore > 0 ? 1 / (RRF_K + lexRank.get(item.name)!) : 0)
        + (item.vectorScore > 0 ? 1 / (RRF_K + vecRank.get(item.name)!) : 0);
      finalScores.set(item.name, rrf);
    }
  } else {
    for (const item of scored) finalScores.set(item.name, item.lexicalScore);
  }

  return scored
    .sort((a, b) =>
      Number(b.exact) - Number(a.exact)
      || b.identifierMatches - a.identifierMatches
      || b.roleScore - a.roleScore
      || (finalScores.get(b.name)! - finalScores.get(a.name)!)
      || a.index - b.index,
    )
    .slice(0, limit)
    .map(item => ({
      name: item.name,
      score: finalScores.get(item.name)!,
      exact: item.exact,
      serverMatched: Boolean(server),
    }));
}

/**
 * Bilingual relevance scorer for external connector tools (CLI / Composio),
 * fixing zero-hit Chinese queries without spaces.
 */
export function scoreExternalToolRelevance(
  hit: { title: string; summary: string; namespace: string },
  query: string,
): number {
  const primary = new Set(tokenizeBilingual(query));
  if (primary.size === 0) return 0;
  const expanded = expandQuerySynonyms(primary);

  const titleLower = hit.title.toLowerCase();
  const titleTerms = new Set(tokenizeBilingual(hit.title));
  const namespaceTerms = new Set(tokenizeBilingual(hit.namespace));
  const summaryTerms = new Set(tokenizeBilingual(hit.summary));
  const haystackLower = `${hit.title} ${hit.summary} ${hit.namespace}`.toLowerCase();

  let score = 0;
  for (const token of primary) {
    if (titleLower === token) score += 8;
    else if (titleTerms.has(token) || titleLower.includes(token)) score += 4;
    else if (namespaceTerms.has(token)) score += 2.5;
    else if (summaryTerms.has(token) || haystackLower.includes(token)) score += 1.5;
  }
  for (const token of expanded) {
    if (titleTerms.has(token)) score += 2;
    else if (namespaceTerms.has(token)) score += 1.25;
    else if (summaryTerms.has(token)) score += 0.75;
  }
  return score;
}

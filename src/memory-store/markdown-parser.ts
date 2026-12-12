import { createHash } from 'node:crypto';
import type {
  MemoryDocFrontmatter,
  MemoryDocKind,
  MemoryEntryOrigin,
  MemoryScopeType,
  ParsedMemoryDoc,
  ParsedMemoryEntry,
  ParsedMemorySection,
} from './types.js';

export const NARRATIVE_SECTION_TITLE = 'AI 眼中的你';
export const HISTORY_SECTION_TITLE = '历史变更';
export const PROFILE_CHAR_BUDGET = 2_500;
export const PROFILE_LINE_BUDGET = 150;
export const INDEX_LINE_BUDGET = 60;

export function todayIsoDate(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function currentMonthSlug(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function normalizeEntryHash(text: string): string {
  return sha256Hex(text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim());
}

export function computeEntryKey(docId: string, sectionTitle: string, cleanText: string): string {
  return sha256Hex(`${docId}\n${sectionTitle.trim()}\n${cleanText.normalize('NFKC').trim()}`).slice(0, 20);
}

export function slugifyDocName(raw: string): string {
  const cleaned = raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|#%]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `doc-${sha256Hex(raw || String(Date.now())).slice(0, 8)}`;
  }
  return cleaned;
}

export function inferKindFromRelPath(relPath: string): MemoryDocKind {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized === 'PROFILE.md') return 'profile';
  if (normalized.startsWith('projects/')) return 'project';
  if (normalized.startsWith('topics/')) return 'topic';
  if (normalized.startsWith('agents/')) return 'agent';
  if (normalized.startsWith('journal/')) return 'journal';
  if (normalized.startsWith('.archive/')) return 'archive';
  return 'topic';
}

export function deriveDocIdFromRelPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized === 'PROFILE.md') return 'profile';
  const stripped = normalized.replace(/\.md$/i, '');
  return stripped.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
}

export function parseScopeString(raw: string | undefined, kind: MemoryDocKind, relPath: string): {
  scope: string;
  scopeType: MemoryScopeType;
  scopeId: string;
} {
  const trimmed = (raw ?? '').trim();
  if (trimmed.startsWith('project:')) {
    const scopeId = trimmed.slice('project:'.length).trim();
    return { scope: `project:${scopeId}`, scopeType: 'project', scopeId };
  }
  if (trimmed.startsWith('agent:')) {
    const scopeId = trimmed.slice('agent:'.length).trim();
    return { scope: `agent:${scopeId}`, scopeType: 'agent', scopeId };
  }
  if (trimmed === 'global') {
    return { scope: 'global', scopeType: 'global', scopeId: '' };
  }
  const baseSlug = relPath.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? '';
  if (kind === 'project') return { scope: `project:${baseSlug}`, scopeType: 'project', scopeId: baseSlug };
  if (kind === 'agent') return { scope: `agent:${baseSlug}`, scopeType: 'agent', scopeId: baseSlug };
  return { scope: 'global', scopeType: 'global', scopeId: '' };
}

function defaultTitleFromRelPath(relPath: string, kind: MemoryDocKind): string {
  if (kind === 'profile') return '关于你';
  const base = relPath.replace(/\\/g, '/').split('/').pop()?.replace(/\.md$/i, '') ?? '记忆笔记';
  if (kind === 'journal') {
    const match = base.match(/^(\d{4})-(\d{2})$/);
    if (match) return `${match[1]}年${Number(match[2])}月`;
  }
  return base;
}

function parseFrontmatterBlock(rawMarkdown: string): {
  fields: Record<string, string>;
  body: string;
  bodyStartLine: number;
} {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { fields: {}, body: normalized, bodyStartLine: 1 };
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx < 0) {
    return { fields: {}, body: normalized, bodyStartLine: 1 };
  }
  const fmRaw = normalized.slice(4, endIdx);
  const afterClose = normalized.slice(endIdx + 4);
  const body = afterClose.startsWith('\n') ? afterClose.slice(1) : afterClose;
  const fmLineCount = normalized.slice(0, endIdx + 4).split('\n').length;
  const fields: Record<string, string> = {};
  for (const line of fmRaw.split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    let value = line.slice(colon + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) fields[key] = value;
  }
  return { fields, body, bodyStartLine: fmLineCount + 1 };
}

function parseOriginLabel(label: string): MemoryEntryOrigin {
  const lower = label.trim().toLowerCase();
  if (lower.includes('明确') || lower.includes('explicit') || lower.includes('告知')) return 'explicit';
  if (lower.includes('验证') || lower.includes('verified')) return 'verified';
  if (lower.includes('手动') || lower.includes('manual')) return 'manual';
  if (lower.includes('迁移') || lower.includes('migrated')) return 'migrated';
  if (lower.includes('习得') || lower.includes('learned') || lower.includes('观察')) return 'learned';
  return 'explicit';
}

export function formatOriginLabel(origin: MemoryEntryOrigin): string {
  switch (origin) {
    case 'explicit': return '明确告知';
    case 'learned': return '对话习得';
    case 'verified': return '验证通过';
    case 'manual': return '手动编辑';
    case 'migrated': return '已迁移';
  }
}

export function parseMemoryEntryLine(
  line: string,
  docId: string,
  sectionTitle: string,
  lineNumber: number,
): ParsedMemoryEntry | null {
  const bulletMatch = line.match(/^\s*[-*]\s+(.*)$/);
  if (!bulletMatch) return null;
  let rest = bulletMatch[1].trim();
  if (!rest) return null;

  let checked: boolean | null = null;
  const taskMatch = rest.match(/^\[( |x|X)\]\s+(.*)$/);
  if (taskMatch) {
    checked = taskMatch[1].toLowerCase() === 'x';
    rest = taskMatch[2].trim();
  }

  let entryDate: string | undefined;
  const dateMatch = rest.match(/^\[(\d{4}-\d{2}-\d{2}(?:\s*(?:→|->|~)\s*\d{4}-\d{2}-\d{2})?)\]\s+(.*)$/);
  if (dateMatch) {
    entryDate = dateMatch[1].slice(0, 10);
    rest = dateMatch[2].trim();
  }

  let pinned = false;
  let isHardRule = false;
  // Parse leading badges such as [置顶] [硬规则] [pinned] [rule]
  for (let i = 0; i < 4; i++) {
    const tagMatch = rest.match(/^\[(置顶|pinned|硬规则|rule)\]\s+(.*)$/i);
    if (!tagMatch) break;
    const tag = tagMatch[1].toLowerCase();
    if (tag === '置顶' || tag === 'pinned') pinned = true;
    if (tag === '硬规则' || tag === 'rule') isHardRule = true;
    rest = tagMatch[2].trim();
  }

  let origin: MemoryEntryOrigin = 'explicit';
  let sourceRef: string | undefined;
  let sourceLabel: string | undefined;

  // Parse trailing provenance annotation: *(明确告知 · [原对话](xopc://chat/...))*
  const metaMatch = rest.match(/^(.*?)\s*\*\((.+)\)\*\s*$/);
  if (metaMatch) {
    rest = metaMatch[1].trim();
    const metaText = metaMatch[2].trim();
    const linkMatch = metaText.match(/\[([^\]]+)\]\(([^)]+)\)/);
    if (linkMatch) {
      sourceLabel = linkMatch[1].trim();
      sourceRef = linkMatch[2].trim();
    }
    origin = parseOriginLabel(metaText);
  }

  const cleanText = rest.trim();
  if (!cleanText) return null;

  return {
    entryKey: computeEntryKey(docId, sectionTitle, cleanText),
    docId,
    sectionTitle,
    lineStart: lineNumber,
    lineEnd: lineNumber,
    entryDate,
    pinned,
    isHardRule,
    checked,
    origin,
    sourceRef,
    sourceLabel,
    rawText: line.trim(),
    cleanText,
    normalizedHash: normalizeEntryHash(cleanText),
  };
}

export function formatMemoryEntryLine(input: {
  content: string;
  date?: string;
  pinned?: boolean;
  isHardRule?: boolean;
  checked?: boolean | null;
  origin?: MemoryEntryOrigin;
  sourceRef?: string;
}): string {
  const parts: string[] = ['-'];
  if (input.checked === false) parts.push('[ ]');
  else if (input.checked === true) parts.push('[x]');
  if (input.date) parts.push(`[${input.date}]`);
  if (input.pinned) parts.push('[置顶]');
  if (input.isHardRule) parts.push('[硬规则]');
  parts.push(input.content.trim().replace(/\s*\n+\s*/g, ' '));

  const metaParts: string[] = [];
  if (input.origin) metaParts.push(formatOriginLabel(input.origin));
  if (input.sourceRef) {
    const label = input.sourceRef.startsWith('xopc://chat/') ? '原对话' : '来源';
    metaParts.push(`[${label}](${input.sourceRef})`);
  }
  if (metaParts.length > 0) {
    parts.push(`*(${metaParts.join(' · ')})*`);
  }
  return parts.join(' ');
}

export function serializeFrontmatter(fm: MemoryDocFrontmatter): string {
  const lines = [
    '---',
    `id: ${fm.id}`,
    `title: ${fm.title}`,
    `kind: ${fm.kind}`,
    `scope: ${fm.scope}`,
  ];
  if (fm.projectId) lines.push(`projectId: ${fm.projectId}`);
  if (fm.summary) lines.push(`summary: ${fm.summary.replace(/\r?\n/g, ' ').trim()}`);
  lines.push(`updated: ${fm.updated}`);
  lines.push('---');
  return lines.join('\n');
}

export function parseMemoryDocument(
  relPath: string,
  rawMarkdown: string,
  updatedAt = Date.now(),
): ParsedMemoryDoc {
  const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const normalizedRaw = rawMarkdown.replace(/\r\n/g, '\n');
  const { fields, body, bodyStartLine } = parseFrontmatterBlock(normalizedRaw);

  const kind = (['profile', 'project', 'topic', 'agent', 'journal', 'archive'].includes(fields.kind ?? '')
    ? fields.kind as MemoryDocKind
    : inferKindFromRelPath(normalizedRel));
  const docId = (fields.id || deriveDocIdFromRelPath(normalizedRel)).trim();
  const title = (fields.title || defaultTitleFromRelPath(normalizedRel, kind)).trim();
  const { scope, scopeType, scopeId } = parseScopeString(fields.scope, kind, normalizedRel);

  const frontmatter: MemoryDocFrontmatter = {
    id: docId,
    title,
    kind,
    scope,
    scopeType,
    scopeId,
    ...(fields.projectId ? { projectId: fields.projectId.trim() } : {}),
    summary: (fields.summary ?? '').trim(),
    updated: (fields.updated || todayIsoDate(updatedAt)).trim(),
  };

  const lines = body.split('\n');
  const sections: ParsedMemorySection[] = [];
  let currentTitle = '通用';
  let currentStart = bodyStartLine;
  let currentLines: string[] = [];
  let seenHeading = false;

  const flushSection = (endLine: number) => {
    const bodyText = currentLines.join('\n').trim();
    if (!seenHeading && !bodyText) return;
    const entries: ParsedMemoryEntry[] = [];
    for (let i = 0; i < currentLines.length; i++) {
      const parsed = parseMemoryEntryLine(currentLines[i], docId, currentTitle, currentStart + i);
      if (parsed) entries.push(parsed);
    }
    sections.push({
      title: currentTitle,
      lineStart: currentStart,
      lineEnd: Math.max(currentStart, endLine),
      bodyText,
      entries,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const headingMatch = line.match(/^##\s+(.+?)\s*$/);
    if (headingMatch) {
      flushSection(bodyStartLine + i - 1);
      seenHeading = true;
      currentTitle = headingMatch[1].trim();
      currentStart = bodyStartLine + i + 1;
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }
  flushSection(bodyStartLine + lines.length - 1);

  const narrativeSection = sections.find(
    (s) => s.title === NARRATIVE_SECTION_TITLE || s.title.toLowerCase() === 'about you',
  );
  const narrativeSummary = narrativeSection?.bodyText.trim() || undefined;

  // Deduplicate entry keys inside the same document by appending line index if identical
  const seenKeys = new Map<string, number>();
  const allEntries: ParsedMemoryEntry[] = [];
  for (const section of sections) {
    for (const entry of section.entries) {
      const count = seenKeys.get(entry.entryKey) ?? 0;
      seenKeys.set(entry.entryKey, count + 1);
      if (count > 0) {
        entry.entryKey = `${entry.entryKey}_${count}`;
      }
      allEntries.push(entry);
    }
  }

  return {
    docId,
    relPath: normalizedRel,
    frontmatter,
    narrativeSummary,
    sections,
    entries: allEntries,
    rawMarkdown: normalizedRaw,
    contentHash: sha256Hex(normalizedRaw),
    lineCount: normalizedRaw.split('\n').length,
    charCount: normalizedRaw.length,
    updatedAt,
  };
}

export function buildDefaultProfileMarkdown(now = Date.now()): string {
  const date = todayIsoDate(now);
  return `${serializeFrontmatter({
    id: 'profile',
    title: '关于你',
    kind: 'profile',
    scope: 'global',
    scopeType: 'global',
    scopeId: '',
    summary: '用户的核心画像、身份背景、长期协作偏好与当前重点目标',
    updated: date,
  })}

## ${NARRATIVE_SECTION_TITLE}
还没有足够的了解。你可以直接在上方输入一句话介绍自己，或在日常对话中告诉助手你的习惯与偏好，这里会自动沉淀为清晰可读的个人画像。

## 身份与背景

## 协作偏好与规则

## 当前重点与目标
`;
}

export function buildNewDocMarkdown(input: {
  id: string;
  title: string;
  kind: MemoryDocKind;
  scope: string;
  scopeType: MemoryScopeType;
  scopeId: string;
  projectId?: string;
  summary?: string;
  sections?: Array<{ title: string; lines?: string[] }>;
  now?: number;
}): string {
  const date = todayIsoDate(input.now);
  const fm = serializeFrontmatter({
    id: input.id,
    title: input.title,
    kind: input.kind,
    scope: input.scope,
    scopeType: input.scopeType,
    scopeId: input.scopeId,
    projectId: input.projectId,
    summary: input.summary ?? '',
    updated: date,
  });
  const defaultSections: Array<{ title: string; lines?: string[] }> = input.sections ?? (
    input.kind === 'project'
      ? [{ title: '决策与规范' }, { title: '踩坑与经验' }, { title: '待办与承诺' }]
      : input.kind === 'journal'
        ? [{ title: date }]
        : [{ title: '核心要点' }]
  );
  const body = defaultSections
    .map((sec) => `## ${sec.title}\n${(sec.lines ?? []).join('\n')}`.trimEnd())
    .join('\n\n');
  return `${fm}\n\n${body}\n`;
}

/**
 * Compute a concise, readable unified diff between two text snapshots.
 */
export function computeUnifiedDiff(before: string, after: string, relPath: string): string {
  const oldLines = before ? before.replace(/\r\n/g, '\n').split('\n') : [];
  const newLines = after ? after.replace(/\r\n/g, '\n').split('\n') : [];

  // Trim common prefix and suffix to keep diff small and fast
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }

  if (start > oldEnd && start > newEnd) {
    return '';
  }

  const contextBefore = oldLines.slice(Math.max(0, start - 2), start);
  const contextAfter = oldLines.slice(oldEnd + 1, Math.min(oldLines.length, oldEnd + 3));
  const removed = oldLines.slice(start, oldEnd + 1);
  const added = newLines.slice(start, newEnd + 1);

  const out: string[] = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${Math.max(1, start - contextBefore.length + 1)},${contextBefore.length + removed.length + contextAfter.length} +${Math.max(1, start - contextBefore.length + 1)},${contextBefore.length + added.length + contextAfter.length} @@`,
  ];
  for (const line of contextBefore) out.push(` ${line}`);
  for (const line of removed) out.push(`-${line}`);
  for (const line of added) out.push(`+${line}`);
  for (const line of contextAfter) out.push(` ${line}`);
  return out.join('\n');
}

/**
 * Update a single frontmatter field or append it cleanly while preserving the rest of the file.
 */
export function updateFrontmatterFields(
  rawMarkdown: string,
  updates: Partial<Record<'title' | 'summary' | 'updated' | 'projectId' | 'scope', string>>,
): string {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return normalized;
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx < 0) return normalized;

  const fmLines = normalized.slice(4, endIdx).split('\n');
  const rest = normalized.slice(endIdx);
  const pending = new Map<string, string>();
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined) pending.set(k, v.replace(/\r?\n/g, ' ').trim());
  }

  const updatedLines = fmLines.map((line) => {
    const colon = line.indexOf(':');
    if (colon <= 0) return line;
    const key = line.slice(0, colon).trim();
    if (pending.has(key)) {
      const val = pending.get(key)!;
      pending.delete(key);
      return `${key}: ${val}`;
    }
    return line;
  });

  for (const [k, v] of pending.entries()) {
    if (v) updatedLines.push(`${k}: ${v}`);
  }

  return `---\n${updatedLines.join('\n')}${rest}`;
}

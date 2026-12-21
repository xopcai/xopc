import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { resolveMemoryDir } from '../config/paths.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/index.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { isMemorySuppressed, memoryFingerprint, suppressMemory } from '../user-context/memory-suppression.js';
import { createLogger } from '../utils/logger.js';
import {
  countRecentRevisions,
  getMemoryRevision,
  insertMemoryRevision,
  listIndexedDocs,
  listMemoryRevisions,
  markRevisionReverted,
  recordEntryFeedback,
  recordRecallUsage,
  removeDocIndex,
  searchMemoryEntries,
  upsertDocIndex,
} from './index-store.js';
import {
  buildDefaultProfileMarkdown,
  buildNewDocMarkdown,
  computeUnifiedDiff,
  currentMonthSlug,
  formatMemoryEntryLine,
  HISTORY_SECTION_TITLE,
  INDEX_LINE_BUDGET,
  NARRATIVE_SECTION_TITLE,
  normalizeEntryHash,
  parseMemoryDocument,
  PROFILE_CHAR_BUDGET,
  slugifyDocName,
  todayIsoDate,
  updateFrontmatterFields,
} from './markdown-parser.js';
import { exportLegacyDbToMarkdownFiles, markLegacyDbMigrationCompleted } from './migrate-from-db.js';
import type {
  IndexedMemoryDoc,
  MemoryDocKind,
  MemoryEntryOrigin,
  MemoryPatchOp,
  MemoryRecallDebugResult,
  MemoryReceipt,
  MemoryRevision,
  MemoryScopeType,
  MemorySearchHit,
  MemoryTreeResponse,
  MemoryWriteMeta,
  ParsedMemoryDoc,
  Tier0ContextSnapshot,
  Tier1RecallItem,
} from './types.js';

const log = createLogger('MemoryFileStore');

const MANAGED_SUBDIRS = ['projects', 'topics', 'agents', 'journal', '.archive'] as const;

let singleton: { rootDir: string; store: MemoryFileStore } | undefined;

export function getMemoryFileStore(overrideRootDir?: string): MemoryFileStore {
  const rootDir = overrideRootDir ?? resolveMemoryDir();
  if (!singleton || singleton.rootDir !== rootDir) {
    singleton?.store.stopWatcher();
    singleton = { rootDir, store: new MemoryFileStore(rootDir) };
  }
  return singleton.store;
}

export function resetMemoryFileStoreForTest(): void {
  singleton?.store.stopWatcher();
  singleton = undefined;
}

export class MemoryFileStore {
  private readonly locks = new Map<string, Promise<unknown>>();
  private watcher?: FSWatcher;
  private watcherTimers = new Map<string, NodeJS.Timeout>();
  private internalWrites = new Map<string, number>();
  private initialized = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly rootDir: string = resolveMemoryDir()) {}

  getMemoryDir(): string {
    return this.rootDir;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors
      }
    }
  }

  private resolveSafePath(relPath: string): string {
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const full = resolve(this.rootDir, cleanRel);
    const rootResolved = resolve(this.rootDir);
    if (full !== rootResolved && !full.startsWith(`${rootResolved}/`) && !full.startsWith(`${rootResolved}\\`)) {
      throw new Error(`Invalid memory path outside root: ${relPath}`);
    }
    // Verify symlink containment on existing target or nearest existing parent directory.
    if (existsSync(rootResolved)) {
      const rootReal = realpathSync(rootResolved);
      let probe = full;
      while (!existsSync(probe)) {
        const parent = dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (existsSync(probe)) {
        const probeReal = realpathSync(probe);
        if (probeReal !== rootReal && !probeReal.startsWith(`${rootReal}/`) && !probeReal.startsWith(`${rootReal}\\`)) {
          throw new Error(`Invalid memory path outside root (symlink escape): ${relPath}`);
        }
      }
    }
    return full;
  }

  private async withFileLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => { release = res; });
    const chained = prev.then(() => next);
    this.locks.set(key, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === chained) {
        this.locks.delete(key);
      }
    }
  }

  private writeFileAtomic(relPath: string, content: string): void {
    const fullPath = this.resolveSafePath(relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    const now = Date.now();
    this.internalWrites.set(relPath, now);
    if (this.internalWrites.size > 128) {
      for (const [k, ts] of this.internalWrites) {
        if (now - ts > 30_000) this.internalWrites.delete(k);
      }
    }
    const tmpPath = `${fullPath}.tmp-${randomUUID().slice(0, 8)}`;
    try {
      writeFileSync(tmpPath, content, 'utf8');
      renameSync(tmpPath, fullPath);
    } catch (err) {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  ensureInitialized(): void {
    if (this.initialized && existsSync(join(this.rootDir, 'PROFILE.md'))) {
      return;
    }
    mkdirSync(this.rootDir, { recursive: true });
    for (const sub of MANAGED_SUBDIRS) {
      mkdirSync(join(this.rootDir, sub), { recursive: true });
    }

    const profilePath = join(this.rootDir, 'PROFILE.md');
    if (!existsSync(profilePath)) {
      const migrated = exportLegacyDbToMarkdownFiles();
      if (migrated.migrated && migrated.filesWritten.length > 0) {
        const batchId = `migrate-${randomUUID().slice(0, 8)}`;
        for (const file of migrated.filesWritten) {
          this.writeFileAtomic(file.relPath, file.content);
          const parsed = parseMemoryDocument(file.relPath, file.content);
          upsertDocIndex(parsed);
          insertMemoryRevision({
            revisionId: randomUUID(),
            batchId,
            docId: parsed.docId,
            relPath: file.relPath,
            docTitle: file.title,
            actor: 'migration',
            action: 'migrate',
            summary: `从旧版数据库迁移「${file.title}」`,
            diffUnified: computeUnifiedDiff('', file.content, file.relPath),
            beforeContent: '',
            afterContent: file.content,
          });
        }
        markLegacyDbMigrationCompleted();
      } else {
        this.writeFileAtomic('PROFILE.md', buildDefaultProfileMarkdown());
      }
    }

    this.reindexAll();
    this.regenerateIndex();
    this.initialized = true;
  }

  private walkMarkdownFiles(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.tmp-')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        this.walkMarkdownFiles(full, out);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const rel = relative(this.rootDir, full).replace(/\\/g, '/');
        if (rel === 'INDEX.md') continue;
        out.push(rel);
      }
    }
    return out;
  }

  reindexAll(): { indexed: number; removed: number } {
    mkdirSync(this.rootDir, { recursive: true });
    const files = this.walkMarkdownFiles(this.rootDir);
    const existingByPath = new Map(
      listIndexedDocs({ includeArchive: true }).map((doc) => [doc.relPath, doc]),
    );
    const seenDocIds = new Set<string>();
    let indexed = 0;

    for (const relPath of files) {
      const fullPath = this.resolveSafePath(relPath);
      const raw = readFileSync(fullPath, 'utf8');
      const mtimeMs = Math.floor(statSync(fullPath).mtimeMs);
      const parsed = parseMemoryDocument(relPath, raw, mtimeMs);
      seenDocIds.add(parsed.docId);
      const prev = existingByPath.get(relPath);
      if (!prev || prev.contentHash !== parsed.contentHash || prev.docId !== parsed.docId) {
        upsertDocIndex(parsed);
        indexed++;
      }
    }

    let removed = 0;
    for (const doc of existingByPath.values()) {
      if (!seenDocIds.has(doc.docId)) {
        removeDocIndex(doc.docId);
        removed++;
      }
    }
    return { indexed, removed };
  }

  regenerateIndex(): string {
    const docs = listIndexedDocs({ includeArchive: false });
    const projects = docs.filter((d) => d.kind === 'project');
    const topics = docs.filter((d) => d.kind === 'topic');
    const agents = docs.filter((d) => d.kind === 'agent');
    const journals = docs.filter((d) => d.kind === 'journal').slice(0, 3);

    const lines: string[] = ['# Memory Index (Auto-generated)', ''];

    if (projects.length) {
      lines.push('## Projects');
      for (const doc of projects.slice(0, 18)) {
        const summary = doc.summary || `${doc.title}（${doc.entryCount} 条记录）`;
        lines.push(`- \`${doc.relPath}\` [${doc.scopeType}:${doc.scopeId}] (id=${doc.docId}, updated ${todayIsoDate(doc.updatedAt)}): ${summary}`);
      }
      lines.push('');
    }
    if (topics.length) {
      lines.push('## Topics');
      for (const doc of topics.slice(0, 18)) {
        const summary = doc.summary || `${doc.title}（${doc.entryCount} 条记录）`;
        lines.push(`- \`${doc.relPath}\` [global] (id=${doc.docId}, updated ${todayIsoDate(doc.updatedAt)}): ${summary}`);
      }
      lines.push('');
    }
    if (agents.length) {
      lines.push('## Agents');
      for (const doc of agents.slice(0, 8)) {
        const summary = doc.summary || `${doc.title}（${doc.entryCount} 条记录）`;
        lines.push(`- \`${doc.relPath}\` [agent:${doc.scopeId}] (id=${doc.docId}, updated ${todayIsoDate(doc.updatedAt)}): ${summary}`);
      }
      lines.push('');
    }
    if (journals.length) {
      lines.push('## Recent Journal');
      for (const doc of journals) {
        lines.push(`- \`${doc.relPath}\` (id=${doc.docId}, ${doc.entryCount} entries, updated ${todayIsoDate(doc.updatedAt)})`);
      }
      lines.push('');
    }

    const trimmed = lines.slice(0, INDEX_LINE_BUDGET).join('\n').trimEnd() + '\n';
    this.writeFileAtomic('INDEX.md', trimmed);
    return trimmed;
  }

  readIndex(): string {
    this.ensureInitialized();
    const indexPath = this.resolveSafePath('INDEX.md');
    if (!existsSync(indexPath)) return this.regenerateIndex();
    return readFileSync(indexPath, 'utf8');
  }

  listDocs(options?: { includeArchive?: boolean }): IndexedMemoryDoc[] {
    this.ensureInitialized();
    return listIndexedDocs({ includeArchive: options?.includeArchive });
  }

  getTree(): MemoryTreeResponse {
    this.ensureInitialized();
    const docs = listIndexedDocs({ includeArchive: true });
    const profile = docs.find((d) => d.kind === 'profile') ?? null;
    const projects = docs.filter((d) => d.kind === 'project');
    const topics = docs.filter((d) => d.kind === 'topic');
    const agents = docs.filter((d) => d.kind === 'agent');
    const journals = docs.filter((d) => d.kind === 'journal').sort((a, b) => b.relPath.localeCompare(a.relPath));
    const archives = docs.filter((d) => d.kind === 'archive');
    const totalEntries = docs.filter((d) => d.kind !== 'archive').reduce((sum, d) => sum + d.entryCount, 0);
    const recentRevisionCount = countRecentRevisions(Date.now() - 7 * 86_400_000);

    return {
      memoryDir: this.rootDir,
      profile,
      projects,
      topics,
      agents,
      journals,
      archives,
      recentRevisionCount,
      totalEntries,
      profileCharLimit: PROFILE_CHAR_BUDGET,
    };
  }

  readDoc(docId: string): ParsedMemoryDoc | undefined {
    this.ensureInitialized();
    const indexed = listIndexedDocs({ includeArchive: true }).find(
      (d) => d.docId === docId || d.relPath === docId || d.relPath === `${docId}.md`,
    );
    const relPath = indexed?.relPath ?? (docId === 'profile' ? 'PROFILE.md' : undefined);
    if (!relPath) return undefined;
    const fullPath = this.resolveSafePath(relPath);
    if (!existsSync(fullPath)) return undefined;
    const raw = readFileSync(fullPath, 'utf8');
    const mtimeMs = Math.floor(statSync(fullPath).mtimeMs);
    return parseMemoryDocument(relPath, raw, mtimeMs);
  }

  readDocByPath(relPath: string): ParsedMemoryDoc | undefined {
    this.ensureInitialized();
    const fullPath = this.resolveSafePath(relPath);
    if (!existsSync(fullPath)) return undefined;
    const raw = readFileSync(fullPath, 'utf8');
    const mtimeMs = Math.floor(statSync(fullPath).mtimeMs);
    return parseMemoryDocument(relPath, raw, mtimeMs);
  }

  readProfile(): ParsedMemoryDoc {
    this.ensureInitialized();
    const doc = this.readDoc('profile');
    if (doc) return doc;
    const raw = buildDefaultProfileMarkdown();
    this.writeFileAtomic('PROFILE.md', raw);
    const parsed = parseMemoryDocument('PROFILE.md', raw);
    upsertDocIndex(parsed);
    return parsed;
  }

  resolveTargetDocPath(target: string): { relPath: string; kind: MemoryDocKind; title: string; scopeType: MemoryScopeType; scopeId: string } {
    const trimmed = target.trim();
    if (!trimmed || trimmed === 'profile' || trimmed === 'PROFILE.md') {
      return { relPath: 'PROFILE.md', kind: 'profile', title: '关于你', scopeType: 'global', scopeId: '' };
    }
    if (trimmed === 'journal') {
      const month = currentMonthSlug();
      return {
        relPath: `journal/${month}.md`,
        kind: 'journal',
        title: `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月`,
        scopeType: 'global',
        scopeId: '',
      };
    }
    if (trimmed.startsWith('project:')) {
      const rawName = trimmed.slice('project:'.length).trim();
      const slug = slugifyDocName(rawName);
      return { relPath: `projects/${slug}.md`, kind: 'project', title: rawName || slug, scopeType: 'project', scopeId: slug };
    }
    if (trimmed.startsWith('topic:')) {
      const rawName = trimmed.slice('topic:'.length).trim();
      const slug = slugifyDocName(rawName);
      return { relPath: `topics/${slug}.md`, kind: 'topic', title: rawName || slug, scopeType: 'global', scopeId: '' };
    }
    if (trimmed.startsWith('agent:')) {
      const rawName = trimmed.slice('agent:'.length).trim();
      const slug = slugifyDocName(rawName);
      return { relPath: `agents/${slug}.md`, kind: 'agent', title: `${rawName} 笔记`, scopeType: 'agent', scopeId: rawName || slug };
    }
    // Check existing docId or relPath
    const existing = listIndexedDocs({ includeArchive: true }).find(
      (d) => d.docId === trimmed || d.relPath === trimmed,
    );
    if (existing) {
      return {
        relPath: existing.relPath,
        kind: existing.kind,
        title: existing.title,
        scopeType: existing.scopeType,
        scopeId: existing.scopeId,
      };
    }
    const slug = slugifyDocName(trimmed);
    return { relPath: `topics/${slug}.md`, kind: 'topic', title: trimmed, scopeType: 'global', scopeId: '' };
  }

  async createDoc(
    input: {
      kind: Exclude<MemoryDocKind, 'profile' | 'archive'>;
      title: string;
      slug?: string;
      projectId?: string;
      agentId?: string;
      summary?: string;
      sections?: Array<{ title: string; lines?: string[] }>;
    },
    meta: MemoryWriteMeta = { actor: 'user' },
  ): Promise<ParsedMemoryDoc> {
    this.ensureInitialized();
    const slug = slugifyDocName(input.slug || input.agentId || input.title);
    const folder = input.kind === 'project'
      ? 'projects'
      : input.kind === 'agent'
        ? 'agents'
        : input.kind === 'journal'
          ? 'journal'
          : 'topics';
    const relPath = `${folder}/${slug}.md`;

    return this.withFileLock(relPath, () => {
      const fullPath = this.resolveSafePath(relPath);
      if (existsSync(fullPath)) {
        return parseMemoryDocument(relPath, readFileSync(fullPath, 'utf8'), Math.floor(statSync(fullPath).mtimeMs));
      }
      const scopeType: MemoryScopeType = input.kind === 'project' ? 'project' : input.kind === 'agent' ? 'agent' : 'global';
      const scopeId = input.kind === 'project' ? (input.projectId || slug) : input.kind === 'agent' ? (input.agentId || slug) : '';
      const scope = scopeType === 'global' ? 'global' : `${scopeType}:${scopeId}`;
      const docId = `${input.kind}-${slug}`;
      const raw = buildNewDocMarkdown({
        id: docId,
        title: input.title.trim() || slug,
        kind: input.kind,
        scope,
        scopeType,
        scopeId,
        projectId: input.projectId,
        summary: input.summary ?? '',
        sections: input.sections,
      });
      this.writeFileAtomic(relPath, raw);
      const parsed = parseMemoryDocument(relPath, raw);
      upsertDocIndex(parsed);
      this.regenerateIndex();
      insertMemoryRevision({
        revisionId: randomUUID(),
        batchId: meta.batchId ?? randomUUID(),
        docId: parsed.docId,
        relPath,
        docTitle: parsed.frontmatter.title,
        actor: meta.actor,
        action: 'create',
        summary: meta.reason || `创建记忆文档「${parsed.frontmatter.title}」`,
        diffUnified: computeUnifiedDiff('', raw, relPath),
        beforeContent: '',
        afterContent: raw,
      });
      this.emitChange();
      return parsed;
    });
  }

  async patchTarget(
    target: string,
    op: MemoryPatchOp,
    meta: MemoryWriteMeta,
  ): Promise<MemoryReceipt> {
    this.ensureInitialized();
    const resolved = this.resolveTargetDocPath(target);
    const docId = await this.withFileLock(resolved.relPath, () => {
      const fullPath = this.resolveSafePath(resolved.relPath);
      if (!existsSync(fullPath)) {
        if (resolved.kind === 'profile') {
          const raw = buildDefaultProfileMarkdown();
          this.writeFileAtomic('PROFILE.md', raw);
          const parsed = parseMemoryDocument('PROFILE.md', raw);
          upsertDocIndex(parsed);
          this.regenerateIndex();
          return parsed.docId;
        }
        const kind = resolved.kind === 'archive' ? 'topic' : resolved.kind;
        const slug = slugifyDocName(
          resolved.relPath.split('/').pop()?.replace(/\.md$/i, '') || resolved.scopeId || resolved.title,
        );
        const scopeType: MemoryScopeType = kind === 'project' ? 'project' : kind === 'agent' ? 'agent' : 'global';
        const scopeId = kind === 'project' ? (resolved.scopeId || slug) : kind === 'agent' ? (resolved.scopeId || slug) : '';
        const scope = scopeType === 'global' ? 'global' : `${scopeType}:${scopeId}`;
        const raw = buildNewDocMarkdown({
          id: `${kind}-${slug}`,
          title: resolved.title.trim() || slug,
          kind,
          scope,
          scopeType,
          scopeId,
          ...(kind === 'project' ? { projectId: resolved.scopeId } : {}),
          summary: '',
        });
        this.writeFileAtomic(resolved.relPath, raw);
        const parsed = parseMemoryDocument(resolved.relPath, raw);
        upsertDocIndex(parsed);
        this.regenerateIndex();
        insertMemoryRevision({
          revisionId: randomUUID(),
          batchId: meta.batchId ?? randomUUID(),
          docId: parsed.docId,
          relPath: resolved.relPath,
          docTitle: parsed.frontmatter.title,
          actor: meta.actor,
          action: 'create',
          summary: meta.reason || `自动创建「${parsed.frontmatter.title}」`,
          diffUnified: computeUnifiedDiff('', raw, resolved.relPath),
          beforeContent: '',
          afterContent: raw,
        });
        this.emitChange();
        return parsed.docId;
      }
      return parseMemoryDocument(resolved.relPath, readFileSync(fullPath, 'utf8')).docId;
    });
    return this.patchDoc(docId, op, meta);
  }

  async patchDoc(
    docId: string,
    op: MemoryPatchOp,
    meta: MemoryWriteMeta,
  ): Promise<MemoryReceipt> {
    this.ensureInitialized();
    const existing = this.readDoc(docId);
    if (!existing) {
      throw new Error(`Memory document not found: ${docId}`);
    }

    return this.withFileLock(existing.relPath, () => {
      const currentRaw = readFileSync(this.resolveSafePath(existing.relPath), 'utf8').replace(/\r\n/g, '\n');
      const currentDoc = parseMemoryDocument(existing.relPath, currentRaw);
      const now = Date.now();
      const today = op.date ?? todayIsoDate(now);
      const sourceRef = op.sourceRef ?? (meta.conversationId ? `xopc://chat/${meta.conversationId}` : undefined);

      // Check suppression for automatic learning additions
      if ((op.action === 'add' || op.action === 'replace') && op.content && !meta.skipSuppressionCheck && meta.actor !== 'user') {
        const fp = memoryFingerprint(['memory_v2', op.content]);
        if (isXopcDatabaseOpen() && isMemorySuppressed(getSqliteDatabase(), [fp])) {
          return {
            status: 'suppressed',
            docId: currentDoc.docId,
            docTitle: currentDoc.frontmatter.title,
            relPath: currentDoc.relPath,
            scopeType: currentDoc.frontmatter.scopeType,
            scopeId: currentDoc.frontmatter.scopeId,
            section: op.section,
            action: op.action,
            summary: '该内容已被用户明确遗忘，已阻止重新写入',
          };
        }
      }

      let nextRaw = currentRaw;
      let previousContent: string | undefined;
      let newContent: string | undefined;
      let receiptStatus: MemoryReceipt['status'] = 'updated';
      let summary = meta.reason ?? '';
      let targetSection = op.section?.trim();

      if (op.action === 'update_meta') {
        nextRaw = updateFrontmatterFields(currentRaw, {
          ...(op.title !== undefined ? { title: op.title } : {}),
          ...(op.summary !== undefined ? { summary: op.summary } : {}),
          ...(op.projectId !== undefined ? { projectId: op.projectId } : {}),
          updated: today,
        });
        summary = summary || `更新「${currentDoc.frontmatter.title}」元信息`;
      } else if (op.action === 'set_summary') {
        const text = (op.content ?? '').trim();
        previousContent = currentDoc.narrativeSummary;
        newContent = text;
        nextRaw = replaceSectionBody(currentRaw, NARRATIVE_SECTION_TITLE, text);
        nextRaw = updateFrontmatterFields(nextRaw, { updated: today });
        targetSection = NARRATIVE_SECTION_TITLE;
        summary = summary || '更新「AI 眼中的你」个人摘要';
      } else if (op.action === 'add') {
        const content = (op.content ?? '').trim();
        if (!content) {
          return this.noopReceipt(currentDoc, op, '内容为空，跳过写入');
        }
        const sectionTitle = targetSection
          || (currentDoc.frontmatter.kind === 'journal'
            ? today
            : currentDoc.sections.find((s) => s.title !== NARRATIVE_SECTION_TITLE)?.title ?? '核心要点');
        targetSection = sectionTitle;

        // Exact normalized dedup inside the same document
        const normHash = normalizeEntryHash(content);
        const duplicate = currentDoc.entries.find((e) => e.normalizedHash === normHash);
        if (duplicate) {
          return this.noopReceipt(currentDoc, op, '已存在相同记忆，无需重复写入');
        }

        const origin: MemoryEntryOrigin = op.origin
          ?? (meta.actor === 'user' ? 'explicit' : meta.actor === 'agent_tool' ? 'explicit' : 'learned');
        const formattedLine = formatMemoryEntryLine({
          content,
          date: today,
          pinned: op.pinned,
          isHardRule: op.isHardRule,
          checked: op.checked,
          origin,
          sourceRef,
        });
        nextRaw = appendLineToSection(currentRaw, sectionTitle, formattedLine, currentDoc.frontmatter.kind === 'journal');
        nextRaw = updateFrontmatterFields(nextRaw, { updated: today });
        newContent = content;
        receiptStatus = 'saved';
        summary = summary || `在「${currentDoc.frontmatter.title} · ${sectionTitle}」新增：${content.slice(0, 60)}`;
      } else {
        // Entry-targeting actions: replace | remove | toggle_pin | toggle_check
        const targetEntry = findTargetEntry(currentDoc, op.entryKey, op.match);
        if (!targetEntry) {
          return this.noopReceipt(currentDoc, op, '未找到匹配的历史条目');
        }
        targetSection = targetEntry.sectionTitle;
        previousContent = targetEntry.cleanText;
        const lines = currentRaw.split('\n');
        const idx = targetEntry.lineStart - 1;
        if (idx < 0 || idx >= lines.length) {
          return this.noopReceipt(currentDoc, op, '定位条目行号失败');
        }

        if (op.action === 'remove') {
          lines.splice(idx, 1);
          nextRaw = updateFrontmatterFields(lines.join('\n'), { updated: today });
          receiptStatus = 'removed';
          summary = summary || `遗忘并移除：${targetEntry.cleanText.slice(0, 60)}`;
          if ((meta.actor === 'user' || meta.actor === 'agent_tool') && isXopcDatabaseOpen()) {
            suppressMemory(getSqliteDatabase(), [memoryFingerprint(['memory_v2', targetEntry.cleanText])], now);
          }
        } else if (op.action === 'replace') {
          const replacement = (op.content ?? '').trim();
          if (!replacement) {
            return this.noopReceipt(currentDoc, op, '替换内容为空');
          }
          const updatedLine = formatMemoryEntryLine({
            content: replacement,
            date: today,
            pinned: op.pinned ?? targetEntry.pinned,
            isHardRule: op.isHardRule ?? targetEntry.isHardRule,
            checked: op.checked !== undefined ? op.checked : targetEntry.checked,
            origin: op.origin ?? (meta.actor === 'user' ? 'explicit' : targetEntry.origin),
            sourceRef: sourceRef ?? targetEntry.sourceRef,
          });
          lines[idx] = updatedLine;
          nextRaw = lines.join('\n');
          if (op.recordHistory && targetEntry.cleanText !== replacement) {
            const historyLine = `- ~~[${targetEntry.entryDate ?? today}] ${targetEntry.cleanText}~~ → ${today} 更新`;
            nextRaw = appendLineToSection(nextRaw, HISTORY_SECTION_TITLE, historyLine, false);
          }
          nextRaw = updateFrontmatterFields(nextRaw, { updated: today });
          newContent = replacement;
          receiptStatus = 'updated';
          summary = summary || `修正「${targetEntry.cleanText.slice(0, 30)}」→「${replacement.slice(0, 30)}」`;
        } else if (op.action === 'toggle_pin') {
          const nextPinned = op.pinned !== undefined ? op.pinned : !targetEntry.pinned;
          lines[idx] = formatMemoryEntryLine({
            content: targetEntry.cleanText,
            date: targetEntry.entryDate,
            pinned: nextPinned,
            isHardRule: targetEntry.isHardRule,
            checked: targetEntry.checked,
            origin: targetEntry.origin,
            sourceRef: targetEntry.sourceRef,
          });
          nextRaw = updateFrontmatterFields(lines.join('\n'), { updated: today });
          newContent = targetEntry.cleanText;
          summary = summary || `${nextPinned ? '置顶' : '取消置顶'}：${targetEntry.cleanText.slice(0, 50)}`;
        } else if (op.action === 'toggle_check') {
          const nextChecked = op.checked !== undefined ? op.checked : !(targetEntry.checked ?? false);
          lines[idx] = formatMemoryEntryLine({
            content: targetEntry.cleanText,
            date: targetEntry.entryDate,
            pinned: targetEntry.pinned,
            isHardRule: targetEntry.isHardRule,
            checked: nextChecked,
            origin: targetEntry.origin,
            sourceRef: targetEntry.sourceRef,
          });
          nextRaw = updateFrontmatterFields(lines.join('\n'), { updated: today });
          newContent = targetEntry.cleanText;
          summary = summary || `${nextChecked ? '完成' : '重开'}待办：${targetEntry.cleanText.slice(0, 50)}`;
        }
      }

      if (nextRaw === currentRaw) {
        return this.noopReceipt(currentDoc, op, '内容无变化');
      }

      this.writeFileAtomic(currentDoc.relPath, nextRaw);
      const updatedDoc = parseMemoryDocument(currentDoc.relPath, nextRaw, now);
      upsertDocIndex(updatedDoc, now);
      this.regenerateIndex();

      const revisionId = randomUUID();
      const batchId = meta.batchId ?? revisionId;
      insertMemoryRevision({
        revisionId,
        batchId,
        docId: updatedDoc.docId,
        relPath: updatedDoc.relPath,
        docTitle: updatedDoc.frontmatter.title,
        actor: meta.actor,
        action: op.action === 'remove' ? 'delete' : 'update',
        summary,
        diffUnified: computeUnifiedDiff(currentRaw, nextRaw, updatedDoc.relPath),
        beforeContent: currentRaw,
        afterContent: nextRaw,
        createdAt: now,
      });
      this.emitChange();

      return {
        status: receiptStatus,
        revisionId,
        batchId,
        docId: updatedDoc.docId,
        docTitle: updatedDoc.frontmatter.title,
        relPath: updatedDoc.relPath,
        scopeType: updatedDoc.frontmatter.scopeType,
        scopeId: updatedDoc.frontmatter.scopeId,
        section: targetSection,
        action: op.action,
        summary,
        previousContent,
        newContent,
      };
    });
  }

  async replaceRawDoc(
    docId: string,
    rawMarkdown: string,
    meta: MemoryWriteMeta = { actor: 'user' },
  ): Promise<{ doc: ParsedMemoryDoc; revision?: MemoryRevision }> {
    this.ensureInitialized();
    const existing = this.readDoc(docId);
    if (!existing) throw new Error(`Memory document not found: ${docId}`);

    return this.withFileLock(existing.relPath, () => {
      const normalized = rawMarkdown.replace(/\r\n/g, '\n');
      const currentRaw = readFileSync(this.resolveSafePath(existing.relPath), 'utf8').replace(/\r\n/g, '\n');
      if (normalized === currentRaw) {
        return { doc: existing };
      }
      const now = Date.now();
      const withDate = updateFrontmatterFields(normalized, { updated: todayIsoDate(now) });
      this.writeFileAtomic(existing.relPath, withDate);
      const updatedDoc = parseMemoryDocument(existing.relPath, withDate, now);
      upsertDocIndex(updatedDoc, now);
      this.regenerateIndex();

      const revisionId = randomUUID();
      const revision = insertMemoryRevision({
        revisionId,
        batchId: meta.batchId ?? revisionId,
        docId: updatedDoc.docId,
        relPath: updatedDoc.relPath,
        docTitle: updatedDoc.frontmatter.title,
        actor: meta.actor,
        action: meta.actor === 'dreaming' ? 'consolidate' : 'update',
        summary: meta.reason || `编辑「${updatedDoc.frontmatter.title}」Markdown 原文`,
        diffUnified: computeUnifiedDiff(currentRaw, withDate, updatedDoc.relPath),
        beforeContent: currentRaw,
        afterContent: withDate,
        createdAt: now,
      });
      this.emitChange();
      return { doc: updatedDoc, revision };
    });
  }

  async upsertRawDocByPath(
    relPath: string,
    rawMarkdown: string,
    meta: MemoryWriteMeta = { actor: 'user' },
  ): Promise<{ doc: ParsedMemoryDoc; revision?: MemoryRevision }> {
    this.ensureInitialized();
    const normalizedRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    return this.withFileLock(normalizedRel, () => {
      const fullPath = this.resolveSafePath(normalizedRel);
      const existed = existsSync(fullPath);
      const normalized = rawMarkdown.replace(/\r\n/g, '\n');
      const currentRaw = existed ? readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n') : '';
      if (existed && normalized === currentRaw) {
        return { doc: parseMemoryDocument(normalizedRel, currentRaw) };
      }
      const now = Date.now();
      const withDate = updateFrontmatterFields(normalized, { updated: todayIsoDate(now) });
      this.writeFileAtomic(normalizedRel, withDate);
      const updatedDoc = parseMemoryDocument(normalizedRel, withDate, now);
      upsertDocIndex(updatedDoc, now);
      this.regenerateIndex();

      const revisionId = randomUUID();
      const revision = insertMemoryRevision({
        revisionId,
        batchId: meta.batchId ?? revisionId,
        docId: updatedDoc.docId,
        relPath: updatedDoc.relPath,
        docTitle: updatedDoc.frontmatter.title,
        actor: meta.actor,
        action: existed ? (meta.actor === 'dreaming' ? 'consolidate' : 'update') : 'create',
        summary: meta.reason || `${existed ? '更新' : '创建'}「${updatedDoc.frontmatter.title}」`,
        diffUnified: computeUnifiedDiff(currentRaw, withDate, updatedDoc.relPath),
        beforeContent: currentRaw,
        afterContent: withDate,
        createdAt: now,
      });
      this.emitChange();
      return { doc: updatedDoc, revision };
    });
  }

  async deleteDoc(docId: string, meta: MemoryWriteMeta = { actor: 'user' }): Promise<{ deleted: boolean; revisionId?: string }> {
    this.ensureInitialized();
    const existing = this.readDoc(docId);
    if (!existing) return { deleted: false };
    if (existing.frontmatter.kind === 'profile') {
      throw new Error('Cannot delete PROFILE.md');
    }

    return this.withFileLock(existing.relPath, () => {
      const fullPath = this.resolveSafePath(existing.relPath);
      const before = existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : existing.rawMarkdown;
      if (existsSync(fullPath)) unlinkSync(fullPath);
      removeDocIndex(existing.docId);
      this.regenerateIndex();

      const revisionId = randomUUID();
      insertMemoryRevision({
        revisionId,
        batchId: meta.batchId ?? revisionId,
        docId: existing.docId,
        relPath: existing.relPath,
        docTitle: existing.frontmatter.title,
        actor: meta.actor,
        action: 'delete',
        summary: meta.reason || `删除记忆文档「${existing.frontmatter.title}」`,
        diffUnified: computeUnifiedDiff(before, '', existing.relPath),
        beforeContent: before,
        afterContent: '',
      });
      this.emitChange();
      return { deleted: true, revisionId };
    });
  }

  async revertRevision(revisionId: string): Promise<{ reverted: boolean; docId?: string; newRevisionId?: string }> {
    this.ensureInitialized();
    const rev = getMemoryRevision(revisionId);
    if (!rev) return { reverted: false };
    if (rev.action !== 'create' && rev.beforeContent === undefined) {
      log.warn({ revisionId, relPath: rev.relPath, actor: rev.actor }, 'Refused to revert revision without beforeContent snapshot');
      return { reverted: false };
    }

    return this.withFileLock(rev.relPath, () => {
      const fullPath = this.resolveSafePath(rev.relPath);
      const currentRaw = existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : '';
      const targetContent = rev.beforeContent ?? '';
      const now = Date.now();

      if (!targetContent && rev.action === 'create') {
        if (existsSync(fullPath)) unlinkSync(fullPath);
        removeDocIndex(rev.docId);
      } else {
        this.writeFileAtomic(rev.relPath, targetContent);
        const restoredDoc = parseMemoryDocument(rev.relPath, targetContent, now);
        upsertDocIndex(restoredDoc, now);
      }

      this.regenerateIndex();
      markRevisionReverted(revisionId, now);

      const newRevisionId = randomUUID();
      insertMemoryRevision({
        revisionId: newRevisionId,
        batchId: newRevisionId,
        docId: rev.docId,
        relPath: rev.relPath,
        docTitle: rev.docTitle,
        actor: 'user',
        action: 'revert',
        summary: `还原「${rev.docTitle}」到先前版本`,
        diffUnified: computeUnifiedDiff(currentRaw, targetContent, rev.relPath),
        beforeContent: currentRaw,
        afterContent: targetContent,
        createdAt: now,
      });
      this.emitChange();
      return { reverted: true, docId: rev.docId, newRevisionId };
    });
  }

  listRevisions(options?: { docId?: string; batchId?: string; limit?: number; beforeCreatedAt?: number }): MemoryRevision[] {
    this.ensureInitialized();
    return listMemoryRevisions(options);
  }

  search(
    query: string,
    options?: {
      agentId?: string;
      projectId?: string;
      projectSlug?: string;
      includeArchive?: boolean;
      excludeDocIds?: string[];
      limit?: number;
    },
  ): MemorySearchHit[] {
    this.ensureInitialized();
    return searchMemoryEntries(query, options);
  }

  recordFeedback(entryKey: string, docId: string, feedback: 'helpful' | 'irrelevant'): void {
    recordEntryFeedback(entryKey, docId, feedback);
  }

  /**
   * Tier 0 (KV-cache stable prefix): PROFILE.md + INDEX.md.
   */
  buildTier0PromptContext(options?: { maxProfileChars?: number }): Tier0ContextSnapshot {
    this.ensureInitialized();
    const profile = this.readProfile();
    const indexRaw = this.readIndex();
    const maxChars = options?.maxProfileChars ?? PROFILE_CHAR_BUDGET;

    // Strip frontmatter from PROFILE.md before prompt injection for clean readability & token efficiency
    const bodyOnly = stripFrontmatter(profile.rawMarkdown).trim();
    const clippedProfile = bodyOnly.length > maxChars
      ? `${bodyOnly.slice(0, maxChars - 24)}\n…(truncated)`
      : bodyOnly;

    const indexLines = indexRaw.trim().split('\n');
    const clippedIndex = indexLines.slice(0, INDEX_LINE_BUDGET).join('\n').trim();

    const parts: string[] = [
      '<user_memory_profile>',
      'Use this persistent profile quietly to personalize responses. Do not announce that you read memory unless asked. If the user explicitly asks to remember, correct, or forget something, call `memory_write` immediately.',
      '',
      clippedProfile,
    ];

    if (clippedIndex && clippedIndex.split('\n').length > 2) {
      parts.push(
        '',
        '## Available Memory Topics & Projects (Read on demand via `memory_read` when semantically relevant)',
        clippedIndex,
      );
    }
    parts.push('</user_memory_profile>');

    return {
      rendered: parts.join('\n'),
      profileChars: clippedProfile.length,
      indexLines: indexLines.length,
      docIds: [profile.docId],
    };
  }

  /**
   * Tier 1 (Per-turn dynamic recall): bound project doc + agent doc + recent journal + FTS5 top hits.
   */
  buildTier1RecallContext(options: {
    query: string;
    agentId?: string;
    projectId?: string;
    projectSlug?: string;
    maxChars?: number;
    maxSearchHits?: number;
    recordUsage?: boolean;
  }): { items: Tier1RecallItem[]; searchHits: MemorySearchHit[]; rendered: string } {
    this.ensureInitialized();
    const maxChars = options.maxChars ?? 3_200;
    const items: Tier1RecallItem[] = [];
    const loadedDocIds = new Set<string>(['profile']);
    const docs = listIndexedDocs({ includeArchive: false });

    // 1. Auto-preload bound project document if present
    if (options.projectId || options.projectSlug) {
      const projectDocMeta = docs.find(
        (d) => d.kind === 'project'
          && ((options.projectId && (d.projectId === options.projectId || d.scopeId === options.projectId))
            || (options.projectSlug && d.scopeId === options.projectSlug)),
      );
      if (projectDocMeta) {
        const parsed = this.readDoc(projectDocMeta.docId);
        if (parsed) {
          loadedDocIds.add(parsed.docId);
          for (const entry of parsed.entries.slice(0, 8)) {
            if (entry.sectionTitle === HISTORY_SECTION_TITLE) continue;
            items.push({
              id: `P:${entry.entryKey}`,
              entryKey: entry.entryKey,
              docId: parsed.docId,
              docTitle: parsed.frontmatter.title,
              docKind: 'project',
              relPath: parsed.relPath,
              sectionTitle: entry.sectionTitle,
              entryDate: entry.entryDate,
              origin: entry.origin,
              sourceRef: entry.sourceRef,
              text: entry.cleanText,
              score: 1.0,
              reason: 'bound_project',
            });
          }
        }
      }
    }

    // 2. Auto-preload agent-specific memory doc if present
    if (options.agentId) {
      const agentDocMeta = docs.find((d) => d.kind === 'agent' && d.scopeId === options.agentId);
      if (agentDocMeta) {
        const parsed = this.readDoc(agentDocMeta.docId);
        if (parsed) {
          loadedDocIds.add(parsed.docId);
          for (const entry of parsed.entries.slice(0, 4)) {
            items.push({
              id: `A:${entry.entryKey}`,
              entryKey: entry.entryKey,
              docId: parsed.docId,
              docTitle: parsed.frontmatter.title,
              docKind: 'agent',
              relPath: parsed.relPath,
              sectionTitle: entry.sectionTitle,
              entryDate: entry.entryDate,
              origin: entry.origin,
              sourceRef: entry.sourceRef,
              text: entry.cleanText,
              score: 0.9,
              reason: 'agent_doc',
            });
          }
        }
      }
    }

    // 3. FTS5 shadow index search across all remaining eligible documents (BM25 + decay + recall frequency + feedback)
    const searchHits = options.query.trim()
      ? searchMemoryEntries(options.query, {
          agentId: options.agentId,
          projectId: options.projectId,
          projectSlug: options.projectSlug,
          excludeDocIds: [...loadedDocIds],
          limit: options.maxSearchHits ?? 6,
        })
      : [];

    for (const hit of searchHits) {
      items.push({
        id: `M:${hit.entryKey}`,
        entryKey: hit.entryKey,
        docId: hit.docId,
        docTitle: hit.docTitle,
        docKind: hit.docKind,
        relPath: hit.relPath,
        sectionTitle: hit.sectionTitle,
        entryDate: hit.entryDate,
        origin: hit.origin,
        sourceRef: hit.sourceRef,
        text: hit.cleanText,
        score: hit.finalScore,
        reason: 'fts_search',
      });
    }

    // 4. Continuity: recent journal entries from the last 7 days (up to 3 if space remains)
    const latestJournal = docs
      .filter((d) => d.kind === 'journal')
      .sort((a, b) => b.relPath.localeCompare(a.relPath))[0];
    if (latestJournal) {
      const parsed = this.readDoc(latestJournal.docId);
      if (parsed) {
        const sevenDaysAgo = todayIsoDate(Date.now() - 7 * 86_400_000);
        const existingKeys = new Set(items.map((i) => i.entryKey));
        const recentEntries = parsed.entries
          .filter((e) => (!e.entryDate || e.entryDate >= sevenDaysAgo) && !existingKeys.has(e.entryKey))
          .slice(0, 3);
        for (const entry of recentEntries) {
          items.push({
            id: `J:${entry.entryKey}`,
            entryKey: entry.entryKey,
            docId: parsed.docId,
            docTitle: parsed.frontmatter.title,
            docKind: 'journal',
            relPath: parsed.relPath,
            sectionTitle: entry.sectionTitle,
            entryDate: entry.entryDate,
            origin: entry.origin,
            sourceRef: entry.sourceRef,
            text: entry.cleanText,
            score: 0.45,
            reason: 'recent_journal',
          });
        }
      }
    }

    if (items.length === 0) {
      return { items: [], searchHits, rendered: '' };
    }

    // Sort chronologically (oldest → newest) so newer entries naturally supersede older ones (LongMemEval best practice)
    const sorted = [...items].sort((a, b) => (a.entryDate ?? '0000-00-00').localeCompare(b.entryDate ?? '0000-00-00'));

    const header = '<recalled_memory>\nRelevant notes recalled for this turn (ordered chronologically; newer entries supersede older ones on the same topic):';
    const footer = '</recalled_memory>';
    const kept: Tier1RecallItem[] = [];
    const lines: string[] = [header];
    let usedChars = header.length + footer.length + 2;

    for (const item of sorted) {
      const datePrefix = item.entryDate ? `[${item.entryDate}] ` : '';
      const line = `- ${datePrefix}(${item.docTitle} · ${item.sectionTitle}) ${item.text}`;
      if (usedChars + line.length + 1 > maxChars) break;
      lines.push(line);
      usedChars += line.length + 1;
      kept.push(item);
    }

    if (kept.length === 0) {
      return { items: [], searchHits, rendered: '' };
    }

    lines.push(footer);
    if (options.recordUsage !== false) {
      recordRecallUsage(
        kept.filter((i): i is Tier1RecallItem & { entryKey: string } => Boolean(i.entryKey))
          .map((i) => ({ entryKey: i.entryKey, docId: i.docId })),
      );
    }

    return { items: kept, searchHits, rendered: lines.join('\n') };
  }

  debugRecall(options: { query: string; agentId?: string; projectId?: string; projectSlug?: string }): MemoryRecallDebugResult {
    const tier0 = this.buildTier0PromptContext();
    const tier1 = this.buildTier1RecallContext({
      ...options,
      recordUsage: false,
    });
    return {
      query: options.query,
      tier0,
      tier1Items: tier1.items,
      searchHits: tier1.searchHits,
      renderedDynamicContext: tier1.rendered,
      totalChars: tier0.rendered.length + tier1.rendered.length,
    };
  }

  startWatcher(): void {
    if (this.watcher) return;
    this.ensureInitialized();
    try {
      this.watcher = watch(this.rootDir, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        const relPath = String(filename).replace(/\\/g, '/');
        if (!relPath.endsWith('.md') || relPath === 'INDEX.md' || relPath.includes('.tmp-')) return;
        const lastInternal = this.internalWrites.get(relPath);
        if (lastInternal && Date.now() - lastInternal < 1_500) return;

        const prevTimer = this.watcherTimers.get(relPath);
        if (prevTimer) clearTimeout(prevTimer);
        const timer = setTimeout(() => {
          this.watcherTimers.delete(relPath);
          this.handleExternalFileChange(relPath);
        }, 400);
        timer.unref?.();
        this.watcherTimers.set(relPath, timer);
      });
      this.watcher.unref?.();
    } catch (err) {
      log.warn({ err, rootDir: this.rootDir }, 'Memory directory watcher could not start');
    }
  }

  stopWatcher(): void {
    for (const timer of this.watcherTimers.values()) clearTimeout(timer);
    this.watcherTimers.clear();
    if (this.watcher) {
      this.watcher.close();
      this.watcher = undefined;
    }
  }

  private handleExternalFileChange(relPath: string): void {
    void this.withFileLock(relPath, () => {
      try {
        const fullPath = this.resolveSafePath(relPath);
        const indexed = listIndexedDocs({ includeArchive: true }).find((d) => d.relPath === relPath);
        if (!existsSync(fullPath)) {
          if (indexed) {
            removeDocIndex(indexed.docId);
            this.regenerateIndex();
            this.emitChange();
          }
          return;
        }
        const raw = readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n');
        const mtimeMs = Math.floor(statSync(fullPath).mtimeMs);
        const parsed = parseMemoryDocument(relPath, raw, mtimeMs);
        if (indexed && indexed.contentHash === parsed.contentHash) return;

        const priorRevision = indexed ? listMemoryRevisions({ docId: indexed.docId, limit: 1 })[0] : undefined;
        const beforeContent = indexed ? priorRevision?.afterContent : '';

        upsertDocIndex(parsed);
        this.regenerateIndex();
        insertMemoryRevision({
          revisionId: randomUUID(),
          batchId: randomUUID(),
          docId: parsed.docId,
          relPath,
          docTitle: parsed.frontmatter.title,
          actor: 'external_edit',
          action: indexed ? 'update' : 'create',
          summary: `外部编辑器更新了「${parsed.frontmatter.title}」`,
          diffUnified: computeUnifiedDiff(beforeContent ?? '', raw, relPath),
          ...(beforeContent !== undefined ? { beforeContent } : {}),
          afterContent: raw,
        });
        this.emitChange();
      } catch (err) {
        log.warn({ err, relPath }, 'Failed to sync external memory file edit');
      }
    });
  }

  private noopReceipt(doc: ParsedMemoryDoc, op: MemoryPatchOp, summary: string): MemoryReceipt {
    return {
      status: 'noop',
      docId: doc.docId,
      docTitle: doc.frontmatter.title,
      relPath: doc.relPath,
      scopeType: doc.frontmatter.scopeType,
      scopeId: doc.frontmatter.scopeId,
      section: op.section,
      action: op.action,
      summary,
    };
  }
}

function stripFrontmatter(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return normalized;
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx < 0) return normalized;
  return normalized.slice(endIdx + 4).replace(/^\n+/, '');
}

function appendLineToSection(raw: string, sectionTitle: string, line: string, prependNewest: boolean): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const headingRegex = /^##\s+(.+?)\s*$/;
  let sectionIdx = -1;
  let nextSectionIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(headingRegex);
    if (!m) continue;
    if (sectionIdx < 0) {
      if (m[1].trim() === sectionTitle) sectionIdx = i;
    } else {
      nextSectionIdx = i;
      break;
    }
  }

  if (sectionIdx < 0) {
    const trimmed = normalized.trimEnd();
    return `${trimmed}\n\n## ${sectionTitle}\n${line}\n`;
  }

  if (prependNewest) {
    lines.splice(sectionIdx + 1, 0, line);
    return `${lines.join('\n').trimEnd()}\n`;
  }

  let insertAt = nextSectionIdx;
  while (insertAt > sectionIdx + 1 && lines[insertAt - 1].trim() === '') {
    insertAt--;
  }
  lines.splice(insertAt, 0, line);
  return `${lines.join('\n').trimEnd()}\n`;
}

function replaceSectionBody(raw: string, sectionTitle: string, newBody: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const headingRegex = /^##\s+(.+?)\s*$/;
  let sectionIdx = -1;
  let nextSectionIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(headingRegex);
    if (!m) continue;
    if (sectionIdx < 0) {
      if (m[1].trim() === sectionTitle) sectionIdx = i;
    } else {
      nextSectionIdx = i;
      break;
    }
  }

  if (sectionIdx < 0) {
    // Insert right after frontmatter if present
    const endFm = normalized.startsWith('---\n') ? normalized.indexOf('\n---', 4) : -1;
    if (endFm >= 0) {
      const head = normalized.slice(0, endFm + 4);
      const tail = normalized.slice(endFm + 4).replace(/^\n+/, '');
      return `${head}\n\n## ${sectionTitle}\n${newBody}\n\n${tail}`.trimEnd() + '\n';
    }
    return `## ${sectionTitle}\n${newBody}\n\n${normalized}`.trimEnd() + '\n';
  }

  const before = lines.slice(0, sectionIdx + 1);
  const after = lines.slice(nextSectionIdx);
  const bodyBlock = newBody ? [newBody, ...(after.length ? [''] : [])] : (after.length ? [''] : []);
  return `${[...before, ...bodyBlock, ...after].join('\n').trimEnd()}\n`;
}

function findTargetEntry(
  doc: ParsedMemoryDoc,
  entryKey?: string,
  match?: string,
) {
  if (entryKey) {
    const byKey = doc.entries.find((e) => e.entryKey === entryKey);
    if (byKey) return byKey;
  }
  if (match) {
    const needle = match.normalize('NFKC').trim().toLowerCase();
    if (!needle) return undefined;
    return (
      doc.entries.find((e) => e.cleanText.normalize('NFKC').toLowerCase() === needle)
      ?? doc.entries.find((e) => e.cleanText.normalize('NFKC').toLowerCase().includes(needle))
      ?? doc.entries.find((e) => e.rawText.normalize('NFKC').toLowerCase().includes(needle))
    );
  }
  return undefined;
}

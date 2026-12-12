import { createHash, randomUUID } from 'node:crypto';

import { type UserMessage } from '@earendil-works/pi-ai/compat';

import { changedFieldsFromPatch, emitActivity, previewText, systemActivityActor, systemActivitySource } from '../activity/emitter.js';
import type { Config } from '../config/schema.js';
import { getDefaultModelSync, resolveModel } from '../providers/index.js';
import { completeWithResolvedCredentials } from '../providers/model-call.js';
import { createLogger } from '../utils/logger.js';
import { buildNoteAttachmentRef } from './attachment-ref.js';
import { partitionAttachmentsByReference } from './note-attachment-sync.js';
import { parseNoteMarkdown } from './note-markdown.js';
import { buildNoteAgentContextArtifact, getCachedNoteAgentContextArtifact } from './agent-context.js';
import { listNoteRecordings } from './recordings/repository.js';
import { NotesStore } from './store.js';
import { listNoteProjectSummaries } from '../storage/sqlite/notes-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { DomainOutboxDispatcher } from '../infra/domain-outbox-dispatcher.js';
import { currentOperationId } from '../infra/operation-context.js';
import { revokeNoteShareRecords } from '../share/note-share-revocation.js';
import type {
  CaptureSource,
  CreateNoteParams,
  Note,
  NoteAiPatch,
  NoteAttachment,
  NoteCatalysisAction,
  NoteCatalysisMeta,
  NoteCatalysisReport,
  NoteIndexEntry,
  NoteKind,
  NoteSnapshot,
  NoteSnapshotEntry,
  NotesListQuery,
  SnapshotTrigger,
} from './types.js';

const log = createLogger('NotesService');
const MAX_SNAPSHOTS_PER_NOTE = 50;
const SNAPSHOT_THROTTLE_MS = 60_000;

export class NoteRevisionConflictError extends Error {}

function quickCaptureId(idempotencyKey: string): string {
  const digest = createHash('sha256')
    .update(`xopc:quick-capture:${idempotencyKey}`)
    .digest('hex');
  return `capture_${digest.slice(0, 32)}`;
}

function noteCaptureId(idempotencyKey: string): string {
  const digest = createHash('sha256')
    .update(`xopc:note-capture:${idempotencyKey}`)
    .digest('hex');
  return `note_capture_${digest.slice(0, 32)}`;
}

function noteAttachmentId(noteId: string, idempotencyKey: string): string {
  const digest = createHash('sha256')
    .update(`xopc:note-attachment:${noteId}:${idempotencyKey}`)
    .digest('hex');
  return `attachment_${digest.slice(0, 32)}`;
}

function inferKind(markdown?: string, hasAttachments?: boolean, attachments?: NoteAttachment[]): NoteKind {
  if (hasAttachments && attachments?.length && attachments.every((item) => item.type === 'audio')) return 'voice';
  if (hasAttachments) return 'media';
  if (!markdown) return 'thought';
  const lower = markdown.toLowerCase();
  if (/^(todo|task|remind|buy|call|email|meet|finish|submit|send)\b/i.test(lower) || /\b(明天|今天|记得|别忘|待办|提醒)\b/.test(markdown)) return 'todo';
  if (/^https?:\/\//.test(markdown.trim())) return 'bookmark';
  return 'thought';
}

function deriveDefaultTitle(markdown?: string): string | undefined {
  const heading = markdown?.match(/^#{1,3}\s+(.+)$/m)?.[1];
  const plainText = parseNoteMarkdown(heading ?? markdown ?? '').plainText.trim();
  const subject = plainText.split(/[\n。！？!?]/).map((line) => line.trim()).find(Boolean);
  const normalized = subject?.replace(/\s+/g, ' ');
  return normalized ? Array.from(normalized).slice(0, 36).join('') : undefined;
}

function splitMeaningfulLines(markdown?: string): string[] {
  return parseNoteMarkdown(markdown ?? '').plainText.split(/\n|。|；|;/).map((line) => line.trim()).filter(Boolean);
}

function summarizeIdea(markdown?: string): string {
  const lines = splitMeaningfulLines(markdown);
  return lines.slice(0, 3).join('；').slice(0, 140);
}

function enqueueNoteEvent(
  type: 'note.created' | 'note.updated' | 'note.deleted',
  note: Note,
  extra?: Record<string, unknown>,
): void {
  const payload = {
    noteId: note.id,
    kind: note.kind,
    status: note.status,
    title: note.title,
    capturedVia: note.capturedVia,
    tagCount: note.tags?.length ?? 0,
    hasAttachments: Boolean(note.attachments?.length),
    revision: note.remoteVersion ?? 1,
    ...extra,
  };
  getSqliteDatabase().prepare(`INSERT INTO domain_outbox
    (event_id, event_type, subject_kind, subject_id, correlation_id, payload_json, created_at, operation_id)
    VALUES (?, ?, 'note', ?, ?, ?, ?, ?)`).run(randomUUID(), type, note.id, note.id, JSON.stringify(payload), note.updatedAt, currentOperationId() ?? null);
}

function inferCatalysisStage(note: Note): NonNullable<NoteCatalysisMeta['stage']> {
  const text = `${note.title ?? ''}\n${note.markdown}`;
  if (/上线|发布|launch|ship/i.test(text)) return 'shipped';
  if (/验证|访谈|用户|测试|validate/i.test(text)) return 'validating';
  if (/开发|实现|构建|build|mvp/i.test(text)) return 'developing';
  if (/想法|机会|问题|idea|seed/i.test(text)) return 'seed';
  return 'incubating';
}

function buildCatalysisReport(note: Note): NoteCatalysisReport {
  const summary = summarizeIdea(note.markdown || note.title);
  const title = note.title?.trim() || summary.slice(0, 28) || '未命名想法';
  const actions: NoteCatalysisAction[] = [
    { kind: 'research', text: `验证「${title}」的真实需求和目标用户` },
    { kind: 'task', text: `拆解「${title}」的最小可行下一步` },
    { kind: 'chat', text: `继续和 AI 讨论「${title}」的方案` },
  ];
  return {
    originalNoteId: note.id,
    generatedAt: Date.now(),
    title,
    valueHypothesis: summary || '这条笔记可能包含一个待澄清的想法。',
    targetUsers: ['待确认的核心用户'],
    keyQuestions: ['用户为什么现在需要它？', '最小可验证版本是什么？', '如何判断它值得继续投入？'],
    mvpPath: ['定义目标用户', '写出最小场景', '完成一次验证'],
    risks: ['需求不够明确', '执行路径过大'],
    nextActions: actions,
    confidence: summary ? 0.58 : 0.35,
  };
}

function normalizeAiCatalysisReport(note: Note, data: Record<string, unknown>): NoteCatalysisReport {
  const fallback = buildCatalysisReport(note);
  const stringArray = (value: unknown, fallbackValue: string[]) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 12) : fallbackValue;
  const actions = Array.isArray(data.nextActions)
    ? data.nextActions.map((item): NoteCatalysisAction | null => {
      if (!item || typeof item !== 'object') return null;
      const row = item as { kind?: unknown; text?: unknown };
      const kind = row.kind === 'task' || row.kind === 'research' || row.kind === 'share' || row.kind === 'chat' ? row.kind : 'task';
      return typeof row.text === 'string' && row.text.trim() ? { kind, text: row.text.trim() } : null;
    }).filter((item): item is NoteCatalysisAction => Boolean(item)).slice(0, 12)
    : fallback.nextActions;
  return {
    originalNoteId: note.id,
    generatedAt: Date.now(),
    title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : fallback.title,
    valueHypothesis: typeof data.valueHypothesis === 'string' && data.valueHypothesis.trim() ? data.valueHypothesis.trim() : fallback.valueHypothesis,
    targetUsers: stringArray(data.targetUsers, fallback.targetUsers),
    keyQuestions: stringArray(data.keyQuestions, fallback.keyQuestions),
    mvpPath: stringArray(data.mvpPath, fallback.mvpPath),
    risks: stringArray(data.risks, fallback.risks),
    nextActions: actions,
    confidence: typeof data.confidence === 'number' ? Math.max(0, Math.min(1, data.confidence)) : fallback.confidence,
  };
}

function buildCatalysisPrompt(note: Note): string {
  const title = note.title?.trim() || '未命名笔记';
  const markdown = note.markdown.trim() || '(无正文)';
  return `请把下面的 Markdown 笔记催化成可执行的想法报告，输出 JSON：\n{\n  "title": string,\n  "valueHypothesis": string,\n  "targetUsers": string[],\n  "keyQuestions": string[],\n  "mvpPath": string[],\n  "risks": string[],\n  "nextActions": [{"text": string, "kind": "task"|"research"|"share"|"chat"}],\n  "confidence": number\n}\n\n标题：${title}\n\nMarkdown：\n${markdown}`;
}

async function buildAiCatalysisReport(note: Note, config?: Config): Promise<NoteCatalysisReport> {
  const modelRef = getDefaultModelSync(config);
  if (!modelRef) {
    throw new Error('No global default model configured');
  }
  const resolved = resolveModel(modelRef);
  const messages: UserMessage[] = [{ role: 'user', content: buildCatalysisPrompt(note), timestamp: Date.now() }];
  const response = await completeWithResolvedCredentials(
    resolved, { messages }, { temperature: 0.2 }, undefined, { operation: 'note.generate' },
  );
  let responseText = '';
  if (Array.isArray(response.content)) {
    for (const part of response.content) {
      if (part && typeof part === 'object' && (part as { type?: string }).type === 'text') {
        responseText += String((part as { text?: string }).text || '');
      }
    }
  }
  const raw = responseText.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  return normalizeAiCatalysisReport(note, JSON.parse(raw) as Record<string, unknown>);
}

export class NotesService {
  private noteAttachmentsInFlight = new Map<string, Promise<NoteAttachment | null>>();

  constructor(private readonly store = new NotesStore()) {}

  async initialize(): Promise<void> {
    await this.store.initialize();
    this.flushCommittedEffects();
  }

  flushCommittedEffects(): void {
    this.store.drainAttachmentCleanup();
    this.store.drainDeletionCleanup();
    new DomainOutboxDispatcher().drain(100, 'note');
  }

  async quickCapture(markdown: string, source: CaptureSource, idempotencyKey?: string): Promise<Note> {
    const note = this.quickCaptureAtomically(markdown, source, idempotencyKey);
    this.flushCommittedEffects();
    return note;
  }

  quickCaptureAtomically(markdown: string, source: CaptureSource, idempotencyKey?: string): Note {
    return runSqliteWriteTransaction(() => {
      const id = idempotencyKey ? quickCaptureId(idempotencyKey) : randomUUID();
      const existing = idempotencyKey ? this.store.getNote(id) : null;
      return existing ?? this.createNoteWithId(id, { markdown, capturedVia: source });
    });
  }

  async createNote(params: CreateNoteParams, idempotencyKey?: string): Promise<Note> {
    const note = this.createNoteAtomically(params, idempotencyKey);
    this.flushCommittedEffects();
    return note;
  }

  createNoteAtomically(params: CreateNoteParams, idempotencyKey?: string): Note {
    return runSqliteWriteTransaction(() => {
      const id = idempotencyKey ? noteCaptureId(idempotencyKey) : randomUUID();
      if (idempotencyKey) {
        const existing = this.store.getNote(id);
        if (existing) return existing;
      }
      return this.createNoteWithId(id, params);
    });
  }

  private createNoteWithId(id: string, params: CreateNoteParams): Note {
    const now = Date.now();
    const markdown = params.markdown ?? '';
    const inlineTags = markdown ? parseNoteMarkdown(markdown, id).tags : [];
    const mergedTags = params.tags?.length || inlineTags.length
      ? Array.from(new Set([...(params.tags ?? []), ...inlineTags]))
      : undefined;
    const note: Note = {
      id,
      title: params.title ?? deriveDefaultTitle(markdown),
      kind: params.kind ?? inferKind(markdown),
      status: 'inbox',
      markdown,
      attachments: [],
      createdAt: now,
      updatedAt: now,
      capturedVia: params.capturedVia,
      tags: mergedTags,
      pinned: params.pinned,
      groupId: params.groupId,
      taskMeta: params.taskMeta,
      remoteVersion: 1,
      localVersion: 1,
    };
    this.store.addNote(note);
    emitActivity({
      type: 'note.created',
      primaryObject: { kind: 'note', id: note.id, title: note.title },
      actor: systemActivityActor(),
      source: systemActivitySource(),
      payload: {
        title: note.title,
        kind: note.kind,
        tags: note.tags,
        contentPreview: previewText(note.markdown),
        contentLength: note.markdown.length,
      },
      nowMs: note.createdAt,
    });
    enqueueNoteEvent('note.created', note);
    log.debug({ id: note.id, kind: note.kind }, 'Note created');
    return note;
  }

  async getNote(id: string): Promise<Note | null> {
    return this.store.getNote(id);
  }

  async updateNote(id: string, patch: Partial<Note>, trigger: SnapshotTrigger = 'edit'): Promise<Note | null> {
    const note = this.updateNoteAtomically(id, patch, trigger);
    this.flushCommittedEffects();
    return note;
  }

  updateNoteAtomically(id: string, patch: Partial<Note>, trigger: SnapshotTrigger = 'edit', expectedRevision?: number): Note | null {
    return runSqliteWriteTransaction(() => {
      const existing = this.store.getNote(id);
      if (!existing) return null;
      if (expectedRevision !== undefined && (existing.remoteVersion ?? 1) !== expectedRevision) throw new NoteRevisionConflictError('Note revision conflict');
      const contentTouched = patch.markdown !== undefined || patch.title !== undefined;
      if (contentTouched) this.maybeSaveSnapshot(existing, trigger);

      const normalizedPatch: Partial<Note> = { ...patch };
      if (contentTouched) normalizedPatch.lastEditTrigger = trigger;
      if (patch.markdown !== undefined) {
        const preserveKind = existing.kind === 'task' || existing.kind === 'voice' || existing.kind === 'mixed';
        normalizedPatch.kind = patch.kind ?? (preserveKind ? existing.kind : inferKind(patch.markdown, Boolean(existing.attachments?.length), existing.attachments));
        if (patch.tags === undefined) {
          const inlineTags = parseNoteMarkdown(patch.markdown, id).tags;
          if (inlineTags.length > 0) {
            normalizedPatch.tags = Array.from(new Set([...(existing.tags ?? []), ...inlineTags]));
          }
        }
      }
      normalizedPatch.remoteVersion = (existing.remoteVersion ?? 1) + 1;
      if (contentTouched || patch.attachments) {
        normalizedPatch.localVersion = patch.localVersion ?? (existing.localVersion ?? 1) + 1;
      }

      const updatedRaw = this.store.updateNote(id, normalizedPatch);
      const updated = updatedRaw ? this.reconcileAttachments(updatedRaw) : null;
      if (updated) {
        const changes = changedFieldsFromPatch(patch as Record<string, unknown>);
        emitActivity({
          type: existing.status !== updated.status ? 'note.status_changed' : 'note.updated',
          primaryObject: { kind: 'note', id: updated.id, title: updated.title },
          actor: systemActivityActor(),
          source: systemActivitySource(),
          payload: {
            changes,
            contentTouched,
            ...(existing.status !== updated.status ? { from: existing.status, to: updated.status } : {}),
          },
          nowMs: updated.updatedAt,
        });
        enqueueNoteEvent('note.updated', updated, {
          contentTouched,
          trigger,
        });
      }
      return updated;
    });
  }

  private reconcileAttachments(note: Note): Note {
    const { kept, removed } = partitionAttachmentsByReference(note);
    if (removed.length === 0) return note;
    for (const attachment of removed) this.store.queueAttachmentCleanup(note.id, attachment.relativePath);
    log.debug({ noteId: note.id, removedIds: removed.map((attachment) => attachment.id) }, 'Pruned orphan note attachments');
    const hasAttachments = kept.length > 0;
    const updated = this.store.updateNote(note.id, { attachments: kept, kind: inferKind(note.markdown, hasAttachments, kept) });
    return updated ?? { ...note, attachments: kept };
  }

  async syncNote(id: string, patch: Partial<Note>, baseRemoteVersion?: number): Promise<{ note: Note | null; conflict: boolean }> {
    try {
      const note = this.updateNoteAtomically(id, patch, 'sync', baseRemoteVersion);
      this.flushCommittedEffects();
      return { note, conflict: false };
    } catch (error) {
      if (error instanceof NoteRevisionConflictError) return { note: this.store.getNote(id), conflict: true };
      throw error;
    }
  }

  async createAiEditPatch(id: string, instruction: string, markdownOverride?: string,
    requestedRange?: { start: number; end: number }): Promise<{ message: string; patch: NoteAiPatch } | null> {
    const note = await this.store.getNote(id);
    if (!note) return null;
    const source = markdownOverride ?? note.markdown;
    const start = Math.max(0, Math.min(source.length, requestedRange?.start ?? 0));
    const end = Math.max(start, Math.min(source.length, requestedRange?.end ?? source.length));
    const target = source.slice(start, end);
    const parsed = parseNoteMarkdown(target, id);
    const wantsTodos = /待办|todo|task|行动|提醒/i.test(instruction);
    const wantsSummary = /摘要|总结|summary|压缩/i.test(instruction);
    let generated = '';
    if (wantsTodos) {
      const lines = target.split(/\n|。|；|;/).map((line) => line.trim()).filter(Boolean);
      generated = (lines.length ? lines : [parsed.plainText]).slice(0, 12).map((line) => `- [ ] ${line.replace(/^[-*\d.\s\[\]x]+/i, '').trim()}`).join('\n');
    } else if (wantsSummary) {
      generated = `> [!SUMMARY]\n> ${parsed.plainText.slice(0, 220)}`;
    } else {
      generated = `${target.trimEnd()}\n\n## AI 整理\n\n${instruction.trim()}`;
    }
    return {
      message: 'AI edit patch generated',
      patch: {
        id: randomUUID(),
        summary: instruction,
        operations: [{ type: 'replaceRange', from: start, to: end, markdown: generated || target }],
      },
    };
  }

  async generateAiSelectionEdit(
    id: string,
    instruction: string,
    markdownOverride?: string,
    requestedRange?: { start: number; end: number },
    config?: Config,
    signal?: AbortSignal,
  ): Promise<{ message: string; patch: NoteAiPatch } | null> {
    const note = await this.store.getNote(id);
    if (!note) return null;
    const source = markdownOverride ?? note.markdown;
    const start = Math.max(0, Math.min(source.length, requestedRange?.start ?? 0));
    const end = Math.max(start, Math.min(source.length, requestedRange?.end ?? source.length));
    const target = source.slice(start, end).trim();
    if (!target) {
      return this.createAiEditPatch(id, instruction, markdownOverride, requestedRange);
    }

    const modelRef = getDefaultModelSync(config);
    if (modelRef) {
      try {
        const resolved = resolveModel(modelRef);
        const wantsTodos = /待办|todo|task|行动|提醒/i.test(instruction);
        const wantsSummary = /摘要|总结|summary|压缩/i.test(instruction);
        const wantsPolish = /润色|改写|polish|rewrite|优化/i.test(instruction);
        const taskPrompt = wantsTodos
          ? '请从下方笔记片段中提炼明确、可执行的待办事项，仅输出 Markdown 待办清单（每行以 `- [ ] ` 开头），不要编造原文未提及的承诺，不要输出寒暄解释。'
          : wantsSummary
            ? '请将下方笔记片段提炼为结构清晰、要点精炼的 Markdown 摘要（可使用简短引用块或无序列表），忠于原意，使用与原文一致的语言，不要输出寒暄解释。'
            : wantsPolish
              ? '请在完全保留核心事实、数据与原有语言的前提下，对下方笔记片段进行表达润色与排版优化，使其流畅精炼，直接输出润色后的 Markdown，不要输出寒暄解释。'
              : `请严格按照以下指令处理下方笔记片段，直接输出处理后的 Markdown 内容，不要输出寒暄解释：\n指令：${instruction.trim()}`;

        const messages: UserMessage[] = [
          {
            role: 'user',
            content: `${taskPrompt}\n\n---\n${target}`,
            timestamp: Date.now(),
          },
        ];
        const response = await completeWithResolvedCredentials(
          resolved,
          { messages },
          { temperature: 0.2, maxTokens: 2048, signal },
          undefined,
          { operation: 'note.generate' },
        );
        let responseText = '';
        if (Array.isArray(response.content)) {
          for (const part of response.content) {
            if (part && typeof part === 'object' && (part as { type?: string }).type === 'text') {
              responseText += String((part as { text?: string }).text || '');
            }
          }
        }
        const cleaned = responseText.trim();
        if (cleaned) {
          return {
            message: 'AI edit patch generated',
            patch: {
              id: randomUUID(),
              summary: instruction,
              operations: [{ type: 'replaceRange', from: start, to: end, markdown: cleaned }],
            },
          };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        log.warn({ err, noteId: id }, 'Model-backed note selection edit failed; falling back to local preview');
      }
    }

    return this.createAiEditPatch(id, instruction, markdownOverride, requestedRange);
  }

  async catalyzeNote(id: string, config?: Config): Promise<{ note: Note; report: NoteCatalysisReport } | null> {
    const note = await this.store.getNote(id);
    if (!note) return null;
    let report: NoteCatalysisReport;
    try {
      report = await buildAiCatalysisReport(note, config);
    } catch (err) {
      log.warn({ err, noteId: id }, 'AI note catalysis failed; using local fallback report');
      report = buildCatalysisReport(note);
    }
    const updated = await this.updateNote(id, {
      aiDeep: {
        ...note.aiDeep,
        processedAt: Date.now(),
        catalysis: {
          status: 'catalyzed',
          stage: inferCatalysisStage(note),
          lastCatalyzedAt: Date.now(),
          confidence: report.confidence,
          report,
          ...note.aiDeep?.catalysis,
        },
      },
      ai: { ...note.ai, intent: note.ai?.intent ?? 'idea', summary: note.ai?.summary ?? report.valueHypothesis },
      status: note.status === 'inbox' ? 'processed' : note.status,
    }, 'ai_edit');
    return updated ? { note: updated, report } : null;
  }

  async recordCatalysisFeedback(id: string, feedback: 'helpful' | 'not_helpful' | 'neutral'): Promise<Note | null> {
    const note = await this.store.getNote(id);
    if (!note) return null;
    return this.updateNote(id, { aiDeep: { ...note.aiDeep, processedAt: Date.now(), catalysis: { status: note.aiDeep?.catalysis?.status ?? 'catalyzed', ...note.aiDeep?.catalysis, feedback } } });
  }

  async linkNoteThread(id: string, conversationId: string): Promise<Note | null> {
    const note = await this.store.getNote(id);
    if (!note) return null;
    const existingKeys = note.aiDeep?.catalysis?.linkedConversationIds ?? [];
    return this.updateNote(id, {
      aiDeep: {
        ...note.aiDeep,
        processedAt: Date.now(),
        catalysis: {
          status: note.aiDeep?.catalysis?.status ?? 'none',
          ...note.aiDeep?.catalysis,
          sourceConversationId: note.aiDeep?.catalysis?.sourceConversationId ?? conversationId,
          linkedConversationIds: Array.from(new Set([...existingKeys, conversationId])),
        },
      },
    }, 'sync');
  }

  async listNoteThreads(id: string): Promise<string[] | null> {
    const note = await this.store.getNote(id);
    if (!note) return null;
    return Array.from(new Set([note.aiDeep?.catalysis?.sourceConversationId, ...(note.aiDeep?.catalysis?.linkedConversationIds ?? [])].filter((key): key is string => Boolean(key))));
  }

  async getAgentContextStatus(id: string, config?: Config, force = false): Promise<{ noteUpdatedAt: number; artifact: import('./agent-context.js').NoteAgentContextArtifact | null; stale: boolean } | null> {
    const note = await this.store.getNote(id);
    if (!note) return null;
    const recordings = listNoteRecordings(id);
    const recordingsFingerprint = recordings.length > 0
      ? recordings.map((r) => `${r.id}:${r.updatedAt}:${r.segments.length}`).join(',')
      : '';
    const expectedContextVersion = recordingsFingerprint
      ? `${note.updatedAt}:rec:${recordingsFingerprint}`
      : String(note.updatedAt);
    const cached = getCachedNoteAgentContextArtifact(id);
    if (!force && cached && cached.contextVersion === expectedContextVersion) {
      return { noteUpdatedAt: note.updatedAt, artifact: cached, stale: false };
    }
    const artifact = await buildNoteAgentContextArtifact({ note, notesService: this, config, force, recordings });
    return { noteUpdatedAt: note.updatedAt, artifact, stale: false };
  }

  async appendTextToNote(id: string, content: string, heading = 'AI 讨论沉淀'): Promise<Note | null> {
    const note = this.appendTextToNoteAtomically(id, content, heading);
    this.flushCommittedEffects();
    return note;
  }

  appendTextToNoteAtomically(id: string, content: string, heading = 'AI 讨论沉淀', expectedRevision?: number): Note | null {
    return runSqliteWriteTransaction(() => {
      const note = this.store.getNote(id);
      if (!note) return null;
      if (expectedRevision !== undefined && (note.remoteVersion ?? 1) !== expectedRevision) throw new NoteRevisionConflictError('Note revision conflict');
      const trimmed = content.trim();
      if (!trimmed) return note;
      const current = note.markdown.trimEnd();
      const nextMarkdown = `${current}${current ? '\n\n' : ''}## ${heading}\n\n${trimmed}\n`;
      return this.updateNoteAtomically(id, { markdown: nextMarkdown }, 'ai_edit', expectedRevision);
    });
  }

  async deleteNote(id: string): Promise<boolean> {
    const result = this.deleteNoteAtomically(id);
    this.flushCommittedEffects();
    return result.deleted;
  }

  deleteNoteAtomically(id: string, expectedRevision?: number, revokeShares = true): { deleted: boolean; revokedShares: number } {
    return runSqliteWriteTransaction(() => {
      const note = this.store.getNote(id);
      if (!note) return { deleted: false, revokedShares: 0 };
      if (expectedRevision !== undefined && expectedRevision !== (note.remoteVersion ?? 1)) throw new NoteRevisionConflictError('Note revision conflict');
      const shareIds = revokeShares ? revokeNoteShareRecords(id) : [];
      for (const shareId of shareIds) this.store.queueDeletionCleanup('share', shareId);
      this.store.deleteNoteAtomically(id);
      enqueueNoteEvent('note.deleted', { ...note, remoteVersion: (note.remoteVersion ?? 1) + 1, updatedAt: Math.max(Date.now(), note.updatedAt + 1) });
      return { deleted: true, revokedShares: shareIds.length };
    });
  }

  async listNotes(query: NotesListQuery = {}): Promise<{ items: NoteIndexEntry[]; total: number; limit: number; offset: number; hasMore: boolean }> {
    return this.store.listNotes(query);
  }

  listProjectSummaries() {
    return listNoteProjectSummaries();
  }

  async addAttachment(noteId: string, file: {
    name: string;
    buffer: Buffer | { filePath: string };
    mimeType: string;
    duration?: number;
    retainWithoutReference?: boolean;
  }, idempotencyKey?: string): Promise<NoteAttachment | null> {
    if (!idempotencyKey) return this.addAttachmentWithId(noteId, file, randomUUID());
    const attachmentId = noteAttachmentId(noteId, idempotencyKey);
    const note = await this.store.getNote(noteId);
    const existing = note?.attachments?.find((attachment) => attachment.id === attachmentId);
    if (existing) return existing;
    const inFlightKey = `${noteId}:${attachmentId}`;
    const inFlight = this.noteAttachmentsInFlight.get(inFlightKey);
    if (inFlight) return inFlight;
    const capture = this.addAttachmentWithId(noteId, file, attachmentId)
      .finally(() => this.noteAttachmentsInFlight.delete(inFlightKey));
    this.noteAttachmentsInFlight.set(inFlightKey, capture);
    return capture;
  }

  private async addAttachmentWithId(noteId: string, file: {
    name: string;
    buffer: Buffer | { filePath: string };
    mimeType: string;
    duration?: number;
    retainWithoutReference?: boolean;
  }, attachmentId: string): Promise<NoteAttachment | null> {
    const note = await this.store.getNote(noteId);
    if (!note) return null;
    const { relativePath, size } = await this.store.saveAttachment(noteId, file.name, file.buffer);
    const attachment: NoteAttachment = {
      id: attachmentId,
      type: file.mimeType.startsWith('image/') ? 'image' : file.mimeType.startsWith('audio/') ? 'audio' : file.mimeType.startsWith('video/') ? 'video' : 'file',
      mimeType: file.mimeType,
      fileName: file.name,
      size,
      relativePath,
      duration: file.duration,
      retainWithoutReference: file.retainWithoutReference,
    };
    const current = this.store.getNote(noteId);
    if (!current || current.createdAt !== note.createdAt) {
      this.store.queueAttachmentCleanup(noteId, relativePath);
      if (!current) this.store.queueDeletionCleanup('media', noteId);
      this.flushCommittedEffects();
      return null;
    }
    const attachments = [...(current.attachments || []), attachment];
    const kind = current.kind === 'thought' && attachment.type === 'audio' ? 'voice' : current.kind === 'thought' ? 'media' : current.kind;
    this.store.updateNote(noteId, { attachments, kind });
    return attachment;
  }

  async removeAttachment(noteId: string, attachmentId: string): Promise<boolean> {
    const note = await this.store.getNote(noteId);
    if (!note) return false;
    const attachment = note.attachments?.find((candidate) => candidate.id === attachmentId);
    if (!attachment) return false;
    await this.store.updateNote(noteId, {
      attachments: note.attachments?.filter((candidate) => candidate.id !== attachmentId) ?? [],
    });
    await this.store.deleteAttachmentFile(noteId, attachment.relativePath);
    return true;
  }

  async getAttachmentPath(noteId: string, attachmentId: string): Promise<{ filePath: string; mimeType: string; fileName: string } | null> {
    const note = await this.store.getNote(noteId);
    if (!note) return null;
    const attachment = note.attachments?.find((a) => a.id === attachmentId);
    if (!attachment) return null;
    return { filePath: this.store.resolveAttachmentPath(noteId, attachment.relativePath), mimeType: attachment.mimeType, fileName: attachment.fileName };
  }

  async listNoteHistory(noteId: string): Promise<NoteSnapshotEntry[]> { return this.store.listSnapshots(noteId); }
  async getNoteSnapshot(noteId: string, timestamp: number): Promise<NoteSnapshot | null> { return this.store.getSnapshot(noteId, timestamp); }

  async restoreNoteSnapshot(noteId: string, timestamp: number): Promise<Note | null> {
    const note = this.restoreNoteSnapshotAtomically(noteId, timestamp);
    this.flushCommittedEffects();
    return note;
  }

  restoreNoteSnapshotAtomically(noteId: string, timestamp: number, expectedRevision?: number): Note | null {
    return runSqliteWriteTransaction(() => {
      const snapshot = this.store.getSnapshot(noteId, timestamp);
      if (!snapshot) return null;
      return this.updateNoteAtomically(noteId, { title: snapshot.title, markdown: snapshot.markdown,
        tags: snapshot.tags, kind: snapshot.kind, status: snapshot.status }, 'restore', expectedRevision);
    });
  }

  async moveToGroup(noteId: string, groupId: string | null): Promise<Note | null> { return this.updateNote(noteId, { groupId: groupId ?? undefined }); }

  async createTask(title: string, source: CaptureSource, opts: { dueAt?: number; priority?: 'high' | 'medium' | 'low'; sourceConversationId?: string; sourceNoteId?: string; groupId?: string } = {}): Promise<Note> {
    return this.createNote({
      title,
      markdown: `- [ ] ${title}`,
      kind: 'task',
      capturedVia: source,
      groupId: opts.groupId,
      taskMeta: { done: false, dueAt: opts.dueAt, priority: opts.priority, sourceConversationId: opts.sourceConversationId, sourceNoteId: opts.sourceNoteId },
    });
  }

  async toggleTaskDone(noteId: string): Promise<Note | null> {
    const note = await this.store.getNote(noteId);
    if (!note || note.kind !== 'task') return null;
    const done = !note.taskMeta?.done;
    const markdown = note.markdown.replace(/^- \[[ xX]\]/m, `- [${done ? 'x' : ' '}]`);
    return this.updateNote(noteId, { markdown, taskMeta: { ...note.taskMeta, done } });
  }

  async updateTaskMeta(noteId: string, patch: Partial<import('./types.js').NoteTaskMeta>): Promise<Note | null> {
    const note = await this.store.getNote(noteId);
    if (!note || note.kind !== 'task') return null;
    return this.updateNote(noteId, { taskMeta: { ...note.taskMeta, done: note.taskMeta?.done ?? false, ...patch } });
  }

  async recordOpen(noteId: string): Promise<Note | null> {
    return this.updateNote(noteId, { lastOpenedAt: Date.now() } as Partial<Note>);
  }

  private maybeSaveSnapshot(note: Note, trigger: SnapshotTrigger): void {
    const last = this.store.listSnapshots(note.id)[0]?.timestamp ?? 0;
    if (trigger === 'edit' && Date.now() - last < SNAPSHOT_THROTTLE_MS) return;
    this.store.saveSnapshot(note, trigger);
    this.store.pruneSnapshots(note.id, MAX_SNAPSHOTS_PER_NOTE);
  }
}

export { buildNoteAttachmentRef };

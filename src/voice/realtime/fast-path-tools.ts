import { SearchProviderRegistry } from '../../agent/tools/search/registry.js';
import { resolveWebSearchConfig } from '../../agent/tools/search/resolve-config.js';
import { CalendarService } from '../../calendar/service.js';
import type { NamedAgendaRange } from '../../calendar/recurrence.js';
import { resolveEffectiveAgentProfileForSession } from '../../config/agent-profile.js';
import type { Config } from '../../config/schema.js';
import { listIndexedMemoryEntries, searchMemoryEntries } from '../../memory-store/index-store.js';
import { inferMemorySensitivity } from '../../memory-store/sensitivity.js';
import { NotesService } from '../../notes/service.js';
import { listNoteRecords } from '../../storage/sqlite/notes-repository.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { getUserTimezone } from '../../user-model/profile.js';
import { createLogger } from '../../utils/logger.js';
import { voiceMemoryEnabled } from './memory-context.js';
import { voiceTelemetry } from './telemetry.js';
import type { VoiceScreenCard } from './voice-output-splitter.js';

const log = createLogger('Voice:FastPath');

export type VoiceFastLookupDomain = 'calendar' | 'tasks' | 'notes' | 'memory' | 'web';
export type VoiceFastTimeRange = 'today' | 'tomorrow' | 'this_week' | 'recent';

export interface VoiceFastLookupInput {
  conversationId: string;
  domain: VoiceFastLookupDomain;
  query?: string;
  timeRange?: VoiceFastTimeRange;
  limit?: number;
  signal: AbortSignal;
}

export interface VoiceFastCaptureInput {
  conversationId: string;
  kind: 'task' | 'note';
  title: string;
  content?: string;
  dueAt?: string;
  idempotencyKey: string;
  signal: AbortSignal;
}

export interface VoiceFastPathItem {
  title: string;
  detail?: string;
  time?: string;
  openUri?: string;
}

export interface VoiceFastPathResult {
  ok: boolean;
  spokenFact?: string;
  items?: VoiceFastPathItem[];
  count?: number;
  fallbackToAgent?: boolean;
  reason?: string;
  dueAtIgnored?: boolean;
  card?: VoiceScreenCard;
  chatNote?: string;
}

export interface VoiceFastPathService {
  lookup(input: VoiceFastLookupInput): Promise<VoiceFastPathResult>;
  capture(input: VoiceFastCaptureInput): Promise<VoiceFastPathResult>;
}

export interface GatewayVoiceFastPathDeps {
  getConfig: () => Config;
  calendarService?: Pick<CalendarService, 'getAgenda' | 'searchEvents'>;
  taskRepository?: Pick<TaskRepository, 'list' | 'create'>;
  notesService?: Pick<NotesService, 'createNote'>;
  listNotes?: typeof listNoteRecords;
  searchMemory?: typeof searchMemoryEntries;
  listProfileMemory?: typeof listIndexedMemoryEntries;
  webSearch?: (
    query: string,
    limit: number,
    signal: AbortSignal,
    config: Config,
  ) => Promise<Array<{ title: string; url: string; description: string; publishedAt?: string }>>;
  getTimezone?: () => string;
  isToolDenied?: (conversationId: string, toolName: string) => boolean;
  webTimeoutMs?: number;
}

const DEFAULT_WEB_TIMEOUT_MS = 1_500;
const MAX_LIMIT = 8;

function clampLimit(limit?: number, fallback = 5): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return fallback;
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\r?\n/gu, ' ').replace(/\|/gu, '\\|').trim();
}

function escapeMarkdownLinkLabel(text: string): string {
  return text.replace(/\r?\n/gu, ' ').replace(/[\[\]]/gu, '').trim();
}

function safeOpenUri(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^(?:https?:\/\/|xopc:\/\/)\S+$/iu.test(trimmed)) return trimmed.slice(0, 1_024);
  return undefined;
}

function formatTimeShort(epochMs: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toISOString().slice(11, 16);
  }
}

function formatDateTimeShort(epochMs: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toISOString().slice(5, 16).replace('T', ' ');
  }
}

function mapAgendaRange(timeRange?: VoiceFastTimeRange): NamedAgendaRange {
  if (timeRange === 'tomorrow') return 'tomorrow';
  if (timeRange === 'this_week') return 'this_week';
  if (timeRange === 'recent') return 'next_7_days';
  return 'today';
}

function rangeDisplayLabel(timeRange?: VoiceFastTimeRange): string {
  if (timeRange === 'tomorrow') return '明天';
  if (timeRange === 'this_week') return '本周';
  if (timeRange === 'recent') return '近七天';
  return '今天';
}

async function defaultWebSearch(
  query: string,
  limit: number,
  signal: AbortSignal,
  config: Config,
): Promise<Array<{ title: string; url: string; description: string; publishedAt?: string }>> {
  const cfg = resolveWebSearchConfig(config.tools?.web);
  const registry = new SearchProviderRegistry(cfg);
  const response = await registry.search(query, limit, signal);
  return response.results;
}

export function createGatewayVoiceFastPath(deps: GatewayVoiceFastPathDeps): VoiceFastPathService {
  const calendar = deps.calendarService ?? new CalendarService();
  const tasks = deps.taskRepository ?? new TaskRepository();
  const notes = deps.notesService ?? new NotesService();
  const listNotes = deps.listNotes ?? listNoteRecords;
  const searchMemory = deps.searchMemory ?? searchMemoryEntries;
  const listProfileMemory = deps.listProfileMemory ?? listIndexedMemoryEntries;
  const webSearch = deps.webSearch ?? defaultWebSearch;
  const webTimeoutMs = deps.webTimeoutMs ?? DEFAULT_WEB_TIMEOUT_MS;

  const resolveTimezone = (): string => {
    try {
      return deps.getTimezone?.() ?? getUserTimezone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
    } catch {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    }
  };

  const resolveSessionMeta = (conversationId: string) => {
    try {
      return getSessionMetadata(conversationId);
    } catch {
      return undefined;
    }
  };

  const isToolDenied = (conversationId: string, toolName: string): boolean => {
    if (deps.isToolDenied) return deps.isToolDenied(conversationId, toolName);
    try {
      return resolveEffectiveAgentProfileForSession(conversationId).tools.denied.has(toolName);
    } catch {
      return false;
    }
  };

  return {
    async lookup(input: VoiceFastLookupInput): Promise<VoiceFastPathResult> {
      const started = performance.now();
      const limit = clampLimit(input.limit, 5);
      const query = input.query?.trim() || undefined;
      const timezone = resolveTimezone();

      try {
        if (input.domain === 'calendar') {
          let items: VoiceFastPathItem[] = [];
          const rangeLabel = rangeDisplayLabel(input.timeRange);

          if (query && !input.timeRange) {
            const events = calendar.searchEvents({ query, timezone, limit });
            items = events.slice(0, limit).map((ev) => ({
              title: ev.title,
              time: ev.allDay ? '全天' : formatDateTimeShort(ev.startAtMs, timezone),
              ...(ev.location ? { detail: ev.location } : {}),
            }));
          } else {
            const agenda = calendar.getAgenda({ range: mapAgendaRange(input.timeRange), timezone });
            const allOccurrences = agenda.days.flatMap((d) => d.occurrences);
            const filtered = query
              ? allOccurrences.filter((occ) =>
                  `${occ.title} ${occ.location ?? ''}`.toLowerCase().includes(query.toLowerCase()),
                )
              : allOccurrences;
            items = filtered.slice(0, limit).map((occ) => ({
              title: occ.title,
              time: occ.allDay ? '全天' : formatTimeShort(occ.startAtMs, timezone),
              ...(occ.location ? { detail: occ.location } : {}),
            }));
          }

          const durationMs = performance.now() - started;
          voiceTelemetry.recordFastPath(durationMs, false);

          const isGlobalSearch = Boolean(query && !input.timeRange);
          if (items.length === 0) {
            return {
              ok: true,
              count: 0,
              items: [],
              spokenFact: query ? `没有找到与「${query}」相关的日程。` : `${rangeLabel}没有安排日程。`,
            };
          }

          const topText = items.slice(0, 3).map((item) => `${item.time ? `${item.time} ` : ''}${item.title}`).join('；');
          const spokenFact = isGlobalSearch
            ? `找到与「${query}」相关的 ${items.length} 项日程：${topText}${items.length > 3 ? ' 等' : ''}。`
            : `${rangeLabel}共有 ${items.length} 项日程：${topText}${items.length > 3 ? ' 等' : ''}。`;
          const tableRows = items
            .map((item) => `| ${escapeMarkdownCell(item.time ?? '-')} | ${escapeMarkdownCell(item.title)} | ${escapeMarkdownCell(item.detail ?? '-')} |`)
            .join('\n');

          return {
            ok: true,
            count: items.length,
            items,
            spokenFact,
            card: {
              kind: 'table',
              title: query ? `日程：${query}` : `${rangeLabel}日程（${items.length}）`,
              preview: `| 时间 | 事项 | 地点 |\n| --- | --- | --- |\n${tableRows}`,
            },
          };
        }

        if (input.domain === 'tasks') {
          const session = resolveSessionMeta(input.conversationId);
          const rows = tasks.list({
            excludeClosed: true,
            excludeEphemeral: true,
            includeUndelegated: true,
            ...(query ? { search: query } : {}),
            ...(session?.projectId ? { projectId: session.projectId } : {}),
            limit,
            order: 'recent',
          });

          const items: VoiceFastPathItem[] = rows.map((row) => ({
            title: row.title,
            ...(row.dueAt ? { time: formatDateTimeShort(row.dueAt, timezone) } : {}),
            detail: row.priority !== 'normal' ? row.priority : row.phase,
            openUri: `xopc://open?kind=task&id=${encodeURIComponent(row.id)}`,
          }));

          voiceTelemetry.recordFastPath(performance.now() - started, false);

          if (items.length === 0) {
            return {
              ok: true,
              count: 0,
              items: [],
              spokenFact: query ? `没有找到包含「${query}」的未完成待办。` : '目前没有未完成的待办任务。',
            };
          }

          const topText = items.slice(0, 3).map((item) => item.title).join('、');
          const spokenFact = `当前有 ${items.length} 项待办：${topText}${items.length > 3 ? ' 等' : ''}。`;
          const card: VoiceScreenCard | undefined = items.length >= 2
            ? {
                kind: 'summary',
                title: query ? `待办：${query}` : `未完成待办（${items.length}）`,
                preview: items
                  .map((item, idx) => `${idx + 1}. **${item.title}**${item.time ? `（截止 ${item.time}）` : ''}`)
                  .join('\n'),
                ...(items[0]?.openUri ? { openUri: items[0].openUri } : {}),
              }
            : undefined;

          return { ok: true, count: items.length, items, spokenFact, ...(card ? { card } : {}) };
        }

        if (input.domain === 'notes') {
          const result = listNotes({
            ...(query ? { search: query } : {}),
            limit,
            sortBy: 'updatedAt',
            sortOrder: 'desc',
          });

          const items: VoiceFastPathItem[] = result.items.map((note) => ({
            title: note.title || '未命名笔记',
            ...(note.snippet ? { detail: note.snippet.slice(0, 140) } : {}),
            time: formatDateTimeShort(note.updatedAt, timezone),
            openUri: `xopc://open?kind=note&id=${encodeURIComponent(note.id)}`,
          }));

          voiceTelemetry.recordFastPath(performance.now() - started, false);

          if (items.length === 0) {
            return {
              ok: true,
              count: 0,
              items: [],
              spokenFact: query ? `没有找到与「${query}」相关的笔记。` : '暂时还没有笔记记录。',
            };
          }

          const first = items[0]!;
          const spokenFact = items.length === 1
            ? `找到笔记「${first.title}」${first.detail ? `：${first.detail.slice(0, 70)}` : ''}。`
            : `找到 ${items.length} 篇相关笔记，最近更新的是「${first.title}」。`;

          return {
            ok: true,
            count: items.length,
            items,
            spokenFact,
            card: {
              kind: 'summary',
              title: query ? `笔记：${query}` : `最近笔记（${items.length}）`,
              preview: items
                .map((item, idx) => `${idx + 1}. **${item.title}**${item.detail ? ` — ${item.detail}` : ''}`)
                .join('\n'),
              ...(first.openUri ? { openUri: first.openUri } : {}),
            },
          };
        }

        if (input.domain === 'memory') {
          if (isToolDenied(input.conversationId, 'memory_search')) {
            voiceTelemetry.recordFastPath(performance.now() - started, true);
            return { ok: false, fallbackToAgent: true, reason: 'memory_search_restricted' };
          }
          const config = deps.getConfig();
          const access = resolveUserContextSessionAccess(config, input.conversationId);
          if (!access.knowledge || !access.knowledgePolicy.contentSources.includes('memory') || !voiceMemoryEnabled(config, input.conversationId)) {
            voiceTelemetry.recordFastPath(performance.now() - started, false);
            return { ok: true, count: 0, items: [], spokenFact: '当前会话未开启记忆检索。' };
          }
          const session = resolveSessionMeta(input.conversationId);
          const agentId = session?.agentId ?? 'main';
          const projectId = session?.projectId;
          const allowedScopes = access.knowledgePolicy.scopes;
          const rawHits = query
            ? searchMemory(query, { agentId, projectId, limit })
            : listProfileMemory({ agentId, kinds: ['profile'], limit });

          const safeHits = rawHits.filter((entry) => {
            if (['secret', 'regulated'].includes(inferMemorySensitivity(entry.cleanText))) return false;
            if (entry.scopeType === 'global') return allowedScopes.includes('global');
            if (entry.scopeType === 'agent') return entry.scopeId === agentId && allowedScopes.includes('agent');
            if (entry.scopeType === 'project') {
              return Boolean(projectId && allowedScopes.includes('project') && (entry.projectId === projectId || entry.scopeId === projectId));
            }
            return false;
          });
          const items: VoiceFastPathItem[] = safeHits.slice(0, limit).map((entry) => ({
            title: 'memory',
            detail: entry.cleanText.slice(0, 180),
          }));

          voiceTelemetry.recordFastPath(performance.now() - started, false);

          if (items.length === 0) {
            return {
              ok: true,
              count: 0,
              items: [],
              spokenFact: query ? `记忆里没有找到关于「${query}」的记录。` : '记忆中暂无相关条目。',
            };
          }

          const spokenFact = items.slice(0, 3).map((i) => i.detail).filter(Boolean).join('；');
          return { ok: true, count: items.length, items, spokenFact };
        }

        if (input.domain === 'web') {
          if (!query) {
            voiceTelemetry.recordFastPath(performance.now() - started, true);
            return {
              ok: false,
              fallbackToAgent: true,
              reason: 'missing_query',
            };
          }
          if (isToolDenied(input.conversationId, 'web_search')) {
            voiceTelemetry.recordFastPath(performance.now() - started, true);
            return {
              ok: false,
              fallbackToAgent: true,
              reason: 'web_search_restricted',
            };
          }
          const config = deps.getConfig();
          const providers = config.tools?.web?.search?.providers;
          if (Array.isArray(providers) && providers.length > 0 && providers.every((p) => p.disabled)) {
            voiceTelemetry.recordFastPath(performance.now() - started, true);
            return {
              ok: false,
              fallbackToAgent: true,
              reason: 'web_search_disabled',
            };
          }

          const timeoutController = new AbortController();
          const timer = setTimeout(() => timeoutController.abort(new Error('VOICE_FAST_WEB_TIMEOUT')), webTimeoutMs);
          const onOuterAbort = () => timeoutController.abort(input.signal.reason);
          input.signal.addEventListener('abort', onOuterAbort, { once: true });

          try {
            const results = await webSearch(query, Math.min(limit, 4), timeoutController.signal, config);
            const durationMs = performance.now() - started;
            if (!results.length) {
              voiceTelemetry.recordFastPath(durationMs, true);
              return {
                ok: false,
                fallbackToAgent: true,
                reason: 'no_quick_results',
              };
            }

            voiceTelemetry.recordFastPath(durationMs, false);
            const items: VoiceFastPathItem[] = results.slice(0, 4).map((r) => {
              const validUrl = safeOpenUri(r.url);
              return {
                title: r.title,
                detail: r.description?.slice(0, 180) || undefined,
                ...(r.publishedAt ? { time: r.publishedAt } : {}),
                ...(validUrl ? { openUri: validUrl } : {}),
              };
            });

            const spokenFact = items
              .slice(0, 2)
              .map((item) => (item.detail ? `${item.title}：${item.detail.slice(0, 80)}` : item.title))
              .join('；');

            return {
              ok: true,
              count: items.length,
              items,
              spokenFact,
              card: {
                kind: 'link',
                title: `搜索：${query}`,
                preview: items
                  .map((item, idx) => {
                    const label = escapeMarkdownLinkLabel(item.title);
                    const line = item.openUri ? `${idx + 1}. [${label}](${item.openUri})` : `${idx + 1}. ${label}`;
                    return item.detail ? `${line}\n   ${item.detail}` : line;
                  })
                  .join('\n\n'),
                ...(items[0]?.openUri ? { openUri: items[0].openUri } : {}),
              },
            };
          } catch (err) {
            const durationMs = performance.now() - started;
            voiceTelemetry.recordFastPath(durationMs, true);
            log.info({ err, query, durationMs }, 'Voice fast web lookup fell back to agent_execute');
            return {
              ok: false,
              fallbackToAgent: true,
              reason: timeoutController.signal.aborted ? 'timeout' : 'search_error',
            };
          } finally {
            clearTimeout(timer);
            input.signal.removeEventListener('abort', onOuterAbort);
          }
        }

        return { ok: false, fallbackToAgent: true, reason: 'unsupported_domain' };
      } catch (err) {
        const durationMs = performance.now() - started;
        voiceTelemetry.recordFastPath(durationMs, true);
        log.warn({ err, domain: input.domain, durationMs }, 'Voice fast lookup failed; falling back to agent_execute');
        return {
          ok: false,
          fallbackToAgent: true,
          reason: 'fast_path_error',
        };
      }
    },

    async capture(input: VoiceFastCaptureInput): Promise<VoiceFastPathResult> {
      const started = performance.now();
      const title = input.title.trim().slice(0, 180);
      const content = input.content?.trim().slice(0, 2_000);
      const timezone = resolveTimezone();

      try {
        if (input.kind === 'task') {
          const parsedDue = input.dueAt ? Date.parse(input.dueAt) : Number.NaN;
          const dueAt = Number.isFinite(parsedDue) ? parsedDue : undefined;
          const dueAtIgnored = Boolean(input.dueAt && dueAt === undefined);
          const session = resolveSessionMeta(input.conversationId);
          const created = tasks.create({
            idempotencyKey: input.idempotencyKey,
            title,
            objective: content || title,
            ...(content ? { body: content } : {}),
            ...(dueAt !== undefined ? { dueAt } : {}),
            ...(session?.projectId ? { projectId: session.projectId } : {}),
            phase: 'backlog',
            source: 'channel',
            createdBy: { kind: 'user' },
          });

          voiceTelemetry.recordFastPath(performance.now() - started, false);
          const openUri = `xopc://open?kind=task&id=${encodeURIComponent(created.id)}`;
          const dueLabel = dueAt !== undefined ? `（截止 ${formatDateTimeShort(dueAt, timezone)}）` : '';

          return {
            ok: true,
            count: 1,
            spokenFact: dueAtIgnored
              ? `已记下待办「${created.title}」，但未识别到有效截止时间。`
              : `已记下待办「${created.title}」${dueLabel}。`,
            ...(dueAtIgnored ? { dueAtIgnored: true } : {}),
            items: [{ title: created.title, ...(dueAt !== undefined ? { time: formatDateTimeShort(dueAt, timezone) } : {}), openUri }],
            card: {
              kind: 'card',
              title: '已添加待办',
              preview: `**${created.title}**${dueLabel}${content ? `\n\n${content}` : ''}`,
              openUri,
            },
            chatNote: `已记录待办：**${created.title}**${dueLabel}`,
          };
        }

        const createdNote = await notes.createNote(
          {
            title,
            markdown: content || title,
            kind: 'thought',
            capturedVia: { channel: 'app' },
          },
          input.idempotencyKey,
        );

        voiceTelemetry.recordFastPath(performance.now() - started, false);
        const openUri = `xopc://open?kind=note&id=${encodeURIComponent(createdNote.id)}`;

        return {
          ok: true,
          count: 1,
          spokenFact: `已保存速记「${createdNote.title || title}」。`,
          items: [{ title: createdNote.title || title, openUri }],
          card: {
            kind: 'card',
            title: '已保存速记',
            preview: `**${createdNote.title || title}**${content && content !== title ? `\n\n${content}` : ''}`,
            openUri,
          },
          chatNote: `已保存速记：**${createdNote.title || title}**`,
        };
      } catch (err) {
        const durationMs = performance.now() - started;
        voiceTelemetry.recordFastPath(durationMs, true);
        log.warn({ err, kind: input.kind, durationMs }, 'Voice fast capture failed; falling back to agent_execute');
        return {
          ok: false,
          fallbackToAgent: true,
          reason: 'capture_error',
        };
      }
    },
  };
}

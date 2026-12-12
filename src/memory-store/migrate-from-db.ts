import { isXopcDatabaseOpen } from '../storage/sqlite/index.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { getMemoryStoreMeta, setMemoryStoreMeta } from './index-store.js';
import {
  buildDefaultProfileMarkdown,
  buildNewDocMarkdown,
  currentMonthSlug,
  formatMemoryEntryLine,
  slugifyDocName,
  todayIsoDate,
} from './markdown-parser.js';

const log = createLogger('MemoryStore:Migrate');
const MIGRATION_META_KEY = 'markdown_v2_migrated_at';

export interface LegacyDbExportResult {
  migrated: boolean;
  filesWritten: Array<{ relPath: string; content: string; title: string }>;
}

export function markLegacyDbMigrationCompleted(now = Date.now()): void {
  if (!isXopcDatabaseOpen()) return;
  setMemoryStoreMeta(MIGRATION_META_KEY, String(now), now);
}

/**
 * Best-effort, crash-proof one-time export from existing SQLite user_assertions /
 * user_goals / collaboration_rules / knowledge_items into ~/.xopc/memory/*.md.
 * Never throws if tables are empty or absent.
 * Callers MUST invoke `markLegacyDbMigrationCompleted()` after writing the
 * exported files to disk so a mid-write crash can safely retry.
 */
export function exportLegacyDbToMarkdownFiles(now = Date.now()): LegacyDbExportResult {
  if (!isXopcDatabaseOpen()) {
    return { migrated: false, filesWritten: [] };
  }
  if (getMemoryStoreMeta(MIGRATION_META_KEY)) {
    return { migrated: false, filesWritten: [] };
  }

  const db = getSqliteDatabase();
  const filesWritten: Array<{ relPath: string; content: string; title: string }> = [];

  try {
    const identityLines: string[] = [];
    const ruleLines: string[] = [];
    const prefLines: string[] = [];
    const goalLines: string[] = [];
    const projectMap = new Map<string, { title: string; projectId?: string; decisions: string[]; lessons: string[]; todos: string[]; facts: string[] }>();
    const agentMap = new Map<string, string[]>();
    const topicLines: string[] = [];
    const journalLines: string[] = [];

    // 1. Export active user_assertions
    try {
      const assertions = db.prepare(`
        SELECT a.kind, a.statement, a.authority, a.recorded_at, s.scope_type, s.scope_id
        FROM user_assertions a
        JOIN user_assertion_slots s ON s.slot_id = a.slot_id
        WHERE a.status = 'active' AND a.sensitivity IN ('normal', 'personal')
        ORDER BY a.recorded_at DESC
        LIMIT 80
      `).all() as Array<Record<string, unknown>>;

      for (const row of assertions) {
        const statement = String(row.statement ?? '').trim();
        if (!statement) continue;
        const kind = String(row.kind ?? 'preference');
        const origin = String(row.authority ?? '') === 'user_explicit' ? 'explicit' : 'migrated';
        const date = todayIsoDate(Number(row.recorded_at ?? now));
        const scopeType = String(row.scope_type ?? 'global');
        const scopeId = String(row.scope_id ?? '');
        const line = formatMemoryEntryLine({ content: statement, date, origin });

        if (scopeType === 'agent' && scopeId) {
          const list = agentMap.get(scopeId) ?? [];
          list.push(line);
          agentMap.set(scopeId, list);
        } else if (scopeType === 'project' && scopeId) {
          const slug = slugifyDocName(scopeId);
          const bucket = projectMap.get(slug) ?? {
            title: scopeId,
            projectId: scopeId,
            decisions: [],
            lessons: [],
            todos: [],
            facts: [],
          };
          bucket.facts.push(line);
          projectMap.set(slug, bucket);
        } else if (kind === 'identity' || kind === 'relationship' || kind === 'capability') {
          identityLines.push(line);
        } else {
          prefLines.push(line);
        }
      }
    } catch {
      // Table may be empty or absent on custom DBs; ignore safely.
    }

    // 2. Export active collaboration_rules (prompt rules)
    try {
      const rules = db.prepare(`
        SELECT r.category, r.created_at, rev.statement
        FROM collaboration_rules r
        JOIN collaboration_rule_revisions rev ON rev.revision_id = r.current_revision_id
        WHERE r.status = 'active'
        ORDER BY r.priority ASC, r.created_at DESC
        LIMIT 30
      `).all() as Array<Record<string, unknown>>;

      for (const row of rules) {
        const statement = String(row.statement ?? '').trim();
        if (!statement) continue;
        const isBoundary = String(row.category ?? '') === 'boundary' || String(row.category ?? '') === 'execution';
        ruleLines.push(
          formatMemoryEntryLine({
            content: statement,
            date: todayIsoDate(Number(row.created_at ?? now)),
            isHardRule: isBoundary,
            origin: 'explicit',
          }),
        );
      }
    } catch {
      // Ignore if absent
    }

    // 3. Export active goals
    try {
      const goals = db.prepare(`
        SELECT g.target_at, g.created_at, rev.title, rev.desired_outcome
        FROM user_goals g
        JOIN user_goal_revisions rev ON rev.revision_id = g.current_revision_id
        WHERE g.status = 'active'
        ORDER BY g.declared_importance DESC, g.created_at DESC
        LIMIT 20
      `).all() as Array<Record<string, unknown>>;

      for (const row of goals) {
        const title = String(row.title ?? '').trim();
        const outcome = String(row.desired_outcome ?? '').trim();
        if (!title) continue;
        const text = outcome && outcome !== title ? `${title}：${outcome}` : title;
        goalLines.push(
          formatMemoryEntryLine({
            content: text,
            date: todayIsoDate(Number(row.created_at ?? now)),
            origin: 'explicit',
          }),
        );
      }
    } catch {
      // Ignore if absent
    }

    // 4. Export active knowledge_items (record_class = 'memory')
    try {
      const items = db.prepare(`
        SELECT kind, scope_type, scope_id, content, origin_class, source_conversation_id, updated_at
        FROM knowledge_items
        WHERE record_class = 'memory' AND status = 'active' AND sensitivity IN ('normal', 'personal')
        ORDER BY updated_at DESC
        LIMIT 200
      `).all() as Array<Record<string, unknown>>;

      for (const row of items) {
        const content = String(row.content ?? '').trim();
        if (!content) continue;
        const kind = String(row.kind ?? 'note');
        const scopeType = String(row.scope_type ?? 'global');
        const scopeId = String(row.scope_id ?? '');
        const date = todayIsoDate(Number(row.updated_at ?? now));
        const convId = row.source_conversation_id ? String(row.source_conversation_id) : undefined;
        const sourceRef = convId ? `xopc://chat/${convId}` : undefined;
        const origin = String(row.origin_class ?? '') === 'owner' ? 'explicit' : 'migrated';
        const line = formatMemoryEntryLine({
          content,
          date,
          checked: kind === 'commitment' || kind === 'open_question' ? false : null,
          origin,
          sourceRef,
        });

        if (scopeType === 'project' && scopeId) {
          const slug = slugifyDocName(scopeId);
          const bucket = projectMap.get(slug) ?? {
            title: scopeId,
            projectId: scopeId,
            decisions: [],
            lessons: [],
            todos: [],
            facts: [],
          };
          if (kind === 'decision') bucket.decisions.push(line);
          else if (kind === 'task_lesson') bucket.lessons.push(line);
          else if (kind === 'commitment' || kind === 'open_question') bucket.todos.push(line);
          else bucket.facts.push(line);
          projectMap.set(slug, bucket);
        } else if (scopeType === 'agent' && scopeId) {
          const list = agentMap.get(scopeId) ?? [];
          list.push(line);
          agentMap.set(scopeId, list);
        } else if (kind === 'episode' || kind === 'work_thread') {
          journalLines.push(line);
        } else {
          topicLines.push(line);
        }
      }
    } catch {
      // Ignore if absent
    }

    const combinedPrefLines = [...ruleLines, ...prefLines];

    const hasLegacyData =
      identityLines.length > 0
      || combinedPrefLines.length > 0
      || goalLines.length > 0
      || projectMap.size > 0
      || agentMap.size > 0
      || topicLines.length > 0
      || journalLines.length > 0;

    if (!hasLegacyData) {
      setMemoryStoreMeta(MIGRATION_META_KEY, String(now), now);
      return { migrated: false, filesWritten: [] };
    }

    // Spill profile overflows into topics/general.md instead of silently dropping entries.
    const profileIdentity = identityLines.slice(0, 15);
    const profilePrefs = combinedPrefLines.slice(0, 25);
    const profileGoals = goalLines.slice(0, 10);
    topicLines.push(
      ...identityLines.slice(15),
      ...combinedPrefLines.slice(25),
      ...goalLines.slice(10),
    );

    // Build PROFILE.md
    if (profileIdentity.length || profilePrefs.length || profileGoals.length) {
      const summaryPieces = [
        ...profileIdentity.slice(0, 2),
        ...profilePrefs.slice(0, 2),
        ...profileGoals.slice(0, 1),
      ].map((l) => l.replace(/^-\s+(\[[^\]]+\]\s+)*/g, '').replace(/\s*\*\([^)]+\)\*\s*$/g, '').trim());
      const bio = summaryPieces.length
        ? summaryPieces.join('；') + '。'
        : '已从既有记忆迁移，你可以随时通过上方输入框修正或补充。';

      const profileMd = buildNewDocMarkdown({
        id: 'profile',
        title: '关于你',
        kind: 'profile',
        scope: 'global',
        scopeType: 'global',
        scopeId: '',
        summary: '用户的核心画像、身份背景、长期协作偏好与当前重点目标',
        sections: [
          { title: 'AI 眼中的你', lines: [bio] },
          { title: '身份与背景', lines: profileIdentity },
          { title: '协作偏好与规则', lines: profilePrefs },
          { title: '当前重点与目标', lines: profileGoals },
        ],
        now,
      });
      filesWritten.push({ relPath: 'PROFILE.md', content: profileMd, title: '关于你' });
    } else {
      filesWritten.push({ relPath: 'PROFILE.md', content: buildDefaultProfileMarkdown(now), title: '关于你' });
    }

    for (const [slug, bucket] of projectMap.entries()) {
      const content = buildNewDocMarkdown({
        id: `project-${slug}`,
        title: bucket.title,
        kind: 'project',
        scope: `project:${slug}`,
        scopeType: 'project',
        scopeId: slug,
        projectId: bucket.projectId,
        summary: `${bucket.title} 的决策、经验与项目知识`,
        sections: [
          { title: '决策与规范', lines: [...bucket.decisions, ...bucket.facts].slice(0, 40) },
          { title: '踩坑与经验', lines: bucket.lessons.slice(0, 30) },
          { title: '待办与承诺', lines: bucket.todos.slice(0, 30) },
        ],
        now,
      });
      filesWritten.push({ relPath: `projects/${slug}.md`, content, title: bucket.title });
    }

    for (const [agentId, lines] of agentMap.entries()) {
      const slug = slugifyDocName(agentId);
      const content = buildNewDocMarkdown({
        id: `agent-${slug}`,
        title: `${agentId} 笔记`,
        kind: 'agent',
        scope: `agent:${agentId}`,
        scopeType: 'agent',
        scopeId: agentId,
        summary: `${agentId} 助手的专属工作记忆`,
        sections: [{ title: '核心要点', lines: lines.slice(0, 50) }],
        now,
      });
      filesWritten.push({ relPath: `agents/${slug}.md`, content, title: `${agentId} 笔记` });
    }

    if (topicLines.length) {
      const content = buildNewDocMarkdown({
        id: 'topic-general',
        title: '工作与知识笔记',
        kind: 'topic',
        scope: 'global',
        scopeType: 'global',
        scopeId: '',
        summary: '从旧版工作记忆迁移的通用笔记与经验',
        sections: [{ title: '核心要点', lines: topicLines }],
        now,
      });
      filesWritten.push({ relPath: 'topics/general.md', content, title: '工作与知识笔记' });
    }

    if (journalLines.length) {
      const month = currentMonthSlug(now);
      const content = buildNewDocMarkdown({
        id: `journal-${month}`,
        title: `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月`,
        kind: 'journal',
        scope: 'global',
        scopeType: 'global',
        scopeId: '',
        summary: `${month} 情景日志`,
        sections: [{ title: todayIsoDate(now), lines: journalLines.slice(0, 40) }],
        now,
      });
      filesWritten.push({ relPath: `journal/${month}.md`, content, title: month });
    }

    log.info({ fileCount: filesWritten.length }, 'Prepared legacy SQLite memories for Markdown migration');
    return { migrated: true, filesWritten };
  } catch (err) {
    log.warn({ err }, 'Legacy DB to Markdown export skipped due to error');
    return { migrated: false, filesWritten: [] };
  }
}

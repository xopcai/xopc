import { randomUUID } from 'node:crypto';
import type { Api, Model } from '@earendil-works/pi-ai';

import { inferMemorySensitivity } from '../agent/memory/sensitivity.js';
import type { Config } from '../config/schema.js';
import { createLogger } from '../utils/logger.js';
import { getMemoryFileStore, type MemoryFileStore } from './file-store.js';
import { setMemoryStoreMeta } from './index-store.js';
import { runMemoryJsonCompletion } from './llm-helper.js';
import { HISTORY_SECTION_TITLE, PROFILE_CHAR_BUDGET, todayIsoDate } from './markdown-parser.js';
import type { MemoryReceipt } from './types.js';

const log = createLogger('MemoryStore:Dreaming');

export type DreamingMode = 'daily' | 'reorg';

export interface DreamingReorgStats {
  oversizedDocIds: string[];
  mergedDocIds: string[];
  blockedByReferences: Array<{ docId: string; relPath: string; referringRelPaths: string[] }>;
}

interface DreamingOp {
  target: string;
  sourceTarget?: string;
  section?: string;
  action: 'add' | 'replace' | 'remove' | 'merge';
  content?: string;
  match?: string;
  isHardRule?: boolean;
  recordHistory?: boolean;
}

interface DreamingPayload {
  summary?: string;
  profileNarrative?: string;
  docSummaries?: Record<string, string>;
  operations?: DreamingOp[];
}

export interface DreamingConsolidationResult {
  batchId: string;
  trigger: 'scheduled' | 'manual';
  mode: DreamingMode;
  usedLlm: boolean;
  deduplicatedCount: number;
  archivedTodoCount: number;
  llmAppliedCount: number;
  revisedDocs: string[];
  summary: string;
  receipts: MemoryReceipt[];
  reorgStats?: DreamingReorgStats;
}

const OVERSIZED_DOC_CHARS = 4_000;
const OVERSIZED_DOC_ENTRIES = 40;

const DREAMING_SYSTEM_PROMPT = `You are xopc's Memory Consolidation ("Dreaming 2.0") maintainer.
Your job is to keep ~/.xopc/memory/ clean, concise, non-redundant, and up-to-date.
Return STRICT JSON only. Follow these guardrails:
- Prefer no-op (empty operations) when memory is already stable and clean; avoid churn.
- Never invent facts or derive new reflections solely from old reflection entries.
- Absence is not contradiction: never delete a fact merely because recent journals did not mention it.
- Never overwrite or remove hard rules / explicit negative boundaries ("不要…", "别推送…") based on older engagement; only newer explicit user reversal or expiry can clear them.
- Resolve any stray relative dates ("昨天", "上周", "tomorrow", etc.) to absolute YYYY-MM-DD dates when consolidating (keep relative words only in recurring rules).
- Daily mode is conservative with directory topology: do NOT merge or reorganize top-level topic files unless clearly duplicated.`;

const REORG_SYSTEM_PROMPT = `You are xopc's Weekly Memory Reorganization ("Reorg") maintainer.
Your job is purely structural hygiene across the full ~/.xopc/memory/ inventory:
- Merge obvious duplicate topic documents via action="merge" (specifying sourceTarget -> target).
- Tighten oversized documents or deduplicate entries across files without losing unique facts.
- Refresh stale or missing one-line docSummaries for INDEX.md so every file has an accurate pointer.
Return STRICT JSON only. Strict guardrails:
- NEVER infer or invent new user facts from existing memory files.
- NEVER overwrite or remove hard rules / pinned entries.
- Prefer no-op (empty operations) when the directory topology and summaries are already healthy.`;

let activeDreamingRun: Promise<DreamingConsolidationResult> | null = null;

function entryRetentionScore(entry: {
  pinned: boolean;
  isHardRule: boolean;
  checked: boolean | null;
  origin: string;
}): number {
  return (
    (entry.pinned ? 8 : 0)
    + (entry.isHardRule ? 4 : 0)
    + (entry.origin === 'explicit' ? 2 : 0)
    + (entry.checked === true ? 1 : 0)
  );
}

/**
 * Controlled 4-phase Dreaming 2.0 consolidation:
 * 1. Deterministic hygiene: deduplicate identical lines & archive >30d completed todos
 * 2. LLM consolidation (when available): promote recurring journal items, merge duplicates, resolve contradictions
 * 3. Refresh PROFILE.md narrative ("AI 眼中的你") & per-doc frontmatter summaries
 * 4. Regenerate INDEX.md & FTS5 shadow index under a single revertible batchId
 */
export async function runDreamingConsolidation(input: {
  config: Config | undefined;
  agentId: string;
  trigger: 'scheduled' | 'manual';
  mode?: DreamingMode;
  store?: MemoryFileStore;
  modelOverride?: Model<Api>;
}): Promise<DreamingConsolidationResult> {
  if (activeDreamingRun && !input.store) {
    return activeDreamingRun;
  }
  const runPromise = runDreamingConsolidationInner(input);
  if (!input.store) {
    activeDreamingRun = runPromise;
    void runPromise.finally(() => {
      if (activeDreamingRun === runPromise) {
        activeDreamingRun = null;
      }
    });
  }
  return runPromise;
}

async function runDreamingConsolidationInner(input: {
  config: Config | undefined;
  agentId: string;
  trigger: 'scheduled' | 'manual';
  mode?: DreamingMode;
  store?: MemoryFileStore;
  modelOverride?: Model<Api>;
}): Promise<DreamingConsolidationResult> {
  const mode: DreamingMode = input.mode ?? 'daily';
  const store = input.store ?? getMemoryFileStore();
  store.ensureInitialized();
  const batchId = `${mode === 'reorg' ? 'reorg' : 'dream'}-${randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const thirtyDaysAgo = todayIsoDate(now - 30 * 86_400_000);
  const receipts: MemoryReceipt[] = [];
  const revisedDocSet = new Set<string>();
  let deduplicatedCount = 0;
  let archivedTodoCount = 0;
  const reorgStats: DreamingReorgStats = {
    oversizedDocIds: [],
    mergedDocIds: [],
    blockedByReferences: [],
  };

  // Phase 1: Deterministic hygiene across all active docs
  const activeDocs = store.listDocs({ includeArchive: false });
  for (const meta of activeDocs) {
    const doc = store.readDoc(meta.docId);
    if (!doc) continue;
    const keptByHash = new Map<string, { entry: (typeof doc.entries)[number]; lineIdx: number }>();
    const lines = doc.rawMarkdown.split('\n');
    const linesToDrop = new Set<number>();
    const archivedTodos: string[] = [];
    const preferLater = doc.frontmatter.kind !== 'journal';

    for (const entry of doc.entries) {
      const lineIdx = entry.lineStart - 1;
      const existing = keptByHash.get(entry.normalizedHash);
      if (existing) {
        const existingScore = entryRetentionScore(existing.entry);
        const candidateScore = entryRetentionScore(entry);
        const existingDate = existing.entry.entryDate ?? '';
        const candidateDate = entry.entryDate ?? '';
        const candidateWins =
          candidateScore > existingScore
          || (candidateScore === existingScore && candidateDate > existingDate)
          || (candidateScore === existingScore && candidateDate === existingDate && preferLater);
        if (candidateWins) {
          linesToDrop.add(existing.lineIdx);
          keptByHash.set(entry.normalizedHash, { entry, lineIdx });
        } else {
          linesToDrop.add(lineIdx);
        }
        deduplicatedCount++;
        continue;
      }
      keptByHash.set(entry.normalizedHash, { entry, lineIdx });
    }

    for (const { entry, lineIdx } of keptByHash.values()) {
      if (entry.checked === true && entry.entryDate && entry.entryDate < thirtyDaysAgo) {
        linesToDrop.add(lineIdx);
        archivedTodos.push(entry.rawText);
        archivedTodoCount++;
      }
    }

    if (linesToDrop.size > 0) {
      // Persist archived completed todos BEFORE stripping them from the source document
      // so a write error or first-time archive creation can never lose records.
      if (archivedTodos.length > 0) {
        const year = String(new Date(now).getFullYear());
        const archivePath = `.archive/${year}-completed.md`;
        const archiveDoc = store.readDocByPath(archivePath);
        const existingContent = archiveDoc?.rawMarkdown
          ?? `---\nid: archive-${year}-completed\ntitle: ${year}年已完成归档\nkind: archive\nscope: global\nupdated: ${todayIsoDate(now)}\n---\n\n## 已完成事项\n`;
        const nextArchive = `${existingContent.trimEnd()}\n${archivedTodos.join('\n')}\n`;
        await store.upsertRawDocByPath(archivePath, nextArchive, {
          actor: 'dreaming',
          batchId,
          reason: `归档 ${archivedTodos.length} 条已完成待办`,
        });
      }

      const nextRaw = lines.filter((_, idx) => !linesToDrop.has(idx)).join('\n');
      await store.replaceRawDoc(doc.docId, nextRaw, {
        actor: 'dreaming',
        batchId,
        reason: `整理「${doc.frontmatter.title}」：去重并归档已完成旧待办`,
      });
      revisedDocSet.add(doc.docId);
    }
  }

  // Phase 2: LLM-assisted consolidation (Promote, Consolidate, Refresh narrative & summaries)
  let usedLlm = false;
  let llmAppliedCount = 0;
  let llmSummary = '';

  const activeDocsAfterHygiene = store.listDocs({ includeArchive: false });
  const oversizedDocs = activeDocsAfterHygiene.filter(
    (d) => d.kind !== 'journal' && (d.charCount > OVERSIZED_DOC_CHARS || d.entryCount > OVERSIZED_DOC_ENTRIES),
  );
  reorgStats.oversizedDocIds = oversizedDocs.map((d) => d.docId);

  const profile = store.readProfile();
  const index = store.readIndex();
  const latestJournalMeta = activeDocsAfterHygiene
    .filter((d) => d.kind === 'journal')
    .sort((a, b) => b.relPath.localeCompare(a.relPath))[0];
  const latestJournal = latestJournalMeta ? store.readDoc(latestJournalMeta.docId) : undefined;
  const topicAndProjectDocs = activeDocsAfterHygiene.filter((d) => d.kind === 'project' || d.kind === 'topic');
  const sampleLimit = mode === 'reorg' ? 12 : 6;
  const projectSamples = topicAndProjectDocs
    .slice(0, sampleLimit)
    .map((d) => {
      const full = store.readDoc(d.docId);
      return full ? `### ${full.frontmatter.title} (id=${full.docId}, path=${full.relPath}, chars=${d.charCount}, entries=${d.entryCount})\n${full.rawMarkdown.slice(0, 1_400)}` : '';
    })
    .filter(Boolean)
    .join('\n\n');

  const fullInventoryLines = activeDocsAfterHygiene
    .map((d) => {
      const flag = oversizedDocs.some((o) => o.docId === d.docId) ? ' [OVERSIZED]' : '';
      return `- ${d.docId} (${d.relPath}, kind=${d.kind}, entries=${d.entryCount}, chars=${d.charCount})${flag}: ${d.summary || '(no summary)'}`;
    })
    .join('\n');

  const hasSubstantiveContent = profile.entries.length > 0 || (latestJournal?.entries.length ?? 0) > 0 || projectSamples.length > 0;
  if (hasSubstantiveContent) {
    const userPrompt = mode === 'reorg'
      ? `Today: ${todayIsoDate(now)}
Mode: Weekly Structural Reorganization (Reorg)
Full Active Memory Inventory (${activeDocsAfterHygiene.length} docs):
${fullInventoryLines}

Oversized docs needing tightening/summary review: ${reorgStats.oversizedDocIds.join(', ') || '(none)'}

Sampled Project/Topic Notes:
${projectSamples.slice(0, 8_000)}

Perform conservative structural reorganization and return STRICT JSON:
{
  "summary": "1-sentence Chinese summary of structural changes (or note that structure is healthy)",
  "docSummaries": { "<docId>": "1-line concrete refreshed summary for INDEX.md" },
  "operations": [
    {
      "action": "merge | replace | remove",
      "sourceTarget": "topic:<duplicate-slug> (required only for action=merge)",
      "target": "profile | project:<slug> | topic:<slug>",
      "section": "section heading",
      "content": "concise tightened entry",
      "match": "existing substring for replace/remove",
      "recordHistory": true
    }
  ]
}
Rules:
- Max 12 operations. Emit 0 operations if topology and summaries are already healthy.
- Only use action="merge" for clearly duplicate topic files; never merge PROFILE.md or distinct projects.
- Preserve all unique durable facts; never invent new facts from old notes.
- Refresh vague or empty docSummaries so every file in INDEX.md has a concrete one-line description.`
      : `Today: ${todayIsoDate(now)}
PROFILE.md budget: ${PROFILE_CHAR_BUDGET} chars (currently ${profile.charCount} chars).

Current PROFILE.md:
${profile.rawMarkdown}

Current INDEX.md:
${index}

Recent Journal:
${latestJournal?.rawMarkdown.slice(0, 3_000) ?? '(empty)'}

Active Project/Topic Notes:
${projectSamples.slice(0, 6_000)}

Perform controlled memory consolidation and return STRICT JSON:
{
  "summary": "1-sentence Chinese summary of what was consolidated",
  "profileNarrative": "Refreshed 2-3 sentence '## AI 眼中的你' portrait based ONLY on verified facts in PROFILE.md (omit if no improvement needed)",
  "docSummaries": { "<docId>": "1-line refreshed summary for INDEX.md" },
  "operations": [
    {
      "target": "profile | project:<slug> | topic:<slug>",
      "section": "section heading",
      "action": "add | replace | remove",
      "content": "concise consolidated entry",
      "match": "existing substring for replace/remove",
      "recordHistory": true
    }
  ]
}
Rules:
- Max 12 operations. Emit 0 operations if no durable consolidation or cleanup is needed.
- Promote recurring durable insights from Journal into Profile or Project/Topic docs (skip one-off transactions or assistant promises).
- Merge near-duplicate entries into one crisp line via replace + remove.
- Resolve direct contradictions by keeping the newer dated fact and setting recordHistory=true; never remove a fact simply because recent notes did not mention it.
- Convert relative time references into absolute YYYY-MM-DD dates (keep relative phrasing only in recurring rules).
- Preserve explicit negative delivery/behavior boundaries over older positive engagement.
- If PROFILE.md exceeds ${PROFILE_CHAR_BUDGET} chars, tighten redundant phrasing without losing explicit rules.`;

    const payload = await runMemoryJsonCompletion<DreamingPayload>({
      config: input.config,
      agentId: input.agentId,
      operation: mode === 'reorg' ? 'memory_v2.reorg' : 'memory_v2.dreaming',
      systemPrompt: mode === 'reorg' ? REORG_SYSTEM_PROMPT : DREAMING_SYSTEM_PROMPT,
      userPrompt,
      timeoutMs: 60_000,
      modelOverride: input.modelOverride,
    });

    if (payload) {
      usedLlm = true;
      llmSummary = typeof payload.summary === 'string' ? payload.summary.trim() : '';

      const ops = Array.isArray(payload.operations) ? payload.operations.slice(0, 12) : [];
      for (const op of ops) {
        if (!op || typeof op.target !== 'string') continue;

        if (op.action === 'merge') {
          if (mode !== 'reorg' || typeof op.sourceTarget !== 'string' || !op.sourceTarget.trim()) {
            continue;
          }
          try {
            const sourceResolved = store.resolveTargetDocPath(op.sourceTarget);
            const targetResolved = store.resolveTargetDocPath(op.target);
            const sourceDoc = store.readDocByPath(sourceResolved.relPath);
            if (
              !sourceDoc
              || sourceDoc.frontmatter.kind === 'profile'
              || sourceDoc.frontmatter.kind === 'journal'
              || sourceDoc.frontmatter.kind === 'archive'
              || targetResolved.kind === 'archive'
              || targetResolved.kind === 'journal'
              || sourceResolved.relPath === targetResolved.relPath
            ) {
              continue;
            }
            // Fail-closed reference check before removing merged source document.
            const refScan = store.scanIncomingReferences(sourceDoc.docId);
            const externalRefs = refScan.referringDocs.filter((r) => r.relPath !== targetResolved.relPath);
            if (externalRefs.length > 0) {
              reorgStats.blockedByReferences.push({
                docId: sourceDoc.docId,
                relPath: sourceDoc.relPath,
                referringRelPaths: externalRefs.map((r) => r.relPath),
              });
              continue;
            }
            for (const entry of sourceDoc.entries) {
              if (entry.sectionTitle === HISTORY_SECTION_TITLE) continue;
              const r = await store.patchTarget(
                op.target,
                {
                  action: 'add',
                  section: op.section || entry.sectionTitle,
                  content: entry.cleanText,
                  date: entry.entryDate,
                  pinned: entry.pinned,
                  isHardRule: entry.isHardRule,
                  checked: entry.checked,
                  origin: entry.origin,
                  sourceRef: entry.sourceRef,
                },
                {
                  actor: 'dreaming',
                  batchId,
                  reason: `结构重组：合并「${sourceDoc.frontmatter.title}」条目`,
                  skipSuppressionCheck: true,
                },
              );
              if (r.status !== 'noop' && r.status !== 'suppressed') {
                receipts.push(r);
                revisedDocSet.add(r.docId);
              }
            }
            const del = await store.deleteDoc(sourceDoc.docId, {
              actor: 'dreaming',
              batchId,
              reason: `结构重组：已合并至「${targetResolved.relPath}」`,
            });
            if (del.deleted) {
              reorgStats.mergedDocIds.push(sourceDoc.docId);
              revisedDocSet.add(sourceDoc.docId);
              llmAppliedCount++;
            }
          } catch (err) {
            log.warn({ err, sourceTarget: op.sourceTarget, target: op.target }, 'Skipping invalid Reorg merge operation');
          }
          continue;
        }

        if (!['add', 'replace', 'remove'].includes(op.action)) {
          continue;
        }
        if (mode === 'reorg' && op.action === 'add') {
          // Reorg never invents new facts; additions only happen via `merge`.
          continue;
        }
        if (op.content) {
          const sens = inferMemorySensitivity(op.content);
          if (sens === 'secret' || sens === 'regulated') continue;
        }
        // Protect hard rules and pinned entries from automatic Dreaming overwrite/removal.
        if (op.action === 'remove' || op.action === 'replace') {
          const resolved = store.resolveTargetDocPath(op.target);
          const existingDoc = store.readDocByPath(resolved.relPath);
          const needle = typeof op.match === 'string'
            ? op.match.normalize('NFKC').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim().toLowerCase()
            : '';
          const matchedEntries = existingDoc && needle
            ? existingDoc.entries.filter((e) =>
              e.cleanText.normalize('NFKC').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").toLowerCase().includes(needle)
              || e.rawText.normalize('NFKC').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").toLowerCase().includes(needle),
            )
            : [];
          if (matchedEntries.some((e) => e.isHardRule || e.pinned)) {
            continue;
          }
        }
        try {
          const r = await store.patchTarget(
            op.target,
            {
              action: op.action,
              section: op.section,
              content: op.content,
              match: op.match,
              isHardRule: op.isHardRule,
              recordHistory: op.recordHistory ?? (op.action === 'replace'),
              origin: 'learned',
            },
            {
              actor: 'dreaming',
              batchId,
              reason: llmSummary || 'Dreaming 记忆整理',
            },
          );
          if (r.status !== 'noop' && r.status !== 'suppressed') {
            receipts.push(r);
            revisedDocSet.add(r.docId);
            llmAppliedCount++;
          }
        } catch (err) {
          log.warn({ err, target: op.target }, 'Skipping invalid Dreaming operation');
        }
      }

      if (typeof payload.profileNarrative === 'string' && payload.profileNarrative.trim()) {
        const r = await store.patchDoc(
          'profile',
          { action: 'set_summary', content: payload.profileNarrative.trim() },
          {
            actor: 'dreaming',
            batchId,
            reason: 'Dreaming 刷新「AI 眼中的你」画像摘要',
          },
        );
        if (r.status !== 'noop') {
          receipts.push(r);
          revisedDocSet.add('profile');
          llmAppliedCount++;
        }
      }

      if (payload.docSummaries && typeof payload.docSummaries === 'object') {
        for (const [docId, docSummary] of Object.entries(payload.docSummaries)) {
          if (typeof docSummary !== 'string' || !docSummary.trim()) continue;
          const doc = store.readDoc(docId);
          if (!doc || doc.frontmatter.summary === docSummary.trim()) continue;
          const r = await store.patchDoc(
            docId,
            { action: 'update_meta', summary: docSummary.trim() },
            {
              actor: 'dreaming',
              batchId,
              reason: `更新「${doc.frontmatter.title}」目录摘要`,
            },
          );
          if (r.status !== 'noop') {
            revisedDocSet.add(docId);
          }
        }
      }
    }
  }

  store.reindexAll();
  store.regenerateIndex();
  setMemoryStoreMeta('last_dreaming_at', String(now), now);

  const summary = llmSummary
    || (deduplicatedCount || archivedTodoCount || llmAppliedCount
      ? `完成整理：去重 ${deduplicatedCount} 条、归档已完成待办 ${archivedTodoCount} 条、精炼合并 ${llmAppliedCount} 项。`
      : '记忆库已保持整洁，本次无需变更，已刷新索引。');

  setMemoryStoreMeta('last_dreaming_summary', summary, now);
  log.info({ batchId, trigger: input.trigger, mode, usedLlm, deduplicatedCount, archivedTodoCount, llmAppliedCount }, summary);

  return {
    batchId,
    trigger: input.trigger,
    mode,
    usedLlm,
    deduplicatedCount,
    archivedTodoCount,
    llmAppliedCount,
    revisedDocs: [...revisedDocSet],
    summary,
    receipts,
    ...(mode === 'reorg' ? { reorgStats } : {}),
  };
}

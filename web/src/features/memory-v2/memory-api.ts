import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type MemoryDocKind = 'profile' | 'project' | 'topic' | 'agent' | 'journal' | 'archive';
export type MemoryScopeType = 'global' | 'project' | 'agent';
export type MemoryEntryOrigin = 'explicit' | 'learned' | 'verified' | 'manual' | 'migrated';
export type MemoryRevisionActor =
  | 'user'
  | 'agent_tool'
  | 'background_learn'
  | 'dreaming'
  | 'external_edit'
  | 'migration';

export interface IndexedMemoryDoc {
  docId: string;
  relPath: string;
  kind: MemoryDocKind;
  title: string;
  scopeType: MemoryScopeType;
  scopeId: string;
  projectId?: string;
  summary: string;
  contentHash: string;
  lineCount: number;
  charCount: number;
  entryCount: number;
  updatedAt: number;
  indexedAt: number;
}

export interface MemoryTreeResponse {
  memoryDir: string;
  profile: IndexedMemoryDoc | null;
  projects: IndexedMemoryDoc[];
  topics: IndexedMemoryDoc[];
  agents: IndexedMemoryDoc[];
  journals: IndexedMemoryDoc[];
  archives: IndexedMemoryDoc[];
  recentRevisionCount: number;
  totalEntries: number;
  profileCharLimit: number;
  lastDreamingAt?: number;
  lastDreamingSummary?: string;
}

export interface ParsedMemoryEntry {
  entryKey: string;
  docId: string;
  sectionTitle: string;
  lineStart: number;
  lineEnd: number;
  entryDate?: string;
  pinned: boolean;
  isHardRule: boolean;
  checked: boolean | null;
  origin: MemoryEntryOrigin;
  sourceRef?: string;
  sourceLabel?: string;
  rawText: string;
  cleanText: string;
  normalizedHash: string;
}

export interface ParsedMemorySection {
  title: string;
  lineStart: number;
  lineEnd: number;
  bodyText: string;
  entries: ParsedMemoryEntry[];
}

export interface ParsedMemoryDoc {
  docId: string;
  relPath: string;
  frontmatter: {
    id: string;
    title: string;
    kind: MemoryDocKind;
    scope: string;
    scopeType: MemoryScopeType;
    scopeId: string;
    projectId?: string;
    summary: string;
    updated: string;
  };
  narrativeSummary?: string;
  sections: ParsedMemorySection[];
  entries: ParsedMemoryEntry[];
  rawMarkdown: string;
  contentHash: string;
  lineCount: number;
  charCount: number;
  updatedAt: number;
}

export interface MemoryReceipt {
  status: 'saved' | 'updated' | 'removed' | 'suppressed' | 'noop';
  revisionId?: string;
  batchId?: string;
  docId: string;
  docTitle: string;
  relPath: string;
  scopeType: MemoryScopeType;
  scopeId: string;
  section?: string;
  action: string;
  summary: string;
  previousContent?: string;
  newContent?: string;
}

export interface MemoryRevision {
  revisionId: string;
  batchId: string;
  docId: string;
  relPath: string;
  docTitle: string;
  actor: MemoryRevisionActor;
  action: 'create' | 'update' | 'delete' | 'consolidate' | 'revert' | 'migrate';
  summary: string;
  diffUnified: string;
  createdAt: number;
  revertedAt?: number;
}

export interface MemorySearchHit {
  entryKey: string;
  docId: string;
  docTitle: string;
  docKind: MemoryDocKind;
  relPath: string;
  scopeType: MemoryScopeType;
  scopeId: string;
  sectionTitle: string;
  entryDate?: string;
  pinned: boolean;
  isHardRule: boolean;
  origin: MemoryEntryOrigin;
  sourceRef?: string;
  cleanText: string;
  rawText: string;
  bm25Score: number;
  recencyScore: number;
  frequencyScore: number;
  feedbackScore: number;
  finalScore: number;
  recallCount: number;
}

export interface MemoryRecallDebugResult {
  query: string;
  tier0: { rendered: string; profileChars: number; indexLines: number; docIds: string[] };
  tier1Items: Array<{
    id: string;
    entryKey?: string;
    docId: string;
    docTitle: string;
    docKind: MemoryDocKind;
    relPath: string;
    sectionTitle: string;
    entryDate?: string;
    origin: MemoryEntryOrigin;
    sourceRef?: string;
    text: string;
    score: number;
    reason: string;
  }>;
  searchHits: MemorySearchHit[];
  renderedDynamicContext: string;
  totalChars: number;
}

export interface DreamingConsolidationResult {
  batchId: string;
  trigger: 'scheduled' | 'manual';
  usedLlm: boolean;
  deduplicatedCount: number;
  archivedTodoCount: number;
  llmAppliedCount: number;
  revisedDocs: string[];
  summary: string;
  receipts: MemoryReceipt[];
}

export interface MemoryPrivacySettings {
  memoryEnabled: boolean;
  showMemoryReferences: boolean;
  sensitiveWritePolicy: 'deny' | 'confirm' | 'allow';
}

export function fetchMemoryTree(): Promise<MemoryTreeResponse> {
  return fetchJson<MemoryTreeResponse>(apiUrl('/api/memory/tree'));
}

export async function fetchMemoryDoc(docId: string): Promise<ParsedMemoryDoc> {
  const res = await fetchJson<{ doc: ParsedMemoryDoc }>(apiUrl(`/api/memory/docs/${encodeURIComponent(docId)}`));
  return res.doc;
}

export async function createMemoryDoc(input: {
  kind: 'project' | 'topic' | 'agent' | 'journal';
  title: string;
  summary?: string;
}): Promise<ParsedMemoryDoc> {
  const res = await fetchJson<{ doc: ParsedMemoryDoc }>(apiUrl('/api/memory/docs'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return res.doc;
}

export function saveMemoryDocRaw(docId: string, rawMarkdown: string, reason?: string): Promise<{ doc: ParsedMemoryDoc }> {
  return fetchJson<{ doc: ParsedMemoryDoc }>(apiUrl(`/api/memory/docs/${encodeURIComponent(docId)}/raw`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rawMarkdown, reason }),
  });
}

export function patchMemoryDoc(
  docId: string,
  patch: {
    action: 'add' | 'replace' | 'remove' | 'toggle_pin' | 'toggle_check' | 'set_summary' | 'update_meta';
    section?: string;
    content?: string;
    match?: string;
    entryKey?: string;
    pinned?: boolean;
    isHardRule?: boolean;
    checked?: boolean;
    recordHistory?: boolean;
    title?: string;
    summary?: string;
  },
): Promise<{ receipt: MemoryReceipt; doc: ParsedMemoryDoc }> {
  return fetchJson<{ receipt: MemoryReceipt; doc: ParsedMemoryDoc }>(
    apiUrl(`/api/memory/docs/${encodeURIComponent(docId)}/patch`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  );
}

export function deleteMemoryDoc(docId: string): Promise<{ deleted: boolean; revisionId?: string }> {
  return fetchJson<{ deleted: boolean; revisionId?: string }>(
    apiUrl(`/api/memory/docs/${encodeURIComponent(docId)}`),
    { method: 'DELETE' },
  );
}

export function quickCorrectProfile(instruction: string): Promise<{
  batchId: string;
  receipts: MemoryReceipt[];
  doc: ParsedMemoryDoc;
  usedLlm: boolean;
}> {
  return fetchJson(apiUrl('/api/memory/quick-correct'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instruction }),
  });
}

export async function searchMemory(query: string, includeArchive = false): Promise<MemorySearchHit[]> {
  const params = new URLSearchParams({ q: query });
  if (includeArchive) params.set('includeArchive', 'true');
  const res = await fetchJson<{ hits: MemorySearchHit[] }>(apiUrl(`/api/memory/search?${params.toString()}`));
  return res.hits;
}

export async function fetchMemoryRevisions(limit = 40, docId?: string): Promise<MemoryRevision[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (docId) params.set('docId', docId);
  const res = await fetchJson<{ revisions: MemoryRevision[] }>(apiUrl(`/api/memory/revisions?${params.toString()}`));
  return res.revisions;
}

export function revertMemoryRevision(revisionId: string): Promise<{ reverted: boolean; docId?: string; doc?: ParsedMemoryDoc }> {
  return fetchJson(apiUrl(`/api/memory/revisions/${encodeURIComponent(revisionId)}/revert`), {
    method: 'POST',
  });
}

export function triggerMemoryConsolidation(): Promise<DreamingConsolidationResult> {
  return fetchJson<DreamingConsolidationResult>(apiUrl('/api/memory/consolidate'), {
    method: 'POST',
  });
}

export function rebuildMemoryIndex(): Promise<{ ok: boolean; indexed: number; removed: number }> {
  return fetchJson(apiUrl('/api/memory/reindex'), { method: 'POST' });
}

export function debugMemoryRecall(input: { query: string; projectSlug?: string; agentId?: string }): Promise<MemoryRecallDebugResult> {
  return fetchJson<MemoryRecallDebugResult>(apiUrl('/api/memory/debug-recall'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function submitMemoryItemFeedback(entryKey: string, docId: string, rating: 'helpful' | 'irrelevant'): Promise<{ ok: boolean }> {
  return fetchJson(apiUrl('/api/memory/feedback'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entryKey, docId, rating }),
  });
}

export async function fetchMemoryPrivacySettings(): Promise<MemoryPrivacySettings> {
  const res = await fetchJson<{ settings?: Partial<MemoryPrivacySettings> }>(apiUrl('/api/user-model?view=about'));
  return {
    memoryEnabled: res.settings?.memoryEnabled ?? true,
    showMemoryReferences: res.settings?.showMemoryReferences ?? true,
    sensitiveWritePolicy: res.settings?.sensitiveWritePolicy ?? 'confirm',
  };
}

export function updateMemoryPrivacySettings(patch: Partial<MemoryPrivacySettings>): Promise<unknown> {
  return fetchJson(apiUrl('/api/user-model/settings'), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function exportAllMemoryBundle(): Promise<unknown> {
  return fetchJson(apiUrl('/api/memory/export'));
}

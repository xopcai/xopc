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

export type MemoryRevisionAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'consolidate'
  | 'revert'
  | 'migrate';

export interface MemoryDocFrontmatter {
  id: string;
  title: string;
  kind: MemoryDocKind;
  scope: string;
  scopeType: MemoryScopeType;
  scopeId: string;
  projectId?: string;
  summary: string;
  updated: string;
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
  frontmatter: MemoryDocFrontmatter;
  narrativeSummary?: string;
  sections: ParsedMemorySection[];
  entries: ParsedMemoryEntry[];
  rawMarkdown: string;
  contentHash: string;
  lineCount: number;
  charCount: number;
  updatedAt: number;
}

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
}

export interface MemoryPatchOp {
  action: 'add' | 'replace' | 'remove' | 'toggle_pin' | 'toggle_check' | 'set_summary' | 'update_meta';
  section?: string;
  content?: string;
  match?: string;
  entryKey?: string;
  date?: string;
  pinned?: boolean;
  isHardRule?: boolean;
  checked?: boolean | null;
  origin?: MemoryEntryOrigin;
  sourceRef?: string;
  recordHistory?: boolean;
  title?: string;
  summary?: string;
  projectId?: string;
}

export interface MemoryWriteMeta {
  actor: MemoryRevisionActor;
  reason?: string;
  batchId?: string;
  conversationId?: string;
  skipSuppressionCheck?: boolean;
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
  action: MemoryPatchOp['action'];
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
  action: MemoryRevisionAction;
  summary: string;
  diffUnified: string;
  beforeContent?: string;
  afterContent?: string;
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
  projectId?: string;
  sectionTitle: string;
  entryDate?: string;
  pinned: boolean;
  isHardRule: boolean;
  origin: MemoryEntryOrigin;
  sourceRef?: string;
  cleanText: string;
  rawText: string;
  updatedAt: number;
  bm25Score: number;
  recencyScore: number;
  frequencyScore: number;
  feedbackScore: number;
  finalScore: number;
  recallCount: number;
  lastRecalledAt?: number;
}

export interface Tier0ContextSnapshot {
  rendered: string;
  profileChars: number;
  indexLines: number;
  docIds: string[];
  contentHash?: string;
}

export interface Tier1RecallItem {
  id: string;
  entryKey?: string;
  docId: string;
  docTitle: string;
  docKind: MemoryDocKind;
  relPath: string;
  sectionTitle: string;
  entryDate?: string;
  pinned?: boolean;
  isHardRule?: boolean;
  contentHash?: string;
  origin: MemoryEntryOrigin;
  sourceRef?: string;
  text: string;
  score: number;
  reason: 'bound_project' | 'recent_journal' | 'fts_search' | 'agent_doc';
}

export interface MemoryRecallDebugResult {
  query: string;
  tier0: Tier0ContextSnapshot;
  tier1Items: Tier1RecallItem[];
  searchHits: MemorySearchHit[];
  renderedDynamicContext: string;
  totalChars: number;
}

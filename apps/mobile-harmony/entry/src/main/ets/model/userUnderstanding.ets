export interface XopcMemoryDocMeta {
  docId: string;
  relPath: string;
  kind: string;
  title: string;
  scopeType: string;
  scopeId: string;
  summary: string;
  lineCount: number;
  charCount: number;
  entryCount: number;
  updatedAt: number;
}

export interface XopcMemoryTreeResponse {
  memoryDir: string;
  profile?: XopcMemoryDocMeta;
  projects: XopcMemoryDocMeta[];
  topics: XopcMemoryDocMeta[];
  agents: XopcMemoryDocMeta[];
  journals: XopcMemoryDocMeta[];
  recentRevisionCount: number;
  totalEntries: number;
  profileCharLimit: number;
  lastDreamingSummary?: string;
}

export interface XopcMemoryDocFrontmatter {
  id: string;
  title: string;
  kind: string;
  scope: string;
  scopeType: string;
  scopeId: string;
  summary: string;
  updated: string;
}

export interface XopcMemoryParsedEntry {
  entryKey: string;
  docId: string;
  sectionTitle: string;
  entryDate?: string;
  pinned: boolean;
  isHardRule: boolean;
  checked?: boolean | null;
  origin: string;
  sourceRef?: string;
  rawText: string;
  cleanText: string;
}

export interface XopcMemoryParsedSection {
  title: string;
  bodyText: string;
  entries: XopcMemoryParsedEntry[];
}

export interface XopcMemoryParsedDoc {
  docId: string;
  relPath: string;
  frontmatter: XopcMemoryDocFrontmatter;
  narrativeSummary?: string;
  sections: XopcMemoryParsedSection[];
  rawMarkdown: string;
  lineCount: number;
  charCount: number;
  updatedAt: number;
}

export interface XopcMemoryDocResponse {
  doc: XopcMemoryParsedDoc;
}

export interface XopcMemoryReceipt {
  status: string;
  revisionId?: string;
  docId: string;
  docTitle: string;
  summary: string;
  newContent?: string;
}

export interface XopcMemoryPatchResponse {
  receipt: XopcMemoryReceipt;
  doc: XopcMemoryParsedDoc;
}

export interface XopcMemoryRawSaveResponse {
  doc: XopcMemoryParsedDoc;
  revision?: XopcMemoryRevision;
}

export interface XopcMemoryRevision {
  revisionId: string;
  batchId: string;
  docId: string;
  relPath: string;
  docTitle: string;
  actor: string;
  action: string;
  summary: string;
  diffUnified: string;
  createdAt: number;
  revertedAt?: number;
}

export interface XopcMemoryRevisionsResponse {
  revisions: XopcMemoryRevision[];
}

export interface XopcMemorySearchHit {
  entryKey: string;
  docId: string;
  docTitle: string;
  docKind: string;
  sectionTitle: string;
  entryDate?: string;
  cleanText: string;
  finalScore: number;
}

export interface XopcMemorySearchResponse {
  hits: XopcMemorySearchHit[];
}

export interface XopcMemoryQuickCorrectResponse {
  batchId: string;
  receipts: XopcMemoryReceipt[];
  doc: XopcMemoryParsedDoc;
}

export interface XopcMemoryConsolidationResult {
  batchId: string;
  summary: string;
}

export interface XopcMemorySettings {
  memoryEnabled: boolean;
  showMemoryReferences: boolean;
  sensitiveWritePolicy: string;
}

export interface XopcMemorySettingsContainer {
  settings?: XopcMemorySettings;
}

export interface XopcMemoryPatchPayload {
  action: string;
  section?: string;
  content?: string;
  entryKey?: string;
  pinned?: boolean;
  isHardRule?: boolean;
  checked?: boolean | null;
  recordHistory?: boolean;
}

export interface XopcTurnMemoryReference {
  objectType: string;
  objectId: string;
  included: boolean;
  content: string;
  origin?: string;
  sourceLabel?: string;
  docId?: string;
  docTitle?: string;
  sectionTitle?: string;
  entryKey?: string;
  entryDate?: string;
  sourceRef?: string;
}

export interface XopcTurnExecutionContextResponse {
  turnId?: string;
  resolvedItems: XopcTurnMemoryReference[];
}

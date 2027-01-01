export type XopcShareKind = 'file' | 'directory' | 'site' | 'zip' | 'note' | 'session' | 'file_artifact' | 'living_space';
export type XopcShareReachability = 'public' | 'tailnet' | 'lan' | 'local-only';

export interface XopcShareItem {
  id: string;
  kind: XopcShareKind;
  fileName: string;
  shareUrl: string;
  lanUrl?: string | null;
  reachability: XopcShareReachability;
  reachabilityHint?: string | null;
  createdAt: string;
  expiresAt: string;
  downloadCount?: number;
  viewCount?: number;
  maxViews?: number | null;
  revoked: boolean;
  expired: boolean;
  description?: string | null;
  workspaceRelativePath?: string;
  sourceVersion?: number;
  snapshotRevision?: number;
  messageCount?: number;
  attachmentCount?: number;
  hosted?: boolean;
}

export interface XopcShareListResult {
  items: XopcShareItem[];
  hostedConnected: boolean;
}

export interface XopcShareListPayload { shares: XopcShareItem[]; }
export interface XopcShareListEnvelope { ok: boolean; payload: XopcShareListPayload; }

export type XopcHostedPublicationKind = 'session_document' | 'note_document' | 'static_site' | 'file_artifact' | 'living_space';

export interface XopcHostedPublicationRecord {
  id: string;
  kind: XopcHostedPublicationKind;
  title: string;
  description?: string | null;
  status: 'staging' | 'active' | 'revoked' | 'suspended';
  revision?: number | null;
  expiresAt: string;
  maxViews?: number | null;
  viewCount?: number;
  createdAt: string;
  updatedAt?: string;
  shareUrl?: string | null;
}

export interface XopcHostedPublicationListPayload { publications: XopcHostedPublicationRecord[]; }
export interface XopcHostedPublicationListEnvelope { ok: boolean; payload: XopcHostedPublicationListPayload; }

export interface XopcHostedNotePublicationRecord {
  id: string;
  kind: 'note_document';
  title: string;
  description?: string | null;
  shareUrl: string;
  expiresAt: string;
  maxViews?: number | null;
  viewCount?: number;
  revision?: number;
  attachmentCount?: number;
}

export interface XopcHostedNotePublicationEnvelope { ok: boolean; payload: XopcHostedNotePublicationRecord; }

export interface XopcShareResult {
  id: string;
  kind: XopcShareKind;
  title: string;
  fileName?: string;
  description?: string;
  shareUrl: string;
  lanUrl?: string | null;
  reachability: XopcShareReachability;
  reachabilityHint?: string | null;
  expiresAt: string;
  maxViews?: number | null;
  messageCount?: number;
  attachmentCount?: number;
}

export interface XopcShareResultEnvelope { ok: boolean; payload: XopcShareResult; }

export interface XopcSessionSharePreview {
  transcriptId: string;
  cutoffSeq: number;
  metadataUpdatedAt: string;
  title: string;
  snapshotAt: string;
  messageCount: number;
  attachmentCandidates: XopcSessionShareAttachment[];
  messages: XopcSessionShareMessage[];
}

export interface XopcSessionShareMessage { id: string; role: string; markdown: string; }

export interface XopcSessionShareAttachment {
  id: string;
  messageId: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export interface XopcSessionSharePreviewEnvelope { ok: boolean; payload: XopcSessionSharePreview; }

export interface XopcIncomingShare {
  intakeId?: string;
  createdAt?: number;
  targetConversationId?: string;
  targetScope?: string;
  sharedText?: string;
  issues?: string[];
  title: string;
  content: string;
  chatPrompt: string;
  kind: 'url' | 'code' | 'todo' | 'long-text' | 'text';
  preview: string;
  sensitive: boolean;
  attachments?: XopcIncomingShareAttachment[];
}

export interface XopcIncomingShareAttachment {
  path: string;
  name: string;
  mimeType: string;
  size: number;
}

import { z } from 'zod';

export const SPACE_WORKBOOK_MIME = 'application/vnd.xopc.univer-workbook+json';
export const SPACE_WORKBOOK_SELECTION_MIME = 'text/vnd.xopc.workbook-selection+json';
export const SPACE_WORKBOOK_SELECTION_MAX_BYTES = 12_000;

export const SpacePatchSchema = z.object({
  revision: z.number().int().positive(),
  title: z.string().trim().min(1).max(240).optional(),
  favorite: z.boolean().optional(),
}).strict();

export const SpaceSaveReplySchema = z.object({
  conversationId: z.string().min(1).max(160),
  entryId: z.string().min(1).max(256).optional(),
  turnId: z.string().min(1).max(256).optional(),
}).strict().refine(input => Boolean(input.entryId) !== Boolean(input.turnId));

export const SpaceSaveVersionSchema = z.object({
  sourceVersionId: z.string().uuid(),
  revision: z.number().int().positive(),
}).strict();

export type SpaceVersionLink = { id: string; versionId: string };
export const SpaceWorkbookReferenceSchema = z.strictObject({ id: z.uuid(), versionId: z.uuid() });
export const SpaceWorkbookActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('apply'), proposalId: z.uuid() }),
  z.strictObject({ action: z.literal('undo'), versionId: z.uuid(), sourceVersionId: z.uuid() }),
]);
export type SpaceWorkbookCellValue = string | number | boolean | null;
export type SpaceWorkbookCellChange = {
  sheetId: string;
  sheetName: string;
  cell: string;
  before: SpaceWorkbookCellValue;
  after: SpaceWorkbookCellValue;
  beforeFormula?: string;
  afterFormula?: string;
};
export type SpaceWorkbookProposal = SpaceVersionLink & {
  proposalId: string;
  appliedVersionId?: string;
  changes: SpaceWorkbookCellChange[];
  effects: SpaceWorkbookCellChange[];
};

export function spaceWorkbookRoute(id: string, versionId?: string, options?: { sheetId?: string; range?: string; proposalId?: string; undo?: string }) {
  const query = new URLSearchParams({ item: id });
  if (versionId) query.set('version', versionId);
  if (options?.sheetId) query.set('sheet', options.sheetId);
  if (options?.range) query.set('range', options.range);
  if (options?.proposalId) query.set('proposal', options.proposalId);
  if (options?.undo) query.set('undo', options.undo);
  return `/space?${query}`;
}
export type SpaceArtifactLink = SpaceVersionLink & { canSaveAsVersion: boolean };

export type SpaceOrigin = {
  kind: 'chat' | 'task' | 'automation';
  versionId?: string;
  conversationId: string;
  transcriptId?: string;
  entryId?: string;
  projectId?: string;
  taskId?: string;
  automationRunId?: string;
  mediaGeneration?: { kind: 'music' | 'video'; jobId: string };
  label?: string;
  available: boolean;
};

export type SpaceVersion = {
  id: string;
  ordinal: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
  indexStatus: 'pending' | 'ready' | 'unsupported' | 'failed';
  music?: {
    id: string;
    conversationId: string;
    lyrics: string | null;
    durationMs: number | null;
  };
};

export type SpaceItem = {
  id: string;
  title: string;
  kind: string;
  favorite: boolean;
  trashedAt: number | null;
  updatedAt: number;
  revision: number;
  currentVersion: SpaceVersion;
  origin?: SpaceOrigin;
  hit?: { text: string; locator: Record<string, unknown> };
};

export type SpaceDetail = SpaceItem & { versions: SpaceVersion[]; origins: SpaceOrigin[] };
export type SpaceList = { items: SpaceItem[]; nextCursor?: string };

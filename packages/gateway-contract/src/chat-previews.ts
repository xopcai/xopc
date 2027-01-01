import { z } from 'zod';

export const CHAT_PREVIEW_MAX_SOURCE_SIZE = 256 * 1024;
export const CHAT_PREVIEW_MAX_STATE_BYTES = 64 * 1024;
export const CHAT_PREVIEW_MAX_EXPORT_BYTES = 256 * 1024;
export const CHAT_PREVIEW_MAX_SUMMARY_CHARS = 8_000;
export const CHAT_PREVIEW_RUNTIME_SOURCE = 'xopc-chat-preview' as const;
export const CHAT_PREVIEW_RUNTIME_VERSION = 1 as const;

export const CHAT_PREVIEW_EXPORT_MIME_TYPES = [
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'image/svg+xml',
] as const;

export const ChatPreviewStatusSchema = z.enum(['active', 'done']);
export const ChatPreviewExportMimeTypeSchema = z.enum(CHAT_PREVIEW_EXPORT_MIME_TYPES);

function byteLengthOfJson(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export const ChatPreviewStateRecordSchema = z.record(z.string(), z.unknown()).refine(
  value => byteLengthOfJson(value) <= CHAT_PREVIEW_MAX_STATE_BYTES,
  'Preview state exceeds the 64 KiB limit',
);

export const ChatPreviewExportFileInputSchema = z.strictObject({
  filename: z.string().trim().min(1).max(160).refine(
    name => !/[\\/\0]/.test(name),
    'Filename must not contain path separators',
  ),
  mimeType: ChatPreviewExportMimeTypeSchema,
  content: z.string().refine(
    content => new TextEncoder().encode(content).byteLength <= CHAT_PREVIEW_MAX_EXPORT_BYTES,
    'Exported file exceeds the 256 KiB limit',
  ),
});

export const ChatPreviewSourceHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const ChatPreviewSourceSchema = z.strictObject({
  markup: z.string().max(128 * 1024),
  styles: z.string().max(128 * 1024).default(''),
  script: z.string().max(128 * 1024).default(''),
}).refine(
  source => source.markup.length + source.styles.length + source.script.length <= CHAT_PREVIEW_MAX_SOURCE_SIZE,
  'Preview source exceeds the 256 KiB limit',
).refine(
  source => !/<\/?(?:html|head|body|script|style)\b/i.test(source.markup),
  'Preview markup must be an HTML fragment; put CSS and JavaScript in their dedicated fields',
);

export const ChatPreviewRecordSchema = z.strictObject({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  title: z.string().trim().min(1).max(120),
  preferredHeight: z.number().int().min(240).max(720),
  latestRevision: ChatPreviewSourceHashSchema,
  openInSidepane: z.boolean().default(false),
  status: ChatPreviewStatusSchema.default('active'),
  state: ChatPreviewStateRecordSchema.nullable().default(null),
  finalizedSummary: z.string().nullable().default(null),
  finalizedData: ChatPreviewStateRecordSchema.nullable().default(null),
  finalizedAt: z.number().int().nonnegative().nullable().default(null),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const ChatPreviewRevisionSchema = ChatPreviewSourceSchema.extend({
  previewId: z.string().uuid(),
  sourceHash: ChatPreviewSourceHashSchema,
  createdAt: z.number().int().nonnegative(),
});

export const ChatPreviewRevisionSummarySchema = z.strictObject({
  previewId: z.string().uuid(),
  sourceHash: ChatPreviewSourceHashSchema,
  createdAt: z.number().int().nonnegative(),
  markupBytes: z.number().int().nonnegative(),
  stylesBytes: z.number().int().nonnegative(),
  scriptBytes: z.number().int().nonnegative(),
});

export function summarizeChatPreviewRevision(revision: ChatPreviewRevision): ChatPreviewRevisionSummary {
  const encoder = new TextEncoder();
  return {
    previewId: revision.previewId,
    sourceHash: revision.sourceHash,
    createdAt: revision.createdAt,
    markupBytes: encoder.encode(revision.markup).byteLength,
    stylesBytes: encoder.encode(revision.styles).byteLength,
    scriptBytes: encoder.encode(revision.script).byteLength,
  };
}

export const ChatPreviewCreateInputSchema = ChatPreviewSourceSchema.extend({
  title: z.string().trim().min(1).max(120),
  preferredHeight: z.number().int().min(240).max(720).default(480),
  openInSidepane: z.boolean().default(false),
  initialState: ChatPreviewStateRecordSchema.optional(),
});

export const ChatPreviewStateInputSchema = z.strictObject({
  state: ChatPreviewStateRecordSchema,
});

export const ChatPreviewSubmitInputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(CHAT_PREVIEW_MAX_SUMMARY_CHARS),
  data: ChatPreviewStateRecordSchema.optional(),
});

export const ChatPreviewReviseInputSchema = ChatPreviewSourceSchema.extend({
  baseRevision: ChatPreviewSourceHashSchema,
  title: z.string().trim().min(1).max(120).optional(),
  preferredHeight: z.number().int().min(240).max(720).optional(),
});

export const ChatPreviewDiagnosticSchema = z.strictObject({
  kind: z.enum(['script_error', 'unhandled_rejection']),
  message: z.string().trim().min(1).max(500),
  filename: z.string().max(500).optional(),
  line: z.number().int().nonnegative().optional(),
  column: z.number().int().nonnegative().optional(),
});

export const ChatPreviewFixGuidanceInputSchema = z.strictObject({
  sourceHash: ChatPreviewSourceHashSchema,
  diagnostics: z.array(ChatPreviewDiagnosticSchema).min(1).max(20),
  locale: z.enum(['en', 'zh']).default('en'),
});

export const ChatPreviewFixGuidanceSchema = z.strictObject({
  previewId: z.string().uuid(),
  sourceHash: ChatPreviewSourceHashSchema,
  prompt: z.string().min(1),
});

const chatPreviewRuntimeEnvelope = z.strictObject({
  source: z.literal(CHAT_PREVIEW_RUNTIME_SOURCE),
  version: z.literal(CHAT_PREVIEW_RUNTIME_VERSION),
  channel: z.string().uuid(),
});

export const ChatPreviewBridgeRequestSchema = z.discriminatedUnion('op', [
  chatPreviewRuntimeEnvelope.extend({
    type: z.literal('bridge_req'),
    requestId: z.string().trim().min(1).max(64),
    op: z.literal('state.get'),
  }),
  chatPreviewRuntimeEnvelope.extend({
    type: z.literal('bridge_req'),
    requestId: z.string().trim().min(1).max(64),
    op: z.literal('state.set'),
    state: ChatPreviewStateRecordSchema,
  }),
  chatPreviewRuntimeEnvelope.extend({
    type: z.literal('bridge_req'),
    requestId: z.string().trim().min(1).max(64),
    op: z.literal('submit'),
    summary: z.string().trim().min(1).max(CHAT_PREVIEW_MAX_SUMMARY_CHARS),
    data: ChatPreviewStateRecordSchema.optional(),
  }),
  chatPreviewRuntimeEnvelope.extend({
    type: z.literal('bridge_req'),
    requestId: z.string().trim().min(1).max(64),
    op: z.literal('file.export'),
    file: ChatPreviewExportFileInputSchema,
  }),
]);

export const ChatPreviewBridgeResponseSchema = chatPreviewRuntimeEnvelope.extend({
  type: z.literal('bridge_res'),
  requestId: z.string().trim().min(1).max(64),
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().max(500).optional(),
});

export const ChatPreviewRuntimeMessageSchema = z.union([
  z.discriminatedUnion('type', [
    chatPreviewRuntimeEnvelope.extend({ type: z.literal('ready') }),
    chatPreviewRuntimeEnvelope.extend({
      type: z.literal('resize'),
      height: z.number().finite().min(120).max(2_000),
    }),
    chatPreviewRuntimeEnvelope.extend({
      type: z.literal('error'),
      diagnostic: ChatPreviewDiagnosticSchema,
    }),
  ]),
  ChatPreviewBridgeRequestSchema,
]);

export type ChatPreviewStatus = z.infer<typeof ChatPreviewStatusSchema>;
export type ChatPreviewExportFileInput = z.infer<typeof ChatPreviewExportFileInputSchema>;
export type ChatPreviewSource = z.infer<typeof ChatPreviewSourceSchema>;
export type ChatPreviewRecord = z.infer<typeof ChatPreviewRecordSchema>;
export type ChatPreviewRevision = z.infer<typeof ChatPreviewRevisionSchema>;
export type ChatPreviewRevisionSummary = z.infer<typeof ChatPreviewRevisionSummarySchema>;
export type ChatPreviewCreateInput = z.infer<typeof ChatPreviewCreateInputSchema>;
export type ChatPreviewReviseInput = z.infer<typeof ChatPreviewReviseInputSchema>;
export type ChatPreviewStateInput = z.infer<typeof ChatPreviewStateInputSchema>;
export type ChatPreviewSubmitInput = z.infer<typeof ChatPreviewSubmitInputSchema>;
export type ChatPreviewDiagnostic = z.infer<typeof ChatPreviewDiagnosticSchema>;
export type ChatPreviewFixGuidanceInput = z.infer<typeof ChatPreviewFixGuidanceInputSchema>;
export type ChatPreviewFixGuidance = z.infer<typeof ChatPreviewFixGuidanceSchema>;
export type ChatPreviewBridgeRequest = z.infer<typeof ChatPreviewBridgeRequestSchema>;
export type ChatPreviewBridgeResponse = z.infer<typeof ChatPreviewBridgeResponseSchema>;
export type ChatPreviewRuntimeMessage = z.infer<typeof ChatPreviewRuntimeMessageSchema>;

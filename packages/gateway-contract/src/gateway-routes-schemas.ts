import { z } from 'zod';

// ── Shared helpers ──────────────────────────────────────────────────────────

function parseBooleanLike(value: unknown): boolean | undefined {
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return undefined;
}

const optionalBooleanLikeSchema = z.unknown().optional().transform(parseBooleanLike);

const optionalTrimmedStringSchema = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined));

const optionalStringArrayFilterSchema = z
  .unknown()
  .optional()
  .transform((value) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined,
  );

// ── 1. Notes Route Schemas (`/api/notes/*`) ─────────────────────────────────

export const noteCaptureChannelSchema = z.enum([
  'app',
  'web',
  'electron',
  'tui',
  'telegram',
  'wechat',
  'feishu',
]);
export type NoteCaptureChannel = z.infer<typeof noteCaptureChannelSchema>;

export const noteCapturePlatformSchema = z.enum(['ios', 'android', 'harmonyos']);
export type NoteCapturePlatform = z.infer<typeof noteCapturePlatformSchema>;

export const noteKindRouteSchema = z.enum([
  'thought',
  'todo',
  'voice',
  'media',
  'bookmark',
  'mixed',
  'task',
]);

export const noteStatusRouteSchema = z.enum(['inbox', 'processed', 'archived', 'trashed']);

export const noteSnapshotTriggerSchema = z.enum(['edit', 'ai_edit', 'sync', 'restore']);

export const noteTaskPrioritySchema = z.enum(['high', 'medium', 'low']);

export const noteCatalysisFeedbackValueSchema = z.enum(['helpful', 'not_helpful', 'neutral'], {
  message: 'Invalid feedback',
});

export const noteQuickCaptureBodySchema = z.object({
  text: z
    .string({ message: 'Missing required field: text' })
    .trim()
    .min(1, 'Missing required field: text'),
  channel: noteCaptureChannelSchema.catch('web'),
  platform: noteCapturePlatformSchema.optional().catch(undefined),
});
export type NoteQuickCaptureBody = z.infer<typeof noteQuickCaptureBodySchema>;

export const notePatchFieldsSchema = z.object({
  title: z.string().optional().catch(undefined),
  markdown: z.string().optional().catch(undefined),
  kind: noteKindRouteSchema.optional().catch(undefined),
  status: noteStatusRouteSchema.optional().catch(undefined),
  tags: optionalStringArrayFilterSchema,
  pinned: z.boolean().optional().catch(undefined),
  localVersion: z.number().optional().catch(undefined),
  ai: z.record(z.string(), z.unknown()).optional().catch(undefined),
  aiDeep: z.record(z.string(), z.unknown()).optional().catch(undefined),
});
export type NotePatchFields = z.infer<typeof notePatchFieldsSchema>;

export const noteSyncBodySchema = notePatchFieldsSchema.extend({
  noteId: z
    .string({ message: 'Missing required field: noteId' })
    .min(1, 'Missing required field: noteId'),
  baseRemoteVersion: z.number().optional().catch(undefined),
});
export type NoteSyncBody = z.infer<typeof noteSyncBodySchema>;

export const noteCatalysisFeedbackBodySchema = z.object({
  feedback: noteCatalysisFeedbackValueSchema,
});
export type NoteCatalysisFeedbackBody = z.infer<typeof noteCatalysisFeedbackBodySchema>;

export const noteChatBodySchema = z.object({
  projectId: optionalTrimmedStringSchema,
  agentId: optionalTrimmedStringSchema,
  forceNew: z.boolean().optional().catch(undefined),
});
export type NoteChatBody = z.infer<typeof noteChatBodySchema>;

export const noteAppendBodySchema = z.object({
  content: z
    .string({ message: 'Missing required field: content' })
    .trim()
    .min(1, 'Missing required field: content'),
  heading: optionalTrimmedStringSchema,
  expectedRevision: z.unknown().optional(),
});
export type NoteAppendBody = z.infer<typeof noteAppendBodySchema>;

export const noteShareCreateBodySchema = z.object({
  expectedNoteVersion: z.number().optional().catch(undefined),
  attachmentIds: optionalStringArrayFilterSchema,
  ttlMs: z.number().optional().catch(undefined),
  maxViews: z.union([z.number(), z.null()]).optional().catch(undefined),
  description: optionalTrimmedStringSchema,
  discussionOptions: z.unknown().optional(),
});
export type NoteShareCreateBody = z.infer<typeof noteShareCreateBodySchema>;

export const noteShareRefreshBodySchema = z.object({
  expectedNoteVersion: z.number().optional().catch(undefined),
  attachmentIds: optionalStringArrayFilterSchema,
  discussionOptions: z.unknown().optional(),
});
export type NoteShareRefreshBody = z.infer<typeof noteShareRefreshBodySchema>;

export const noteUpdateBodySchema = notePatchFieldsSchema.extend({
  trigger: noteSnapshotTriggerSchema.catch('edit'),
  expectedRevision: z.unknown().optional(),
});
export type NoteUpdateBody = z.infer<typeof noteUpdateBodySchema>;

export const noteHistoryRestoreBodySchema = z.object({
  timestamp: z
    .number({ message: 'Missing required field: timestamp' })
    .refine((value) => value !== 0, 'Missing required field: timestamp'),
  expectedRevision: z.unknown().optional(),
});
export type NoteHistoryRestoreBody = z.infer<typeof noteHistoryRestoreBodySchema>;

export const noteTaskCreateBodySchema = z.object({
  title: z
    .string({ message: 'Missing required field: title' })
    .trim()
    .min(1, 'Missing required field: title'),
  channel: noteCaptureChannelSchema.catch('web'),
  platform: noteCapturePlatformSchema.optional().catch(undefined),
  dueAt: z.number().optional().catch(undefined),
  priority: noteTaskPrioritySchema.optional().catch(undefined),
  sourceConversationId: z.string().optional().catch(undefined),
  sourceNoteId: z.string().optional().catch(undefined),
  groupId: z.string().optional().catch(undefined),
});
export type NoteTaskCreateBody = z.infer<typeof noteTaskCreateBodySchema>;

export const noteMoveBodySchema = z.object({
  groupId: z.string().nullable().catch(null),
});
export type NoteMoveBody = z.infer<typeof noteMoveBodySchema>;

export const noteCreateJsonBodySchema = z.object({
  title: optionalTrimmedStringSchema,
  markdown: z
    .string()
    .transform((s) => s.trim())
    .optional()
    .catch(undefined),
  kind: noteKindRouteSchema.optional().catch(undefined),
  tags: optionalStringArrayFilterSchema,
  channel: noteCaptureChannelSchema.catch('web'),
  platform: noteCapturePlatformSchema.optional().catch(undefined),
  pinned: z.boolean().optional().catch(undefined),
  projectId: optionalTrimmedStringSchema,
});
export type NoteCreateJsonBody = z.infer<typeof noteCreateJsonBodySchema>;

// ── 2. Commands & Skills Route Schemas (`/api/skills/*`, `/api/chat/*`) ─────

export const skillInstallTargetRouteSchema = z.enum(['workspace', 'global'], {
  message: 'Expected target to be "workspace" or "global"',
});
export type SkillInstallTargetRoute = z.infer<typeof skillInstallTargetRouteSchema>;

const optionalSkillTargetFieldSchema = z
  .unknown()
  .optional()
  .superRefine((value, ctx) => {
    if (value == null || value === '') return;
    if (value !== 'workspace' && value !== 'global') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Expected target to be "workspace" or "global"',
      });
    }
  })
  .transform((value): SkillInstallTargetRoute | undefined =>
    value === 'workspace' || value === 'global' ? value : undefined,
  );

export const chatSkillsQuerySchema = z.object({
  conversationId: optionalTrimmedStringSchema,
  agentId: optionalTrimmedStringSchema,
});
export type ChatSkillsQuery = z.infer<typeof chatSkillsQuerySchema>;

export const workspaceTrustQuerySchema = z.object({
  conversationId: z
    .string({ message: 'Missing conversationId' })
    .trim()
    .min(1, 'Missing conversationId'),
});
export type WorkspaceTrustQuery = z.infer<typeof workspaceTrustQuerySchema>;

export const patchWorkspaceTrustBodySchema = z.object(
  {
    conversationId: z
      .string({ message: 'Expected { conversationId: string, trusted: boolean }' })
      .trim()
      .min(1, 'Expected { conversationId: string, trusted: boolean }'),
    trusted: z.boolean({ message: 'Expected { conversationId: string, trusted: boolean }' }),
  },
  { message: 'Expected { conversationId: string, trusted: boolean }' },
);
export type PatchWorkspaceTrustBody = z.infer<typeof patchWorkspaceTrustBodySchema>;

export const patchSkillEnabledBodySchema = z.object(
  {
    skillName: z
      .string({ message: 'Expected { skillName: string, enabled: boolean }' })
      .trim()
      .min(1, 'Expected { skillName: string, enabled: boolean }'),
    enabled: z.boolean({ message: 'Expected { skillName: string, enabled: boolean }' }),
  },
  { message: 'Expected { skillName: string, enabled: boolean }' },
);
export type PatchSkillEnabledBody = z.infer<typeof patchSkillEnabledBodySchema>;

export const skillsMarketplaceQuerySchema = z.object({
  q: optionalTrimmedStringSchema,
  page: z
    .string()
    .optional()
    .transform((raw) => (raw != null && raw !== '' ? Math.max(1, Number(raw) || 1) : undefined)),
  pageSize: z
    .string()
    .optional()
    .transform((raw) =>
      raw != null && raw !== '' ? Math.min(50, Math.max(1, Number(raw) || 20)) : undefined,
    ),
  sort: z
    .string()
    .optional()
    .transform((raw): 'newest' | 'downloads' | undefined =>
      raw === 'newest' || raw === 'downloads' ? raw : undefined,
    ),
  category: optionalTrimmedStringSchema,
  provider: optionalTrimmedStringSchema,
});
export type SkillsMarketplaceQuery = z.infer<typeof skillsMarketplaceQuerySchema>;

export const installMarketplaceSkillBodySchema = z
  .object(
    {
      name: z.unknown().optional(),
      version: optionalTrimmedStringSchema,
      overwrite: optionalBooleanLikeSchema.transform((v) => v === true),
      provider: optionalTrimmedStringSchema,
      target: z.unknown().optional(),
    },
    { message: 'Expected { name: string, version?: string, overwrite?: boolean }' },
  )
  .superRefine((data, ctx) => {
    if (data.target != null && data.target !== 'workspace' && data.target !== 'global') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Expected target to be "workspace" or "global"',
      });
      return;
    }
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Expected { name: string, version?: string, overwrite?: boolean }',
      });
    }
  })
  .transform((data) => ({
    name: (data.name as string).trim(),
    version: data.version,
    overwrite: data.overwrite,
    provider: data.provider,
    target:
      data.target === 'workspace' || data.target === 'global'
        ? (data.target as SkillInstallTargetRoute)
        : undefined,
  }));
export type InstallMarketplaceSkillBody = z.infer<typeof installMarketplaceSkillBodySchema>;

export const installHubSkillBodySchema = z.object(
  {
    source: z
      .string({ message: 'Expected { source: string }' })
      .trim()
      .min(1, 'Expected { source: string }'),
    ref: optionalTrimmedStringSchema,
    path: optionalTrimmedStringSchema,
    skillId: optionalTrimmedStringSchema,
    target: optionalSkillTargetFieldSchema,
    force: optionalBooleanLikeSchema.transform((v) => v ?? false),
    strictScan: optionalBooleanLikeSchema.transform((v) => v ?? false),
  },
  { message: 'Expected { source: string }' },
);
export type InstallHubSkillBody = z.infer<typeof installHubSkillBodySchema>;

export const deleteSkillQuerySchema = z.object({
  target: optionalSkillTargetFieldSchema,
});
export type DeleteSkillQuery = z.infer<typeof deleteSkillQuerySchema>;

// ── 3. Channels Route Schemas (`/api/channels/*`) ───────────────────────────

export const channelActionBodySchema = z
  .object({
    accountId: optionalTrimmedStringSchema,
    input: z.unknown().optional(),
  })
  .catch({ accountId: undefined, input: undefined });
export type ChannelActionBody = z.infer<typeof channelActionBodySchema>;

export const channelPairingQuerySchema = z.object({
  account: z
    .string()
    .optional()
    .transform((raw) => raw?.trim() || 'default'),
});
export type ChannelPairingQuery = z.infer<typeof channelPairingQuerySchema>;

export const channelPairingApproveBodySchema = z
  .object({
    accountId: z
      .string()
      .transform((s) => s.trim() || 'default')
      .catch('default'),
    code: z
      .string()
      .transform((s) => s.trim())
      .catch(''),
  })
  .catch({ accountId: 'default', code: '' });
export type ChannelPairingApproveBody = z.infer<typeof channelPairingApproveBodySchema>;

export const channelPairingSenderBodySchema = z
  .object({
    accountId: z
      .string()
      .transform((s) => s.trim() || 'default')
      .catch('default'),
    senderId: z
      .string()
      .transform((s) => s.trim())
      .catch(''),
  })
  .catch({ accountId: 'default', senderId: '' });
export type ChannelPairingSenderBody = z.infer<typeof channelPairingSenderBodySchema>;

// ── 4. Site Shares & File/Session Shares Schemas (`/api/site-shares/*`, `/api/shares/*`) ──

export const siteShareRewriteModeSchema = z.enum(['none', 'html-only', 'html-css']);

export const siteShareCreateBodySchema = z.object(
  {
    kind: z.enum(['static', 'proxy'], { message: "kind must be 'static' or 'proxy'" }),
    conversationId: optionalTrimmedStringSchema,
    agentId: optionalTrimmedStringSchema,
    path: optionalTrimmedStringSchema,
    upstreamUrl: optionalTrimmedStringSchema,
    ttlMs: z.number().optional().catch(undefined),
    description: optionalTrimmedStringSchema,
    subdomain: optionalTrimmedStringSchema,
    maxRequests: z.union([z.number(), z.null()]).optional().catch(undefined),
    spaFallback: z.boolean().optional().catch(undefined),
    rewriteMode: siteShareRewriteModeSchema.optional().catch(undefined),
    forwardWebSocket: z.boolean().optional().catch(undefined),
  },
  { message: "kind must be 'static' or 'proxy'" },
);
export type SiteShareCreateBody = z.infer<typeof siteShareCreateBodySchema>;

export const shareBulkRevokeBodySchema = z
  .object({
    expired: z.boolean().optional().catch(undefined),
    ids: optionalStringArrayFilterSchema,
  })
  .catch({ expired: undefined, ids: undefined })
  .superRefine((data, ctx) => {
    if (data.expired === true) return;
    if (!data.ids || data.ids.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide ids array or expired: true',
      });
    }
  });
export type ShareBulkRevokeBody = z.infer<typeof shareBulkRevokeBodySchema>;

export const siteSharePatchBodySchema = z.object(
  {
    extendTtlMs: z.number().optional().catch(undefined),
    maxRequests: z.union([z.number(), z.null()]).optional().catch(undefined),
  },
  { message: 'Invalid JSON' },
);
export type SiteSharePatchBody = z.infer<typeof siteSharePatchBodySchema>;

export const sessionShareCreateBodySchema = z.object(
  {
    expectedTranscriptId: z.string({ message: 'Share preview fingerprint is required' }),
    expectedCutoffSeq: z.number({ message: 'Share preview fingerprint is required' }),
    expectedMetadataUpdatedAt: z.string({ message: 'Share preview fingerprint is required' }),
    ttlMs: z.number().optional().catch(undefined),
    maxViews: z.union([z.number(), z.null()]).optional().catch(undefined),
    description: optionalTrimmedStringSchema,
    includeToolActivities: z.boolean().optional().catch(undefined),
    attachmentIds: optionalStringArrayFilterSchema,
  },
  { message: 'Share preview fingerprint is required' },
);
export type SessionShareCreateBody = z.infer<typeof sessionShareCreateBodySchema>;

export const sessionShareRefreshBodySchema = z.object(
  {
    expectedTranscriptId: z.string({ message: 'Share preview fingerprint is required' }),
    expectedCutoffSeq: z.number({ message: 'Share preview fingerprint is required' }),
    expectedMetadataUpdatedAt: z.string({ message: 'Share preview fingerprint is required' }),
    includeToolActivities: z.boolean().optional().catch(undefined),
    attachmentIds: optionalStringArrayFilterSchema,
  },
  { message: 'Share preview fingerprint is required' },
);
export type SessionShareRefreshBody = z.infer<typeof sessionShareRefreshBodySchema>;

export const fileShareCreateBodySchema = z
  .object(
    {
      path: z
        .string()
        .transform((s) => s.trim())
        .catch(''),
      fileId: z
        .string()
        .transform((s) => s.trim())
        .catch(''),
      uri: z
        .string()
        .transform((s) => s.trim())
        .catch(''),
      spaceVersion: z.unknown().optional(),
      conversationId: optionalTrimmedStringSchema,
      agentId: optionalTrimmedStringSchema,
      taskId: optionalTrimmedStringSchema,
      fileName: z.string().optional().catch(undefined),
      ttlMs: z.number().optional().catch(undefined),
      maxViews: z.union([z.number(), z.null()]).optional().catch(undefined),
      description: optionalTrimmedStringSchema,
      kind: z.enum(['file', 'directory']).optional().catch(undefined),
      directoryMode: z.enum(['zip-only', 'browse']).optional().catch(undefined),
      followSymlinks: z.boolean().optional().catch(undefined),
      maxFileCount: z.number().optional().catch(undefined),
      maxFolderSize: z.number().optional().catch(undefined),
      maxDepth: z.number().optional().catch(undefined),
    },
    { message: 'Provide exactly one of path, fileId, uri or spaceVersion' },
  )
  .superRefine((data, ctx) => {
    const count = [data.path, data.fileId, data.uri, data.spaceVersion].filter(Boolean).length;
    if (count !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide exactly one of path, fileId, uri or spaceVersion',
      });
    }
  });
export type FileShareCreateBody = z.infer<typeof fileShareCreateBodySchema>;

export const autoShareCreateBodySchema = z
  .object(
    {
      fileId: z
        .string()
        .transform((s) => s.trim())
        .catch(''),
      path: z
        .string()
        .transform((s) => s.trim())
        .catch(''),
      spaceVersion: z.unknown().optional(),
      conversationId: optionalTrimmedStringSchema,
      agentId: optionalTrimmedStringSchema,
      mode: z.enum(['auto', 'force-file', 'force-site', 'force-zip']).catch('auto'),
      audience: z.enum(['friend', 'colleague', 'public']).optional().catch(undefined),
      title: z.string().optional().catch(undefined),
      description: z.string().optional().catch(undefined),
      ttlMs: z.number().optional().catch(undefined),
      maxViews: z.union([z.number(), z.null()]).optional().catch(undefined),
      thumbnail: z.boolean().optional().catch(undefined),
      subdomain: z.string().optional().catch(undefined),
    },
    { message: 'Provide a path, fileId or library version' },
  )
  .superRefine((data, ctx) => {
    if (
      (!data.fileId && !data.path && !data.spaceVersion) ||
      (Boolean(data.spaceVersion) && Boolean(data.fileId || data.path))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide a path, fileId or library version',
      });
    }
  });
export type AutoShareCreateBody = z.infer<typeof autoShareCreateBodySchema>;

export const fileSharePatchBodySchema = z.object(
  {
    extendTtlMs: z.number().optional().catch(undefined),
    maxViews: z.union([z.number(), z.null()]).optional().catch(undefined),
  },
  { message: 'Invalid JSON' },
);
export type FileSharePatchBody = z.infer<typeof fileSharePatchBodySchema>;

export const hostedNotePublicationCreateBodySchema = z.object({
  expectedNoteVersion: z.number().optional().catch(undefined),
  attachmentIds: optionalStringArrayFilterSchema,
  description: z.string().optional().catch(undefined),
  discussionOptions: z.unknown().optional(),
  ttlMs: z.number().optional().catch(undefined),
  maxViews: z.union([z.number(), z.null()]).optional().catch(undefined),
});
export type HostedNotePublicationCreateBody = z.infer<typeof hostedNotePublicationCreateBodySchema>;

export const hostedStaticSiteCreateBodySchema = z.object(
  {
    path: z.string({ message: 'Static site path is required' }),
    title: z.string().optional().catch(undefined),
    description: z.string().optional().catch(undefined),
    spaFallback: z.boolean().optional().catch(undefined),
    ttlMs: z.number().optional().catch(undefined),
    maxViews: z.union([z.number(), z.null()]).optional().catch(undefined),
    conversationId: z.string().optional().catch(undefined),
    agentId: z.string().optional().catch(undefined),
  },
  { message: 'Static site path is required' },
);
export type HostedStaticSiteCreateBody = z.infer<typeof hostedStaticSiteCreateBodySchema>;

export const hostedPublicationRollbackBodySchema = z.object(
  {
    expectedRevision: z.number({ message: 'Expected and target revisions are required' }),
    targetRevision: z.number({ message: 'Expected and target revisions are required' }),
  },
  { message: 'Expected and target revisions are required' },
);
export type HostedPublicationRollbackBody = z.infer<typeof hostedPublicationRollbackBodySchema>;

// ── 5. Agents Route Schemas (`/api/agents/*`) ───────────────────────────────

export const externalRuntimeKindRouteSchema = z.enum(['claude', 'codex', 'agy']);
export const externalRuntimePermissionModeRouteSchema = z.enum([
  'ask',
  'auto_edit',
  'full_access',
]);
export const externalRuntimeContextAccessRouteSchema = z.enum([
  'off',
  'brief_only',
  'read_only',
  'read_write',
]);
export const agyAuthMethodRouteSchema = z.enum([
  'oauth-personal',
  'oauth-business',
  'gemini-api-key',
  'agent-platform',
]);

export const quickSetupExternalRuntimeItemRouteSchema = z.strictObject({
  kind: externalRuntimeKindRouteSchema,
  name: z.string().trim().min(1).max(80).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  permissionMode: externalRuntimePermissionModeRouteSchema.optional(),
  contextAccess: externalRuntimeContextAccessRouteSchema.optional(),
  authMethod: agyAuthMethodRouteSchema.optional(),
});

export const quickSetupExternalRuntimesBodySchema = z.strictObject({
  items: z.array(quickSetupExternalRuntimeItemRouteSchema).min(1).max(10),
});
export type QuickSetupExternalRuntimesBody = z.infer<typeof quickSetupExternalRuntimesBodySchema>;

export const externalRuntimesListQuerySchema = z.object({
  mode: z
    .string()
    .optional()
    .transform((v) => v?.trim().toLowerCase()),
  refresh: optionalBooleanLikeSchema.transform((v) => v === true),
  timeoutMs: z
    .string()
    .optional()
    .transform((raw) => {
      const n = Number(raw);
      return Number.isFinite(n) && n >= 1_000 && n <= 60_000 ? n : undefined;
    }),
});
export type ExternalRuntimesListQuery = z.infer<typeof externalRuntimesListQuerySchema>;

export const externalRuntimeAuthRespondBodySchema = z.object(
  {
    value: z
      .string({ message: 'Sign-in code or callback URL is required' })
      .refine((v) => v.trim().length > 0, 'Sign-in code or callback URL is required'),
  },
  { message: 'Sign-in code or callback URL is required' },
);
export type ExternalRuntimeAuthRespondBody = z.infer<typeof externalRuntimeAuthRespondBodySchema>;

export const externalRuntimeAuthStartEnvelopeSchema = z.object(
  {
    execution: z.unknown().optional(),
    mode: z.enum(['device_code', 'api_key', 'browser']).catch('browser'),
    apiKey: z.string().optional().catch(undefined),
  },
  { message: 'Invalid external runtime configuration' },
);
export type ExternalRuntimeAuthStartEnvelope = z.infer<
  typeof externalRuntimeAuthStartEnvelopeSchema
>;

export const externalRuntimeExecutionEnvelopeSchema = z.object(
  {
    execution: z.unknown().optional(),
  },
  { message: 'Invalid external runtime configuration' },
);
export type ExternalRuntimeExecutionEnvelope = z.infer<
  typeof externalRuntimeExecutionEnvelopeSchema
>;

export const agentAvatarPutBodySchema = z.object(
  {
    base64: z.string().catch(''),
    mimeType: z.string().catch(''),
  },
  { message: 'Invalid JSON' },
);
export type AgentAvatarPutBody = z.infer<typeof agentAvatarPutBodySchema>;

export const agentProfileFilePutBodySchema = z.object(
  {
    content: z.string().catch(''),
  },
  { message: 'Invalid JSON' },
);
export type AgentProfileFilePutBody = z.infer<typeof agentProfileFilePutBodySchema>;

export const agentDeleteQuerySchema = z.object({
  purge: optionalBooleanLikeSchema.transform((v) => v === true),
  locale: optionalTrimmedStringSchema,
});
export type AgentDeleteQuery = z.infer<typeof agentDeleteQuerySchema>;

export const agentRuntimeModelsQuerySchema = z.object({
  refresh: optionalBooleanLikeSchema.transform((v) => v === true),
});
export type AgentRuntimeModelsQuery = z.infer<typeof agentRuntimeModelsQuerySchema>;

// ── 6. Side Chats Route Schemas (`/api/side-chats/*`, `/api/sessions/:parentConversationId/side-chats`) ──

export const sideChatCreateBodySchema = z.object(
  {
    clientInstanceId: z.string().optional().catch(undefined),
    agentId: z.string({ message: 'agentId must be a string' }).optional(),
    modelRef: z.string({ message: 'modelRef must be a string' }).optional(),
    selections: z.unknown().optional(),
    thinkingLevel: z.unknown().optional(),
    serviceTier: z.string({ message: 'serviceTier must be a string' }).nullable().optional(),
  },
  { message: 'Invalid side chat request' },
);
export type SideChatCreateBody = z.infer<typeof sideChatCreateBodySchema>;

export const sideChatConfigPatchBodySchema = z.object(
  {
    clientInstanceId: z.string().optional().catch(undefined),
    agentId: z.string({ message: 'agentId must be a string' }).optional(),
    modelRef: z.string({ message: 'modelRef must be a string' }).optional(),
    thinkingLevel: z.unknown().optional(),
    serviceTier: z.string({ message: 'serviceTier must be a string' }).nullable().optional(),
  },
  { message: 'Invalid side chat config patch' },
);
export type SideChatConfigPatchBody = z.infer<typeof sideChatConfigPatchBodySchema>;

export const sideChatInputsBodySchema = z.object(
  {
    clientInstanceId: z.string().optional().catch(undefined),
    content: z.string().catch(''),
    attachments: z.array(z.unknown()).optional().catch(undefined),
    delivery: z.enum(['next', 'steer']).optional().catch(undefined),
    clientMessageId: z.string().trim().min(1).max(128).optional().catch(undefined),
  },
  { message: 'content or attachments are required' },
);
export type SideChatInputsBody = z.infer<typeof sideChatInputsBodySchema>;

export const sideChatAbortBodySchema = z
  .object({
    clientInstanceId: z.string().optional().catch(undefined),
    runId: z.string().optional().catch(undefined),
  })
  .catch({ clientInstanceId: undefined, runId: undefined });
export type SideChatAbortBody = z.infer<typeof sideChatAbortBodySchema>;

export const sideChatDisposeClientQuerySchema = z.object({
  clientInstanceId: z.string().optional(),
});
export type SideChatDisposeClientQuery = z.infer<typeof sideChatDisposeClientQuerySchema>;

export const sideChatListQuerySchema = z.object({
  clientInstanceId: z.string().optional(),
  parentConversationId: z.string().optional(),
});
export type SideChatListQuery = z.infer<typeof sideChatListQuerySchema>;

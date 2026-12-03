import { z } from 'zod';
import { interactionCapabilitiesSchema } from './clarification-questions.js';

import { AppContextEnvelopeSchema } from './app-context.js';
import { browserPageContextsInputSchema } from './browser-page-context.js';

export const sessionCreationSchema = z.strictObject({
  agentId: z.string().trim().min(1),
  projectId: z.string().trim().min(1).nullable(),
  execution: z.strictObject({
    mode: z.enum(['local_checkout', 'managed_worktree']),
    baseRef: z.string().trim().min(1).optional(),
  }).nullable(),
  temporary: z.boolean(),
  agentSetup: z.literal(true).optional(),
  agentSetupLanguage: z.enum(['zh-CN', 'en']).optional(),
  model: z.string().trim().min(1),
  thinkingLevel: z.string().min(1),
  serviceTier: z.string().trim().min(1).max(64).optional(),
  workingDirectory: z.string().trim().min(1).optional(),
}).refine(value => value.projectId !== null || value.execution === null, {
  message: 'An execution environment requires a project', path: ['execution'],
}).refine(value => !value.workingDirectory || value.projectId === null, {
  message: 'A project controls the working directory', path: ['workingDirectory'],
}).refine(value => !value.agentSetupLanguage || value.agentSetup, {
  message: 'A setup language requires an agent setup conversation', path: ['agentSetupLanguage'],
});

const attachmentSchema = z.strictObject({
  id: z.string().optional(), type: z.string().min(1), mimeType: z.string().optional(),
  data: z.string().optional(), uri: z.string().optional(), name: z.string().optional(),
  size: z.number().nonnegative().optional(), workspaceRelativePath: z.string().optional(),
  durationSeconds: z.number().nonnegative().optional(),
});

export const endpointContextSchema = z.strictObject({
  version: z.literal(1),
  capturedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  timezone: z.string().min(1).max(80).refine(value => {
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
  }, 'Invalid timezone'),
  locale: z.string().min(1).max(80).refine(value => {
    try { return Intl.getCanonicalLocales(value).length === 1; } catch { return false; }
  }, 'Invalid locale'),
});
export type EndpointContext = z.infer<typeof endpointContextSchema>;

export const sessionInputContentSchema = z.strictObject({
  content: z.string(),
  endpointContext: endpointContextSchema.optional(),
  interactionCapabilities: interactionCapabilitiesSchema.optional(),
  attachments: z.array(attachmentSchema).optional(),
  contextRefs: z.array(z.strictObject({
    kind: z.enum(['note', 'task', 'file', 'session', 'browser_tab', 'user_assertion', 'result', 'workbook']),
    sourceId: z.string().trim().min(1), refId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
    expectedVersion: z.string().optional(),
  })).max(5).optional(),
  browserContexts: browserPageContextsInputSchema.optional(),
  appContext: AppContextEnvelopeSchema.optional(),
  browserGrantId: z.string().trim().min(1).max(128).optional(),
});

const originSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('endpoint'), endpointId: z.string().min(1), token: z.string().min(1) }),
  z.strictObject({ type: z.literal('system'), source: z.literal('cli') }),
]);

export const sessionInputCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('start'), clientMessageId: z.string().min(1).max(128),
    creation: sessionCreationSchema, input: sessionInputContentSchema, origin: originSchema,
  }),
  z.strictObject({
    kind: z.literal('append'), clientMessageId: z.string().min(1).max(128),
    expectedTranscriptId: z.string().min(1).max(128), configVersion: z.number().int().nonnegative(),
    controlVersion: z.number().int().nonnegative().optional(),
    execution: z.literal('single').optional(),
    delivery: z.enum(['next', 'steer']), interrupt: z.boolean().optional(), input: sessionInputContentSchema, origin: originSchema,
  }),
]);

export const sessionMaterializeCommandSchema = z.strictObject({
  commandId: z.string().min(1).max(128), creation: sessionCreationSchema,
  purpose: z.enum(['voice', 'session_resources', 'embedded_browser']),
});

export type SessionCreation = z.infer<typeof sessionCreationSchema>;
export type SessionInputCommand = z.infer<typeof sessionInputCommandSchema>;
export type SessionInputContent = z.infer<typeof sessionInputContentSchema>;
export type SessionMaterializeCommand = z.infer<typeof sessionMaterializeCommandSchema>;
export type SessionPreparationState = 'preparing' | 'ready' | 'preparation_failed';
export const sessionPreparationViewSchema = z.object({
  operationId: z.string(), revision: z.number().int(),
  state: z.enum(['preparing', 'ready', 'preparation_failed']), lastError: z.string().nullable(),
  executionMode: z.enum(['local_checkout', 'managed_worktree']).optional(),
});
export type SessionPreparationView = z.infer<typeof sessionPreparationViewSchema>;

/** Stable JSON representation; object insertion order and transport credentials are not identities. */
export function canonicalSessionCommand(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalSessionCommand).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter(key => object[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${canonicalSessionCommand(object[key])}`).join(',')}}`;
}

export function sessionCommandIdentity(command: SessionInputCommand | SessionMaterializeCommand): string {
  if ('origin' in command) {
    const origin = command.origin.type === 'endpoint'
      ? { type: 'endpoint', endpointId: command.origin.endpointId } : command.origin;
    return canonicalSessionCommand({ ...command, origin });
  }
  return canonicalSessionCommand(command);
}

export const sessionInputControlCommandSchema = z.strictObject({
  operationId: z.string().min(1).max(128),
  expectedTranscriptId: z.string().min(1).max(128),
  action: z.enum(['stop', 'pause', 'resume', 'send', 'steer']),
  expectedVersion: z.number().int().nonnegative(),
  inputId: z.string().min(1).optional(),
  inputVersion: z.number().int().positive().optional(),
  turnId: z.string().min(1).optional(),
  onlyIfEmpty: z.literal(true).optional(),
}).refine(value => !value.onlyIfEmpty || value.action === 'resume', {
  message: 'Only an empty-queue resume can be conditional', path: ['onlyIfEmpty'],
});
export type SessionInputControlCommand = z.infer<typeof sessionInputControlCommandSchema>;
export interface SessionInputControlView {
  paused: boolean;
  version: number;
  phase: 'idle' | 'running' | 'stopping';
  reviewRequired: boolean;
}

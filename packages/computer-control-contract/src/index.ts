import { z } from 'zod';

export const ComputerPreviewRequestSchema = z.object({
  conversationId: z.string().min(1).max(200),
  runId: z.string().min(1).max(200).optional(),
  preset: z.enum(['compact', 'expanded']).default('compact'),
}).strict();
export type ComputerPreviewPreset = 'compact' | 'expanded' | 'paused';
export interface ComputerPreviewActivity {
  phase: 'observing' | 'acting' | 'ready';
  action?: ComputerAction['kind'];
}
export interface ComputerPreviewState {
  previewId: string;
  conversationId: string;
  runId?: string;
  computerSessionId: string;
  brokerEpoch: string;
  appName: string;
  targetEpoch: number;
  status: 'preparing' | 'available' | 'live' | 'paused' | 'unavailable' | 'ended';
  errorCode?: string;
  activity?: ComputerPreviewActivity;
}
export interface ComputerPreviewFrame {
  version: 1;
  previewId: string;
  targetEpoch: number;
  streamEpoch: number;
  sequence: number;
  width: number;
  height: number;
  mimeType: 'image/jpeg';
  bytes: Uint8Array;
}

export const COMPUTER_CONTROL_TOOL = 'desktop.computer.control';
export const COMPUTER_FRAME_MAX_BYTES = 5 * 1024 * 1024;
export const COMPUTER_FRAME_MAX_PIXELS = 16_000_000;
export const COMPUTER_MAX_AX_BATCH_STEPS = 64;
const Duration = z.number().finite().nonnegative();
export const ComputerInputTimingSchema = z.object({
  wallMs: Duration,
  identityCheckMs: Duration,
  actionValidationMs: Duration,
  windowsInputGuardMs: Duration.nullable(),
  sdkCallMs: Duration,
  resultValidationMs: Duration,
  renderGraceMs: Duration,
  unattributedMs: Duration,
  sdkCalls: z.number().int().nonnegative(),
  completed: z.boolean(),
}).strict();
export type ComputerInputTiming = z.infer<typeof ComputerInputTimingSchema>;
export const ComputerTransportTimingSchema = z.object({
  brokerWallMs: Duration, frameUploadMs: Duration.nullable(), commandWallMs: Duration,
}).strict();
export const ComputerProfileSchema = z.enum([
  'gui-plus-2026-02-26',
  'structured-tools-v1',
  'openai-responses-computer-v1',
  'anthropic-computer-v1',
  'gemini-computer-v1',
  'grounder-v1',
]);
export type ComputerProfile = z.infer<typeof ComputerProfileSchema>;
export const ComputerDeliveryModeSchema = z.enum(['background', 'managed_foreground']);
export type ComputerDeliveryMode = z.infer<typeof ComputerDeliveryModeSchema>;

const Id = z.string().min(1).max(200);
const Point = z.object({ x: z.number().finite().min(0), y: z.number().finite().min(0) }).strict();
export const ComputerBoundsSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
}).strict();
export type ComputerBounds = z.infer<typeof ComputerBoundsSchema>;

export const ComputerPrimitiveActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('activate'), ref: Id }).strict(),
  z.object({ kind: z.literal('showMenu'), ref: Id }).strict(),
  z.object({ kind: z.literal('toggle'), ref: Id }).strict(),
  z.object({ kind: z.literal('expand'), ref: Id }).strict(),
  z.object({ kind: z.literal('focus'), ref: Id }).strict(),
  z.object({ kind: z.literal('selectOption'), ref: Id, label: z.string().min(1).max(300) }).strict(),
  z.object({
    kind: z.literal('click'),
    point: Point,
    button: z.enum(['left', 'right', 'middle']),
    count: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    modifiers: z.array(z.enum(['cmd', 'ctrl', 'alt', 'shift'])).max(3).optional(),
  }).strict(),
  z.object({ kind: z.literal('hover'), point: Point }).strict(),
  z.object({ kind: z.literal('drag'), from: Point, to: Point }).strict(),
  z.object({ kind: z.literal('setValue'), ref: Id, text: z.string().max(16_384) }).strict(),
  z.object({ kind: z.literal('typeText'), text: z.string().max(16_384), point: Point.optional() }).strict(),
  z.object({ kind: z.literal('pressKeys'), keys: z.array(z.string().regex(/^[a-zA-Z0-9_,.;/\-=[\]'\\`]+$/).max(40)).min(1).max(4) }).strict(),
  z.object({ kind: z.literal('scroll'), point: Point, deltaX: z.number().int().min(-2000).max(2000), deltaY: z.number().int().min(-2000).max(2000) }).strict(),
  z.object({ kind: z.literal('wait'), durationMs: z.number().int().min(0).max(5000) }).strict(),
]);
export type ComputerPrimitiveAction = z.infer<typeof ComputerPrimitiveActionSchema>;
export const ComputerActionSchema = z.discriminatedUnion('kind', [
  ...ComputerPrimitiveActionSchema.options,
  z.object({ kind: z.literal('activateSequence'), refs: z.array(Id).min(2).max(12) }).strict(),
  z.object({ kind: z.literal('batch'), actions: z.array(ComputerPrimitiveActionSchema).min(1).max(COMPUTER_MAX_AX_BATCH_STEPS) }).strict(),
]);
export type ComputerAction = z.infer<typeof ComputerActionSchema>;
export function computerActionInputs(action: ComputerAction): ComputerPrimitiveAction[] {
  if (action.kind === 'batch') return action.actions;
  if (action.kind === 'activateSequence') return action.refs.map(ref => ({ kind: 'activate', ref }));
  return [action];
}
export const computerActionInputCount = (action: ComputerAction): number => computerActionInputs(action).length;

export const ComputerAxExpectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(1000) }).strict(),
  z.object({ kind: z.literal('field'), label: z.string().min(1).max(300), value: z.string().max(4000) }).strict(),
  z.object({ kind: z.literal('selected'), label: z.string().min(1).max(300) }).strict(),
  z.object({ kind: z.literal('elementExists'), role: z.string().min(1).max(100), label: z.string().min(1).max(300) }).strict(),
]);
export type ComputerAxExpect = z.infer<typeof ComputerAxExpectSchema>;

export const ComputerAxBatchStepSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('activate'), ref: Id }).strict(),
  z.object({ kind: z.literal('showMenu'), ref: Id }).strict(),
  z.object({ kind: z.literal('setValue'), ref: Id, text: z.string().max(16_384) }).strict(),
  z.object({ kind: z.literal('toggle'), ref: Id }).strict(),
  z.object({ kind: z.literal('selectOption'), ref: Id, label: z.string().min(1).max(300) }).strict(),
  z.object({ kind: z.literal('expand'), ref: Id }).strict(),
  z.object({ kind: z.literal('focus'), ref: Id }).strict(),
  z.object({ kind: z.literal('waitUntil'), expect: ComputerAxExpectSchema, timeoutMs: z.number().int().min(50).max(5000).optional() }).strict(),
]);
export type ComputerAxBatchStep = z.infer<typeof ComputerAxBatchStepSchema>;

export const ComputerAxQuerySchema = z.object({
  ref: Id.optional(),
  role: z.string().min(1).max(100).optional(),
  labelContains: z.string().min(1).max(300).optional(),
  valueContains: z.string().min(1).max(300).optional(),
  onlyActionable: z.boolean().optional(),
  onlyVisible: z.boolean().optional(),
  nearPoint: Point.optional(),
  maxResults: z.number().int().min(1).max(256).optional(),
}).strict();
export type ComputerAxQuery = z.infer<typeof ComputerAxQuerySchema>;

export const ComputerOcrBlockSchema = z.object({
  text: z.string(),
  bounds: ComputerBoundsSchema,
  confidence: z.number().finite(),
}).strict();
export type ComputerOcrBlock = z.infer<typeof ComputerOcrBlockSchema>;

export const ComputerTargetSchema = z.object({
  appId: Id, pid: z.number().int().positive(), processIdentity: Id, windowId: Id,
  width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384),
  geometryRevision: Id,
}).strict();
export type ComputerTarget = z.infer<typeof ComputerTargetSchema>;
export const ComputerObservationSchema = z.object({
  id: Id, sessionId: Id, brokerEpoch: Id, generation: z.number().int().nonnegative(),
  target: ComputerTargetSchema, capturedAt: z.number().int().positive(),
  imageWidth: z.number().int().positive(), imageHeight: z.number().int().positive(),
  summary: z.string().max(24_000), focusedEditableRef: Id.optional(),
  stateDigest: Id,
  layoutDigest: Id.optional(),
  scaleFactor: z.number().positive().optional(),
  imageToWindow: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]).optional(),
}).strict();
export type ComputerObservation = z.infer<typeof ComputerObservationSchema>;
const GuiModelBindingSchema = z.object({
  modelRef: Id, profile: ComputerProfileSchema, origin: z.string().url(),
  runtimeLocation: z.enum(['local', 'remote', 'unknown']),
  upstreamOrigin: z.string().url().optional(),
}).strict();
export const ComputerModelBindingSchema = z.union([GuiModelBindingSchema, z.object({
  planner: z.literal('agent'), modelRef: Id, origin: z.string().url(),
  runtimeLocation: z.enum(['local', 'remote', 'unknown']), runId: Id,
  recipientHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()]);
export type ComputerModelBinding = z.infer<typeof ComputerModelBindingSchema>;
export const ActionEnvelopeSchema = z.object({
  actionId: Id, sessionId: Id, observationId: Id, brokerEpoch: Id,
  generation: z.number().int().nonnegative(), grantId: Id,
  deadlineAt: z.number().int().positive(), action: ComputerActionSchema,
}).strict();
export type ActionEnvelope = z.infer<typeof ActionEnvelopeSchema>;
export interface ComputerReceipt {
  actionId: string;
  inputCount?: number;
  steps?: Array<{ index: number; dispatch: 'notStarted' | 'started' | 'completed' | 'unknown'; errorCode?: string }>;
  dispatch: 'notStarted' | 'started' | 'completed' | 'unknown';
  outcome: 'applied' | 'notApplied' | 'unknown';
  verification: 'semantic' | 'artifact' | 'visual' | 'none';
  errorCode?: string;
}
export const ComputerAppSchema = z.object({ appRef: Id, name: z.string().max(300), running: z.boolean() }).strict();
export const ComputerWindowSchema = z.object({ windowRef: Id, title: z.string().max(300), visible: z.boolean() }).strict();
export type ComputerApp = z.infer<typeof ComputerAppSchema>;
export type ComputerWindow = z.infer<typeof ComputerWindowSchema>;
export const ComputerCommandSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('discover'), sessionId: Id, owner: Id, query: z.string().max(200) }).strict(),
  z.object({
    op: z.literal('open'), sessionId: Id, owner: Id, appRef: Id, windowRef: Id.optional(),
    mode: z.enum(['observe', 'control']), prepare: z.boolean(), model: ComputerModelBindingSchema,
    deliveryMode: ComputerDeliveryModeSchema.optional(),
  }).strict(),
  z.object({ op: z.literal('add_window'), sessionId: Id, owner: Id, appRef: Id, windowRef: Id.optional(), prepare: z.boolean() }).strict(),
  z.object({ op: z.literal('switch_window'), sessionId: Id, owner: Id, targetKey: Id }).strict(),
  z.object({ op: z.literal('set_delivery_mode'), sessionId: Id, owner: Id, deliveryMode: ComputerDeliveryModeSchema }).strict(),
  z.object({ op: z.literal('status'), sessionId: Id, owner: Id }).strict(),
  z.object({ op: z.literal('settle'), sessionId: Id, owner: Id }).strict(),
  z.object({ op: z.literal('observe'), sessionId: Id, owner: Id }).strict(),
  z.object({ op: z.literal('ax_query'), sessionId: Id, owner: Id, query: ComputerAxQuerySchema }).strict(),
  z.object({
    op: z.literal('ax_batch'), sessionId: Id, owner: Id,
    actionId: Id, generation: z.number().int().nonnegative(), grantId: Id,
    steps: z.array(ComputerAxBatchStepSchema).min(1).max(COMPUTER_MAX_AX_BATCH_STEPS),
  }).strict(),
  z.object({ op: z.literal('gui_zoom'), sessionId: Id, owner: Id, region: ComputerBoundsSchema }).strict(),
  z.object({ op: z.literal('ocr_read'), sessionId: Id, owner: Id, region: ComputerBoundsSchema.optional() }).strict(),
  z.object({ op: z.literal('act'), sessionId: Id, owner: Id, envelope: ActionEnvelopeSchema }).strict(),
  z.object({ op: z.literal('release'), sessionId: Id, owner: Id }).strict(),
]);
export type ComputerCommand = z.infer<typeof ComputerCommandSchema>;
export const COMPUTER_INPUT_SCHEMA = z.toJSONSchema(ComputerCommandSchema);
export const COMPUTER_OUTPUT_SCHEMA = {
  type: 'array', minItems: 1, maxItems: 2,
  items: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['type', 'value'], properties: { type: { const: 'json' }, value: { type: 'object' } } },
    { type: 'object', additionalProperties: false, required: ['type', 'fileId', 'name', 'mimeType', 'size', 'sha256'], properties: {
      type: { const: 'file' }, fileId: { type: 'string' }, name: { type: 'string' }, mimeType: { enum: ['image/png', 'image/jpeg'] },
      size: { type: 'integer', minimum: 1, maximum: COMPUTER_FRAME_MAX_BYTES }, sha256: { type: 'string' },
    } },
  ] },
} as const;
export const COMPUTER_DESCRIPTOR = {
  name: COMPUTER_CONTROL_TOOL, title: 'Computer control transport',
  description: 'Private session-authorized desktop transport. Use computer_use instead.',
  inputSchema: COMPUTER_INPUT_SCHEMA, outputSchema: COMPUTER_OUTPUT_SCHEMA,
  policyId: 'computer.session-scoped', sensitivity: 'private', effect: 'write',
  confirmation: 'never', requiresForeground: false, requiredPermissions: ['computer-control'],
  timeoutMs: 30_000, maxConcurrency: 1, supportsCancellation: true, idempotent: false,
  resultKinds: ['json', 'file'],
} as const;

/** Independent remote grant; the original local session transport keeps its existing approval policy. */
export const REMOTE_COMPUTER_CONTROL_TOOL = 'desktop.computer.remote_control';
export const REMOTE_COMPUTER_DESCRIPTOR = {
  ...COMPUTER_DESCRIPTOR,
  name: REMOTE_COMPUTER_CONTROL_TOOL,
  title: 'Remote Computer control transport',
  description: 'Private native-approved remote desktop transport. Use computer_use instead.',
  policyId: 'computer.remote-session-scoped',
  confirmation: 'always',
  requiresForeground: true,
} as const;

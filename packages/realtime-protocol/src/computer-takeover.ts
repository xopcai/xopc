import { z } from 'zod';

import { browserPreviewIceSchema, browserPreviewSignalSchema } from './browser-preview.js';

export const COMPUTER_TAKEOVER_CAPABILITY = 'computer.takeover.v1' as const;
export const COMPUTER_TAKEOVER_VIEWER_CAPABILITY = 'computer.takeover.viewer.v1' as const;
export const COMPUTER_TAKEOVER_LEASE_MS = 12_000;

const requestId = z.uuid();
const conversationId = z.uuid();
const runId = z.string().min(1).max(160);
const signal = z.strictObject({ type: z.literal('signal'), requestId, signal: browserPreviewSignalSchema });

export const computerTakeoverClientSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('inspect'), requestId, conversationId }),
  z.strictObject({ type: z.literal('request'), requestId, conversationId }),
  z.strictObject({ type: z.literal('authorized'), requestId, computerSessionId: z.uuid(), targetReference: z.uuid() }),
  z.strictObject({ type: z.literal('ready'), requestId }),
  z.strictObject({ type: z.literal('renew'), requestId }),
  z.strictObject({ type: z.literal('return'), requestId }),
  z.strictObject({ type: z.literal('released'), requestId }),
  z.strictObject({ type: z.literal('close'), requestId }),
  signal,
]);

export const computerTakeoverServerSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('availability'), requestId, conversationId, available: z.boolean() }),
  z.strictObject({ type: z.literal('requested'), requestId, conversationId, runId, viewer: z.string().min(1).max(160),
    viewerKey: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  z.strictObject({ type: z.literal('waiting'), requestId }),
  z.strictObject({ type: z.literal('accepted'), requestId, ice: browserPreviewIceSchema }),
  z.strictObject({ type: z.literal('activate'), requestId }),
  z.strictObject({ type: z.literal('lease'), requestId }),
  z.strictObject({ type: z.literal('release'), requestId }),
  z.strictObject({ type: z.literal('resumed'), requestId, resumeInputId: z.uuid() }),
  z.strictObject({ type: z.literal('closed'), requestId, reason: z.enum(['unavailable', 'denied', 'busy', 'expired', 'ended']) }),
  signal,
]);

const seq = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const normalizedCoord = z.number().min(0).lt(1);
const scrollDelta = z.number().finite().min(-2000).max(2000);

export const COMPUTER_TAKEOVER_ALLOWED_KEYS = [
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
] as const;

export const computerTakeoverClickSchema = z.strictObject({
  type: z.literal('click'),
  requestId,
  seq,
  x: normalizedCoord,
  y: normalizedCoord,
  button: z.enum(['left', 'right']).optional(),
  count: z.union([z.literal(1), z.literal(2)]).optional(),
});

export const computerTakeoverInputSchema = z.discriminatedUnion('type', [
  computerTakeoverClickSchema,
  z.strictObject({
    type: z.literal('scroll'),
    requestId,
    seq,
    x: normalizedCoord,
    y: normalizedCoord,
    deltaX: scrollDelta,
    deltaY: scrollDelta,
  }),
  z.strictObject({
    type: z.literal('drag'),
    requestId,
    seq,
    fromX: normalizedCoord,
    fromY: normalizedCoord,
    toX: normalizedCoord,
    toY: normalizedCoord,
  }),
  z.strictObject({
    type: z.literal('type'),
    requestId,
    seq,
    text: z.string().min(1).max(512),
  }),
  z.strictObject({
    type: z.literal('key'),
    requestId,
    seq,
    key: z.enum(COMPUTER_TAKEOVER_ALLOWED_KEYS),
  }),
]);

export type ComputerTakeoverClientMessage = z.infer<typeof computerTakeoverClientSchema>;
export type ComputerTakeoverServerMessage = z.infer<typeof computerTakeoverServerSchema>;
export type ComputerTakeoverInputMessage = z.infer<typeof computerTakeoverInputSchema>;

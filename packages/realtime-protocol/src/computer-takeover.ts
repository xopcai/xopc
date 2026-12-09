import { z } from 'zod';

import { browserPreviewIceSchema, browserPreviewSignalSchema } from './browser-preview.js';

export const COMPUTER_TAKEOVER_CAPABILITY = 'computer.takeover.v1' as const;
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
  z.strictObject({ type: z.literal('requested'), requestId, conversationId, runId, viewer: z.string().min(1).max(160) }),
  z.strictObject({ type: z.literal('waiting'), requestId }),
  z.strictObject({ type: z.literal('accepted'), requestId, ice: browserPreviewIceSchema }),
  z.strictObject({ type: z.literal('activate'), requestId }),
  z.strictObject({ type: z.literal('lease'), requestId }),
  z.strictObject({ type: z.literal('release'), requestId }),
  z.strictObject({ type: z.literal('resumed'), requestId, resumeInputId: z.uuid() }),
  z.strictObject({ type: z.literal('closed'), requestId, reason: z.enum(['unavailable', 'denied', 'busy', 'expired', 'ended']) }),
  signal,
]);

export const computerTakeoverClickSchema = z.strictObject({
  type: z.literal('click'),
  requestId,
  seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  x: z.number().min(0).lt(1),
  y: z.number().min(0).lt(1),
});

export type ComputerTakeoverClientMessage = z.infer<typeof computerTakeoverClientSchema>;
export type ComputerTakeoverServerMessage = z.infer<typeof computerTakeoverServerSchema>;

import {
  clientEndpointMessageSchema,
  desktopDeviceFrameProofSchema,
  endpointAvailabilitySchema,
  endpointHelloPayloadSchema,
  serverEndpointMessageSchema,
} from '@xopcai/endpoint-tools-protocol';
import { clientKindSchema } from '@xopcai/gateway-contract';
import { z } from 'zod';

import {
  BROWSER_MANAGED_LIVE_CAPABILITY,
  BROWSER_PREVIEW_CAPABILITY,
  browserPreviewClientSchema,
  browserPreviewServerSchema,
} from './browser-preview.js';

export * from './browser-preview.js';

export const REALTIME_PROTOCOL_VERSION = 2 as const;
export const REALTIME_MAX_CLIENT_FRAME_BYTES = 256 * 1024;
export const REALTIME_HELLO_TIMEOUT_MS = 5_000;
export const REALTIME_HEARTBEAT_INTERVAL_MS = 15_000;
export const REALTIME_HEARTBEAT_TIMEOUT_MS = 45_000;
export const REALTIME_BACKGROUND_HEARTBEAT_TIMEOUT_MS = 120_000;
export const ENDPOINT_V3_CAPABILITY = 'endpoint.tools.v3' as const;
export const MOBILE_MCP_SETUP_CARD_CAPABILITY = 'mobile.mcp-setup-card.v1' as const;
export const BACKGROUND_KEEPALIVE_CAPABILITY = 'realtime.background-keepalive.v1' as const;
export const BACKGROUND_TOOLS_CAPABILITY = 'endpoint.background-tools.v1' as const;
export const REALTIME_DIRECT_AUTH_CAPABILITY = 'realtime.direct-auth.v1' as const;
export const REALTIME_CHAT_COMMANDS_CAPABILITY = 'realtime.chat-commands.v1' as const;
export const REALTIME_CATALOG_HASH_CAPABILITY = 'realtime.catalog-hash.v1' as const;
export const REALTIME_CAPABILITIES = [
  ENDPOINT_V3_CAPABILITY,
  'realtime.capability-negotiation.v1',
  BACKGROUND_KEEPALIVE_CAPABILITY,
  BACKGROUND_TOOLS_CAPABILITY,
  REALTIME_DIRECT_AUTH_CAPABILITY,
  REALTIME_CHAT_COMMANDS_CAPABILITY,
  REALTIME_CATALOG_HASH_CAPABILITY,
  'desktop.device-frames.v1',
  'desktop.durable-execution.v1',
  'desktop.operation-status.v1',
  'desktop.terminal.v1',
  'desktop.browser.v1',
  MOBILE_MCP_SETUP_CARD_CAPABILITY,
  BROWSER_PREVIEW_CAPABILITY,
  BROWSER_MANAGED_LIVE_CAPABILITY,
] as const;
export type RealtimeCapability = (typeof REALTIME_CAPABILITIES)[number];
export const REALTIME_COMPATIBILITY_ERROR_CODES = [
  'CLIENT_UPDATE_REQUIRED',
  'GATEWAY_UPDATE_REQUIRED',
] as const;
export type RealtimeCompatibilityErrorCode = (typeof REALTIME_COMPATIBILITY_ERROR_CODES)[number];

export function isRealtimeCompatibilityErrorCode(
  value: unknown,
): value is RealtimeCompatibilityErrorCode {
  return typeof value === 'string'
    && REALTIME_COMPATIBILITY_ERROR_CODES.some((code) => code === value);
}

export const realtimeClientKindSchema = clientKindSchema;
export const realtimeTopicSchema = z.string().min(1).max(512);
export const realtimeEventNameSchema = z.string().regex(/^[a-z][a-z0-9_.-]*$/).max(160);

const messageIdSchema = z.uuid();
const timestampSchema = z.number().int().nonnegative();
const sequenceSchema = z.number().int().positive();
const capabilitySchema = z.string().min(1).max(160);

const envelope = <TKind extends string, TPayload extends z.ZodType>(
  kind: TKind,
  payload: TPayload,
) => z.object({
  protocolVersion: z.literal(REALTIME_PROTOCOL_VERSION),
  messageId: messageIdSchema,
  kind: z.literal(kind),
  sentAt: timestampSchema,
  payload,
});

export const realtimeSubscriptionSchema = z.object({
  topic: realtimeTopicSchema,
  afterSeq: z.number().int().nonnegative().optional(),
  view: z.literal('compact').optional(),
});

const environmentSequence = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const endpointEnvironmentSchema = z.strictObject({
  sequence: environmentSequence,
  timezone: z.string().min(1).max(80),
  locale: z.string().min(1).max(80),
});
export type EndpointEnvironment = z.infer<typeof endpointEnvironmentSchema>;

export const realtimeCommandNameSchema = z.enum(['chat.send', 'chat.abort', 'session.read']);
export type RealtimeCommandName = z.infer<typeof realtimeCommandNameSchema>;

export const clientRealtimeMessageSchema = z.discriminatedUnion('kind', [
  envelope('realtime.hello', z.object({
    ticket: z.string().min(32).max(512).optional(),
    connectionProof: z.string().min(1).max(256).optional(),
    clientId: z.string().min(1).max(160),
    clientKind: realtimeClientKindSchema,
    subscriptions: z.array(realtimeSubscriptionSchema).max(100).default([]),
    capabilities: z.array(capabilitySchema).max(64).optional(),
    endpoint: endpointHelloPayloadSchema.optional(),
    providerCatalogHash: z.string().min(8).max(128).optional(),
    environment: endpointEnvironmentSchema.optional(),
  })),
  envelope('realtime.subscribe', z.object({
    subscriptions: z.array(realtimeSubscriptionSchema).min(1).max(100),
  })),
  envelope('realtime.unsubscribe', z.object({
    topics: z.array(realtimeTopicSchema).min(1).max(100),
  })),
  envelope('realtime.ping', z.object({
    availability: endpointAvailabilitySchema.optional(),
    contextAvailability: endpointAvailabilitySchema.optional(),
    environment: endpointEnvironmentSchema.optional(),
  })),
  envelope('realtime.command', z.object({
    commandId: z.string().min(1).max(128),
    command: realtimeCommandNameSchema,
    payload: z.record(z.string(), z.unknown()),
  })),
  envelope('browser.preview', browserPreviewClientSchema),
  envelope('endpoint.message', clientEndpointMessageSchema),
  envelope('desktop.endpoint.message', z.strictObject({ message: clientEndpointMessageSchema, deviceProof: desktopDeviceFrameProofSchema })),
]);

export const realtimeEventPayloadSchema = z.object({
  topic: realtimeTopicSchema,
  seq: sequenceSchema,
  event: realtimeEventNameSchema,
  data: z.unknown(),
});

export const serverRealtimeMessageSchema = z.discriminatedUnion('kind', [
  envelope('realtime.ready', z.object({
    connectionId: z.uuid(),
    heartbeatIntervalMs: z.literal(REALTIME_HEARTBEAT_INTERVAL_MS),
    heartbeatTimeoutMs: z.literal(REALTIME_HEARTBEAT_TIMEOUT_MS),
    backgroundHeartbeatTimeoutMs: z.number().int().positive().optional(),
    serverTime: z.number().int().positive().optional(),
    authMode: z.enum(['ticket', 'direct']).optional(),
    catalogRequired: z.boolean().optional(),
    negotiatedCapabilities: z.array(capabilitySchema).max(64).optional(),
    endpoint: z.object({
      endpointId: z.string().min(1).max(160),
      turnToken: z.string().min(32).max(160),
    }).optional(),
  })),
  envelope('realtime.event', realtimeEventPayloadSchema),
  envelope('realtime.subscribed', z.object({
    topic: realtimeTopicSchema,
    cursor: z.number().int().nonnegative(),
  })),
  envelope('realtime.gap', z.object({
    topic: realtimeTopicSchema,
    requestedSeq: z.number().int().nonnegative(),
    earliestSeq: sequenceSchema,
    recoverable: z.boolean(),
  })),
  envelope('realtime.pong', z.object({ environmentSequence: environmentSequence.optional() })),
  envelope('realtime.command.ack', z.object({
    commandId: z.string().min(1).max(128),
    ok: z.boolean(),
    code: z.string().min(1).max(80).optional(),
    message: z.string().min(1).max(500).optional(),
    result: z.unknown().optional(),
  })),
  envelope('browser.preview', browserPreviewServerSchema),
  envelope('realtime.error', z.object({
    code: z.string().min(1).max(80),
    message: z.string().min(1).max(500),
  })),
  envelope('endpoint.message', serverEndpointMessageSchema),
]);

export type RealtimeClientKind = z.infer<typeof realtimeClientKindSchema>;
export type RealtimeSubscription = z.infer<typeof realtimeSubscriptionSchema>;
export type ClientRealtimeMessage = z.infer<typeof clientRealtimeMessageSchema>;
export type ServerRealtimeMessage = z.infer<typeof serverRealtimeMessageSchema>;
export type RealtimeEventPayload = z.infer<typeof realtimeEventPayloadSchema>;

export function parseClientRealtimeMessage(value: unknown): ClientRealtimeMessage {
  return clientRealtimeMessageSchema.parse(value);
}

export function parseServerRealtimeMessage(value: unknown): ServerRealtimeMessage {
  return serverRealtimeMessageSchema.parse(value);
}

export function parseClientRealtimeJsonFrame(text: string): unknown {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > REALTIME_MAX_CLIENT_FRAME_BYTES) {
    throw new Error(`Realtime client frame exceeds ${REALTIME_MAX_CLIENT_FRAME_BYTES} bytes`);
  }
  return JSON.parse(text) as unknown;
}

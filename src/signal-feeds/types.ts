import { z } from 'zod';

export const InboundHookProviderPresetSchema = z.enum([
  'generic',
  'github',
  'linear',
  'feishu',
  'slack',
]);
export type InboundHookProviderPreset = z.infer<typeof InboundHookProviderPresetSchema>;

export const InboundHookAuthModeSchema = z.enum([
  'bearer_secret',
  'hmac_sha256',
  'provider_signature',
]);
export type InboundHookAuthMode = z.infer<typeof InboundHookAuthModeSchema>;

export const InboundHookRouteSchema = z.enum(['triage', 'force_scout', 'digest_only']);
export type InboundHookRoute = z.infer<typeof InboundHookRouteSchema>;

export const CreateInboundHookSchema = z.object({
  name: z.string().trim().min(1).max(120),
  providerPreset: InboundHookProviderPresetSchema.default('generic'),
  authMode: InboundHookAuthModeSchema.optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  defaultRoute: InboundHookRouteSchema.default('triage'),
  foldWindowMs: z.number().int().min(0).max(3_600_000).default(180_000),
  rateLimitPerMin: z.number().int().min(1).max(600).default(60),
  allowedEventTypes: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  enabled: z.boolean().default(true),
  /** Optional caller-supplied signing secret (e.g. from GitHub/Linear/Feishu console). */
  secret: z.string().trim().min(16).max(256).optional(),
}).strict();
export type CreateInboundHookInput = z.infer<typeof CreateInboundHookSchema>;

export const UpdateInboundHookSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  providerPreset: InboundHookProviderPresetSchema.optional(),
  authMode: InboundHookAuthModeSchema.optional(),
  projectId: z.string().trim().min(1).max(200).nullable().optional(),
  defaultRoute: InboundHookRouteSchema.optional(),
  foldWindowMs: z.number().int().min(0).max(3_600_000).optional(),
  rateLimitPerMin: z.number().int().min(1).max(600).optional(),
  allowedEventTypes: z.array(z.string().trim().min(1).max(120)).max(50).nullable().optional(),
}).strict();
export type UpdateInboundHookInput = z.infer<typeof UpdateInboundHookSchema>;

export const RotateInboundHookSecretSchema = z.object({
  gracePeriodMs: z.number().int().min(0).max(7 * 86_400_000).default(24 * 3_600_000),
  secret: z.string().trim().min(16).max(256).optional(),
}).strict();
export type RotateInboundHookSecretInput = z.infer<typeof RotateInboundHookSecretSchema>;

export interface SignalInboundHookRecord {
  hookId: string;
  ownerId: string;
  name: string;
  enabled: boolean;
  providerPreset: InboundHookProviderPreset;
  authMode: InboundHookAuthMode;
  secretValue: string;
  secretHint: string;
  previousSecretValue?: string;
  previousSecretExpiresAt?: number;
  projectId?: string;
  defaultRoute: InboundHookRoute;
  foldWindowMs: number;
  rateLimitPerMin: number;
  allowedEventTypes?: string[];
  lastReceivedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SignalInboundHookPublicView {
  hookId: string;
  ownerId: string;
  name: string;
  enabled: boolean;
  providerPreset: InboundHookProviderPreset;
  authMode: InboundHookAuthMode;
  secretHint: string;
  previousSecretExpiresAt?: number;
  projectId?: string;
  defaultRoute: InboundHookRoute;
  foldWindowMs: number;
  rateLimitPerMin: number;
  allowedEventTypes?: string[];
  lastReceivedAt?: number;
  createdAt: number;
  updatedAt: number;
  ingestPath: string;
  ingestUrl?: string;
  publicReachable: boolean;
}

export type CanonicalEntityKind = 'pr' | 'issue' | 'thread' | 'meeting' | 'task' | 'event';

export interface CanonicalSignalEntity {
  entityKind: CanonicalEntityKind;
  entityId: string;
  entityKey: string;
  sourceFamily: string;
}

export interface SignalFoldUpdateSummary {
  eventId: string;
  eventType: string;
  source: string;
  channel: 'push' | 'pull' | 'internal';
  occurredAtMs: number;
  title?: string;
  summary?: string;
  actor?: string;
}

export interface SignalEntityWatermark {
  ownerId: string;
  entityKey: string;
  lastChannel: 'push' | 'pull';
  lastContentHash: string;
  lastEventAt: number;
  updatedAt: number;
}

export type SignalHookDeliveryClaim = 'claimed' | 'duplicate_completed' | 'duplicate_in_flight';

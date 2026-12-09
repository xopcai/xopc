import { z } from 'zod';

import { TurnOutcomeDeliverableSchema } from './turn-outcome.js';

const BrowserActivityDriverSchema = z.enum(['playwright', 'desktop', 'extension', 'cdp', 'remote', 'device']);
export type BrowserActivityDriver = z.infer<typeof BrowserActivityDriverSchema>;

const BrowserActivitySchema = z.object({
  sessionId: z.string().min(1).max(160).optional(),
  driver: BrowserActivityDriverSchema.optional(),
  site: z.string().max(255).regex(/^[\w.:[\]-]+$/).optional(),
  issue: z.enum([
    'oauth_redirect', 'chrome_control_stopped', 'ABORTED', 'BLOCKED_URL', 'DRIVER_UNAVAILABLE',
    'EXPECTATION_FAILED', 'INVALID_INPUT', 'POLICY_REQUIRES_USER', 'SESSION_NOT_FOUND',
    'STALE_OBSERVATION', 'TARGET_NOT_FOUND', 'TIMEOUT', 'UNSUPPORTED_PAGE',
  ]).optional(),
  verified: z.boolean().optional(),
});

const BrowserArtifactSchema = TurnOutcomeDeliverableSchema.pick({
  artifactId: true, title: true, kind: true, mimeType: true, sha256: true, sizeBytes: true,
  availability: true, location: true, capabilities: true, uri: true,
}).refine(file => !file.uri || file.uri.startsWith('media://outbound/'));

const BrowserAssistanceSchema = z.object({
  kind: z.literal('browser_assistance_required'),
  waitId: z.string().min(1).max(160),
  browserSessionId: z.string().min(1).max(160),
});

export function projectBrowserActivityDetails(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const details = value as Record<string, unknown>;
  const activity = BrowserActivitySchema.safeParse(details.browserActivity).data;
  const assistance = BrowserAssistanceSchema.safeParse(details).data;
  const artifacts = Array.isArray(details.artifacts) ? details.artifacts.slice(0, 30).flatMap(artifact => {
    const parsed = BrowserArtifactSchema.safeParse(artifact);
    return parsed.success ? [parsed.data] : [];
  }) : [];
  if (!activity && !assistance) return undefined;
  return {
    ...assistance,
    ...(activity ? { browserActivity: activity } : {}),
    ...(artifacts.length ? { artifacts } : {}),
  };
}

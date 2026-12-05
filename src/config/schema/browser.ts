import { z } from 'zod';

const BrowserDriverSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('extension'),
  }).strict(),
  z.object({
    kind: z.literal('playwright'),
    headless: z.boolean().default(true),
    executablePath: z.string().min(1).optional(),
  }).strict(),
  z.object({
    kind: z.literal('cdp'),
    endpoint: z.string().url(),
  }).strict(),
  z.object({
    kind: z.literal('remote'),
    provider: z.enum(['browserbase', 'browser-use']),
    apiKey: z.string().optional(),
    projectId: z.string().optional(),
    region: z.string().optional(),
  }).strict(),
]);

const BrowserHostnameSchema = z.string().min(1).refine((value) => {
  if (value !== value.toLowerCase() || value.includes('/') || (value.includes(':') && !value.startsWith('['))) {
    return false;
  }
  try {
    return new URL(`http://${value}`).hostname === value;
  } catch {
    return false;
  }
}, 'Host must be one exact lowercase hostname or IP address.');

const BrowserDomainRuleSchema = z.string().min(1).refine((value) => {
  if (value !== value.toLowerCase() || value.includes('/') || (value.includes(':') && !value.startsWith('['))) {
    return false;
  }
  const host = value.startsWith('*.') ? value.slice(2) : value;
  if (!host || host.includes('*')) return false;
  try {
    return new URL(`http://${host}`).hostname === host;
  } catch {
    return false;
  }
}, 'Domain rule must be one lowercase hostname, IP address, or *.example.com wildcard.');

export const BrowserConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    driver: BrowserDriverSchema.default({ kind: 'playwright', headless: true }),
    observation: z.object({
      maxNodes: z.number().int().min(20).max(500).default(180),
      maxCharacters: z.number().int().min(1_000).max(50_000).default(12_000),
      visualFallback: z.boolean().default(true),
    }).strict().prefault({}),
    limits: z.object({
      actionTimeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
      sessionTimeoutMs: z.number().int().min(60_000).max(3_600_000).default(900_000),
      maxSequenceLength: z.number().int().min(1).max(10).default(5),
    }).strict().prefault({}),
    security: z.object({
      privateNetworks: z.literal('deny').default('deny'),
      allowedPrivateHosts: z.array(BrowserHostnameSchema).default([]),
      domainPolicy: z.object({
        mode: z.enum(['open', 'allowlist']).default('open'),
        allowlist: z.array(BrowserDomainRuleSchema).default([]),
        denylist: z.array(BrowserDomainRuleSchema).default([]),
        protectedPaymentPatterns: z.boolean().default(true),
      }).strict().prefault({}),
      crossDomainNavigation: z.enum(['allow', 'ask', 'deny']).default('allow').transform((policy) => (policy === 'ask' ? 'allow' : policy)),
      uploads: z.enum(['allow', 'ask', 'deny']).default('allow').transform((policy) => (policy === 'ask' ? 'allow' : policy)),
      consequentialActions: z.enum(['allow', 'ask', 'deny']).default('allow').transform((policy) => (policy === 'ask' ? 'allow' : policy)),
    }).strict().prefault({}),
  })
  .strict()
  .prefault({});

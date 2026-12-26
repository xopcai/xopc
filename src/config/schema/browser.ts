import { z } from 'zod';

const BrowserDriverSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('managed_chrome'),
    windowMode: z.enum(['headed', 'headless']).default('headed'),
    startMinimized: z.boolean().default(true),
    executablePath: z.string().min(1).optional(),
    channel: z.enum(['auto', 'chrome', 'chrome-for-testing', 'edge', 'brave', 'chromium']).default('auto'),
  }).strict(),
  z.object({
    kind: z.literal('chrome_attach'),
    channel: z.enum(['auto', 'chrome', 'edge', 'brave', 'chromium']).default('auto'),
    userDataDir: z.string().min(1).optional(),
    port: z.number().int().min(1).max(65535).optional(),
  }).strict(),
  z.object({
    kind: z.literal('electron'),
  }).strict(),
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
    driver: BrowserDriverSchema.default({
      kind: 'managed_chrome',
      windowMode: 'headed',
      startMinimized: true,
      channel: 'auto',
    }),
    observation: z.object({
      maxNodes: z.number().int().min(20).max(500).default(180),
      maxCharacters: z.number().int().min(1_000).max(50_000).default(12_000),
      visualFallback: z.boolean().default(true),
      /** Single-turn Set-of-Marks (SoM) screenshots on observe/navigate: 'auto' enables when the active LLM supports vision. */
      nativeSom: z.enum(['auto', 'always', 'never']).default('auto'),
    }).strict().prefault({}),
    environment: z.object({
      locale: z.string().min(2).max(35).default('auto'),
      timezoneId: z.string().min(2).max(64).default('auto'),
      acceptLanguage: z.string().min(2).max(120).optional(),
    }).strict().prefault({}),
    profile: z.object({
      storage: z.enum(['existing', 'temporary', 'named']).default('existing'),
      /** Named persistent browser profile slug (e.g. 'default', 'work', 'personal'); 'ephemeral' disables disk persistence. */
      name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,47}$/i, 'Profile name must be a safe alphanumeric slug.').default('ephemeral'),
      /** Optional directory storing named profile storage-state files (defaults to ~/.xopc/browser-profiles). */
      dir: z.string().min(1).optional(),
    }).strict().prefault({}),
    subagent: z.object({
      /** Dedicated fast vision-capable model ref for the browser subagent (e.g. 'google/gemini-2.5-flash') or 'inherit'. */
      model: z.string().min(1).max(160).default('inherit'),
      /** Show live in-page Thinking... / cursor / Stop overlay while the browser subagent runs. */
      thinkingOverlay: z.boolean().default(true),
    }).strict().prefault({}),
    limits: z.object({
      actionTimeoutMs: z.number().int().min(1_000).max(120_000).default(30_000),
      sessionTimeoutMs: z.number().int().min(60_000).max(3_600_000).default(900_000),
    }).strict().prefault({}),
    routing: z.object({
      /** Domains (exact host or `*.example.com`) that prefer the user's connected local Chrome bridge over Cloud headless Chromium. */
      localChromeDomains: z.array(BrowserDomainRuleSchema).default([]),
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
      crossDomainNavigation: z.enum(['allow', 'ask', 'deny']).default('allow'),
      uploads: z.enum(['allow', 'ask', 'deny']).default('ask'),
      consequentialActions: z.enum(['allow', 'ask', 'deny']).default('ask'),
    }).strict().prefault({}),
  })
  .strict()
  .prefault({});

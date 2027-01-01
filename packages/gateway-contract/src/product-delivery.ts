import { z } from 'zod';
import { ChatPreviewSourceHashSchema } from './chat-previews.js';
import { ChatScheduleBusyPolicySchema, ChatScheduleModeSchema, ChatScheduleRuleSchema } from './chat-schedules.js';
import { LocalAppSourceHashSchema } from './local-apps.js';
import { A2uiSurfacePresentationSchema, McpAppPresentationSchema } from './ui-surface.js';

export const PRODUCT_DELIVERY_VERSION = 2 as const;

export const ProductReferenceKindSchema = z.enum([
  'agent',
  'task',
  'project',
  'note',
  'automation',
  'follow_up',
  'local_app',
  'chat_preview',
  'file',
  'session',
  'settings',
]);

export type ProductReferenceKind = z.infer<typeof ProductReferenceKindSchema>;

export const ProductCapabilitySchema = z.enum([
  'open',
  'preview',
  'edit',
  'continue_in_chat',
  'fix',
  'run',
  'pause',
  'resume',
  'share',
  'reveal',
  'configure',
  'rollback',
]);

export type ProductCapability = z.infer<typeof ProductCapabilitySchema>;

export const ProductReferenceSchema = z.object({
  kind: ProductReferenceKindSchema,
  id: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().optional(),
  status: z.string().optional(),
  revision: z.string().optional(),
  projectId: z.string().optional(),
  projectTitle: z.string().optional(),
  runId: z.string().min(1).optional(),
  capabilities: z.array(ProductCapabilitySchema).default([]),
});

export type ProductReference = z.infer<typeof ProductReferenceSchema>;

export type ProductReferenceLocator = Pick<ProductReference, 'kind' | 'id' | 'runId'> & { taskView?: 'detail' | 'chat' };

export const ProductDeliveryOperationSchema = z.enum([
  'created',
  'updated',
  'opened',
  'started',
  'completed',
  'failed',
]);

export type ProductDeliveryOperation = z.infer<typeof ProductDeliveryOperationSchema>;

export const ProductDeliveryPresentationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('table'), items: z.array(ProductReferenceSchema).max(50), truncated: z.boolean(), query: z.string().max(500).optional() }),
  z.object({ kind: z.literal('diff'), title: z.string().max(2000), truncated: z.boolean(),
    edits: z.array(z.object({ from: z.number().int().nonnegative(), to: z.number().int().nonnegative(),
      text: z.string().max(16000) }).refine(edit => edit.to >= edit.from, 'Invalid replacement range')).max(20)
      .refine(edits => edits.reduce((total, edit) => total + edit.text.length, 0) <= 16000, 'Replacement text exceeds preview limit') }),
  z.object({
    kind: z.literal('inline_app'),
    reference: ProductReferenceSchema.refine(reference => reference.kind === 'local_app', 'Inline app must reference a local app'),
    snapshot: z.strictObject({ sourceHash: LocalAppSourceHashSchema }),
    preferredHeight: z.number().int().min(240).max(720).default(480),
  }).refine(
    presentation => !presentation.reference.revision || presentation.reference.revision === presentation.snapshot.sourceHash,
    { message: 'Inline app reference revision must match its snapshot', path: ['reference', 'revision'] },
  ),
  z.object({
    kind: z.literal('inline_preview'),
    reference: ProductReferenceSchema.refine(
      reference => reference.kind === 'chat_preview',
      'Inline preview must reference a chat preview',
    ),
    sourceHash: ChatPreviewSourceHashSchema,
    preferredHeight: z.number().int().min(240).max(720).default(480),
  }).refine(
    presentation => !presentation.reference.revision || presentation.reference.revision === presentation.sourceHash,
    { message: 'Inline preview reference revision must match its source', path: ['reference', 'revision'] },
  ),
  z.object({
    kind: z.literal('config_change'),
    changeId: z.string().min(1).max(200),
    tier: z.union([z.literal(1), z.literal(2)]),
    target: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
    canRollback: z.boolean(),
    changes: z.array(z.object({
      field: z.string().min(1).max(200),
      before: z.string().max(500).optional(),
      after: z.string().max(500).optional(),
    })).max(20),
  }),
  z.object({
    kind: z.literal('chat_schedule_proposal'),
    scheduleId: z.string().min(1).max(120),
    conversationId: z.string().min(1).max(200),
    mode: ChatScheduleModeSchema.default('watch'),
    /** 'draft' renders a pending confirmation card; 'active' renders a live activated control card. */
    status: z.enum(['draft', 'active']).optional(),
    prompt: z.string().min(1).max(8000),
    watchPrompt: z.string().max(8000).optional(),
    watcherAgentId: z.string().max(120).optional(),
    watcherModel: z.string().max(200).optional(),
    schedule: ChatScheduleRuleSchema,
    stopCondition: z.string().max(2000).optional(),
    busyPolicy: ChatScheduleBusyPolicySchema.optional(),
    maxRuns: z.number().int().positive().max(1000).nullable().optional(),
    expiresInHours: z.number().positive().max(24 * 30).nullable().optional(),
    expiresAtMs: z.number().int().positive().nullable().optional(),
    /** Optional list of missing or ambiguous items the user should review/fill in the form before enabling. */
    missingDetails: z.array(z.string().trim().min(1).max(200)).max(6).optional(),
    /** Whether a read-only initial baseline cursor was captured before proposing this watch. */
    hasBaseline: z.boolean().optional(),
  }),
  A2uiSurfacePresentationSchema,
  McpAppPresentationSchema,
]);

export const ProductDeliveryEnvelopeSchema = z.object({
  version: z.literal(PRODUCT_DELIVERY_VERSION),
  operation: ProductDeliveryOperationSchema,
  primary: ProductReferenceSchema.optional(),
  related: z.array(ProductReferenceSchema).optional(),
  presentation: ProductDeliveryPresentationSchema.optional(),
});

export type ProductDeliveryEnvelope = z.infer<typeof ProductDeliveryEnvelopeSchema>;

export function parseProductDeliveryEnvelope(value: unknown): ProductDeliveryEnvelope | null {
  const parsed = ProductDeliveryEnvelopeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Extract the renderable Rich UI envelope independently of optional tool details. */
export function readRichUiDelivery(details: unknown): ProductDeliveryEnvelope | null {
  if (!details || typeof details !== 'object') return null;
  const raw = (details as { delivery?: unknown }).delivery ?? details;
  if (!raw || typeof raw !== 'object') return null;
  const { presentation } = raw as { presentation?: { kind?: string } };
  if (
    presentation?.kind !== 'a2ui_surface'
    && presentation?.kind !== 'mcp_app'
    && presentation?.kind !== 'inline_preview'
    && presentation?.kind !== 'inline_app'
  ) {
    return null;
  }
  return parseProductDeliveryEnvelope(raw);
}

const PRODUCT_DELIVERY_TEXT_PREFIX = 'xopc-product-delivery:';

export function appendProductDeliveryText(
  text: string,
  delivery: ProductDeliveryEnvelope | undefined,
): string {
  if (!delivery) return text;
  const table = delivery.presentation?.kind === 'table' ? delivery.presentation : undefined;
  const openableItems = table
    ? table.items.filter(item => productReferenceRoute(item) !== null)
    : [];
  const accessLink = delivery.primary && productReferenceRoute(delivery.primary) !== null
    ? `\nOpen in xopc: [Open](${productReferenceDeepLink(delivery.primary)})`
    : openableItems.length
      ? `\nOpen in xopc: ${openableItems.map((item, index) => {
        const locator = table?.query && item.kind === 'task' ? { ...item, taskView: 'detail' as const } : item;
        return `[${index + 1}](${productReferenceDeepLink(locator)})`;
      }).join(' · ')}`
    : '';
  return `${text}${accessLink}\n${PRODUCT_DELIVERY_TEXT_PREFIX}${encodeURIComponent(JSON.stringify(delivery))}`;
}

export function parseProductDeliveryText(text: string): ProductDeliveryEnvelope | null {
  const marker = text.split(/\s+/).find((part) => part.startsWith(PRODUCT_DELIVERY_TEXT_PREFIX));
  if (!marker) return null;
  try {
    return parseProductDeliveryEnvelope(
      JSON.parse(decodeURIComponent(marker.slice(PRODUCT_DELIVERY_TEXT_PREFIX.length))),
    );
  } catch {
    return null;
  }
}

export const SYSTEM_SETTINGS_PANE_IDS = [
  'fullDisk',
  'storage',
  'screen',
  'microphone',
  'accessibility',
  'automation',
  'notifications',
  'location',
  'camera',
] as const;

export type SystemSettingsPaneId = (typeof SYSTEM_SETTINGS_PANE_IDS)[number];

const SYSTEM_SETTINGS_PANE_SET: ReadonlySet<string> = new Set(SYSTEM_SETTINGS_PANE_IDS);

export function parseSystemSettingsPaneId(value: string | null | undefined): SystemSettingsPaneId | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return SYSTEM_SETTINGS_PANE_SET.has(trimmed) ? (trimmed as SystemSettingsPaneId) : null;
}

export function parseSystemSettingsRoutePane(route: string): SystemSettingsPaneId | null {
  try {
    const url = new URL(route, 'https://xopc.local');
    if (url.pathname !== '/settings/system') return null;
    return parseSystemSettingsPaneId(url.searchParams.get('open'));
  } catch {
    return null;
  }
}

export function productReferenceRoute(reference: ProductReference & Pick<ProductReferenceLocator, 'taskView'>): string | null {
  const id = encodeURIComponent(reference.id);
  switch (reference.kind) {
    case 'agent':
      return `/capabilities/agents/${id}`;
    case 'task':
      return reference.taskView === 'chat' ? `/chat/task/${id}` : `/tasks/${id}`;
    case 'project':
      return `/projects/${id}`;
    case 'note':
      return `/notes/${id}`;
    case 'automation':
      return `/automations?automation=${id}${reference.runId ? `&view=run&run=${encodeURIComponent(reference.runId)}` : ''}`;
    case 'follow_up':
      return `/assistant?followUp=${id}`;
    case 'local_app':
      return `/apps/${id}`;
    case 'chat_preview':
      return null;
    case 'session':
      return `/chat/${id}`;
    case 'settings': {
      const normalized = reference.id.replace(/^\/+/, '');
      const capabilityHubRoutes: Record<string, string> = {
        channels: '/capabilities/channels',
        'capabilities/channels': '/capabilities/channels',
        agents: '/capabilities/agents',
        'capabilities/agents': '/capabilities/agents',
        connectors: '/capabilities/connectors',
        'capabilities/connectors': '/capabilities/connectors',
        skills: '/capabilities/skills',
        'capabilities/skills': '/capabilities/skills',
        devices: '/capabilities/devices',
        'capabilities/devices': '/capabilities/devices',
        'capabilities/voice': '/settings/capabilities/models?configure=speech',
        'capabilities/image': '/settings/capabilities/models?configure=image',
        'capabilities/web-search': '/settings/capabilities/search',
        session: '/settings/agent-defaults?panel=session',
      };
      if (Object.hasOwn(capabilityHubRoutes, normalized)) {
        return capabilityHubRoutes[normalized]!;
      }
      if (normalized.startsWith('system:')) {
        const pane = parseSystemSettingsPaneId(normalized.slice('system:'.length));
        return pane ? `/settings/system?open=${pane}` : '/settings/system';
      }
      if (normalized.startsWith('capabilities/connectors:') || normalized.startsWith('connectors:')) {
        const connectorId = normalized.slice(normalized.indexOf(':') + 1).trim();
        if (connectorId) {
          return `/capabilities/connectors?tab=discover&connector=${encodeURIComponent(connectorId)}`;
        }
        return '/capabilities/connectors';
      }
      const section = normalized
        .split('/')
        .map(encodeURIComponent)
        .join('/');
      return `/settings/${section}`;
    }
    case 'file':
      return null;
  }
}

/**
 * Resolve the user-facing "open" intent. Local apps need a transient route so the
 * console can choose between the installed app and its draft workbench at click time.
 */
export function productReferenceOpenRoute(reference: ProductReference & Pick<ProductReferenceLocator, 'taskView'>): string | null {
  if (reference.kind !== 'local_app') return productReferenceRoute(reference);
  const params = new URLSearchParams({ kind: reference.kind, id: reference.id });
  return `/open?${params.toString()}`;
}

export function productReferenceDeepLink(reference: ProductReferenceLocator): string {
  const params = new URLSearchParams({ kind: reference.kind, id: reference.id });
  if (reference.kind === 'task' && reference.taskView) params.set('view', reference.taskView);
  if (reference.kind === 'automation' && reference.runId) {
    params.set('view', 'run');
    params.set('runId', reference.runId);
  }
  return `xopc://open?${params.toString()}`;
}

export function parseProductReferenceDeepLink(value: string): ProductReferenceLocator | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'xopc:' || url.hostname !== 'open') return null;
    const kind = ProductReferenceKindSchema.safeParse(url.searchParams.get('kind'));
    // Older/model-authored session links use the session key as `key`.
    const id = url.searchParams.get('id')?.trim()
      || (kind.success && kind.data === 'session' ? url.searchParams.get('key')?.trim() : undefined);
    const runId = url.searchParams.get('runId')?.trim() || url.searchParams.get('run')?.trim();
    const view = url.searchParams.get('view');
    if (!kind.success || !id) return null;
    return {
      kind: kind.data, id,
      ...(kind.data === 'automation' && runId ? { runId } : {}),
      ...(kind.data === 'task' && (view === 'detail' || view === 'chat') ? { taskView: view } : {}),
    };
  } catch {
    return null;
  }
}

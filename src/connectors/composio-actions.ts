import { isToolInputSchema } from './connection-capabilities.js';
import { getConnectorLearningPlan } from './understanding/learning-recipes.js';
import type { ConnectorActionMetadata, ConnectorScope } from './types.js';

const CLASSIFICATION_VERSION = 'composio-action-v1';
const COMPOSITE_VERBS = new Set(['AND', 'OR', 'THEN']);
const READ_VERBS = /^(?:GET|LIST|SEARCH|FETCH|FIND|LOOKUP|RETRIEVE|READ|QUERY|CHECK|DESCRIBE|DOWNLOAD|EXPORT|TEST)$/;
const WRITE_VERBS = /^(?:CREATE|UPDATE|SEND|SENDS|POST|ADD|UPLOAD|REPLY|DRAFT|INVITE|ASSIGN|MOVE|COPY|EDIT|WRITE|PUBLISH|SCHEDULE|MERGE|OPEN|CLOSE|JOIN|LEAVE|PIN|UNPIN|RENAME|SET|START|END|SHARE)$/;
const ADMIN_VERBS = /^(?:DELETE[SD]?|REMOVE[SD]?|REVOKE[SD]?|TRASH(?:ES|ED)?|ARCHIVE[SD]?|CANCEL[SL]?|DISCONNECT(?:S|ED)?|DEACTIVATE[SD]?|DISABLE[SD]?|PURGE[SD]?|DROP(?:S|PED)?|RESET[ST]?|WIPE[SD]?|UNINSTALL(?:S|ED)?|DESTROY(?:S|ED)?)$/;
const PRIVILEGE_TARGETS = /^(?:ADMIN|ADMINS|OWNER|OWNERS|ROLE|ROLES|PERMISSION|PERMISSIONS|COLLABORATOR|COLLABORATORS)$/;

const MULTI_WORD_COMPOSIO_TOOLKITS = ['microsoft_teams', 'one_drive'] as const;

export function toolkitFromComposioSlug(value: string, candidates: readonly string[] = MULTI_WORD_COMPOSIO_TOOLKITS): string | undefined {
  const slug = value.trim().toLowerCase();
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(slug)) return undefined;
  const matches = candidates.filter(toolkit => slug.startsWith(`${toolkit}_`));
  return matches.sort((a, b) => b.length - a.length)[0] ?? slug.split('_')[0];
}

export function scopeForComposioAction(
  value: string,
  tags: readonly string[] = [],
  expectedToolkit?: string,
): { toolkit?: string; scope: ConnectorScope; curated: boolean } {
  const toolkit = toolkitFromComposioSlug(value, expectedToolkit ? [expectedToolkit] : undefined);
  if (!toolkit || (expectedToolkit && toolkit !== expectedToolkit)) return { scope: 'admin', curated: false };
  const tokens = value.trim().toUpperCase().slice(toolkit.length + 1).split('_');
  const verb = tokens[0]!;
  const read = READ_VERBS.test(verb);
  const write = WRITE_VERBS.test(verb) || tokens.some((token, index) =>
    COMPOSITE_VERBS.has(token) && WRITE_VERBS.test(tokens[index + 1] ?? ''));
  // A local high-risk classification always wins over a provider hint.
  if (tags.includes('destructiveHint') || tokens.some(token => ADMIN_VERBS.test(token))
    || (!read && (tokens.some(token => PRIVILEGE_TARGETS.test(token)) || verb === 'ADMIN'))) {
    return { toolkit, scope: 'admin', curated: true };
  }
  if (write || tags.includes('createHint') || tags.includes('updateHint')) {
    return { toolkit, scope: 'write', curated: true };
  }
  const recipeRead = getConnectorLearningPlan(toolkit)?.streams.some(stream => stream.actionId === value.trim().toUpperCase());
  if (read || tags.includes('readOnlyHint') || recipeRead) return { toolkit, scope: 'read', curated: true };
  return { toolkit, scope: 'admin', curated: false };
}

type ComposioActionContract = {
  metadata: ConnectorActionMetadata;
  description: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Accept only exact schemas for actions returned by the requested toolkit session. */
export function readComposioActions(result: unknown, connectorId: string, toolkit: string): ComposioActionContract[] {
  const response = record(result);
  const statuses = Array.isArray(response.toolkitConnectionStatuses) ? response.toolkitConnectionStatuses : [];
  const status = statuses.map(record).find(row => row.toolkit === toolkit);
  const allowedSlugs = record(status?.hostedAccount).allowedToolSlugs;
  const allowed = Array.isArray(allowedSlugs) ? new Set(allowedSlugs) : undefined;
  const contracts = new Map<string, ComposioActionContract>();
  for (const [key, value] of Object.entries(record(response.toolSchemas))) {
    const row = record(value);
    const actionId = typeof row.toolSlug === 'string' ? row.toolSlug : key;
    const tags = Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === 'string') : [];
    const risk = scopeForComposioAction(actionId, tags, toolkit);
    if (!/^[A-Z0-9_]{2,160}$/.test(actionId) || risk.toolkit !== toolkit || (row.toolkit !== undefined && row.toolkit !== toolkit)
      || (allowed && !allowed.has(actionId)) || row.hasFullSchema === false || !isToolInputSchema(row.inputSchema)) continue;
    contracts.set(actionId, {
      metadata: {
        connectorId,
        actionId,
        toolkit,
        scope: risk.scope,
        curated: risk.curated,
        inputSchema: row.inputSchema,
        schemaVersion: CLASSIFICATION_VERSION,
        cachedAt: new Date().toISOString(),
      },
      description: typeof row.description === 'string' && row.description.trim() ? row.description : actionId,
    });
  }
  return [...contracts.values()];
}

type CatalogAction = {
  slug: string;
  toolkit?: { slug: string };
  description?: string;
  inputParameters?: unknown;
  tags?: string[];
};

/** Session search and catalog metadata serve different purposes in the BYOK SDK. */
export async function enrichComposioSearch(
  result: unknown,
  toolkit: string,
  lookup: (slug: string) => Promise<CatalogAction>,
): Promise<unknown> {
  const response = record(result);
  const entries = Object.entries(record(response.toolSchemas));
  const enriched = await Promise.all(entries.map(async ([key, value]) => {
    const row = record(value);
    const slug = typeof row.toolSlug === 'string' ? row.toolSlug : key;
    if (!/^[A-Z0-9_]{2,160}$/.test(slug) || toolkitFromComposioSlug(slug, [toolkit]) !== toolkit
      || (row.toolkit !== undefined && row.toolkit !== toolkit)) return [];
    try {
      const tool = await lookup(slug);
      if (tool.slug !== slug || tool.toolkit?.slug !== toolkit) return [];
      return [[slug, {
        ...row,
        toolSlug: slug,
        toolkit,
        description: tool.description ?? row.description,
        ...(row.hasFullSchema === false || !isToolInputSchema(row.inputSchema)
          ? { inputSchema: tool.inputParameters, hasFullSchema: isToolInputSchema(tool.inputParameters) }
          : {}),
        tags: tool.tags,
      }]];
    } catch {
      // Scoped BYOK keys may allow session search without access to the project catalog.
      return [[slug, value]];
    }
  }));
  return { ...response, toolSchemas: Object.fromEntries(enriched.flat()) };
}

export function currentComposioAction(action: ConnectorActionMetadata): ConnectorActionMetadata {
  if (action.schemaVersion === CLASSIFICATION_VERSION) return action;
  const { scope, curated } = scopeForComposioAction(action.actionId, [], action.toolkit);
  return { ...action, scope, curated };
}

import type { AgentToolWithMetadata } from './metadata.js';
import { Type, type Static } from '@sinclair/typebox';
import { productReferenceDeepLink, productReferenceRoute } from '@xopcai/gateway-contract';

import { createProductSearch, PRODUCT_SEARCH_KINDS } from '../../capabilities/runtime/product-search.js';
import {
  canSearchConversation,
  canSearchHistoryEntry,
  filterSearchableConversations,
} from '../../session/history-recall-policy.js';
import type { XopcUseToolDeps } from './xopc-use-shared.js';

const schema = Type.Object({
  query: Type.String({ minLength: 1, maxLength: 500, description: 'Search terms or an exact title. Use concise keywords from the request.' }),
  kinds: Type.Optional(Type.Array(Type.Union(PRODUCT_SEARCH_KINDS.map(kind => Type.Literal(kind))), { minItems: 1, maxItems: PRODUCT_SEARCH_KINDS.length, uniqueItems: true })),
  projectId: Type.Optional(Type.String({ minLength: 1, maxLength: 512, description: 'Limit to an identified project when the user specifies one.' })),
});

export function createProductSearchTool(
  deps: XopcUseToolDeps,
  getHistoryContext: () => Parameters<typeof canSearchConversation>[1],
  canReadHistory: () => boolean,
): AgentToolWithMetadata<typeof schema> {
  const searchProducts = createProductSearch(deps.getNotesService, deps.getProjectService?.(), deps.getCalendarService);
  return {
    name: 'product_search',
    label: 'Find chats, projects, tasks, and notes',
    description: 'Find or open an existing xopc chat, project, task, or note at the user’s request. Returns matching items with verified IDs and xopc://open Markdown links you can include in your reply when presenting results. Use instead of web search for these objects. Leave ambiguous matches for the user to choose. Use session_search when the user wants to read or summarize conversation content.',
    parameters: schema,
    supportsParallel: true,
    idempotent: true,
    async execute(_id, params, signal) {
      const input = params as Static<typeof schema>;
      const query = input.query.trim();
      if (!query) return { content: [{ type: 'text', text: 'Search terms are required.' }], details: {} };
      const history = getHistoryContext();
      const config = deps.getConfig?.();
      const sessionSearchAvailable = canReadHistory();
      try {
        const { hits, truncated } = await searchProducts({
          principalId: `agent:${history.agentId}`,
          surface: 'agent',
          scopes: ['workspace.read', 'tasks.read'],
          authorize: deps.authorizeCapability ?? (() => true),
          signal,
        }, { query, kinds: input.kinds ?? PRODUCT_SEARCH_KINDS, limit: 6, projectId: input.projectId },
        sessionSearchAvailable ? {
          canRead: id => id !== history.conversationId && canSearchConversation(config, history, id),
          filterReadable: ids => filterSearchableConversations(
            config,
            history,
            ids.filter(id => id !== history.conversationId),
          ),
          canReadEntry: (id, entryId, text) => canSearchHistoryEntry(history, id, entryId, text),
        } : undefined);
        const items = hits.slice(0, 6).map(({ reference }) => reference);
        const resultTruncated = truncated || hits.length > items.length;
        const openableLinks = items
          .filter(item => productReferenceRoute(item) !== null)
          .map(item => {
            const locator = item.kind === 'task' ? { ...item, taskView: 'detail' as const } : item;
            const label = item.title.replace(/[[\]()\r\n]/g, ' ').replace(/\s+/g, ' ').trim() || item.id;
            return `[${label}](${productReferenceDeepLink(locator)})`;
          });
        const payload = JSON.stringify({
          query,
          items,
          truncated: resultTruncated,
          ...(!sessionSearchAvailable ? { sessionSearchAvailable } : {}),
        });
        const text = openableLinks.length
          ? `${payload}\nOpen in xopc: ${openableLinks.join(' · ')}`
          : payload;
        return {
          content: [{ type: 'text', text }],
          details: {},
        };
      } catch (err) {
        if (signal?.aborted) throw err;
        return { isError: true, content: [{ type: 'text', text: `Product search failed: ${err instanceof Error ? err.message : String(err)}` }], details: {} };
      }
    },
  };
}

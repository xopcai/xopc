import { formatMemoryEntryLine, getMemoryFileStore } from '../memory-store/index.js';
import { contextKey, contextRelPath, existingContext } from './inventory.js';
import type { ImportCandidate } from './types.js';

/** Small source records fit the existing retrieval budget without injecting entire documents. */
export async function importContextDocument(
  item: ImportCandidate,
  projectId?: string,
): Promise<'created' | 'unchanged' | 'kept'> {
  const content = item.content?.trim();
  if (!content) throw new Error('Missing context');
  const existing = existingContext(item, projectId);
  if (existing) {
    return existing.hash === item.hash ? 'unchanged' : 'kept';
  }
  const relPath = contextRelPath(item, projectId);
  const docId = contextKey(item);
  const scope = projectId ? `project:${projectId}` : 'global';
  const kind = projectId ? 'project' : 'topic';
  const safeTitle = `${item.name} (${item.source})`.replace(/"/g, '\\"');
  const safeSummary = `Imported from ${item.source}: ${item.location}`.replace(/"/g, '\\"');
  const updated = new Date().toISOString().slice(0, 10);
  const chunks: string[] = [];
  for (let offset = 0; offset < content.length; offset += 2000) {
    const chunk = content.slice(offset, offset + 2000).trim();
    if (!chunk) continue;
    const normalized = chunk.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
    chunks.push(formatMemoryEntryLine({
      content: normalized,
      origin: 'explicit',
      sourceRef: `import://${item.source}/${encodeURIComponent(item.location)}`,
    }));
  }
  const rawMarkdown = [
    '---',
    `id: ${docId}`,
    `title: "${safeTitle}"`,
    `kind: ${kind}`,
    `scope: ${scope}`,
    ...(projectId ? [`projectId: ${projectId}`] : []),
    `summary: "${safeSummary}"`,
    `updated: ${updated}`,
    '---',
    '',
    `<!-- import-hash: ${item.hash} -->`,
    '',
    '## Imported Context',
    ...chunks,
    '',
  ].join('\n');
  await getMemoryFileStore().upsertRawDocByPath(relPath, rawMarkdown, {
    actor: 'user',
    reason: `product import (${item.source})`,
    skipSuppressionCheck: true,
  });
  return 'created';
}

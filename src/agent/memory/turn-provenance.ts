import { getConversationRouting } from '../../routing/session-key.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import type { MemorySessionKind } from './types.js';

export function resolveMemorySessionKind(conversationId: string): MemorySessionKind {
  const parsed = getConversationRouting(conversationId);
  if (!parsed) return 'unknown';
  const kind = getSessionMetadata(conversationId)?.sessionType;
  if (kind === 'subagent') return 'subagent';
  if (parsed.source === 'cron') return 'automation';
  if (parsed.peerKind === 'group' || parsed.peerKind === 'channel') return 'group';
  return 'interactive';
}

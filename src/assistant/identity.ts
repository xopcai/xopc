import { createHash } from 'node:crypto';

export function assistantAgentId(ownerId: string): string {
  return `assistant-${createHash('sha256').update(ownerId).digest('hex').slice(0, 12)}`;
}

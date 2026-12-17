import type { PollDefinition } from './contracts.js';
import { github } from './github.js';
import { gmail } from './gmail.js';
import { slack } from './slack.js';

export const definitions = new Map<string, PollDefinition>();

export function registerPollDefinition(definition: PollDefinition) {
  if (
    definitions.has(definition.id) ||
    !/^[a-z][\w.-]+$/.test(definition.id) ||
    !Number.isSafeInteger(definition.version) ||
    definition.version < 1
  )
    throw new Error('Invalid or duplicate event definition');
  definitions.set(definition.id, definition);
  return () => {
    if (definitions.get(definition.id) === definition) definitions.delete(definition.id);
  };
}
for (const definition of [slack(false), slack(true), gmail, github]) registerPollDefinition(definition);

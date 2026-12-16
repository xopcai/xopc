import { z } from 'zod';

import {
  CapabilityError,
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import { history, propose, requestChange, requestSchema, specSchema, view } from '../event-center/subscriptions.js';

const output = z.record(z.string(), z.unknown());
const inspect = 'List available sources, subscriptions and recent receipts in the current private conversation.';
const draft = 'Propose a direct subscription or a change. Owner confirmation in conversation info is required.';
export const mcpEventTools = {
  'xopc.events.inspect': { scope: 'sessions.read', description: inspect, output },
  'xopc.events.propose': { scope: 'sessions.write', description: draft, output },
} as const;

export function registerEventTools(dispatcher: CapabilityDispatcher) {
  dispatcher.register(
    defineReadCapability({
      id: 'xopc.events.inspect',
      majorVersion: 1,
      description: inspect,
      effect: 'read',
      surfaces: ['mcp'],
      scopes: ['sessions.read'],
      input: z.strictObject({}),
      output,
      execute(_input, context) {
        if (!context.conversationId) throw new CapabilityError('FORBIDDEN', 'Missing conversation');
        return { ...view(context.conversationId), history: history(context.conversationId) };
      },
    }),
  );
  dispatcher.register(
    defineAtomicCapability({
      id: 'xopc.events.propose',
      majorVersion: 1,
      description: draft,
      effect: 'local-write',
      surfaces: ['mcp'],
      scopes: ['sessions.write'],
      input: z.union([specSchema, requestSchema]),
      output,
      requestScope: (context) => context.conversationId ?? context.principalId,
      execute(input, context) {
        if (!context.conversationId) throw new CapabilityError('FORBIDDEN', 'Missing conversation');
        return 'action' in input
          ? requestChange(context.conversationId, input)
          : propose(context.conversationId, input);
      },
    }),
  );
}

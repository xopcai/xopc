import { z } from 'zod';

import {
  CapabilityError,
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import {
  checkConnectedPlan,
  connectedSpecSchema,
  history,
  persist,
  propose,
  requestChange,
  requestSchema,
  specSchema,
  view,
} from '../event-center/subscriptions.js';

const output = z.record(z.string(), z.unknown());
const inspect = 'List available sources, subscriptions and recent receipts in the current private conversation.';
const draft =
  'Propose a subscription or change. Use version 2 with definition, type, accountRef and exact scope from inspect for each connected selector. Multiple scopes require an authorized github.pull selector and matching target. Use follow only with explicit bounded discovery consent. Owner confirmation in conversation info is required.';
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
  const prepared = new WeakMap<object, Awaited<ReturnType<typeof checkConnectedPlan>>>();
  dispatcher.register(
    defineAtomicCapability({
      id: 'xopc.events.propose',
      majorVersion: 1,
      description: draft,
      effect: 'local-write',
      surfaces: ['mcp'],
      scopes: ['sessions.write'],
      input: z.union([specSchema, connectedSpecSchema, requestSchema]),
      output,
      requestScope: (context) => context.conversationId ?? context.principalId,
      async prepare(input, context) {
        if (!('version' in input)) return;
        if (!context.conversationId) throw new CapabilityError('FORBIDDEN', 'Missing conversation');
        if (input.selectors.some((s) => !s.accountRef) || (input.follow && !input.follow.accountRef))
          throw new CapabilityError('INVALID_INPUT', 'Select an account from xopc.events.inspect.');
        prepared.set(input, await checkConnectedPlan(context.conversationId, input));
      },
      execute(input, context) {
        if (!context.conversationId) throw new CapabilityError('FORBIDDEN', 'Missing conversation');
        return 'action' in input
          ? requestChange(context.conversationId, input)
          : 'version' in input
            ? persist(context.conversationId, input, false, prepared.get(input))
            : propose(context.conversationId, input);
      },
    }),
  );
}

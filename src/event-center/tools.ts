import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from '@sinclair/typebox';

import { availableSources, eventCenterEnabled } from './registry.js';
import { history, propose, requestChange, view } from './subscriptions.js';

const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: {} });

export function historyTool(read: () => unknown): AgentTool {
  return {
    name: 'event_history',
    label: 'Event history',
    description: 'Read authorized recent event receipts in this conversation.',
    parameters: Type.Object({}),
    async execute() {
      return result(read());
    },
  };
}

export function subscriptionTools(current: () => string | undefined): AgentTool[] {
  if (!eventCenterEnabled()) return [];
  const key = () => {
    const value = current();
    if (!value) throw new Error('Missing conversation');
    return value;
  };
  return [
    historyTool(() => history(key())),
    {
      name: 'event_sources',
      label: 'Event sources',
      description: 'List source and event type pairs.',
      parameters: Type.Object({}),
      async execute() {
        return result(availableSources());
      },
    },
    {
      name: 'event_describe',
      label: 'Describe event',
      description: 'Check a source and type and its required matching fields.',
      parameters: Type.Object({ source: Type.String(), type: Type.String() }),
      async execute(_id, args) {
        const { source, type } = args as { source: string; type: string };
        const definition = availableSources().find((s) => s.source === source && s.type === type);
        return result({
          available: !!definition,
          definition,
          required: ['resource', 'purpose'],
        });
      },
    },
    {
      name: 'event_update',
      label: 'Request subscription change',
      description: 'Request pause or resume. Owner confirms in Conversation info.',
      parameters: Type.Object({
        id: Type.String(),
        revision: Type.Integer(),
        action: Type.Union([Type.Literal('pause'), Type.Literal('resume')]),
      }),
      async execute(_id, args) {
        return result(requestChange(key(), args));
      },
    },
    {
      name: 'event_unsubscribe',
      label: 'Request unsubscribe',
      description: 'Request cancellation. Owner confirms in Conversation info.',
      parameters: Type.Object({ id: Type.String(), revision: Type.Integer() }),
      async execute(_id, args) {
        return result(requestChange(key(), { ...(args as { id: string; revision: number }), action: 'cancel' }));
      },
    },
    {
      name: 'event_subscriptions',
      label: 'Event subscriptions',
      description: 'List direct subscriptions and recent outcomes.',
      parameters: Type.Object({}),
      async execute() {
        return result(view(key()));
      },
    },
    {
      name: 'event_subscribe',
      label: 'Propose event subscription',
      description:
        'Draft a subscription for a specific task ID or resource. User must activate in Conversation info → Event subscriptions. Never claim activation.',
      parameters: Type.Object({
        discovery: Type.Optional(
          Type.Object(
            { autoResume: Type.Boolean(), allowCreate: Type.Boolean() },
            {
              description:
                'Only if user requests historical discovery. Default both flags to false. Separate consent required.',
            },
          ),
        ),
        resource: Type.String(),
        purpose: Type.String(),
        requiresDelivery: Type.Optional(Type.Boolean()),
        selectors: Type.Array(Type.Object({ source: Type.String(), type: Type.String() })),
        mode: Type.Optional(
          Type.Union([
            Type.Literal('immediate'),
            Type.Literal('collect'),
            Type.Literal('digest'),
            Type.Literal('latest'),
          ]),
        ),
        digestAt: Type.Optional(Type.String({ description: 'Daily digest HH:mm' })),
        timezone: Type.Optional(Type.String({ description: 'IANA timezone' })),
        notification: Type.Optional(
          Type.Union([Type.Literal('on_change'), Type.Literal('always'), Type.Literal('history_only')]),
        ),
      }),
      async execute(_id, args) {
        return result(propose(key(), args));
      },
    },
  ];
}

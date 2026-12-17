import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type } from '@sinclair/typebox';

import { eventCenterEnabled } from './registry.js';
import { history, proposeChecked, requestChange, sessionSources, view } from './subscriptions.js';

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
      description:
        'List event sources and allowed connected accounts. For missing accounts find the exact candidate via tool_search and use xopc_require_connection. After resuming, refresh sources and preview again. If multiple accounts are possible, ask the user which one.',
      parameters: Type.Object({}),
      async execute() {
        return result(sessionSources(key()));
      },
    },
    {
      name: 'event_describe',
      label: 'Describe event',
      description: 'Check a source and type and its required matching fields.',
      parameters: Type.Object({ source: Type.String(), type: Type.String() }),
      async execute(_id, args) {
        const { source, type } = args as { source: string; type: string };
        const definition = sessionSources(key()).find((s) => s.source === source && s.type === type);
        return result({
          available: !!definition,
          definition,
          required:
            definition && 'accounts' in definition ? ['version', 'purpose', 'selectors'] : ['resource', 'purpose'],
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
        'Draft a subscription. For Slack, GitHub or Gmail, call event_sources first. Set version 2 and selectors with definition (source), type, accountRef and exact scope following example. Omit resource. Default to polling. Request managed only for a listed managed channel with user consent. For multiple scopes set target to an explicitly authorized github.pull URL and include that selector. Slack channel requests must mention the connected user and link the PR. Only with explicit history consent use discovery. For bounded dynamic PR tracking use one slack.channel selector, discovery and follow with an authorized GitHub account, repository, changes, maxTargets and expiry within 90 days. Never guess a resource or choose between ambiguous accounts. For other sources provide resource and source/type. User must activate in Conversation info → Event subscriptions. Never claim activation.',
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
        version: Type.Optional(Type.Literal(2)),
        target: Type.Optional(Type.Object({ kind: Type.Literal('pull_request'), url: Type.String() })),
        follow: Type.Optional(
          Type.Object({
            repository: Type.String({ description: 'owner/repo' }),
            accountRef: Type.Optional(Type.String()),
            maxTargets: Type.Integer({ minimum: 1, maximum: 50 }),
            expires: Type.Integer({ description: 'UTC epoch milliseconds' }),
            changes: Type.Array(Type.Union([Type.Literal('head'), Type.Literal('review_comment')])),
          }),
        ),
        resource: Type.Optional(Type.String()),
        purpose: Type.String(),
        requiresDelivery: Type.Optional(Type.Boolean()),
        selectors: Type.Array(
          Type.Union([
            Type.Object({ source: Type.String(), type: Type.String() }),
            Type.Object({
              definition: Type.String(),
              transport: Type.Optional(Type.Union([Type.Literal('poll'), Type.Literal('managed')])),
              type: Type.String(),
              accountRef: Type.Optional(Type.String()),
              scope: Type.Record(Type.String(), Type.Union([Type.String(), Type.Array(Type.String())])),
            }),
          ]),
        ),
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
        return result(await proposeChecked(key(), args));
      },
    },
  ];
}

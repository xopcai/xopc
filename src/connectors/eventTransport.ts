import { readComposioActions } from './composio-actions.js';
import { ComposioSessionsAdapter, createComposioActionSession } from './composio-sessions.js';
import type { EventAccount, EventContext } from './eventAccess.js';
import { object, type Action, type ReadAction } from './eventSources/contracts.js';
import type { ConnectorActionMetadata } from './types.js';

export class CapabilityGap extends Error {}

// The session SDK does not take a signal for creation or search. Release the
// worker even if the provider hangs. The execution guard still fences late calls.
function bounded<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void request.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
export async function openEventReader(
  ctx: EventContext,
  account: EventAccount,
  actions: Action[],
  check: () => void,
  signal: AbortSignal,
): Promise<ReadAction> {
  const { toolkit, installation, connection } = account;
  const adapter = new ComposioSessionsAdapter();
  const context = { principalId: installation.principalId, toolkits: [toolkit] };
  check();
  const session = await bounded(
    createComposioActionSession(adapter, { principalId: context.principalId, toolkit, connection }),
    signal,
  );
  const contracts = new Map<string, ConnectorActionMetadata>();
  for (const action of actions) {
    check();
    signal.throwIfAborted();
    const result = await bounded(session.search({ query: action.id, toolkits: [toolkit] }), signal);
    const contract = readComposioActions(result, installation.connectorId, toolkit).find(
      (x) => x.metadata.actionId === action.id,
    )?.metadata;
    const schema = contract ? object(contract.inputSchema) : undefined;
    const fields = typeof schema?.properties === 'object' && schema.properties ? schema.properties : {};
    if (
      !contract ||
      contract.scope !== 'read' ||
      !contract.curated ||
      action.fields.some((key) => !Object.hasOwn(fields, key)) ||
      (Array.isArray(schema?.required) && schema.required.some((k) => !action.fields.includes(String(k))))
    )
      throw new CapabilityGap('Missing verified read capability: ' + action.id);
    contracts.set(action.id, contract);
  }
  check();
  return async (action, args) => {
    const metadata = contracts.get(action.id);
    if (!metadata || !actions.includes(action) || Object.keys(args).some((k) => !action.fields.includes(k)))
      throw new CapabilityGap('Invalid read action');
    check();
    const output = await bounded(
      adapter.executeWithPolicy({
        context,
        installation,
        connection,
        agentId: ctx.agent,
        conversationId: ctx.conversationId,
        action: metadata,
        args,
        signal,
        beforeExecute: check,
      }),
      signal,
    );
    check();
    if (output.decision !== 'allowed') throw new CapabilityGap('Connector read no longer authorized');
    if (Array.isArray(output.result)) return output.result;
    const response = object(output.result);
    if (response.successful === false || response.success === false || response.error) throw new Error('Read failed');
    return response.data ?? response.result ?? response;
  };
}

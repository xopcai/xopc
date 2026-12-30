import { create } from 'zustand';

import { useGatewayStore } from '@/stores/gateway-store';

import { deleteSession } from './session-api';

type DeletionStatus = symbol | 'deleted';
const emptyDeletions: ReadonlyMap<string, DeletionStatus> = new Map();
const useDeletions = create<{ scope: string; entries: ReadonlyMap<string, DeletionStatus> }>(() => ({
  scope: '',
  entries: emptyDeletions,
}));

function deletionScope({ baseUrl, conversationId }: ReturnType<typeof useGatewayStore.getState>): string {
  return JSON.stringify([baseUrl, conversationId]);
}

useGatewayStore.subscribe?.((state, previous) => {
  if (deletionScope(state) !== deletionScope(previous)) {
    useDeletions.setState({ scope: '', entries: emptyDeletions });
  }
});

export function useSessionDeletions() {
  const scope = useGatewayStore(deletionScope);
  return useDeletions((state) => state.scope === scope ? state.entries : emptyDeletions);
}

export async function deleteSessionOptimistically(key: string): Promise<void> {
  const scope = deletionScope(useGatewayStore.getState());
  const current = useDeletions.getState();
  const entries = current.scope === scope ? current.entries : emptyDeletions;
  if (entries.has(key)) return;
  const request = Symbol();
  useDeletions.setState({ scope, entries: new Map(entries).set(key, request) });
  try {
    await deleteSession(key);
  } catch (error) {
    const latest = useDeletions.getState();
    if (latest.scope === scope && latest.entries.get(key) === request) {
      const restored = new Map(latest.entries);
      restored.delete(key);
      useDeletions.setState({ entries: restored });
      throw error;
    }
    return;
  }
  const latest = useDeletions.getState();
  if (latest.scope === scope && latest.entries.get(key) === request) {
    // Keep the deletion visible even if a list request started before DELETE finishes later.
    useDeletions.setState({ entries: new Map(latest.entries).set(key, 'deleted') });
    window.dispatchEvent(new CustomEvent('session-deleted'));
  }
}

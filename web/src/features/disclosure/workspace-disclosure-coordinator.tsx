import { useEffect } from 'react';

import { subscribeAppEvent } from '@/lib/app-events';
import { useGatewayStore } from '@/stores/gateway-store';
import {
  useWorkspaceDisclosureStore,
  type WorkspaceDisclosureState,
} from '@/stores/workspace-disclosure-store';

import { ExploreCenterDialog } from './explore-center-dialog';
import { ModuleUnlockSpotlight } from './module-unlock-spotlight';

/** Synchronizes progressive disclosure state with Gateway and auto-unlocks modules on real asset events. */
export function WorkspaceDisclosureCoordinator() {
  const token = useGatewayStore((s) => s.conversationId);
  const hydrate = useWorkspaceDisclosureStore((s) => s.hydrate);
  const recordActivity = useWorkspaceDisclosureStore((s) => s.recordActivity);
  const applyServerState = useWorkspaceDisclosureStore((s) => s.applyServerState);
  const unlockModule = useWorkspaceDisclosureStore((s) => s.unlockModule);
  const resetLocal = useWorkspaceDisclosureStore((s) => s.resetLocal);

  useEffect(() => {
    if (!token) {
      resetLocal();
      return;
    }
    void hydrate().then(() => recordActivity());
  }, [hydrate, recordActivity, resetLocal, token]);

  useEffect(() => {
    if (!token) return;
    const unsubs = [
      subscribeAppEvent('workspace-disclosure-updated', (detail) => {
        if (detail && typeof detail === 'object') {
          applyServerState(detail as WorkspaceDisclosureState);
        }
      }),
      subscribeAppEvent('calendar-updated', () => {
        void unlockModule('calendar', { source: 'auto' });
      }),
      subscribeAppEvent('note-updated', () => {
        void unlockModule('space', { source: 'auto' });
      }),
      subscribeAppEvent('task-updated', () => {
        void unlockModule('tasks', { source: 'auto' });
      }),
      subscribeAppEvent('project-resource-changed', () => {
        void unlockModule('projects', { source: 'auto' });
      }),
      subscribeAppEvent('session-created', () => {
        void recordActivity({ completedTurn: true });
      }),
    ];
    return () => {
      unsubs.forEach((off) => off());
    };
  }, [applyServerState, recordActivity, token, unlockModule]);

  return (
    <>
      <ExploreCenterDialog />
      <ModuleUnlockSpotlight />
    </>
  );
}

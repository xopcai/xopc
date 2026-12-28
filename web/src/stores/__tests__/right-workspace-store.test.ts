import { beforeEach, describe, expect, it } from 'vitest';

import { useRightWorkspaceStore } from '../right-workspace-store';

describe('right-workspace-store living report page sync', () => {
  beforeEach(() => {
    useRightWorkspaceStore.getState().reset();
  });

  it('reuses the same tab for matching sourceFileId and refreshes it in place on newer revisions', () => {
    const store = useRightWorkspaceStore.getState();
    const tabId = store.openFile(
      {
        conversationId: 'conv-1',
        resultRevision: 1,
        attachment: {
          id: 'art-1',
          sourceFileId: 'personal-report:task-1',
          name: '试点发布复盘.html',
          type: 'site',
          mimeType: 'text/html',
          uri: 'media://outbound/v1.html',
        },
      },
      'conv-1',
    );

    const sameTabId = useRightWorkspaceStore.getState().openFile(
      {
        conversationId: 'conv-1',
        resultRevision: 2,
        attachment: {
          id: 'art-2',
          sourceFileId: 'personal-report:task-1',
          name: '试点发布复盘（更新）.html',
          type: 'site',
          mimeType: 'text/html',
          uri: 'media://outbound/v2.html',
        },
      },
      'conv-1',
    );

    expect(sameTabId).toBe(tabId);
    let pane = useRightWorkspaceStore.getState().panes['conv-1'];
    expect(pane?.tabs).toHaveLength(1);
    expect(pane?.tabs[0]).toMatchObject({
      id: tabId,
      title: '试点发布复盘（更新）.html',
      resultRevision: 2,
    });

    useRightWorkspaceStore.getState().syncDeliverableAttachment(
      'conv-1',
      {
        id: 'art-3',
        sourceFileId: 'personal-report:task-1',
        name: '试点发布复盘 v3.html',
        type: 'site',
        mimeType: 'text/html',
        uri: 'media://outbound/v3.html',
      },
      3,
    );

    pane = useRightWorkspaceStore.getState().panes['conv-1'];
    expect(pane?.tabs).toHaveLength(1);
    const updated = pane?.tabs[0];
    expect(updated?.kind).toBe('file');
    if (updated?.kind === 'file') {
      expect(updated.title).toBe('试点发布复盘 v3.html');
      expect(updated.resultRevision).toBe(3);
      expect(updated.attachment?.uri).toBe('media://outbound/v3.html');
    }
  });
});

describe('right-workspace-store panel session scope', () => {
  beforeEach(() => {
    useRightWorkspaceStore.setState({ panelOpen: false, conversationIdOverride: null });
  });

  it('opens for the requested embedded chat session', () => {
    useRightWorkspaceStore.getState().openPanelForSession('  agent:main:webchat:task-1  ');

    expect(useRightWorkspaceStore.getState()).toMatchObject({
      panelOpen: true,
      conversationIdOverride: 'agent:main:webchat:task-1',
    });
  });

  it('clears the session override when the panel closes', () => {
    useRightWorkspaceStore.getState().openPanelForSession('agent:main:webchat:task-1');
    useRightWorkspaceStore.getState().setPanelOpen(false);

    expect(useRightWorkspaceStore.getState()).toMatchObject({
      panelOpen: false,
      conversationIdOverride: null,
    });
  });
});

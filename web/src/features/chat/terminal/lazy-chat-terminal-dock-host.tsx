import { lazy, Suspense, useState } from 'react';

import { useTerminalPanelStore } from '@/stores/terminal-panel-store';

let terminalDockImport: Promise<{ default: typeof import('./chat-terminal-dock').ChatTerminalDock }> | null = null;

function loadChatTerminalDock() {
  terminalDockImport ??= import('./chat-terminal-dock').then((module) => ({
    default: module.ChatTerminalDock,
  }));
  return terminalDockImport;
}

/** Pre-warm the xterm bundle during idle time so the first Cmd+J press opens without a chunk stall. */
export function preloadChatTerminalDock(): void {
  if (!window.electronAPI?.terminal || terminalDockImport) return;
  void loadChatTerminalDock().catch(() => {
    terminalDockImport = null;
  });
}

const ChatTerminalDock = lazy(loadChatTerminalDock);

export function LazyChatTerminalDockHost({
  conversationId,
  fullHeightHeader = true,
}: {
  conversationId: string;
  fullHeightHeader?: boolean;
}) {
  const open = useTerminalPanelStore((state) => Boolean(state.openByConversationId[conversationId]));
  const [activated, setActivated] = useState(open);
  if (open && !activated) setActivated(true);
  if (!activated || !window.electronAPI?.terminal) return null;
  return (
    <Suspense fallback={null}>
      <ChatTerminalDock conversationId={conversationId} fullHeightHeader={fullHeightHeader} />
    </Suspense>
  );
}

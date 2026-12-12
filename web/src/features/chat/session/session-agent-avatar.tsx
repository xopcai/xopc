import { useEffect, useState, type ComponentProps } from 'react';

import { AgentAvatarDisplay } from '@/features/settings/agents/agent-avatar-display';

import { useChatRunPresenceStore } from './chat-run-presence-store';

/** Only mounted for the current conversation. Historical and background rows use a still frame. */
export function SessionAgentAvatar({ conversationId, running, waiting, ...avatar }: ComponentProps<typeof AgentAvatarDisplay> & {
  conversationId?: string | null;
  running?: boolean;
  waiting?: boolean;
}) {
  const presence = useChatRunPresenceStore(state => state.runs[conversationId ?? '']);
  const completedAt = presence?.status === 'completed' ? presence.updatedAt : undefined;
  const [celebrating, setCelebrating] = useState(false);
  useEffect(() => {
    const remaining = completedAt === undefined ? 0 : completedAt + 1100 - Date.now();
    setCelebrating(remaining > 0);
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setCelebrating(false), remaining);
    return () => window.clearTimeout(timer);
  }, [conversationId, completedAt]);

  const mood = waiting || presence?.status === 'waiting' ? 'decision'
    : running || presence?.status === 'running' ? 'work'
    : completedAt !== undefined && celebrating ? 'done' : 'idle';
  return <AgentAvatarDisplay {...avatar} mood={mood} />;
}

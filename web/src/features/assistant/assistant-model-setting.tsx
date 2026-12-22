import { useEffect, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { ComposerModelConfigControl } from '@/features/chat/model/composer-model-config-control';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { SessionManager } from '@/features/chat/session/session-manager';
import { patchSessionAgentConfigView } from '@/features/chat/session/patch-session-agent-config-view';
import { messages } from '@/i18n/messages';

const manager = new SessionManager();

export function AssistantModelSetting({ conversationId, zh, onSaved, layout = 'stacked' }: {
  conversationId: string;
  zh: boolean;
  onSaved: () => Promise<void>;
  layout?: 'stacked' | 'row';
}) {
  const session = useChatSessionStore(state => state.sessions[conversationId]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void manager.loadSessionAgentConfig(conversationId).then(config => {
      if (active) patchSessionAgentConfigView(conversationId, config);
    }).catch(cause => { if (active) setError(String(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [conversationId]);
  const busy = Boolean(session?.modelConfigSaving);
  async function save(model: string, thinkingLevel?: string) {
    useChatSessionStore.getState().patchSessionMeta(conversationId, { modelConfigSaving: true });
    try {
      const config = await manager.patchSessionAgentConfig(conversationId, {
        model, thinkingLevel, configVersion: session?.configVersion,
      });
      patchSessionAgentConfigView(conversationId, config);
      await onSaved();
    } catch (cause) {
      const config = await manager.loadSessionAgentConfig(conversationId).catch(() => null);
      if (config) patchSessionAgentConfigView(conversationId, config);
      throw cause;
    } finally {
      useChatSessionStore.getState().patchSessionMeta(conversationId, { modelConfigSaving: false });
    }
  }
  const control = loading ? <Skeleton className={layout === 'row' ? 'h-9 w-40 rounded-lg' : 'h-9 w-full'} /> : <ComposerModelConfigControl
    chat={messages(zh ? 'zh' : 'en').chat} sessionModel={session?.model ?? ''}
    thinkingLevel={session?.thinkingLevel ?? ''} modelDisabled={busy} thinkingDisabled={busy}
    onModelChange={save} onThinkingChange={level => save(session?.model ?? '', level)} />;

  if (layout === 'row') {
    return <div className="px-4 py-3.5 sm:px-5">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
        <div className="min-w-0 flex-1 text-sm font-medium text-fg">{zh ? '对话模型' : 'Chat model'}</div>
        <div className="min-w-0 shrink-0">{control}</div>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    </div>;
  }

  return <section>
    <h3 className="mb-3 text-sm font-medium text-fg">{zh ? '对话模型' : 'Chat model'}</h3>
    {control}
    {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
  </section>;
}

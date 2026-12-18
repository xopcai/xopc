import { Brain, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { AssistantConversationResetSetting } from '@/features/assistant/assistant-conversation-reset-setting';
import { useAssistantProfile } from '@/features/assistant/use-assistant-profile';
import { ProactivitySetting } from '@/features/proactive/proactivity-setting';
import { AssistantProfileSettings } from '@/features/assistant/assistant-profile-settings';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { useLocaleStore } from '@/stores/locale-store';
import { VoiceSettingsPanel } from './voice-settings';

export function AssistantSettingsPanel() {
  const { profile, displayName } = useAssistantProfile();
  const zh = useLocaleStore(state => state.language) === 'zh';
  const [servicesOpen, setServicesOpen] = useState(false);
  const [servicesMounted, setServicesMounted] = useState(false);
  const openVoiceServices = () => { setServicesOpen(true); setServicesMounted(true); };
  return <SettingsPageFrame>
    <SettingsPageHeader title={displayName} />
    <AssistantProfileSettings zh={zh} onOpenVoiceServices={openVoiceServices} showMessageReactions />
    <ProactivitySetting zh={zh} />
    <Link
      to="/user-model?pane=settings"
      className="group flex items-center justify-between gap-3 rounded-xl border border-edge bg-surface-panel p-4 transition-colors hover:border-edge-strong hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
          <Brain className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-fg">{zh ? '记忆与隐私' : 'Memory & privacy'}</p>
          <p className="mt-0.5 text-xs text-fg-muted">
            {zh
              ? '管理长期记忆开关、敏感信息策略、导出与本机 Markdown 记忆库'
              : 'Manage long-term memory, privacy rules, exports, and your local Markdown memory'}
          </p>
        </div>
      </div>
      <ChevronRight className="size-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-fg" aria-hidden />
    </Link>
    <details className="rounded-xl border border-edge p-4" open={servicesOpen} onToggle={event => {
      setServicesOpen(event.currentTarget.open);
      if (event.currentTarget.open) setServicesMounted(true);
    }}>
      <summary className="cursor-pointer text-sm font-medium text-fg">{zh ? '语音服务设置' : 'Voice service settings'}</summary>
      <div className="mt-4">{servicesMounted && <VoiceSettingsPanel capability="conversation" />}</div>
    </details>
    <AssistantConversationResetSetting zh={zh} displayName={displayName} profile={profile} />
  </SettingsPageFrame>;
}

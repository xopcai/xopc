import { useState } from 'react';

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

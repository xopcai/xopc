import { AudioLines, Brain, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { AssistantConversationResetSetting } from '@/features/assistant/assistant-conversation-reset-setting';
import { AssistantProfileSettings } from '@/features/assistant/assistant-profile-settings';
import { useAssistantProfile } from '@/features/assistant/use-assistant-profile';
import { ProactivitySetting } from '@/features/proactive/proactivity-setting';
import { SettingsCollapsibleSection } from '@/features/settings/settings-collapsible-section';
import { SettingsGroup } from '@/features/settings/settings-group';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { useLocaleStore } from '@/stores/locale-store';

import { VoiceSettingsPanel } from './voice-settings';

export function AssistantSettingsPanel() {
  const { profile, displayName } = useAssistantProfile();
  const zh = useLocaleStore(state => state.language) === 'zh';
  const [servicesOpen, setServicesOpen] = useState(false);
  const [servicesMounted, setServicesMounted] = useState(false);

  const handleServicesOpenChange = (open: boolean) => {
    setServicesOpen(open);
    if (open) setServicesMounted(true);
  };
  const openVoiceServices = () => handleServicesOpenChange(true);

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader title={displayName} />

      <AssistantProfileSettings zh={zh} onOpenVoiceServices={openVoiceServices} showMessageReactions />

      <SettingsCollapsibleSection
        icon={AudioLines}
        open={servicesOpen}
        onOpenChange={handleServicesOpenChange}
        showLabel={zh ? '语音服务设置' : 'Voice service settings'}
        hideLabel={zh ? '收起语音服务设置' : 'Hide voice service settings'}
      >
        {servicesMounted ? <VoiceSettingsPanel capability="conversation" assistantName={profile?.displayName?.trim() || undefined} /> : null}
      </SettingsCollapsibleSection>

      <ProactivitySetting zh={zh} />

      <SettingsGroup title={zh ? '记忆与对话' : 'Memory & conversation'}>
        <Link
          to="/user-model?pane=settings"
          className="group flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-surface-hover/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-5"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
              <Brain className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-fg">{zh ? '记忆与隐私' : 'Memory & privacy'}</p>
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                {zh
                  ? '管理长期记忆开关、敏感信息策略、导出与本机 Markdown 记忆库'
                  : 'Manage long-term memory, privacy rules, exports, and your local Markdown memory'}
              </p>
            </div>
          </div>
          <ChevronRight
            className="size-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-fg"
            aria-hidden
          />
        </Link>
        <AssistantConversationResetSetting embedded zh={zh} displayName={displayName} profile={profile} />
      </SettingsGroup>
    </SettingsPageFrame>
  );
}

import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { McpServerSettingsPanel } from '@/features/settings/mcp-server/mcp-server-settings-panel';
import { messages } from '@/i18n/messages';
import { docsGuidePageUrl } from '@/navigation';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

export function McpServerSettingsPage() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const g = m.gatewaySettings;
  const hasToken = Boolean(useGatewayStore((s) => s.conversationId));

  return (
    <SettingsPageFrame gap="gap-6">
      <SettingsPageHeader
        title={m.settingsSections['mcp-server']}
        subtitle={language === 'zh'
          ? '让外部 AI 工具通过本机或远程 MCP 协议访问 xopc。'
          : 'Let external AI tools connect to xopc over local or remote MCP.'}
        docsLink={docsGuidePageUrl(language, 'cli/mcp')}
        docsLabel={language === 'zh' ? 'MCP 文档' : 'MCP documentation'}
      />
      {!hasToken ? (
        <p className="text-sm text-fg-muted">{g.needToken}</p>
      ) : (
        <McpServerSettingsPanel />
      )}
    </SettingsPageFrame>
  );
}

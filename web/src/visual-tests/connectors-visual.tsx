import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { InstallConnectorDialog } from '@/features/connectors/components/install-connector-dialog';
import { buildInitialDraft } from '@/features/connectors/components/install-connector-draft';
import { ConnectorServiceDialog } from '@/features/connectors/connector-service-page';
import { InstalledConnectorDetailDialog } from '@/features/connectors/components/installed-connector-detail-dialog';
import { CustomMcpServersSection } from '@/features/connectors/components/custom-mcp-servers-section';
import { InstalledConnectorRow } from '@/features/connectors/components/installed-connector-row';
import { InstalledPluginConnectionRow } from '@/features/connectors/components/installed-plugin-connection-row';
import type { ExtensionApiRow } from '@/features/extensions/types';
import { normalizeMcpSettingsFromConfig } from '@/features/connectors/mcp/mcp-config-api';
import type { ConnectorDefinition, ConnectorInstance } from '@/features/connectors/connectors-api';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import '@/styles/globals.css';

const params = new URLSearchParams(location.search);
const toolkit = params.get('stage')?.startsWith('detail') ? 'gmail' : params.get('toolkit') ?? 'gmail';
document.documentElement.classList.toggle('dark', params.get('mode') === 'dark');
useLocaleStore.setState({ language: 'zh' });
window.fetch = async input => {
  const url = String(input);
  if (url.endsWith('/connections') && params.get('stage') === 'detail-loading') return new Promise<Response>(() => {});
  if (url.endsWith('/connections') && params.get('stage') === 'detail-error') return new Response(JSON.stringify({ error: '连接服务暂时不可用，请重试。' }), { status: 503 });
  const payload = url.includes('setup-status')
    ? { mode: 'managed', configured: true, backends: [] }
    : url.endsWith('/connections') ? { connections: [{ id: 'auth-work', accountId: 'work', toolkit, status: 'active', accountEmail: 'work@example.com', accountEnabled: true, allowedAgentIds: null, supportsLearning: false }] }
    : url.endsWith('/scope') ? { scope: 'read' }
    : url.endsWith('/policy') ? { policy: { maxScope: 'read', allowedAgentIds: [], selectedAccountIds: null, confirmationPolicy: 'writes' }, agents: [] }
    : url.endsWith('/tools') ? { tools: [] }
    : url.includes('/events') ? { events: [] }
    : url.endsWith('/health') ? { health: { toolkit, status: 'connected', activeAccounts: 1, affectedAccounts: 0, recovery: 'none' } }
    : { auth: { toolkit, mode: 'managed', managedAuthAvailable: true, requiresCustomAuthConfig: false, authConfigs: [] } };
  return new Response(JSON.stringify({ ok: true, payload }), { headers: { 'content-type': 'application/json' } });
};
const connector: ConnectorDefinition = {
  id: `composio-${toolkit}`, version: '1', displayName: toolkit === 'gmail' ? 'Gmail' : 'Airtable',
  description: 'Read and update approved Airtable bases and records.', category: 'data', kind: 'builtin', source: 'builtin',
  capabilities: ['tools'], auth: { mode: 'oauth' }, setup: {}, runtime: { type: 'composio', toolkit, role: 'toolkit' },
  ...(toolkit === 'gmail' ? { understanding: { mode: 'activity' as const, bootstrapWindowDays: 7, readOnly: true as const } } : {}),
};
export function Fixture() {
  const [draft, setDraft] = useState(buildInitialDraft(connector));
  if (params.get('stage') === 'connected') {
    const extension: ExtensionApiRow = {
      id: 'plugin:dingtalk', pluginId: 'dingtalk', format: 'agent-plugin', name: 'dingtalk', source: 'agent-plugin',
      active: false, activationEligible: false, hasUi: false, installationState: 'preparing', authorizationStatus: 'not_required',
      branding: { iconUrl: '/connector-icons/dingtalk-mark.svg', iconSha256: 'fixture' },
      setup: { authorizations: [{ id: 'account', title: '钉钉', servers: ['dingtalk'], methods: [] }], userConfig: {}, tasks: [] },
      components: { skills: [], mcp: [] },
    };
    return <main className="min-h-screen bg-surface-base p-4 sm:p-8"><div className="mx-auto grid max-w-6xl gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <InstalledConnectorRow instance={{ instanceId: 'deepwiki', displayName: 'DeepWiki', connectionStatus: 'connected', usage: {} } as ConnectorInstance}
        onOpenDetails={() => {}} t={messages('zh').connectorsSettings} />
      <InstalledPluginConnectionRow extension={extension} language="zh" onOpen={() => {}} />
    </div></main>;
  }
  if (params.get('stage') === 'custom') {
    const servers = normalizeMcpSettingsFromConfig({ mcp: { servers: {
      payment: { displayName: 'chuxingpay', url: 'https://mcp-sandbox.example.com/mcp' },
      knowledge: { displayName: '团队知识库', url: 'https://mcp.example.com/mcp/api' },
      coffee: { displayName: 'my-coffee', url: 'https://coffee.example.com/order/user/mcp' },
      local: { displayName: '本地文件服务', command: 'node', args: ['server.js'], enabled: false },
    } } }).servers;
    const m = messages('zh');
    return <main className="min-h-screen bg-surface-base p-4 sm:p-8"><div className="mx-auto max-w-6xl">
      <CustomMcpServersSection servers={servers} lastChecks={{ knowledge: { toolCount: 3, checkedAt: '2026-10-21T06:50:00Z' }, coffee: { toolCount: 8, checkedAt: '2026-10-20T06:14:00Z' } }}
        t={m.mcpSettings} cs={m.connectorsSettings} onAdd={() => {}} onEdit={() => {}} onRemove={async () => {}} />
    </div></main>;
  }
  return <MemoryRouter>{params.get('stage') === 'service' ? <ConnectorServiceDialog open hideTrigger />
    : params.get('stage')?.startsWith('detail') ? <InstalledConnectorDetailDialog instance={{ instanceId: 'gmail', connectorId: connector.id, displayName: 'Gmail', materialized: connector.runtime, usage: {}, config: {}, secretStatus: {} } as ConnectorInstance}
      definition={connector} onClose={() => {}} onChanged={async () => {}} t={messages('zh').connectorsSettings} mcp={messages('zh').mcpSettings} />
    : <InstallConnectorDialog draft={draft} onChange={setDraft} onClose={() => {}} onInstalled={async () => {}} t={messages('zh').connectorsSettings} />}</MemoryRouter>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);

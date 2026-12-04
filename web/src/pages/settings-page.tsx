import { lazy, Suspense, type ComponentType } from 'react';
import { Navigate, useParams } from 'react-router-dom';

import { messages } from '@/i18n/messages';
import {
  loadAppManagementSettingsPanel,
  loadAppearanceSettingsPanel,
  loadDesktopPetSettingsPanel,
  loadGatewaySettingsPanel,
  loadMcpServerSettingsPage,
  loadUpdatesSettingsPanel,
  loadRuntimeToolsSettingsPanel,
  loadEndpointToolsManagementSettings,
  loadKeyboardShortcutsSettingsPanel,
  loadAgentDefaultsSettingsPanel,
  loadRemoteAccessHub,
  loadSetupStatusPanel,
  loadSharesSettingsPanel,
  loadSystemSettingsPanel,
  loadAssistantSettingsPanel,
} from '@/lib/route-preload';
import type { SettingsSectionId } from '@/navigation';
import { useLocaleStore } from '@/stores/locale-store';

const SECTIONS: SettingsSectionId[] = [
  'overview',
  'appearance',
  'keyboard-shortcuts',
  'assistant',
  'system',
  'updates',
  'desktop-pet',
  'desktop-app',
  'agent-defaults',
  'gateway',
  'mcp-server',
  'runtimes',
  'devices',
  'remote-access',
  'shares',
];

const SetupStatusPanel = lazy(() => loadSetupStatusPanel().then((m) => ({ default: m.SetupStatusPanel })));
const AppearanceSettingsPanel = lazy(() =>
  loadAppearanceSettingsPanel().then((m) => ({ default: m.AppearanceSettingsPanel })),
);
const KeyboardShortcutsSettingsPanel = lazy(() =>
  loadKeyboardShortcutsSettingsPanel().then((m) => ({ default: m.KeyboardShortcutsSettingsPanel })),
);
const AssistantSettingsPanel = lazy(() => loadAssistantSettingsPanel().then(m => ({ default: m.AssistantSettingsPanel })));
const SystemSettingsPanel = lazy(() => loadSystemSettingsPanel().then((m) => ({ default: m.SystemSettingsPanel })));
const DesktopPetSettings = lazy(() => loadDesktopPetSettingsPanel().then((m) => ({ default: m.DesktopPetSettings })));
const AppManagementSettingsPanel = lazy(() =>
  loadAppManagementSettingsPanel().then((m) => ({ default: m.AppManagementSettingsPanel })),
);
const GatewaySettingsPanel = lazy(() =>
  loadGatewaySettingsPanel().then((m) => ({ default: m.GatewaySettingsPanel })),
);
const McpServerSettingsPage = lazy(() =>
  loadMcpServerSettingsPage().then((m) => ({ default: m.McpServerSettingsPage })),
);
const UpdatesSettingsPanel = lazy(() =>
  loadUpdatesSettingsPanel().then((m) => ({ default: m.UpdatesSettingsPanel })),
);
const RuntimeToolsSettingsPanel = lazy(() =>
  loadRuntimeToolsSettingsPanel().then((m) => ({ default: m.RuntimeToolsSettingsPanel })),
);
const RemoteAccessHub = lazy(() => loadRemoteAccessHub().then((m) => ({ default: m.RemoteAccessHub })));
const SharesSettingsPanel = lazy(() => loadSharesSettingsPanel().then((m) => ({ default: m.SharesSettingsPanel })));
const AgentDefaultsSettingsPanel = lazy(() =>
  loadAgentDefaultsSettingsPanel().then((m) => ({ default: m.AgentDefaultsSettingsPanel })),
);
const EndpointToolsManagementSettings = lazy(() =>
  loadEndpointToolsManagementSettings().then((m) => ({ default: m.EndpointToolsManagementSettings })),
);

function SettingsSectionFallback() {
  return (
    <div className="w-full flex-1 px-3 py-8 sm:px-5 xl:px-6" aria-busy>
      <div className="h-8 w-48 max-w-full animate-pulse rounded-md bg-surface-hover" />
      <div className="mt-6 h-36 animate-pulse rounded-xl bg-surface-hover" />
      <div className="mt-4 h-24 animate-pulse rounded-xl bg-surface-hover" />
    </div>
  );
}

function renderLazySection(Panel: ComponentType) {
  return (
    <Suspense fallback={<SettingsSectionFallback />}>
      <Panel />
    </Suspense>
  );
}

export function SettingsPage() {
  const { section } = useParams();
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);

  if (!section || !SECTIONS.includes(section as SettingsSectionId)) {
    return <Navigate to="/settings/overview" replace />;
  }

  const id = section as SettingsSectionId;

  if (id === 'overview') {
    return renderLazySection(SetupStatusPanel);
  }

  const title = m.settingsSections[id];

  if (id === 'appearance') {
    return renderLazySection(AppearanceSettingsPanel);
  }

  if (id === 'keyboard-shortcuts') {
    return renderLazySection(KeyboardShortcutsSettingsPanel);
  }

  if (id === 'assistant') {
    return renderLazySection(AssistantSettingsPanel);
  }

  if (id === 'system') {
    return renderLazySection(SystemSettingsPanel);
  }

  if (id === 'desktop-pet') {
    return renderLazySection(DesktopPetSettings);
  }

  if (id === 'desktop-app') {
    return renderLazySection(AppManagementSettingsPanel);
  }

  if (id === 'agent-defaults') {
    return renderLazySection(AgentDefaultsSettingsPanel);
  }

  if (id === 'gateway') {
    return renderLazySection(GatewaySettingsPanel);
  }

  if (id === 'mcp-server') {
    return renderLazySection(McpServerSettingsPage);
  }

  if (id === 'updates') {
    return renderLazySection(UpdatesSettingsPanel);
  }

  if (id === 'runtimes') {
    return renderLazySection(RuntimeToolsSettingsPanel);
  }

  if (id === 'devices') {
    return renderLazySection(EndpointToolsManagementSettings);
  }

  if (id === 'remote-access') {
    return renderLazySection(RemoteAccessHub);
  }

  if (id === 'shares') {
    return renderLazySection(SharesSettingsPanel);
  }

  return (
    <div className="flex w-full flex-col gap-3 px-3 py-8 sm:px-5 xl:px-6">
      <h1 className="text-lg font-semibold text-fg">{title}</h1>
      <p className="text-sm text-fg-muted">{m.settingsPage.comingSoon.replace('{{title}}', title)}</p>
    </div>
  );
}

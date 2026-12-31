import type { ModelSetupUse } from '@xopcai/gateway-contract';
import { ArrowUpRight, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { ImageModelsSettingsPanel } from '@/features/settings/image-models-settings';
import { SettingsPageFrame, SettingsPageHeader } from '@/features/settings/settings-page-layout';
import { VoiceSettingsPanel } from '@/features/settings/voice-settings';
import { WebSearchSettingsPanel } from '@/features/settings/web-search-settings';
import { messages } from '@/i18n/messages';
import { docsGuidePageUrl } from '@/navigation';
import { useLocaleStore } from '@/stores/locale-store';

import { CapabilityConnectionContext } from './capability-settings-link';
import { CapabilityServiceConnections } from './capability-service-connections';
import { capabilityGroups, capabilityReturnPath, parseCapabilityUse } from './capability-navigation';
import { ConnectedServicesStrip } from './connected-services-strip';
import { MediaServiceConnections } from './media-service-connections';
import { openCapabilitySettings } from './open-capability-settings';
import { ModelUsesList } from './model-uses-list';
import { ModelSectionNavigation, type ModelSectionId } from './model-section-navigation';
import { AddProviderDialog } from './add-provider-dialog';
import { ConnectedProvidersGrid, useConnectedProviders } from './connected-providers-grid';
import { revalidateModelsHubCaches } from './models-hub-cache';
import { ProviderManageDialog } from './provider-manage-dialog';
import { ModelExecutionSettings } from './model-execution-settings';
import { ModelCatalogStatus } from './model-catalog-status';
import { MusicModelSettingsPanel } from './music-model-settings';
import { VideoModelSettingsPanel } from './video-model-settings';
import { XopcCloudAccountCard } from './xopc-cloud-account-card';

export function CapabilitiesSettingsPanel({
  inlineUse,
  inlineView = 'settings',
  onViewChange,
  onPendingChange,
  onAuthorizingChange,
}: {
  inlineUse?: ModelSetupUse;
  inlineView?: 'settings' | 'services';
  onViewChange?: (view: 'settings' | 'services') => void;
  onPendingChange?: (pending: boolean) => void;
  onAuthorizingChange?: (authorizing: boolean) => void;
} = {}) {
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const c = messages(language).capabilitiesSettings;
  const { capability } = useParams<{ capability: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { state: locationState } = useLocation();
  const returnTo = capabilityReturnPath(searchParams.get('returnTo'));
  const [connectionSaved, setConnectionSaved] = useState<ModelSetupUse>();
  const [connectionEditing, setConnectionEditing] = useState(false);
  const [connectionPending, setConnectionPending] = useState(false);
  const [connectionAuthorizing, setConnectionAuthorizing] = useState(false);
  const [modelPending, setModelPending] = useState(false);
  const [voicePending, setVoicePending] = useState(false);
  const settingsPending = modelPending || voicePending || connectionPending;
  const settingsBlocked = settingsPending || connectionAuthorizing;
  const [activeSection, setActiveSection] = useState<ModelSectionId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [manageTarget, setManageTarget] = useState<{ providerId: string; isCustom: boolean } | null>(null);
  const providerData = useConnectedProviders();
  const configuredCount = providerData.cards.filter((card) => card.configured).length;
  const hasCloudAccount = providerData.cards.some((row) => row.id === 'xopc-cloud' && !row.isCustom);
  const handleSaved = useCallback(() => { void revalidateModelsHubCaches(); }, []);
  useEffect(() => { onPendingChange?.(settingsPending); return () => onPendingChange?.(false); }, [settingsPending, onPendingChange]);
  useEffect(() => { onAuthorizingChange?.(connectionAuthorizing); return () => onAuthorizingChange?.(false); }, [connectionAuthorizing, onAuthorizingChange]);
  useEffect(() => {
    if (inlineUse || capability !== 'models') return;
    const use = parseCapabilityUse(searchParams.get('configure'));
    if (!use && searchParams.get('add') !== '1') return;
    // Dispatch after the shared modal host has mounted, including direct links.
    const timer = window.setTimeout(() => {
      if (use) openCapabilitySettings(use, searchParams.get('tab') === 'services' ? 'services' : 'settings');
      else setAddDialogOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('configure'); next.delete('tab'); next.delete('add');
      setSearchParams(next, { replace: true, state: locationState });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [capability, inlineUse, searchParams, setSearchParams, locationState]);
  const openConnection = (use: ModelSetupUse) => {
    if (settingsBlocked) return;
    if (!inlineUse) { openCapabilitySettings(use, 'services'); return; }
    onViewChange?.('services'); setConnectionSaved(undefined);
  };
  const connected = (use: ModelSetupUse) => { handleSaved(); onViewChange?.('settings'); setConnectionSaved(use); };

  if (inlineUse) {
    return (
      <div className="min-w-0 space-y-4">
        <div hidden={inlineView === 'services'}>
          <ModelUsesList
            data={providerData}
            zh={zh}
            onlyUse={inlineUse}
            disabled={voicePending || connectionPending || connectionAuthorizing}
            onPendingChange={setModelPending}
            onChange={openConnection}
          />
        </div>
        <CapabilityConnectionContext.Provider value={openConnection}>
          {connectionSaved === inlineUse && inlineView === 'settings' ? (
            <p role="status" className="text-sm text-fg-muted">{zh ? '服务设置已保存' : 'Service settings saved'}</p>
          ) : null}
          <fieldset hidden={inlineView !== 'services'} disabled={connectionPending} className="min-w-0 space-y-3">
            <CapabilityServiceConnections
              key={inlineUse}
              inline
              onEditingChange={setConnectionEditing}
              use={inlineUse}
              data={providerData}
              language={language}
              labels={c.addProviderDialog}
              onPendingChange={setConnectionPending}
              onAuthorizingChange={setConnectionAuthorizing}
              onSaved={() => connected(inlineUse)}
            />
            {inlineUse === 'transcription' || inlineUse === 'speech' ? (
              <div hidden={connectionEditing}>
                <MediaServiceConnections
                  key={inlineUse}
                  kind={inlineUse === 'transcription' ? 'stt' : 'tts'}
                  modelServiceIds={providerData.builtinRows.map((row) => row.id)}
                  zh={zh}
                  onPendingChange={setConnectionPending}
                  onSaved={() => connected(inlineUse)}
                />
              </div>
            ) : null}
            {inlineUse === 'conversation' && !connectionEditing ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge p-3">
                <span className="text-sm text-fg">Boson AI · Higgs Realtime</span>
                <Button variant="secondary" disabled={connectionAuthorizing} onClick={() => onViewChange?.('settings')}>
                  {zh ? '配置 Boson' : 'Configure Boson'}
                </Button>
              </div>
            ) : null}
            {inlineUse === 'image' ? (
              <fieldset disabled={connectionAuthorizing} className="min-w-0">
                <ImageModelsSettingsPanel connectOnly onPendingChange={setConnectionPending} onConnected={() => connected(inlineUse)} />
              </fieldset>
            ) : null}
          </fieldset>
          <div hidden={inlineView === 'services'} className="space-y-4">
            {inlineUse === 'transcription' || inlineUse === 'speech' || inlineUse === 'conversation' ? (
              <VoiceSettingsPanel
                key={inlineUse}
                capability={inlineUse}
                modelSelectorAbove
                onPendingChange={setVoicePending}
                disabled={modelPending || connectionPending || connectionAuthorizing}
              />
            ) : null}
            {inlineUse === 'chat' || inlineUse === 'browser' || inlineUse === 'vision' || inlineUse === 'image' ? (
              <ModelExecutionSettings
                capability={inlineUse}
                zh={zh}
                disabled={modelPending || connectionPending || connectionAuthorizing}
                onPendingChange={setVoicePending}
              />
            ) : null}
            {inlineUse === 'background' ? (
              <p className="text-sm text-fg-muted">
                {zh
                  ? '使用所选模型执行自动化、定时和无人值守任务。此设置不会启用任务，也不会自动改用其他计费服务。'
                  : 'Use the selected model for automations, schedules and unattended tasks. This does not enable tasks or automatically switch billing services.'}
              </p>
            ) : null}
          </div>
        </CapabilityConnectionContext.Provider>
      </div>
    );
  }

  if (capability === 'search') {
    return (
      <SettingsPageFrame>
        <SettingsPageHeader title={messages(language).nav.settingsSearch} />
        <WebSearchSettingsPanel />
      </SettingsPageFrame>
    );
  }
  if (capability !== 'models') return <Navigate to="/settings/capabilities/models" replace />;

  const extraVisualCapabilities = 2; // video + music
  const sectionCounts: Partial<Record<ModelSectionId, number>> = {
    all: capabilityGroups.reduce((total, group) => total + group.uses.length, extraVisualCapabilities),
    ...(Object.fromEntries(
      capabilityGroups.map((group) => [
        group.uses[0] as ModelSectionId,
        group.uses.length + (group.uses.includes('vision') ? extraVisualCapabilities : 0),
      ]),
    ) as Partial<Record<ModelSectionId, number>>),
    ...(configuredCount > 0 ? { services: configuredCount } : {}),
  };

  return (
    <SettingsPageFrame>
      <SettingsPageHeader
        title={zh ? '模型与能力' : 'Models and capabilities'}
        subtitle={zh ? '为不同用途分配默认模型，或管理已连接的服务账户。' : 'Assign default models by purpose, or manage connected service accounts.'}
        actions={
          <div className="flex items-center gap-2">
            <a
              href={docsGuidePageUrl(language, 'configuration')}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-fg-muted transition-colors duration-150 hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {c.docsLink}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
            <Button type="button" variant="primary" className="h-9 gap-1.5 rounded-lg px-3 text-xs" onClick={() => setAddDialogOpen(true)}>
              <Plus className="size-3.5" strokeWidth={2} aria-hidden />
              {zh ? '添加服务' : 'Add service'}
            </Button>
          </div>
        }
      />

      {returnTo ? (
        <div className="space-y-1">
          <Link to={returnTo} className="text-sm text-accent-fg hover:underline">
            {zh ? '返回原来的工作' : 'Return to your work'}
          </Link>
          <p className="text-sm text-fg-muted">
            {zh
              ? '正在为原来的工作配置模型。服务保存、模型选择和实际运行验证分别生效。'
              : 'Configure models for your work. Saving a service, choosing a model and verifying a run are separate steps.'}
          </p>
        </div>
      ) : null}

      <ConnectedServicesStrip
        data={providerData}
        zh={zh}
        onAdd={() => setAddDialogOpen(true)}
        onManage={(providerId, isCustom) => setManageTarget({ providerId, isCustom })}
        onOpenCloudAccount={() => {
          if (activeSection === 'services') setManageTarget({ providerId: 'xopc-cloud', isCustom: false });
          else setActiveSection('services');
        }}
      />

      <ModelSectionNavigation
        zh={zh}
        active={activeSection}
        onChange={setActiveSection}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        counts={sectionCounts}
      >
        {activeSection !== 'services' ? (
          <ModelUsesList
            data={providerData}
            zh={zh}
            activeSection={activeSection}
            searchQuery={searchQuery}
            videoRow={
              <VideoModelSettingsPanel
                zh={zh}
                disabled={settingsPending}
                onManage={(providerId) => setManageTarget({ providerId, isCustom: false })}
              />
            }
            musicRow={
              <MusicModelSettingsPanel
                zh={zh}
                disabled={settingsPending}
                onManageCloud={() => setManageTarget({ providerId: 'xopc-cloud', isCustom: false })}
              />
            }
            disabled={settingsPending}
            onPendingChange={setModelPending}
            onChange={openConnection}
            onSettings={(use) => { if (!settingsPending) openCapabilitySettings(use); }}
          />
        ) : (
          <section
            data-model-section="services"
            aria-labelledby="model-services-heading"
            className="space-y-4 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <div>
              <h2 id="model-services-heading" className="text-base font-semibold text-fg">
                {zh ? '连接的服务' : 'Connected services'}
              </h2>
              <p className="mt-1 text-sm text-fg-muted">
                {zh ? '在这里管理账户、余额与 API 密钥；各项能力的默认模型在上方能力分类中调整。' : 'Manage accounts, balances, and API keys here. Choose default models under the capability tabs above.'}
              </p>
            </div>
            {hasCloudAccount ? (
              <XopcCloudAccountCard labels={c.xopcCloudAccount}>
                <ModelCatalogStatus showCapabilities={false} embedded />
              </XopcCloudAccountCard>
            ) : null}
            <ConnectedProvidersGrid
              labels={c.connectedProviders}
              data={providerData}
              onAdd={() => setAddDialogOpen(true)}
              onManage={(providerId, isCustom) => setManageTarget({ providerId, isCustom })}
            />
            {!hasCloudAccount && providerData.cards.length > 0 ? <ModelCatalogStatus showCapabilities={false} /> : null}
          </section>
        )}
      </ModelSectionNavigation>

      <AddProviderDialog
        open={addDialogOpen}
        connectOnly
        onOpenChange={setAddDialogOpen}
        builtinRows={providerData.builtinRows}
        customConfig={providerData.customConfig}
        labels={c.addProviderDialog}
        language={language}
        onSaved={() => { handleSaved(); setAddDialogOpen(false); }}
      />
      {manageTarget ? (
        <ProviderManageDialog
          open
          onOpenChange={(open) => { if (!open) setManageTarget(null); }}
          providerId={manageTarget.providerId}
          isCustom={manageTarget.isCustom}
          builtinRows={providerData.builtinRows}
          customConfig={providerData.customConfig}
          allModels={providerData.allModels}
          labels={c.manageProviderDialog}
          language={language}
          onSaved={handleSaved}
        />
      ) : null}
    </SettingsPageFrame>
  );
}

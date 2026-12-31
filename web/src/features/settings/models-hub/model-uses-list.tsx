import { compareModelNamesDescending } from '@/lib/model-sort';
import { modelDisplayName } from '@/lib/model-display-name';
import useSWR, { useSWRConfig } from 'swr';
import { HIGGS_REALTIME_REF } from '@xopcai/realtime-protocol/voice';
import { apiUrl } from '@/lib/url';
import { bosonVoiceSettingsUrl, fetchBosonVoiceSettings, fetchVoiceProviders, fetchVoiceSttProviders, saveBosonVoiceSettings } from '@/features/settings/voice-config-api';
import { fetchImageCatalog } from '@/features/settings/image-generation-api';
import { capabilityDescriptions, serviceDisplayName } from './capability-presentation';
import { capabilityGroups, capabilityLabels } from './capability-navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ModelSetupPreview, ModelSetupRequest, ModelSetupUse, MusicModelSettings, VideoModelSettings } from '@xopcai/gateway-contract';
import { VIDEO_MODELS } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PopoverSelect, type PopoverSelectOption } from '@/components/ui/popover-select';
import { fetchGlobalDefaults } from '@/features/settings/global-defaults-api';
import { revalidateGatewayConfig, useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { normalizeVoiceSettings } from '@/features/settings/voice-config-api';
import { modelsJsonPresetKeyForProviderId } from '@/features/settings/models-hub/models-settings-lib';

import type { ConnectedProvidersData } from './connected-providers-grid';
import type { ModelSectionId } from './model-section-navigation';
import {
  CapabilityUseIcon,
  ModelPickerManageFooter,
  ModelPickerValue,
  ModelUseGroup,
  ModelUseRow,
  ModelUseService,
  ModelUseSettingsButton,
  modelPickerTriggerClassName,
  quietModelPickerEmptyTriggerClassName,
  quietModelPickerTriggerClassName,
} from './model-use-layout';
import { VIDEO_SETTINGS_PATH } from './models-hub-cache';
import { applyModelSetup, fetchModelSetup, previewModelSetup } from './provider-setup-api';

const CLEAR_NATURAL_MODEL = 'clear-natural-model';

type ModelUseOption = PopoverSelectOption & { searchText?: string };

function ModelUsePicker({
  label,
  value,
  currentLabel,
  options,
  loading,
  disabled,
  zh,
  inline,
  needsConnection,
  onConnect,
  onManage,
  onSelect,
}: {
  label: string;
  value?: string;
  currentLabel?: string;
  options: ModelUseOption[];
  loading: boolean;
  disabled: boolean;
  zh: boolean;
  inline: boolean;
  needsConnection: boolean;
  onConnect: () => void;
  onManage?: () => void;
  onSelect: (ref: string) => void;
}) {
  const [query, setQuery] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = [...options].sort((left, right) =>
    (left.group ?? '').localeCompare(right.group ?? '', 'en', { numeric: true, sensitivity: 'base' })
    || compareModelNamesDescending(left.label, right.label)
    || compareModelNamesDescending(left.value, right.value),
  ).filter((option) => {
    const text = `${option.label} ${option.group} ${option.value} ${option.searchText ?? ''}`.toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const selected = options.find((option) => option.value === value);
  const source = selected?.group ?? options.find((option) => option.value.split('/')[0] === value?.split('/')[0])?.group;
  const modelLabel = selected?.label ?? (value?.endsWith('/default') ? (zh ? '默认模型' : 'Default model') : currentLabel ?? value);
  const selectedTitle = source ? `${modelLabel} · ${source}` : modelLabel;
  const manageLabel = zh ? '管理服务' : 'Manage services';

  if (!loading && !options.length) {
    return (
      <Button
        variant="secondary"
        className={inline ? 'min-h-10 w-full justify-start' : 'h-9 min-h-9 rounded-lg px-3 text-xs'}
        aria-label={`${zh ? '连接' : 'Connect'} ${label}`}
        disabled={disabled}
        onClick={onConnect}
      >
        {zh ? '连接服务以启用' : 'Connect a service to enable'}
      </Button>
    );
  }

  const pickerStatus: 'ready' | 'warning' | 'empty' = !value
    ? 'empty'
    : needsConnection
      ? 'warning'
      : 'ready';

  return (
    <div className={inline ? 'space-y-1.5' : 'flex flex-col items-end gap-1'}>
      <PopoverSelect
        value={value ?? ''}
        options={filtered}
        selectedLabel={
          inline ? (
            modelLabel
          ) : (
            <ModelPickerValue
              label={modelLabel || (zh ? '选择模型' : 'Choose a model')}
              provider={source}
              status={pickerStatus}
            />
          )
        }
        title={selectedTitle}
        placeholder={zh ? '选择模型' : 'Choose a model'}
        ariaLabel={`${zh ? '选择' : 'Select'} ${label}`}
        allowEmpty={false}
        disabled={disabled}
        loading={loading}
        align={inline ? 'start' : 'end'}
        contentClassName="w-72"
        onChange={(nextValue) => {
          setQuery('');
          onSelect(nextValue);
        }}
        searchPlaceholder={zh ? '搜索模型或服务' : 'Search models or services'}
        searchValue={query}
        onSearchChange={setQuery}
        statusMessage={!filtered.length ? (zh ? '没有可用模型' : 'No available models') : undefined}
        triggerClassName={
          inline
            ? modelPickerTriggerClassName
            : value
              ? quietModelPickerTriggerClassName
              : quietModelPickerEmptyTriggerClassName
        }
        footer={
          !inline && onManage
            ? (close) => (
                <ModelPickerManageFooter
                  name={source}
                  manageLabel={manageLabel}
                  onManage={onManage}
                  onClose={close}
                  disabled={disabled}
                />
              )
            : undefined
        }
      />
      {inline ? (
        <ModelUseService
          name={source}
          manageLabel={manageLabel}
          onManage={onManage}
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}

/** Reads effective global routes rather than maintaining a separate assignment store. */
export function ModelUsesList({
  data,
  zh,
  onChange,
  onSettings,
  onlyUse,
  activeSection = 'all',
  searchQuery = '',
  disabled = false,
  onPendingChange,
  videoRow,
  musicRow,
}: {
  videoRow?: ReactNode;
  musicRow?: ReactNode;
  data: ConnectedProvidersData;
  zh: boolean;
  onChange: (use: ModelSetupUse) => void;
  onSettings?: (use: ModelSetupUse) => void;
  onlyUse?: ModelSetupUse;
  activeSection?: ModelSectionId;
  searchQuery?: string;
  disabled?: boolean;
  onPendingChange?: (pending: boolean) => void;
}) {
  const { cache } = useSWRConfig();
  const { data: result, error, mutate } = useSWR('settings-agent-defaults', fetchGlobalDefaults);
  const { data: voiceConfig } = useGatewayConfigSwr(true);
  const { data: boson, mutate: mutateBoson } = useSWR(!onlyUse || onlyUse === 'conversation'
    ? apiUrl(bosonVoiceSettingsUrl) : null, fetchBosonVoiceSettings);
  const { data: media, isLoading: loadingMedia, error: mediaError, mutate: refreshMedia } = useSWR('model-capability-media-sources', async () => {
    const results = await Promise.allSettled([fetchVoiceProviders(), fetchVoiceSttProviders(), fetchImageCatalog()]);
    return { ids: [...new Set(results.flatMap((entry) => entry.status === 'fulfilled' ? (Array.isArray(entry.value) ? entry.value : entry.value.providers).filter((provider) => provider.configured).map((provider) => provider.id) : []))], failed: results.some((entry) => entry.status === 'rejected') };
  });
  const providers = [...new Set([...data.cards.filter((card) => card.configured && (
    !modelsJsonPresetKeyForProviderId(card.id) || card.modelCount > 0 || Boolean(data.customConfig?.providers?.[card.id])
  )).map((card) => card.id), ...(media?.ids ?? [])])].sort();
  const { data: catalog, isLoading: loadingCatalog, mutate: refreshCatalog } = useSWR(
    data.loading ? null : ['model-use-choices', ...providers],
    async () => {
      const results = await Promise.allSettled(providers.map(fetchModelSetup));
      return {
        previews: results.flatMap((entry) => entry.status === 'fulfilled' && entry.value.configured ? [entry.value] : []),
        failed: results.some((entry) => entry.status === 'rejected'),
      };
    }, { revalidateOnFocus: false },
  );
  const [saving, setSaving] = useState<ModelSetupUse | null>(null);
  const [feedback, setFeedback] = useState<{ use: ModelSetupUse; error?: string } | null>(null);
  const savingRef = useRef(false);
  const listRef = useRef<HTMLElement>(null);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);
  const switchModel = async (use: ModelSetupUse, model: string) => {
    if (savingRef.current || disabled) return;
    const source = catalog?.previews.find((preview) => preview.uses.some((row) => row.id === use && row.choices.some((choice) => choice.id === model)));
    const selectsBoson = use === 'conversation' && (model === HIGGS_REALTIME_REF || model === CLEAR_NATURAL_MODEL);
    if (!source && !selectsBoson) return;
    savingRef.current = true; onPendingChange?.(true);
    setSaving(use); setFeedback(null);
    const request: ModelSetupRequest = { mode: 'replace', selected: [use], overrides: { [use]: model } };
    try {
      if (selectsBoson) {
        await mutateBoson(await saveBosonVoiceSettings({ defaultForNatural: model === HIGGS_REALTIME_REF }), { revalidate: false });
        await revalidateGatewayConfig();
      } else if (source) {
        const preview = await previewModelSetup(source.providerId, request);
        await applyModelSetup(source.providerId, request, preview.revision);
        await Promise.all([mutate(), refreshCatalog(), ...(use === 'conversation' ? [mutateBoson(), revalidateGatewayConfig()] : [])]);
      }
      setFeedback({ use });
    } catch (cause) {
      setFeedback({ use, error: cause instanceof Error ? cause.message : String(cause) });
      void Promise.allSettled([mutate(), refreshCatalog()]);
    } finally {
      savingRef.current = false; setSaving(null); onPendingChange?.(false);
      requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>(`[data-capability="${use}"] button[aria-label]`)?.focus());
    }
  };
  const voice = voiceConfig?.payload?.config ? normalizeVoiceSettings(voiceConfig.payload.config) : undefined;
  if (!result && !error) return <Skeleton className="h-48 w-full rounded-xl" />;
  if (error) return <div role="alert" className="text-sm text-danger">{zh ? '模型用途加载失败' : 'Could not load model uses'}<Button variant="ghost" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</Button></div>;
  const models = result!.defaults.models;
  const realtime = voice?.voice.realtime;
  const legacyNaturalRef = realtime?.enabled && realtime.omni ? `${realtime.omni.provider}/${realtime.omni.model}` : undefined;
  const naturalRef = (boson?.defaultForNatural ?? realtime?.boson?.defaultForNatural) ? HIGGS_REALTIME_REF : legacyNaturalRef;
  const backgroundFallback = models.background?.primary ?? models.chat.primary;
  const backgroundAllowed = data.builtinRows.find((row) => row.id === backgroundFallback.split('/')[0])?.setupProfile?.interactiveOnly !== true;
  const backgroundState = catalog?.previews[0]?.uses.find((use) => use.id === 'background');
  const backgroundRef = backgroundState ? backgroundState.current : backgroundAllowed ? backgroundFallback : undefined;
  const browserRef = models.intents?.browser?.primary ?? models.intents?.fast?.primary ?? models.chat.primary;
  const rows: Array<{ id: ModelSetupUse; label: string; ref?: string; inherited?: boolean }> = [
    { id: 'chat', label: zh ? '对话与任务' : 'Chat and tasks', ref: models.chat.primary },
    { id: 'browser', label: zh ? '浏览器操作' : 'Browser use', ref: browserRef, inherited: !models.intents?.browser && Boolean(browserRef) },
    { id: 'vision', label: zh ? '看图' : 'Image understanding', ref: models.imageUnderstanding?.primary },
    { id: 'image', label: zh ? '画图' : 'Image generation', ref: models.imageGeneration?.primary },
    { id: 'background', label: zh ? '后台任务' : 'Background tasks', ref: backgroundRef, inherited: !models.background && Boolean(backgroundRef) },
    { id: 'transcription', label: zh ? '录音与听写' : 'Recording and dictation', ref: voice?.stt.enabled ? `${voice.stt.provider}/${voice.stt.providers?.[voice.stt.provider]?.model ?? 'default'}` : undefined },
    { id: 'speech', label: zh ? '语音合成' : 'Speech synthesis', ref: voice?.tts.enabled ? `${voice.tts.provider}/${voice.tts.providers?.[voice.tts.provider]?.model ?? 'default'}` : undefined },
    { id: 'conversation', label: zh ? '自然语音模型' : 'Natural voice model', ref: naturalRef },
  ];

  const normalizedQuery = onlyUse ? '' : searchQuery.trim().toLowerCase();
  const matchesRow = (haystack: string) =>
    !normalizedQuery || haystack.toLowerCase().includes(normalizedQuery);

  const visibleGroups = capabilityGroups.filter((group) => {
    if (onlyUse) return group.uses.includes(onlyUse);
    if (activeSection === 'all') return true;
    return group.uses[0] === activeSection;
  });

  const renderedGroups = visibleGroups.map((group) => {
    const groupRows = group.uses.filter((id) => !onlyUse || id === onlyUse).flatMap((id) => {
      const row = rows.find((entry) => entry.id === id)!;
      const options = modelUseOptions(catalog?.previews ?? [], row.id, zh);
      if (row.id === 'conversation') {
        if (boson?.credentialSource || row.ref === HIGGS_REALTIME_REF) {
          options.push({
            value: HIGGS_REALTIME_REF, label: 'Higgs Realtime', group: 'Boson AI', disabled: !boson?.credentialSource,
          });
        }
        if (row.ref === HIGGS_REALTIME_REF && !options.some((option) => option.value !== HIGGS_REALTIME_REF)) {
          options.push({ value: CLEAR_NATURAL_MODEL, label: zh ? '取消默认模型' : 'Clear default model' });
        }
      }
      const model = row.ref ? data.allModels.find((entry) => entry.id === row.ref) : undefined;
      const current = model ? modelDisplayName(model, zh ? 'zh' : 'en') : row.ref;
      const selectedOption = options.find((option) => option.value === row.ref);
      const isConfiguredOption = Boolean(row.ref && options.some((option) => option.value === row.ref || (row.ref?.endsWith('/default') && option.value.split('/')[0] === row.ref.split('/')[0])));
      const needsConnection = Boolean(row.ref && !isConfiguredOption);
      const titleText = capabilityLabels[row.id][zh ? 0 : 1];
      const descText = capabilityDescriptions[row.id][zh ? 0 : 1];

      if (!matchesRow([titleText, descText, selectedOption?.label ?? '', selectedOption?.group ?? '', current ?? '', row.ref ?? ''].join(' '))) {
        return [];
      }

      const statusBadge = needsConnection
        ? <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-fg">{zh ? '待连接' : 'Connection needed'}</span>
        : null;
      const browserInheritsFast = row.id === 'browser' && Boolean(models.intents?.fast?.primary);
      const inheritBadge = row.inherited
        ? (
            <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-subtle">
              {browserInheritsFast
                ? (zh ? '跟随快速模型' : 'Follows fast')
                : (zh ? '跟随对话' : 'Follows chat')}
            </span>
          )
        : null;

      const rowStatus = saving === row.id ? (
        <p role="status" className="text-xs text-fg-muted">{zh ? '正在切换…' : 'Switching…'}</p>
      ) : feedback?.use === row.id ? (
        <div role={feedback.error ? 'alert' : 'status'} className="text-xs text-fg-muted">
          {feedback.error ? (
            <>
              <p className="text-danger">{zh ? '未能切换模型，请重试。' : 'Could not switch models. Please retry.'}</p>
              <details className="mt-1">
                <summary className="cursor-pointer">{zh ? '查看详情' : 'Show details'}</summary>
                <p className="mt-1 break-words">{feedback.error}</p>
              </details>
            </>
          ) : (zh ? '已切换' : 'Model changed')}
        </div>
      ) : null;

      return [(
        <div key={row.id} data-capability={row.id}>
          <ModelUseRow
            inline={Boolean(onlyUse)}
            actionColumn={Boolean(onSettings)}
            icon={<CapabilityUseIcon id={row.id} muted={!row.ref} />}
            description={
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <p className="text-sm font-medium text-fg">{titleText}</p>
                  {inheritBadge}
                  {statusBadge}
                </div>
                <p className="mt-0.5 truncate text-xs text-fg-subtle">{descText}</p>
              </>
            }
            picker={
              <ModelUsePicker
                label={row.id === 'conversation' ? row.label : titleText}
                value={row.ref}
                currentLabel={current}
                options={options}
                loading={data.loading || loadingCatalog || loadingMedia}
                disabled={saving !== null || disabled}
                zh={zh}
                inline={Boolean(onlyUse)}
                needsConnection={needsConnection}
                onConnect={() => onChange(row.id)}
                onManage={onSettings ? () => onChange(row.id) : undefined}
                onSelect={(ref) => { if (ref !== row.ref) void switchModel(row.id, ref); }}
              />
            }
            status={rowStatus}
            actions={
              onSettings && (row.id === 'conversation' || options.length > 0 || loadingCatalog || loadingMedia)
                ? (
                    <ModelUseSettingsButton
                      label={zh ? `设置 ${titleText}` : `Settings for ${titleText}`}
                      disabled={saving !== null || disabled}
                      onClick={() => onSettings(row.id)}
                    />
                  )
                : null
            }
          />
        </div>
      )];
    });

    const cachedVideo = cache.get(apiUrl(VIDEO_SETTINGS_PATH))?.data as VideoModelSettings | undefined;
    const videoSearchHaystack = [
      '生成视频 文生视频 图生视频 video generation text-to-video image-to-video xopc cloud 阿里云百炼 火山方舟',
      cachedVideo?.modelRef ?? '',
      ...Object.values(cachedVideo?.models ?? VIDEO_MODELS).map((model) => `${model.name} ${model.provider}`),
    ].join(' ');
    const cachedMusic = cache.get(apiUrl('/api/music-generation/settings'))?.data as MusicModelSettings | undefined;
    const musicSearchHaystack = [
      '创作音乐 歌曲 纯音乐 music generation songs instrumental xopc cloud mureka 腾讯云',
      cachedMusic?.modelRef ?? '',
      ...(cachedMusic?.models ?? []).map((model) => `${model.name} ${model.providerId}`),
    ].join(' ');

    const showVideo = !onlyUse && group.uses.includes('vision') && Boolean(videoRow) && matchesRow(videoSearchHaystack);
    const showMusic = !onlyUse && group.uses.includes('vision') && Boolean(musicRow) && matchesRow(musicSearchHaystack);

    if (groupRows.length === 0 && !showVideo && !showMusic) return null;

    if (onlyUse) {
      return <div key={group.uses[0]} className="min-w-0 divide-y divide-edge-subtle">{groupRows}</div>;
    }

    return (
      <ModelUseGroup
        key={group.uses[0]}
        section={group.uses[0]}
        title={group.label[zh ? 0 : 1]}
        hideTitle={activeSection !== 'all'}
      >
        {groupRows}
        {showVideo ? videoRow : null}
        {showMusic ? musicRow : null}
      </ModelUseGroup>
    );
  }).filter(Boolean);

  return (
    <section ref={listRef} className="@container min-w-0">
      <h2 className={onlyUse ? 'mb-2 text-sm font-semibold text-fg' : 'sr-only'}>
        {onlyUse ? (zh ? '当前模型' : 'Current model') : (zh ? '能力总览' : 'Capabilities')}
      </h2>
      {renderedGroups.length > 0 ? (
        <div className={onlyUse ? 'space-y-4' : 'space-y-5'}>{renderedGroups}</div>
      ) : (
        <div className="rounded-xl border border-dashed border-edge bg-surface-grouped/60 px-6 py-10 text-center">
          <p className="text-sm font-medium text-fg">{zh ? '没有匹配的能力或模型' : 'No matching capabilities or models'}</p>
          <p className="mt-1 text-xs text-fg-subtle">{zh ? '换个关键词试试，或清空筛选条件。' : 'Try another keyword or clear your filter.'}</p>
        </div>
      )}
      {(!onSettings || onlyUse) && (catalog?.failed || media?.failed || mediaError) ? (
        <p role="alert" className="mt-2 text-xs text-danger">
          {zh ? '部分服务的模型加载失败' : 'Some model services could not be loaded'}
          <Button variant="ghost" onClick={() => void Promise.all([refreshMedia(), refreshCatalog()])}>{zh ? '重试' : 'Retry'}</Button>
        </p>
      ) : null}
      {onlyUse || onSettings ? null : (
        <p className="mt-2 text-xs text-fg-muted">
          {zh ? '快速与复杂任务模型随对话配置；音色与流式听写可在详细设置中调整。' : 'Fast and complex task models follow chat setup. Voices and streaming dictation have detailed settings.'}
        </p>
      )}
    </section>
  );
}

/** Server previews are authoritative for capabilities and token-plan usage restrictions. */
export function modelUseOptions(previews: ModelSetupPreview[], use: ModelSetupUse, zh = false): ModelUseOption[] {
  return previews.flatMap((preview) => preview.uses.find((row) => row.id === use)?.choices.map((choice) => ({
    value: choice.id,
    label: choice.name,
    group: serviceDisplayName(preview.providerId, preview.profile.name, zh),
    searchText: preview.profile.name,
  })) ?? []);
}

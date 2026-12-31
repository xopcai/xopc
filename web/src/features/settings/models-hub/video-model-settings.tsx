import * as Dialog from '@radix-ui/react-dialog';
import { getVideoDurationOptions, VIDEO_AUTO_DURATION, VIDEO_MODELS, LOCAL_VIDEO_MODEL_REFS, type VideoGenerationDefaults, type VideoModelDefinition, type VideoModelRef, type VideoModelSettings, type VideoResolution } from '@xopcai/gateway-contract';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { PopoverSelect, Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchJson } from '@/lib/fetch';
import { SettingsShellLayerProvider } from '@/lib/settings-shell-layer-context';
import { apiUrl } from '@/lib/url';
import useSWR from 'swr';

import { VIDEO_SETTINGS_PATH } from './models-hub-cache';
import {
  CapabilityUseIcon,
  ModelPickerManageFooter,
  ModelPickerValue,
  ModelUseRow,
  ModelUseSettingsButton,
  quietModelPickerTriggerClassName,
} from './model-use-layout';

export function VideoModelSettingsPanel({ zh, disabled, onManage }: {
  zh: boolean;
  disabled?: boolean;
  onManage: (providerId: VideoModelDefinition['provider']) => void;
}) {
  const { data, error, mutate } = useSWR<VideoModelSettings>(apiUrl(VIDEO_SETTINGS_PATH), fetchJson<VideoModelSettings>);
  const { mutate: mutateCache } = useSWRConfig();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [draft, setDraft] = useState<(VideoGenerationDefaults & { modelRef: VideoModelRef }) | null>(null);
  const definition = (ref: VideoModelRef) => data?.models?.[ref] ?? VIDEO_MODELS[ref];
  const selected = data && definition(data.modelRef);
  const connected = selected && data?.configured[selected.provider];
  const providerLabel = (provider: VideoModelDefinition['provider']) => provider === 'dashscope-cn'
    ? (zh ? '阿里云百炼' : 'Alibaba Cloud Bailian')
    : provider === 'xopc-cloud' ? 'XOPC Cloud' : (zh ? '火山方舟' : 'Volcengine Ark');

  async function save(method: 'PUT' | 'PATCH', payload: object) {
    if (disabled || saving) return false;
    setSaving(true);
    setSaveError('');
    try {
      const settings = await fetchJson<VideoModelSettings>(apiUrl(VIDEO_SETTINGS_PATH), {
        method, body: JSON.stringify(payload),
      });
      await mutate(settings, { revalidate: false });
      void mutateCache((key) => typeof key === 'string' && key.startsWith(apiUrl('/api/video-generation/sessions/')));
      return true;
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return <>
    <div data-capability="video">
      <ModelUseRow
        actionColumn
        icon={<CapabilityUseIcon id="video" muted={!selected} />}
        description={
          <>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-sm font-medium text-fg">{zh ? '生成视频' : 'Video generation'}</p>
              {selected && !connected ? (
                <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-fg">
                  {zh ? '待连接' : 'Connection needed'}
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 truncate text-xs text-fg-subtle">{zh ? '文生视频和图生视频' : 'Text-to-video and image-to-video'}</p>
          </>
        }
        picker={
          data && selected ? (
            <PopoverSelect
              placeholder={zh ? '选择模型' : 'Choose a model'}
              ariaLabel={zh ? '选择视频生成模型' : 'Select video generation model'}
              value={data.modelRef}
              selectedLabel={
                <ModelPickerValue
                  label={selected.name}
                  provider={providerLabel(selected.provider)}
                  status={connected ? 'ready' : 'warning'}
                />
              }
              title={`${selected.name} · ${providerLabel(selected.provider)}`}
              align="end"
              contentClassName="w-72"
              triggerClassName={quietModelPickerTriggerClassName}
              allowEmpty={false}
              disabled={disabled || saving}
              onChange={(ref) => { if (ref !== data.modelRef) void save('PUT', { modelRef: ref }); }}
              options={(data.modelRefs ?? LOCAL_VIDEO_MODEL_REFS).map((ref) => {
                const model = definition(ref);
                return { value: ref, label: model.name, group: providerLabel(model.provider) };
              })}
              footer={(close) => (
                <ModelPickerManageFooter
                  name={providerLabel(selected.provider)}
                  manageLabel={zh ? '管理服务' : 'Manage services'}
                  onManage={() => onManage(selected.provider)}
                  onClose={close}
                  disabled={disabled || saving}
                />
              )}
            />
          ) : error ? (
            <div role="alert" className="text-xs text-danger">
              {zh ? '视频模型加载失败' : 'Could not load video models'}
              <Button variant="ghost" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</Button>
            </div>
          ) : (
            <Skeleton className="h-9 w-44 rounded-lg" />
          )
        }
        status={
          saving ? (
            <p role="status" className="text-xs text-fg-muted">{zh ? '正在切换…' : 'Switching…'}</p>
          ) : !draft && saveError ? (
            <p role="alert" className="text-xs text-danger">{saveError}</p>
          ) : null
        }
        actions={
          data && selected ? (
            <ModelUseSettingsButton
              label={zh ? '设置 生成视频' : 'Settings for Video generation'}
              disabled={disabled || saving}
              onClick={() => {
                setSaveError('');
                setDraft({ modelRef: data.modelRef, ...data.defaults });
              }}
            />
          ) : null
        }
      />
    </div>
    <Dialog.Root
      open={Boolean(draft)}
      onOpenChange={(open) => {
        if (!open && !saving) {
          setDraft(null);
          setSaveError('');
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[150] bg-scrim" />
        <Dialog.Content className="xopc-drawer-right fixed inset-y-0 right-0 z-[151] flex h-full w-full max-w-[26rem] flex-col overflow-hidden border-l border-edge bg-surface-overlay shadow-popover outline-none">
          <SettingsShellLayerProvider layer="modal">
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-edge px-5 py-4">
            <div className="flex min-w-0 items-center gap-3">
              <CapabilityUseIcon id="video" />
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-fg">{zh ? '视频生成设置' : 'Video generation settings'}</Dialog.Title>
                <Dialog.Description className="mt-0.5 truncate text-xs text-fg-muted">
                  {draft && definition(draft.modelRef).name} · {zh ? '新任务的默认参数' : 'Defaults for new jobs'}
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" className="size-9 shrink-0 p-0" aria-label={zh ? '关闭设置' : 'Close settings'} disabled={saving}>
                <X className="size-4" aria-hidden />
              </Button>
            </Dialog.Close>
          </header>
          {draft ? (
            <form
              className="flex min-h-0 flex-1 flex-col"
              onSubmit={async (event) => {
                event.preventDefault();
                if (await save('PATCH', draft)) setDraft(null);
              }}
            >
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
                <div className="space-y-1.5">
                  <p className="font-medium text-fg">{zh ? '默认时长' : 'Default duration'}</p>
                  <Select
                    aria-label={zh ? '默认时长' : 'Default duration'}
                    value={String(draft.duration)}
                    disabled={saving}
                    onChange={(event) => setDraft({ ...draft, duration: Number(event.target.value) })}
                  >
                    {getVideoDurationOptions(definition(draft.modelRef)).map((duration) => (
                      <SelectOption key={duration} value={String(duration)}>
                        {duration === VIDEO_AUTO_DURATION ? (zh ? '自动' : 'Auto') : `${duration}s`}
                      </SelectOption>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <p className="font-medium text-fg">{zh ? '默认分辨率' : 'Default resolution'}</p>
                  <Select
                    aria-label={zh ? '默认分辨率' : 'Default resolution'}
                    value={draft.resolution}
                    disabled={saving}
                    onChange={(event) => setDraft({ ...draft, resolution: event.target.value as VideoResolution })}
                  >
                    {definition(draft.modelRef).resolutions.map((resolution) => (
                      <SelectOption key={resolution} value={resolution}>{resolution.toLowerCase()}</SelectOption>
                    ))}
                  </Select>
                </div>
                {saveError ? <p role="alert" className="text-xs text-danger">{saveError}</p> : null}
              </div>
              <footer className="flex shrink-0 justify-end gap-2 border-t border-edge px-5 py-3">
                <Dialog.Close asChild><Button variant="ghost" disabled={saving}>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
                <Button type="submit" variant="primary" disabled={saving}>{saving ? (zh ? '正在保存…' : 'Saving…') : (zh ? '保存' : 'Save')}</Button>
              </footer>
            </form>
          ) : null}
          </SettingsShellLayerProvider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}

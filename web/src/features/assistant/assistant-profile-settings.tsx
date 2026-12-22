import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, Upload } from 'lucide-react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';
import type { VoiceCallPreferencesPatch } from '@xopcai/realtime-protocol/voice';

import { Skeleton } from '@/components/ui/skeleton';
import { bumpAgentAvatarCacheRevision } from '@/features/settings/agents/agent-avatar-cache';
import { SettingsGroup, SettingsRow } from '@/features/settings/settings-group';
import { bosonVoiceSettingsUrl, fetchBosonVoiceSettings } from '@/features/settings/voice-config-api';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { optimizeImageForUpload } from '@/lib/image-upload-optimizer';
import { AssistantAvatar, type AssistantAppearance } from './assistant-avatar';
import { AssistantCallSettings } from './assistant-call-settings';
import { AssistantModelSetting } from './assistant-model-setting';
import { fetchAssistant, type AssistantApiResult, type AssistantRecord } from './assistant-api';

type ApiResult<T> = AssistantApiResult<T>;
type ProfileChanges = {
  displayName?: string;
  appearance?: AssistantAppearance;
  voiceCallPreferences?: VoiceCallPreferencesPatch;
  messageReactionsEnabled?: boolean;
};

const APPEARANCES = [
  { id: 'loopi', zh: 'Loopi', en: 'Loopi', color: 'bg-slate-100/50 dark:bg-slate-400/10' },
  { id: 'loopi-curious', zh: '好奇', en: 'Curious', color: 'bg-blue-100/50 dark:bg-blue-400/10' },
  { id: 'loopi-care', zh: '温和', en: 'Gentle', color: 'bg-violet-100/50 dark:bg-violet-400/10' },
] as const;

export function AssistantProfileSettings({ zh, onOpenVoiceServices, showMessageReactions = false, compact = false }: {
  zh: boolean;
  onOpenVoiceServices?: () => void;
  showMessageReactions?: boolean;
  compact?: boolean;
}) {
  const [record, setRecord] = useState<AssistantRecord | null>(null);
  const recordRef = useRef<AssistantRecord | null>(null);
  const profileUpdateQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const [loading, setLoading] = useState(true);
  const [savingCount, setSavingCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<AssistantAppearance>('loopi');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [displayName, setDisplayName] = useState('');
  const [showAppearanceChoices, setShowAppearanceChoices] = useState(false);
  const refresh = useCallback(async () => {
    setError(null);
    try {
      const response = await fetchAssistant();
      const previous = recordRef.current;
      recordRef.current = response.payload;
      setRecord(response.payload);
      if (response.payload) {
        if (response.payload.displayName !== previous?.displayName) setDisplayName(response.payload.displayName);
        if (response.payload.appearance !== previous?.appearance) setAppearance(response.payload.appearance);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const updateProfile = (event: Event) => {
      const next = (event as CustomEvent<AssistantRecord | null>).detail;
      if (!next) return;
      if (next.displayName !== recordRef.current?.displayName) setDisplayName(next.displayName);
      if (next.appearance !== recordRef.current?.appearance) setAppearance(next.appearance);
      recordRef.current = next;
      setRecord(next);
    };
    window.addEventListener('assistant-updated', updateProfile);
    return () => window.removeEventListener('assistant-updated', updateProfile);
  }, []);
  useEffect(() => {
    if (!showMessageReactions) return;
    const onReactionPreference = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId: string; enabled: boolean }>).detail;
      if (!detail || detail.conversationId !== recordRef.current?.conversationId) return;
      profileUpdateQueueRef.current = profileUpdateQueueRef.current.then(() => {
        if (detail.enabled !== recordRef.current?.messageReactionsEnabled) return refresh();
      });
    };
    window.addEventListener('session-agent-reaction-preference', onReactionPreference);
    return () => window.removeEventListener('session-agent-reaction-preference', onReactionPreference);
  }, [refresh, showMessageReactions]);
  const { data: boson, error: bosonError } = useSWR(record?.state === 'ready' ? apiUrl(bosonVoiceSettingsUrl) : null, fetchBosonVoiceSettings);

  const queueProfileUpdate = useCallback((changes: ProfileChanges, lockFields = true): Promise<boolean> => {
    if (lockFields) setSavingCount(count => count + 1);
    setError(null);
    const update = profileUpdateQueueRef.current.then(async () => {
      const current = recordRef.current;
      if (!current) return false;
      const displayName = changes.displayName?.trim() || current.displayName;
      const appearance = changes.appearance ?? current.appearance;
      if (displayName === current.displayName && appearance === current.appearance
        && (changes.messageReactionsEnabled === undefined || changes.messageReactionsEnabled === current.messageReactionsEnabled)
        && !changes.voiceCallPreferences) return true;
      try {
        const response = await fetchJson<ApiResult<AssistantRecord>>(apiUrl('/api/assistant/profile'), {
          method: 'PATCH',
          body: JSON.stringify({ revision: current.revision, displayName, appearance,
            ...(changes.messageReactionsEnabled !== undefined ? { messageReactionsEnabled: changes.messageReactionsEnabled } : {}),
            ...(changes.voiceCallPreferences ? { voiceCallPreferences: changes.voiceCallPreferences } : {}) }),
        });
        recordRef.current = response.payload;
        setRecord(response.payload);
        window.dispatchEvent(new CustomEvent('assistant-updated', { detail: response.payload }));
        return true;
      } catch (cause) {
        if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh();
        setError(cause instanceof Error ? cause.message : String(cause));
        return false;
      }
    }).finally(() => { if (lockFields) setSavingCount(count => count - 1); });
    profileUpdateQueueRef.current = update;
    return update;
  }, [refresh]);

  const uploadAvatar = async (file: File) => {
    if (!record || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError(zh ? '请选择 PNG、JPEG 或 WebP 图片。' : 'Choose a PNG, JPEG, or WebP image.');
      return;
    }
    if (file.size === 0) {
      setError(zh ? '图片大小不能超过 512 KB。' : 'Image must be 512 KB or smaller.');
      return;
    }
    setUploadingAvatar(true);
    setError(null);
    try {
      const prepared = file.size > 512 * 1024
        ? (await optimizeImageForUpload(file, {
            targetBytes: 512 * 1024,
            hardMaxBytes: 512 * 1024,
            maxDimension: 512,
            skipBelowBytes: 0,
          })).file
        : file;
      if (prepared.size === 0 || prepared.size > 512 * 1024) {
        setError(zh ? '图片大小不能超过 512 KB。' : 'Image must be 512 KB or smaller.');
        return;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(prepared);
      });
      await fetchJson<ApiResult<{ agentId: string }>>(apiUrl(`/api/agents/${encodeURIComponent(record.agentId)}/avatar`), {
        method: 'PUT',
        body: JSON.stringify({ base64: dataUrl.slice(dataUrl.indexOf(',') + 1), mimeType: prepared.type }),
      });
      bumpAgentAvatarCacheRevision(record.agentId);
      setAppearance('custom');
      setShowAppearanceChoices(false);
      await queueProfileUpdate({ appearance: 'custom' });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUploadingAvatar(false);
    }
  };

  if (loading) return compact
    ? <div className="space-y-3"><Skeleton className="h-11 w-full rounded-xl" /><Skeleton className="h-44 w-full rounded-xl" /></div>
    : <div className="space-y-6">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>;
  if (record?.state !== 'ready') return <div className="space-y-3 text-sm text-fg-muted">
    {error ? <p role="alert">{error}</p> : null}
    <Link to="/assistant" className="text-accent hover:underline">{zh ? '前往 Ada 完成设置' : 'Finish setting up Ada'}</Link>
    {error ? <button type="button" onClick={() => void refresh()} className="ml-3 text-accent hover:underline">{zh ? '重试' : 'Retry'}</button> : null}
  </div>;

  const messageReactionsLabel = zh ? '消息表情' : 'Message reactions';
  const messageReactionsEnabled = record.messageReactionsEnabled === true;

  const nameInputProps = {
    id: 'personal-name',
    'aria-label': zh ? '智能体名称' : 'Agent name',
    value: displayName,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDisplayName(event.target.value),
    onBlur: (event: React.FocusEvent<HTMLInputElement>) => {
      const next = event.currentTarget.value.trim();
      if (next) { setDisplayName(next); void queueProfileUpdate({ displayName: next }); }
      else setDisplayName(recordRef.current?.displayName ?? '');
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') {
        event.currentTarget.value = recordRef.current?.displayName ?? '';
        setDisplayName(event.currentTarget.value);
        event.currentTarget.blur();
      }
    },
    maxLength: 60,
    placeholder: 'Ada',
  };

  const appearancePicker = showAppearanceChoices ? (
    <section id="personal-appearance-options" className={cn('personal-panel-stagger', !compact && 'px-4 py-3.5 sm:px-5')}>
      <h3 className="mb-3 text-xs font-medium text-fg-muted">{zh ? '选择形象' : 'Choose appearance'}</h3>
      <div className="grid grid-cols-4 gap-2">
        {APPEARANCES.map(item => (
          <button
            key={item.id}
            type="button"
            onClick={() => { setAppearance(item.id); setShowAppearanceChoices(false); void queueProfileUpdate({ appearance: item.id }); }}
            aria-pressed={appearance === item.id}
            className={cn(
              'flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-2 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              appearance === item.id ? 'bg-accent-soft/70 ring-1 ring-accent/40' : 'bg-surface-panel hover:bg-surface-hover',
            )}
          >
            <span className={`flex size-9 items-center justify-center rounded-full ${item.color}`}>
              <AssistantAvatar appearance={item.id} className="size-8" />
            </span>
            <span className={cn('truncate text-xs', appearance === item.id ? 'font-medium text-accent-fg' : 'text-fg-muted')}>
              {zh ? item.zh : item.en}
            </span>
          </button>
        ))}
        <input
          ref={avatarInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          aria-label={zh ? '上传头像' : 'Upload avatar'}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            if (file) void uploadAvatar(file);
            event.currentTarget.value = '';
          }}
        />
        <button
          type="button"
          disabled={uploadingAvatar}
          onClick={() => avatarInputRef.current?.click()}
          aria-pressed={appearance === 'custom'}
          className={cn(
            'flex min-w-0 flex-col items-center gap-1.5 rounded-xl px-2 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50',
            appearance === 'custom' ? 'bg-accent-soft/70 ring-1 ring-accent/40' : 'bg-surface-panel hover:bg-surface-hover',
          )}
        >
          <span className="flex size-9 items-center justify-center rounded-full bg-surface-hover/60">
            {appearance === 'custom'
              ? <AssistantAvatar appearance="custom" agentId={record.agentId} className="size-8" />
              : <Upload className="size-4 text-fg-muted" aria-hidden />}
          </span>
          <span className={cn('truncate text-xs', appearance === 'custom' ? 'font-medium text-accent-fg' : 'text-fg-muted')}>
            {uploadingAvatar ? (zh ? '上传中…' : 'Uploading…') : (zh ? '上传' : 'Upload')}
          </span>
        </button>
      </div>
    </section>
  ) : null;

  const reactionSwitch = (
    <button
      type="button"
      role="switch"
      aria-label={messageReactionsLabel}
      aria-checked={messageReactionsEnabled}
      disabled={savingCount > 0}
      onClick={() => void queueProfileUpdate({ messageReactionsEnabled: !messageReactionsEnabled })}
      className="group touch-target flex shrink-0 items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
    >
      <span aria-hidden className="flex h-6 w-11 items-center rounded-full bg-fg-muted/30 p-0.5 transition-colors group-aria-checked:bg-accent motion-reduce:transition-none">
        <span className="size-5 rounded-full bg-white transition-transform group-aria-checked:translate-x-5 motion-reduce:transition-none" />
      </span>
    </button>
  );

  const onModelSaved = async () => {
    const response = await fetchAssistant();
    if (response.ok && response.payload) { recordRef.current = response.payload; setRecord(response.payload); }
  };

  if (compact) {
    return <section className="space-y-3" aria-label={zh ? 'Ada 智能体设置' : 'Ada agent settings'}>
      <div className="flex items-center gap-2">
        <button type="button" disabled={uploadingAvatar} onClick={() => setShowAppearanceChoices(open => !open)} aria-expanded={showAppearanceChoices} aria-controls="personal-appearance-options" aria-label={zh ? '选择头像' : 'Choose avatar'} className="shrink-0 rounded-full transition-[opacity,transform] duration-150 hover:scale-[1.02] hover:opacity-90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 motion-reduce:transition-opacity motion-reduce:hover:scale-100 motion-reduce:active:scale-100">
          <AssistantAvatar appearance={appearance} agentId={record.agentId} lively className="size-11" />
        </button>
        <input {...nameInputProps}
          className="w-full min-w-0 rounded-lg border border-transparent bg-transparent px-2 py-1 text-sm font-semibold text-fg outline-none transition-colors hover:border-edge focus:border-edge focus:bg-surface-base focus-visible:ring-2 focus-visible:ring-accent" />
      </div>
      <div className="space-y-3">
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {appearancePicker}
        <AssistantModelSetting conversationId={record.conversationId} zh={zh} onSaved={onModelSaved} />
        {showMessageReactions && <div className="flex min-h-12 items-center justify-between gap-4 rounded-xl border border-edge px-4">
          <span className="text-sm font-medium text-fg">{messageReactionsLabel}</span>
          {reactionSwitch}
        </div>}
        <AssistantCallSettings preferences={record.voiceCallPreferences} settings={boson} failed={Boolean(bosonError)} disabled={savingCount > 0} zh={zh} onOpenServices={onOpenVoiceServices}
          onChange={voiceCallPreferences => queueProfileUpdate({ voiceCallPreferences })} />
      </div>
    </section>;
  }

  return (
    <section className="space-y-6" aria-label={zh ? 'Ada 智能体设置' : 'Ada agent settings'}>
      {error && <p role="alert" className="rounded-xl border border-danger-fg/20 bg-danger-soft px-4 py-2.5 text-sm text-danger-fg">{error}</p>}

      <div className="flex flex-col items-center py-2 text-center">
        <button
          type="button"
          disabled={uploadingAvatar}
          onClick={() => setShowAppearanceChoices(open => !open)}
          aria-expanded={showAppearanceChoices}
          aria-controls="personal-appearance-options"
          aria-label={zh ? '选择头像' : 'Choose avatar'}
          className="group relative shrink-0 rounded-full transition-[opacity,transform] duration-150 hover:scale-[1.02] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 motion-reduce:hover:scale-100 motion-reduce:active:scale-100"
        >
          <AssistantAvatar appearance={appearance} agentId={record.agentId} lively className="size-16" />
          <span
            aria-hidden
            className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full border border-edge bg-surface-panel text-fg-muted shadow-surface transition-colors group-hover:text-fg"
          >
            <Pencil className="size-2.5" />
          </span>
        </button>
        <input
          {...nameInputProps}
          className="mt-2.5 w-full max-w-xs min-w-0 rounded-lg border border-transparent bg-transparent px-3 py-1 text-center text-lg font-semibold text-fg outline-none transition-colors hover:border-edge focus:border-edge focus:bg-surface-panel focus-visible:ring-2 focus-visible:ring-accent"
        />
        {showAppearanceChoices ? (
          <div className="mt-4 w-full max-w-md text-left">
            <SettingsGroup>{appearancePicker}</SettingsGroup>
          </div>
        ) : null}
      </div>

      <SettingsGroup title={zh ? '对话' : 'Conversation'}>
        <AssistantModelSetting layout="row" conversationId={record.conversationId} zh={zh} onSaved={onModelSaved} />
        {showMessageReactions && (
          <SettingsRow
            label={messageReactionsLabel}
            trailing={reactionSwitch}
          />
        )}
      </SettingsGroup>

      <SettingsGroup title={zh ? '语音通话' : 'Voice calls'}>
        <AssistantCallSettings
          layout="row"
          preferences={record.voiceCallPreferences}
          settings={boson}
          failed={Boolean(bosonError)}
          disabled={savingCount > 0}
          zh={zh}
          onOpenServices={onOpenVoiceServices}
          onChange={voiceCallPreferences => queueProfileUpdate({ voiceCallPreferences })}
        />
      </SettingsGroup>
    </section>
  );
}

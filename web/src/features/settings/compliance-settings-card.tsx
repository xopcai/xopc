import { Lock, RefreshCw, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { playAigcMorseCueSample } from '@/features/compliance/audio-cue-preview';
import {
  saveComplianceConfigPatch,
  useComplianceConfig,
  type ComplianceProfileId,
} from '@/features/compliance/compliance-api';
import { SettingsGroup } from '@/features/settings/settings-group';
import { useLocaleStore } from '@/stores/locale-store';

const PROFILE_COPY = {
  zh: {
    title: 'AIGC 内容标识与合规策略',
    description: '按区域法规（如 GB 45438—2025 与 TC260 实践指南）统一控制对话提示、媒体显隐式元数据、公开分享声明与后台任务标。',
    profileLabel: '合规配置档',
    effectiveLabel: '当前生效',
    lockedHint: '当前策略已由部署环境变量（XOPC_COMPLIANCE_LOCKED）锁定，无法在控制台降级。',
    identityToggle: 'GB 45438 身份标识（可选）',
    producerLabel: '生成服务提供者（ContentProducer）',
    propagatorLabel: '传播服务提供者（ContentPropagator）',
    save: '保存合规设置',
    saving: '保存中…',
    saved: '已保存并热生效',
    options: {
      auto: '自动（本地默认关闭；Cloud 按区域匹配）',
      off: '关闭（不显示提醒与隐式元数据）',
      minimal: '精简（保留上游水印与轻量提示）',
      'cn-gb45438': '中国 GB 45438—2025（完整显隐式标识）',
    } as Record<ComplianceProfileId, string>,
    sources: {
      env_locked: '环境变量锁定',
      env: '环境变量覆盖',
      config: '配置文件',
      platform_region: '云端区域自动识别',
      default: '默认策略',
    },
    capabilities: {
      mediaMeta: '媒体隐式元数据',
      shareBanner: '分享显式声明',
      bgTag: '后台通知标',
      voiceCue: '纯语音提示音',
    },
    previewCue: '试听“AI”节奏提示音',
    previewingCue: '播放中…',
  },
  en: {
    title: 'AIGC Labeling & Compliance Profile',
    description: 'Control chat notices, implicit media metadata (GB 45438-2025), public share disclosures, and background task tags from one profile.',
    profileLabel: 'Compliance profile',
    effectiveLabel: 'Effective policy',
    lockedHint: 'Locked by deployment environment (XOPC_COMPLIANCE_LOCKED). Runtime changes are disabled.',
    identityToggle: 'GB 45438 identity fields (optional)',
    producerLabel: 'Content producer (ContentProducer)',
    propagatorLabel: 'Content propagator (ContentPropagator)',
    save: 'Save compliance settings',
    saving: 'Saving…',
    saved: 'Saved and applied live',
    options: {
      auto: 'Auto (off locally; Cloud selects by region)',
      off: 'Off (disable notices and implicit metadata)',
      minimal: 'Minimal (upstream watermarks + subtle hints)',
      'cn-gb45438': 'China GB 45438-2025 (full explicit + implicit labeling)',
    } as Record<ComplianceProfileId, string>,
    sources: {
      env_locked: 'Environment locked',
      env: 'Environment override',
      config: 'xopc.json',
      platform_region: 'Cloud region',
      default: 'Default policy',
    },
    capabilities: {
      mediaMeta: 'Media metadata',
      shareBanner: 'Share banner',
      bgTag: 'Background tag',
      voiceCue: 'Audio-only cue',
    },
    previewCue: 'Preview "AI" rhythm cue',
    previewingCue: 'Playing…',
  },
} as const;

export function ComplianceSettingsCard() {
  const language = useLocaleStore((s) => s.language);
  const t = language === 'zh' ? PROFILE_COPY.zh : PROFILE_COPY.en;
  const { compliance, policy, isLoading } = useComplianceConfig();

  const [profile, setProfile] = useState<ComplianceProfileId>('auto');
  const [contentProducer, setContentProducer] = useState('');
  const [contentPropagator, setContentPropagator] = useState('');
  const [saving, setSaving] = useState(false);
  const [playingCue, setPlayingCue] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const syncedServerKeyRef = useRef<string | null>(null);
  const cueAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    cueAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!compliance) return;
    const serverKey = JSON.stringify([
      compliance.profile,
      compliance.identity.contentProducer ?? '',
      compliance.identity.contentPropagator ?? '',
    ]);
    if (syncedServerKeyRef.current === serverKey) return;
    syncedServerKeyRef.current = serverKey;
    setProfile(compliance.profile);
    setContentProducer(compliance.identity.contentProducer ?? '');
    setContentPropagator(compliance.identity.contentPropagator ?? '');
  }, [compliance]);

  const locked = compliance?.locked === true;
  const dirty = Boolean(
    compliance && (
      profile !== compliance.profile
      || contentProducer.trim() !== (compliance.identity.contentProducer ?? '')
      || contentPropagator.trim() !== (compliance.identity.contentPropagator ?? '')
    ),
  );

  const handleSave = async () => {
    if (locked || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      await saveComplianceConfigPatch({
        profile,
        identity: {
          contentProducer: contentProducer.trim() || null,
          contentPropagator: contentPropagator.trim() || null,
        },
      });
      setFeedback({ kind: 'ok', text: t.saved });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  if (isLoading && !compliance) {
    return (
      <SettingsGroup title={t.title}>
        <div className="px-4 py-4 sm:px-5" aria-busy="true">
          <Skeleton className="h-4 w-72 max-w-full" />
          <Skeleton className="mt-3 h-9 w-64 max-w-full rounded-lg" />
        </div>
      </SettingsGroup>
    );
  }

  return (
    <SettingsGroup
      title={t.title}
      headerTrailing={(
        <span className="rounded-full bg-surface-hover px-2.5 py-0.5 text-[11px] font-medium text-fg-muted">
          {t.effectiveLabel}: <strong className="font-medium text-fg">{policy.profile}</strong> · {t.sources[policy.source]}
        </span>
      )}
    >
      {locked ? (
        <div
          role="note"
          className="flex items-center gap-2 px-4 py-2.5 text-xs text-fg-muted sm:px-5"
        >
          <Lock className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          <span>{t.lockedHint}</span>
        </div>
      ) : null}

      <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <label htmlFor="compliance-profile-select" className="block text-sm font-medium text-fg">
            {t.profileLabel}
          </label>
          <p className="mt-0.5 text-xs leading-5 text-fg-muted">{t.description}</p>
        </div>
        <div className="w-full shrink-0 sm:w-64">
          <Select
            id="compliance-profile-select"
            value={profile}
            disabled={locked || saving}
            onChange={(event) => {
              setProfile(event.target.value as ComplianceProfileId);
              setFeedback(null);
            }}
          >
            <SelectOption value="auto">{t.options.auto}</SelectOption>
            <SelectOption value="minimal">{t.options.minimal}</SelectOption>
            <SelectOption value="cn-gb45438">{t.options['cn-gb45438']}</SelectOption>
            <SelectOption value="off">{t.options.off}</SelectOption>
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-4 py-3 text-[11px] text-fg-muted sm:px-5">
        <span className="rounded-md bg-surface-panel px-2 py-1">
          {t.capabilities.mediaMeta}: <strong className="font-medium text-fg">{policy.media.embedImplicitMetadata}</strong>
        </span>
        <span className="rounded-md bg-surface-panel px-2 py-1">
          {t.capabilities.shareBanner}: <strong className="font-medium text-fg">{policy.share.explicitBanner ? 'ON' : 'OFF'}</strong>
        </span>
        <span className="rounded-md bg-surface-panel px-2 py-1">
          {t.capabilities.bgTag}: <strong className="font-medium text-fg">{policy.chat.backgroundNotificationTag ? 'ON' : 'OFF'}</strong>
        </span>
        <span className="rounded-md bg-surface-panel px-2 py-1">
          {t.capabilities.voiceCue}: <strong className="font-medium text-fg">{policy.voice.audioOnlyCue}</strong>
        </span>
        {policy.voice.audioOnlyCue === 'morse-ai' ? (
          <button
            type="button"
            disabled={playingCue}
            onClick={() => {
              cueAbortRef.current?.abort();
              const controller = new AbortController();
              cueAbortRef.current = controller;
              setPlayingCue(true);
              void playAigcMorseCueSample(policy, controller.signal).finally(() => {
                if (!controller.signal.aborted) setPlayingCue(false);
              });
            }}
            className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface-panel px-2 py-1 text-[11px] font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            <Volume2 className="size-3 shrink-0" aria-hidden />
            <span>{playingCue ? t.previewingCue : t.previewCue}</span>
          </button>
        ) : null}
      </div>

      <div className="px-4 py-3 sm:px-5">
        <details>
          <summary className="cursor-pointer text-xs font-medium text-fg-muted hover:text-fg">
            {t.identityToggle}
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="text-fg-muted">{t.producerLabel}</span>
              <input
                type="text"
                maxLength={128}
                value={contentProducer}
                disabled={locked || saving}
                placeholder={policy.identity.contentProducer}
                onChange={(event) => {
                  setContentProducer(event.target.value);
                  setFeedback(null);
                }}
                className="w-full rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-fg-muted">{t.propagatorLabel}</span>
              <input
                type="text"
                maxLength={128}
                value={contentPropagator}
                disabled={locked || saving}
                placeholder={policy.identity.contentPropagator}
                onChange={(event) => {
                  setContentPropagator(event.target.value);
                  setFeedback(null);
                }}
                className="w-full rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60"
              />
            </label>
          </div>
        </details>

        {!locked && (dirty || saving || feedback) ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-edge-subtle pt-3">
            <Button
              type="button"
              variant="primary"
              disabled={!dirty || saving}
              onClick={() => void handleSave()}
              className="h-8 px-3 text-xs"
            >
              {saving ? <RefreshCw className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
              {saving ? t.saving : t.save}
            </Button>
            {feedback ? (
              <span className={feedback.kind === 'error' ? 'text-xs text-danger-fg' : 'text-xs text-success-fg'} role="status">
                {feedback.text}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsGroup>
  );
}

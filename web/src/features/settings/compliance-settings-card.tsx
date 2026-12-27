import { Lock, RefreshCw, ShieldCheck, Volume2 } from 'lucide-react';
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
import { settingsFormSectionClassName } from '@/features/settings/settings-form-section.utils';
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
      auto: '自动（按环境 / 平台区域解析）',
      off: '关闭（仅用于本地调试）',
      minimal: '精简（保留上游水印与轻量提示）',
      'cn-gb45438': '中国 GB 45438—2025（完整显隐式标识）',
    } as Record<ComplianceProfileId, string>,
    sources: {
      env_locked: '环境变量锁定',
      env: '环境变量覆盖',
      config: '配置文件',
      platform_region: '平台区域自动识别',
      default: '默认精简',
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
      auto: 'Auto (env lock or connected platform region)',
      off: 'Off (local development)',
      minimal: 'Minimal (upstream watermarks + subtle hints)',
      'cn-gb45438': 'China GB 45438-2025 (full explicit + implicit labeling)',
    } as Record<ComplianceProfileId, string>,
    sources: {
      env_locked: 'Environment locked',
      env: 'Environment override',
      config: 'xopc.json',
      platform_region: 'Platform region',
      default: 'Default fallback',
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
      <section className={settingsFormSectionClassName()} aria-busy="true">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-2 h-4 w-80 max-w-full" />
        <Skeleton className="mt-4 h-10 w-64 max-w-full rounded-lg" />
      </section>
    );
  }

  return (
    <section className={settingsFormSectionClassName()} aria-label={t.title}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
            <ShieldCheck className="size-4 shrink-0 text-accent-fg" strokeWidth={1.75} aria-hidden />
            <span>{t.title}</span>
          </h2>
          <p className="mt-1 text-xs leading-5 text-fg-muted">{t.description}</p>
        </div>
        <span className="shrink-0 rounded-full border border-edge bg-surface-inset px-2.5 py-0.5 text-[11px] font-medium text-fg-muted">
          {t.effectiveLabel}: <strong className="text-fg">{policy.profile}</strong> · {t.sources[policy.source]}
        </span>
      </div>

      {locked ? (
        <div
          role="note"
          className="mt-3 flex items-center gap-2 rounded-lg border border-edge bg-surface-inset px-3 py-2 text-xs text-fg-muted"
        >
          <Lock className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          <span>{t.lockedHint}</span>
        </div>
      ) : null}

      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,22rem)_1fr] sm:items-end">
        <div className="min-w-0 space-y-1.5">
          <label htmlFor="compliance-profile-select" className="block text-xs font-medium text-fg-muted">
            {t.profileLabel}
          </label>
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

        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
          <span className="rounded-md border border-edge bg-surface-inset px-2 py-1">
            {t.capabilities.mediaMeta}: <strong className="text-fg">{policy.media.embedImplicitMetadata}</strong>
          </span>
          <span className="rounded-md border border-edge bg-surface-inset px-2 py-1">
            {t.capabilities.shareBanner}: <strong className="text-fg">{policy.share.explicitBanner ? 'ON' : 'OFF'}</strong>
          </span>
          <span className="rounded-md border border-edge bg-surface-inset px-2 py-1">
            {t.capabilities.bgTag}: <strong className="text-fg">{policy.chat.backgroundNotificationTag ? 'ON' : 'OFF'}</strong>
          </span>
          <span className="rounded-md border border-edge bg-surface-inset px-2 py-1">
            {t.capabilities.voiceCue}: <strong className="text-fg">{policy.voice.audioOnlyCue}</strong>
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
              className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface-base px-2 py-1 text-[11px] font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
            >
              <Volume2 className="size-3 shrink-0" aria-hidden />
              <span>{playingCue ? t.previewingCue : t.previewCue}</span>
            </button>
          ) : null}
        </div>
      </div>

      <details className="mt-4 rounded-lg border border-edge-subtle bg-surface-inset/50 px-3 py-2.5">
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
              className="w-full rounded-lg border border-edge bg-surface-base px-2.5 py-1.5 text-xs text-fg outline-none focus:border-accent focus:ring-2 focus:ring-accent/25 disabled:opacity-60"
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
              className="w-full rounded-lg border border-edge bg-surface-base px-2.5 py-1.5 text-xs text-fg outline-none focus:border-accent focus:ring-2 focus:ring-accent/25 disabled:opacity-60"
            />
          </label>
        </div>
      </details>

      {!locked ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="primary"
            disabled={!dirty || saving}
            onClick={() => void handleSave()}
          >
            {saving ? <RefreshCw className="size-3.5 animate-spin" aria-hidden /> : null}
            {saving ? t.saving : t.save}
          </Button>
          {feedback ? (
            <span className={feedback.kind === 'error' ? 'text-xs text-danger-fg' : 'text-xs text-fg-muted'}>
              {feedback.text}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

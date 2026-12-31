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
  type ResolvedComplianceProfileId,
} from '@/features/compliance/compliance-api';
import { SettingsGroup } from '@/features/settings/settings-group';
import { useLocaleStore } from '@/stores/locale-store';

const PROFILE_COPY = {
  zh: {
    title: 'AIGC 内容标识与合规策略',
    description: '按合规要求统一控制对话提示、媒体显隐式元数据、公开分享声明与后台任务标。',
    profileLabel: '合规配置档',
    effectiveLabel: '当前生效',
    lockedHint: '当前策略已由部署环境变量（XOPC_COMPLIANCE_LOCKED）锁定，无法在控制台降级。',
    identityToggle: 'AIGC 身份标识（可选）',
    producerLabel: '生成服务提供者（ContentProducer）',
    propagatorLabel: '传播服务提供者（ContentPropagator）',
    saveIdentity: '保存身份标识',
    saving: '保存中…',
    saved: '已保存并热生效',
    profileNames: {
      off: '关闭',
      minimal: '精简',
      'cn-gb45438': '完整',
    } as Record<ResolvedComplianceProfileId, string>,
    options: {
      auto: '自动（本地默认关闭；Cloud 按区域匹配）',
      off: '关闭（不显示提醒与隐式元数据）',
      minimal: '精简（保留上游水印与轻量提示）',
      'cn-gb45438': '完整（全量显隐式标识）',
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
    description: 'Control chat notices, implicit media metadata, public share disclosures, and background task tags from one profile.',
    profileLabel: 'Compliance profile',
    effectiveLabel: 'Effective policy',
    lockedHint: 'Locked by deployment environment (XOPC_COMPLIANCE_LOCKED). Runtime changes are disabled.',
    identityToggle: 'AIGC identity fields (optional)',
    producerLabel: 'Content producer (ContentProducer)',
    propagatorLabel: 'Content propagator (ContentPropagator)',
    saveIdentity: 'Save identity fields',
    saving: 'Saving…',
    saved: 'Saved and applied live',
    profileNames: {
      off: 'Off',
      minimal: 'Minimal',
      'cn-gb45438': 'Full',
    } as Record<ResolvedComplianceProfileId, string>,
    options: {
      auto: 'Auto (off locally; Cloud selects by region)',
      off: 'Off (disable notices and implicit metadata)',
      minimal: 'Minimal (upstream watermarks + subtle hints)',
      'cn-gb45438': 'Full (explicit + implicit labeling)',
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

type FeedbackState = { kind: 'ok' | 'error'; text: string } | null;

export function ComplianceSettingsCard() {
  const language = useLocaleStore((s) => s.language);
  const t = language === 'zh' ? PROFILE_COPY.zh : PROFILE_COPY.en;
  const { compliance, policy, isLoading } = useComplianceConfig();

  const [profile, setProfile] = useState<ComplianceProfileId>('auto');
  const [contentProducer, setContentProducer] = useState('');
  const [contentPropagator, setContentPropagator] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [playingCue, setPlayingCue] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<FeedbackState>(null);
  const [identityFeedback, setIdentityFeedback] = useState<FeedbackState>(null);
  const syncedProfileRef = useRef<ComplianceProfileId | null>(null);
  const syncedIdentityKeyRef = useRef<string | null>(null);
  const cueAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    cueAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!compliance) return;
    if (syncedProfileRef.current === compliance.profile) return;
    syncedProfileRef.current = compliance.profile;
    setProfile(compliance.profile);
  }, [compliance?.profile]);

  useEffect(() => {
    if (!compliance) return;
    const identityKey = JSON.stringify([
      compliance.identity.contentProducer ?? '',
      compliance.identity.contentPropagator ?? '',
    ]);
    if (syncedIdentityKeyRef.current === identityKey) return;
    syncedIdentityKeyRef.current = identityKey;
    setContentProducer(compliance.identity.contentProducer ?? '');
    setContentPropagator(compliance.identity.contentPropagator ?? '');
  }, [compliance?.identity.contentProducer, compliance?.identity.contentPropagator]);

  useEffect(() => {
    if (profileFeedback?.kind !== 'ok') return;
    const timer = window.setTimeout(() => setProfileFeedback(null), 3000);
    return () => window.clearTimeout(timer);
  }, [profileFeedback]);

  useEffect(() => {
    if (identityFeedback?.kind !== 'ok') return;
    const timer = window.setTimeout(() => setIdentityFeedback(null), 3000);
    return () => window.clearTimeout(timer);
  }, [identityFeedback]);

  const locked = compliance?.locked === true;
  const identityDirty = Boolean(
    compliance && (
      contentProducer.trim() !== (compliance.identity.contentProducer ?? '')
      || contentPropagator.trim() !== (compliance.identity.contentPropagator ?? '')
    ),
  );

  const handleProfileChange = async (nextProfile: ComplianceProfileId) => {
    if (locked || savingProfile || nextProfile === profile) return;
    const previous = profile;
    setProfile(nextProfile);
    setSavingProfile(true);
    setProfileFeedback(null);
    try {
      await saveComplianceConfigPatch({ profile: nextProfile });
      syncedProfileRef.current = nextProfile;
      setProfileFeedback({ kind: 'ok', text: t.saved });
    } catch (err) {
      setProfile(previous);
      setProfileFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveIdentity = async () => {
    if (locked || savingIdentity || !identityDirty) return;
    setSavingIdentity(true);
    setIdentityFeedback(null);
    try {
      const nextProducer = contentProducer.trim();
      const nextPropagator = contentPropagator.trim();
      await saveComplianceConfigPatch({
        identity: {
          contentProducer: nextProducer || null,
          contentPropagator: nextPropagator || null,
        },
      });
      syncedIdentityKeyRef.current = JSON.stringify([nextProducer, nextPropagator]);
      setContentProducer(nextProducer);
      setContentPropagator(nextPropagator);
      setIdentityFeedback({ kind: 'ok', text: t.saved });
    } catch (err) {
      setIdentityFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingIdentity(false);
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
          {t.effectiveLabel}: <strong className="font-medium text-fg">{t.profileNames[policy.profile]}</strong> · {t.sources[policy.source]}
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

      <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <label htmlFor="compliance-profile-select" className="block text-sm font-medium text-fg">
            {t.profileLabel}
          </label>
          <p className="mt-0.5 text-xs leading-5 text-fg-muted">{t.description}</p>
        </div>
        <div className="w-full shrink-0 sm:w-72">
          <Select
            id="compliance-profile-select"
            value={profile}
            disabled={locked || savingProfile}
            onChange={(event) => {
              void handleProfileChange(event.target.value as ComplianceProfileId);
            }}
          >
            <SelectOption value="auto">{t.options.auto}</SelectOption>
            <SelectOption value="minimal">{t.options.minimal}</SelectOption>
            <SelectOption value="cn-gb45438">{t.options['cn-gb45438']}</SelectOption>
            <SelectOption value="off">{t.options.off}</SelectOption>
          </Select>
          {savingProfile || profileFeedback ? (
            <p
              className={
                savingProfile
                  ? 'mt-1.5 text-xs text-fg-muted'
                  : profileFeedback?.kind === 'error'
                    ? 'mt-1.5 text-xs text-danger-fg'
                    : 'mt-1.5 text-xs text-success-fg'
              }
              role={profileFeedback?.kind === 'error' ? 'alert' : 'status'}
            >
              {savingProfile ? t.saving : profileFeedback?.text}
            </p>
          ) : null}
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
                disabled={locked || savingIdentity}
                placeholder={policy.identity.contentProducer}
                onChange={(event) => {
                  setContentProducer(event.target.value);
                  setIdentityFeedback(null);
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
                disabled={locked || savingIdentity}
                placeholder={policy.identity.contentPropagator}
                onChange={(event) => {
                  setContentPropagator(event.target.value);
                  setIdentityFeedback(null);
                }}
                className="w-full rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-xs text-fg focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60"
              />
            </label>
          </div>
          {!locked && (identityDirty || savingIdentity || identityFeedback) ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {identityDirty || savingIdentity ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={!identityDirty || savingIdentity}
                  onClick={() => void handleSaveIdentity()}
                  className="h-8 px-3 text-xs"
                >
                  {savingIdentity ? <RefreshCw className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                  {savingIdentity ? t.saving : t.saveIdentity}
                </Button>
              ) : null}
              {identityFeedback ? (
                <span
                  className={identityFeedback.kind === 'error' ? 'text-xs text-danger-fg' : 'text-xs text-success-fg'}
                  role={identityFeedback.kind === 'error' ? 'alert' : 'status'}
                >
                  {identityFeedback.text}
                </span>
              ) : null}
            </div>
          ) : null}
        </details>
      </div>
    </SettingsGroup>
  );
}

import {
  AppWindow,
  Check,
  ChevronDown,
  Cloud,
  Clock,
  Copy,
  FileText,
  FolderOpen,
  History,
  Loader2,
  Plus,
  RefreshCw,
  MessageSquare,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useCallback, useMemo, useReducer, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { uiPatchReducer } from '@/lib/settings-form-draft';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { SettingsFormSection } from '@/features/settings/settings-form-section';
import { OAuthProviderConnect } from '@/features/settings/models-hub/oauth-provider-connect';
import {
  SettingsPageFrame,
  SettingsPageHeader,
  SettingsTabPanel,
} from '@/features/settings/settings-page-layout';
import {
  cleanExpiredShares,
  createAutoShare,
  createHostedStaticSite,
  createShare,
  extendShare,
  fetchHostedPublications,
  fetchHostedPublicationRevisions,
  fetchShares,
  refreshHostedStaticSite,
  renewHostedPublication,
  revokeHostedPublication,
  rollbackHostedPublication,
  revokeShare,
  type CreateShareParams,
  type HostedPublicationItem,
  type ShareDeliveryMode,
  type ShareItem,
} from '@/features/shares/shares-api';
import {
  ReachabilityHint,
  ShareLinkDialog,
  ShareUrlCopyRows,
  type ShareLinkResult,
} from '@/features/shares/share-link-dialog';
import { SharePolicySection } from '@/features/shares/share-policy-section';
import { WorkspacePathPickerDialog } from '@/features/shares/workspace-path-picker';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { messages } from '@/i18n/messages';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { Select, SelectOption } from '@/components/ui/popover-select';

// ── Tab plumbing ──────────────────────────────────────────────────────────────

type SharesTabId = 'shares' | 'policy';
const SHARES_TABS: readonly SharesTabId[] = ['shares', 'policy'] as const;

function parseSharesTab(raw: string | null | undefined): SharesTabId {
  const id = (raw ?? '').trim();
  return SHARES_TABS.includes(id as SharesTabId) ? (id as SharesTabId) : 'shares';
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatRelativeTime(isoDate: string, language: string): string {
  const diff = new Date(isoDate).getTime() - Date.now();
  const absDiff = Math.abs(diff);
  const isPast = diff < 0;

  if (absDiff < 60_000) return language === 'zh' ? '刚刚' : 'just now';
  const minutes = Math.floor(absDiff / 60_000);
  if (minutes < 60) {
    const label = language === 'zh' ? `${minutes} 分钟` : `${minutes}m`;
    return isPast ? (language === 'zh' ? `${label}前` : `${label} ago`) : label;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const label = language === 'zh' ? `${hours} 小时` : `${hours}h`;
    return isPast ? (language === 'zh' ? `${label}前` : `${label} ago`) : label;
  }
  const days = Math.floor(hours / 24);
  const label = language === 'zh' ? `${days} 天` : `${days}d`;
  return isPast ? (language === 'zh' ? `${label}前` : `${label} ago`) : label;
}

const TTL_OPTIONS = [
  { value: 3_600_000, key: '1h' },
  { value: 21_600_000, key: '6h' },
  { value: 86_400_000, key: '24h' },
  { value: 259_200_000, key: '3d' },
  { value: 604_800_000, key: '7d' },
  { value: 2_592_000_000, key: '30d' },
] as const;

// ── Main Panel ────────────────────────────────────────────────────────────────

export function SharesSettingsPanel() {
  const language = useLocaleStore((s) => s.language);
  const t = messages(language).sharesSettings;
  const token = useGatewayStore((st) => st.conversationId);
  const hasToken = Boolean(token);
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseSharesTab(searchParams.get('tab'));

  const setActiveTab = useCallback(
    (tab: SharesTabId) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (tab === 'shares') next.delete('tab');
          else next.set('tab', tab);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  if (!hasToken) {
    return (
      <SettingsPageFrame gap="gap-3" padding="px-3 py-8 sm:px-5 xl:px-6">
        <p className="text-sm text-fg-muted">{t.needToken}</p>
      </SettingsPageFrame>
    );
  }

  const tabLabels: Record<SharesTabId, string> = {
    shares: t.tabShares,
    policy: t.tabPolicy,
  };
  const tabItems: PageTabItem<SharesTabId>[] = SHARES_TABS.map((tab) => ({
    id: tab,
    label: tabLabels[tab],
  }));

  return (
    <SettingsPageFrame>
      <SettingsPageHeader title={t.title} />

      <PageTabs
        items={tabItems}
        activeTab={activeTab}
        onChange={setActiveTab}
        ariaLabel={t.tabsAria}
        tabIdPrefix="shares-tab"
        panelIdPrefix="shares-panel"
      />

      <SettingsTabPanel
        id={activeTab}
        activeTab={activeTab}
        tabIdPrefix="shares-tab"
        panelIdPrefix="shares-panel"
        showHeading={false}
      >
          {activeTab === 'shares' ? (
            <SharesManageTab t={t} language={language} />
          ) : (
            <SharePolicySection hasToken={hasToken} />
          )}
      </SettingsTabPanel>
    </SettingsPageFrame>
  );
}

function SharesManageTab({
  t,
  language,
}: {
  t: ReturnType<typeof messages>['sharesSettings'];
  language: 'en' | 'zh';
}) {
  const cloudMode = isCloudModeEnabled();
  const {
    data,
    error,
    isLoading,
    mutate,
  } = useSWR(cloudMode ? null : 'shares-list', fetchShares, { refreshInterval: 30_000 });
  const hosted = useSWR('hosted-publications-list', fetchHostedPublications, { refreshInterval: 30_000 });

  const shares = data?.payload?.shares ?? [];
  const [showExpired, setShowExpired] = useState(false);

  const filteredShares = useMemo(() => {
    if (showExpired) return shares;
    return shares.filter((s) => !s.expired && !s.revoked);
  }, [shares, showExpired]);

  const activeCount = useMemo(() => shares.filter((s) => !s.expired && !s.revoked).length, [shares]);
  const expiredCount = useMemo(() => shares.filter((s) => s.expired || s.revoked).length, [shares]);

  return (
    <div className="flex flex-col gap-6">
      <CreateShareSection
        t={t}
        cloudMode={cloudMode}
        onCreated={() => {
          void hosted.mutate();
          if (!cloudMode) void mutate();
        }}
      />
      <HostedStaticSiteSection
        language={language}
        connected={hosted.data?.connected === true}
        publishingAllowed={hosted.data?.publishingAllowed === true}
        onCreated={() => void hosted.mutate()}
      />

      <HostedPublicationsSection
        data={hosted.data}
        error={hosted.error}
        isLoading={hosted.isLoading}
        language={language}
        t={t}
        onChanged={() => void hosted.mutate()}
      />

      {!cloudMode ? (
        <SettingsFormSection>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-fg">
              {showExpired ? t.allSharesTitle : t.listTitle}
              {activeCount > 0 && (
                <span className="ml-2 text-xs font-normal text-fg-muted">({activeCount})</span>
              )}
            </h2>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                className="px-2 py-1"
                onClick={() => void mutate()}
                disabled={isLoading}
              >
                <RefreshCw className={cn('size-3.5', isLoading && 'animate-spin')} />
              </Button>
              {expiredCount > 0 && (
                <button
                  type="button"
                  className="text-xs text-accent hover:underline"
                  onClick={() => setShowExpired((v) => !v)}
                >
                  {showExpired ? t.hideExpired : t.showExpired}
                </button>
              )}
            </div>
          </div>

          {isLoading && !data ? (
            <div className="grid gap-2" aria-busy="true">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="rounded-lg bg-surface-base/55 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="mt-2 h-3 w-1/2" />
                    </div>
                    <Skeleton className="h-7 w-20 rounded-md" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="flex items-center gap-2 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-fg" role="alert">
              <span>{t.error}</span>
              <Button type="button" variant="ghost" className="px-2 py-1 text-xs" onClick={() => void mutate()}>
                {t.retry}
              </Button>
            </div>
          ) : filteredShares.length === 0 ? (
            <p className="text-sm text-fg-muted">{t.emptyState}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {filteredShares.map((share) => (
                <ShareRow
                  key={share.id}
                  share={share}
                  t={t}
                  language={language}
                  onRevoked={() => void mutate()}
                  onExtended={() => void mutate()}
                />
              ))}
            </div>
          )}

          {expiredCount > 0 && showExpired && (
            <CleanExpiredButton t={t} onCleaned={() => void mutate()} />
          )}
        </SettingsFormSection>
      ) : null}
    </div>
  );
}

function HostedStaticSiteSection({ language, connected, publishingAllowed, onCreated }: {
  language: 'en' | 'zh';
  connected: boolean;
  publishingAllowed: boolean;
  onCreated: () => void;
}) {
  const zh = language === 'zh';
  const [path, setPath] = useState('');
  const [agentId, setAgentId] = useState('');
  const [isDirectory, setIsDirectory] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [ttlMs, setTtlMs] = useState(604_800_000);
  const [publishing, setPublishing] = useState(false);
  const [result, setResult] = useState<{ shareUrl: string; fileCount: number; totalBytes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const publish = async () => {
    if (!path.trim()) return;
    setPublishing(true);
    setError(null);
    try {
      const publication = await createHostedStaticSite({
        path: path.trim(),
        title: title.trim() || undefined,
        ttlMs,
        spaFallback: true,
        ...(agentId ? { agentId } : {}),
      });
      setResult(publication);
      onCreated();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPublishing(false);
    }
  };

  return (
    <SettingsFormSection>
      <div className="flex items-start gap-3">
        <Cloud className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-fg">{zh ? '发布静态网站' : 'Publish static website'}</h2>
          <p className="mt-1 text-xs text-fg-muted">
            {zh ? '把工作区内的 HTML 文件，或包含 index.html 的网站目录，发布到隔离的托管域名。' : 'Publish an HTML file or a website directory containing index.html to the isolated hosted origin.'}
          </p>
          {connected && !publishingAllowed ? (
            <p className="mt-3 rounded-md bg-warning-soft px-3 py-2 text-xs text-warning">
              {zh ? '管理员已暂停你的公网分享能力。已有远端链接当前不可访问；你仍可在下方撤销它们。' : 'An administrator has paused public sharing for your account. Existing hosted links are unavailable, but you can still revoke them below.'}
            </p>
          ) : null}
          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_12rem]">
            <div className="flex min-w-0 items-center gap-2">
              <input
                value={path}
                onChange={(event) => {
                  setPath(event.target.value);
                  setIsDirectory(false);
                  setResult(null);
                }}
                placeholder={zh ? '选择 HTML 文件或网站目录' : 'Select an HTML file or website directory'}
                className="h-9 min-w-0 flex-1 rounded-md border border-edge bg-surface-panel px-3 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
              />
              <Button type="button" variant="ghost" className="shrink-0" onClick={() => setPickerOpen(true)}>
                {path && !isDirectory ? <FileText className="size-4" /> : <FolderOpen className="size-4" />}
                {path ? (zh ? '更换' : 'Change') : (zh ? '选择' : 'Browse')}
              </Button>
            </div>
            <Select value={String(ttlMs)} onChange={(event) => setTtlMs(Number(event.target.value))}>
              <SelectOption value="86400000">{zh ? '24 小时' : '24 hours'}</SelectOption>
              <SelectOption value="604800000">{zh ? '7 天' : '7 days'}</SelectOption>
              <SelectOption value="2592000000">{zh ? '30 天' : '30 days'}</SelectOption>
            </Select>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={zh ? '网站标题（可选）' : 'Site title (optional)'}
              className="h-9 rounded-md border border-edge bg-surface-panel px-3 text-sm text-fg outline-none focus:border-accent sm:col-span-2"
            />
          </div>
          <div className="mt-3 flex items-center gap-3">
            <Button type="button" variant="secondary" onClick={() => void publish()} disabled={!path.trim() || publishing || !connected || !publishingAllowed}>
              {publishing ? <Loader2 className="size-4 animate-spin" /> : <Cloud className="size-4" />}
              {publishing ? (zh ? '发布中…' : 'Publishing…') : (zh ? '发布网站' : 'Publish site')}
            </Button>
            {result ? (
              <button type="button" className="min-w-0 truncate text-xs text-accent hover:underline" onClick={() => void copyTextToClipboard(result.shareUrl)}>
                {result.shareUrl} · {result.fileCount} {zh ? '个文件' : 'files'} · {formatFileSize(result.totalBytes)}
              </button>
            ) : null}
          </div>
          {error ? <p className="mt-3 text-xs text-danger">{error}</p> : null}
        </div>
      </div>
      <WorkspacePathPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        initialPath={path || undefined}
        agentId={agentId || undefined}
        selectKind="any"
        onConfirm={(picked) => {
          setPath(picked.path);
          setAgentId(picked.agentId);
          setIsDirectory(picked.isDirectory);
          setResult(null);
          setError(null);
        }}
      />
    </SettingsFormSection>
  );
}

function HostedPublicationsSection({
  data,
  error,
  isLoading,
  language,
  t,
  onChanged,
}: {
  data: { connected: boolean; publishingAllowed: boolean; publications: HostedPublicationItem[] } | undefined;
  error: unknown;
  isLoading: boolean;
  language: 'en' | 'zh';
  t: ReturnType<typeof messages>['sharesSettings'];
  onChanged: () => void;
}) {
  return (
    <SettingsFormSection>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
            <Cloud className="size-4 text-accent" aria-hidden />
            {t.hostedTitle}
          </h2>
          <p className="mt-1 text-xs text-fg-muted">{t.hostedHint}</p>
        </div>
      </div>

      {isLoading && !data ? (
        <div className="grid gap-2" aria-busy="true">
          {Array.from({ length: 2 }).map((_, index) => (
            <div key={index} className="rounded-lg bg-surface-base/55 p-3">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="mt-2 h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : error ? (
        <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-fg" role="alert">{t.error}</p>
      ) : !data?.connected ? (
        <div className="space-y-3">
          <p className="text-sm text-fg-muted">
            {isCloudModeEnabled()
              ? (language === 'zh' ? '云端托管分享由当前 XOPC Cloud 会话自动授权，如暂不可用请刷新页面重试。' : 'Hosted sharing is authenticated automatically by your XOPC Cloud session. Refresh to retry if unavailable.')
              : t.hostedDisconnected}
          </p>
          {!isCloudModeEnabled() ? (
            <OAuthProviderConnect
              providerId="xopc-share"
              displayName="XOPC Hosted Share"
              connected={false}
              onConnected={onChanged}
            />
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          {!data.publishingAllowed ? (
            <p className="rounded-md bg-warning-soft px-3 py-2 text-xs text-warning">
              {language === 'zh' ? '管理员已暂停公网分享。已有托管链接当前不可访问，也不能更新；撤销操作仍然可用。' : 'An administrator has paused public sharing. Existing hosted links are unavailable and cannot be updated; revocation remains available.'}
            </p>
          ) : null}
          {data.publications.length === 0 ? (
            <p className="text-sm text-fg-muted">{t.hostedEmpty}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {data.publications.map((publication) => (
                <HostedPublicationRow
                  key={publication.id}
                  publication={publication}
                  language={language}
                  t={t}
                  publishingAllowed={data.publishingAllowed}
                  onChanged={onChanged}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </SettingsFormSection>
  );
}

function HostedPublicationRow({
  publication,
  language,
  t,
  publishingAllowed,
  onChanged,
}: {
  publication: HostedPublicationItem;
  language: 'en' | 'zh';
  t: ReturnType<typeof messages>['sharesSettings'];
  publishingAllowed: boolean;
  onChanged: () => void;
}) {
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const expired = Date.now() >= new Date(publication.expiresAt).getTime();
  const suspended = publication.status === 'suspended';
  const active = publication.status === 'active' && !expired;
  const status = publication.status === 'revoked'
    ? t.statusRevoked
    : suspended
      ? t.statusSuspended
      : expired ? t.statusExpired : publication.status === 'staging'
        ? (language === 'zh' ? '准备中' : 'Staging')
        : t.statusActive;
  const PublicationIcon = publication.kind === 'note_document' ? StickyNote
    : publication.kind === 'static_site' ? Cloud
      : publication.kind === 'file_artifact' ? FileText
        : publication.kind === 'living_space' ? AppWindow
          : MessageSquare;
  const kindLabel = publication.kind === 'note_document'
    ? (language === 'zh' ? '笔记文档' : 'Note document')
    : publication.kind === 'static_site'
      ? (language === 'zh' ? '静态网站' : 'Static website')
      : publication.kind === 'file_artifact'
        ? (language === 'zh' ? '文件' : 'File')
        : publication.kind === 'living_space'
          ? (language === 'zh' ? '活跃空间' : 'Living space')
          : (language === 'zh' ? '会话快照' : 'Conversation snapshot');

  const copyLink = useCallback(async () => {
    if (!publication.shareUrl) return;
    if (await copyTextToClipboard(publication.shareUrl)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    }
  }, [publication.shareUrl]);

  const revoke = useCallback(async () => {
    setRevokeOpen(false);
    setRevoking(true);
    try {
      await revokeHostedPublication(publication.id);
      onChanged();
    } catch {
      // Keep the publication visible when the remote revoke fails.
    } finally {
      setRevoking(false);
    }
  }, [publication.id, onChanged]);

  const rollback = useCallback(async () => {
    if (!publication.revision || publication.revision <= 1) return;
    setRollingBack(true);
    try {
      const revisions = await fetchHostedPublicationRevisions(publication.id);
      const target = revisions.find((item) => item.revision < publication.revision!);
      if (!target) return;
      await rollbackHostedPublication(publication.id, publication.revision, target.revision);
      onChanged();
    } catch {
      // Keep the current revision visible when rollback fails.
    } finally {
      setRollingBack(false);
    }
  }, [publication.id, publication.revision, onChanged]);

  const refreshSite = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshHostedStaticSite(publication.id);
      onChanged();
    } catch {
      // Keep the current revision visible when publishing the update fails.
    } finally {
      setRefreshing(false);
    }
  }, [publication.id, onChanged]);

  const renew = useCallback(async () => {
    setRenewing(true);
    try {
      await renewHostedPublication(publication.id, 86_400_000);
      onChanged();
    } catch {
      // Keep current expiry when renew fails.
    } finally {
      setRenewing(false);
    }
  }, [publication.id, onChanged]);

  return (
    <>
      <div className="rounded-lg bg-surface-base/55 px-3 py-2.5">
        <div className="flex items-start gap-3">
          <PublicationIcon className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium text-fg">{publication.title}</span>
              <span className={cn('text-xs font-medium', active ? 'text-success-fg' : suspended ? 'text-danger-fg' : 'text-fg-subtle')}>{status}</span>
            </div>
            <p className="mt-0.5 text-xs text-fg-subtle">
              {kindLabel} · {t.hostedRevision} {publication.revision ?? '—'} · {publication.managedFromThisDevice ? t.hostedThisDevice : t.hostedOtherDevice}
            </p>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted">
              <span>{language === 'zh' ? '浏览' : 'Views'}: {publication.viewCount}{publication.maxViews !== null ? ` / ${publication.maxViews}` : ''}</span>
              <span>{expired ? t.statusExpired : formatRelativeTime(publication.expiresAt, language)}</span>
              {publication.description ? <span className="italic">{publication.description}</span> : null}
            </div>
          </div>
          {active ? (
            <div className="flex shrink-0 items-center gap-1">
              {publication.shareUrl ? (
                <Button type="button" variant="ghost" className="px-2 py-1" disabled={!publishingAllowed} title={t.copyUrl} onClick={() => void copyLink()}>
                  {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                </Button>
              ) : null}
              {(publication.revision ?? 0) > 1 ? (
                <Button type="button" variant="ghost" className="px-2 py-1" disabled={rollingBack || !publishingAllowed} onClick={() => void rollback()} title={language === 'zh' ? '回滚上一版本' : 'Roll back one revision'}>
                  {rollingBack ? <Loader2 className="size-3.5 animate-spin" /> : <History className="size-3.5" />}
                </Button>
              ) : null}
              {publication.kind === 'static_site' && publication.managedFromThisDevice ? (
                <Button type="button" variant="ghost" className="px-2 py-1" disabled={refreshing || !publishingAllowed} onClick={() => void refreshSite()} title={language === 'zh' ? '发布工作区中的最新版本' : 'Publish latest workspace version'}>
                  <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                className="px-2 py-1"
                disabled={renewing || !publishingAllowed}
                onClick={() => void renew()}
                title={t.renew}
              >
                {renewing ? <Loader2 className="size-3.5 animate-spin" /> : <Clock className="size-3.5" />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="px-2 py-1 text-danger-fg hover:text-danger-fg"
                disabled={revoking}
                onClick={() => setRevokeOpen(true)}
              >
                {revoking ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={revokeOpen}
        title={t.revokeConfirmTitle}
        description={t.revokeConfirmBody}
        confirmLabel={t.revokeConfirmLabel}
        cancelLabel={t.cancel}
        destructive
        onConfirm={() => void revoke()}
        onCancel={() => setRevokeOpen(false)}
      />
    </>
  );
}

// ── Create Section ────────────────────────────────────────────────────────────

type CreateShareUi = {
  expanded: boolean;
  path: string;
  isDirectory: boolean;
  agentId: string;
  delivery: ShareDeliveryMode;
  ttlMs: number;
  maxViews: number | null;
  description: string;
  directoryMode: 'browse' | 'zip-only';
  creating: boolean;
  result: ShareLinkResult | null;
  errorMsg: string | null;
  resultDialogOpen: boolean;
  pickerOpen: boolean;
};

const initialCreateShareUi: CreateShareUi = {
  expanded: true,
  path: '',
  isDirectory: false,
  agentId: '',
  delivery: 'hosted',
  ttlMs: 86_400_000,
  maxViews: null,
  description: '',
  directoryMode: 'browse',
  creating: false,
  result: null,
  errorMsg: null,
  resultDialogOpen: false,
  pickerOpen: false,
};

function CreateShareSection({
  t,
  cloudMode,
  onCreated,
}: {
  t: ReturnType<typeof messages>['sharesSettings'];
  cloudMode: boolean;
  onCreated: () => void;
}) {
  const [ui, dispatch] = useReducer(uiPatchReducer<CreateShareUi>, initialCreateShareUi);
  const {
    expanded,
    path,
    isDirectory,
    agentId,
    delivery,
    ttlMs,
    maxViews,
    description,
    directoryMode,
    creating,
    result,
    errorMsg,
    resultDialogOpen,
    pickerOpen,
  } = ui;

  const handleCreate = useCallback(async () => {
    if (!path.trim()) return;
    dispatch({ type: 'patch', patch: { creating: true, errorMsg: null, result: null } });
    try {
      const effectiveDelivery: ShareDeliveryMode = cloudMode
        ? 'hosted'
        : isDirectory
          ? 'private_local'
          : delivery;
      if (effectiveDelivery === 'hosted') {
        const autoRes = await createAutoShare({
          path: path.trim(),
          ttlMs,
          maxViews,
          description: description.trim() || undefined,
          ...(agentId ? { agentId } : {}),
          delivery: 'hosted',
        });
        const share = autoRes.payload.share;
        const normalized: ShareLinkResult = {
          id: share.id,
          token: '',
          kind: share.kind,
          delivery: share.delivery,
          shareUrl: share.shareUrl,
          lanUrl: share.lanUrl,
          reachability: share.reachability,
          reachabilityHint: share.reachabilityHint,
          expiresAt: share.expiresAt,
          maxViews: share.maxViews,
          fileName: share.title,
          fileSize: 0,
          directory: null,
        };
        dispatch({ type: 'patch', patch: { result: normalized, resultDialogOpen: true } });
      } else {
        const params: CreateShareParams = {
          path: path.trim(),
          ttlMs,
          maxViews,
          description: description.trim() || undefined,
          ...(agentId ? { agentId } : {}),
          ...(isDirectory ? { kind: 'directory', directoryMode } : {}),
        };
        const res = await createShare(params);
        dispatch({ type: 'patch', patch: { result: res.payload, resultDialogOpen: true } });
      }
      onCreated();
    } catch (err) {
      dispatch({
        type: 'patch',
        patch: { errorMsg: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      dispatch({ type: 'patch', patch: { creating: false } });
    }
  }, [path, isDirectory, agentId, cloudMode, delivery, ttlMs, maxViews, description, directoryMode, onCreated]);

  const resetForm = useCallback(() => {
    dispatch({
      type: 'patch',
      patch: {
        path: '',
        isDirectory: false,
        agentId: '',
        description: '',
        maxViews: null,
        ttlMs: 86_400_000,
        directoryMode: 'browse',
        result: null,
        errorMsg: null,
      },
    });
  }, []);

  if (!expanded) {
    return (
      <Button type="button" onClick={() => dispatch({ type: 'patch', patch: { expanded: true } })} className="self-start">
        <Plus className="size-4" />
        {t.createTitle}
      </Button>
    );
  }

  return (
    <SettingsFormSection>
      <h2 className="mb-1 text-sm font-semibold text-fg">{t.createTitle}</h2>
      <p className="mb-4 text-xs text-fg-muted">{t.createHint}</p>

      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-fg">{t.pathLabel}</span>
          <div className="flex items-center gap-2">
            <div
              className={cn(
                'flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm',
                path ? 'text-fg' : 'text-fg-subtle',
              )}
            >
              {path ? (
                <>
                  <span aria-hidden>{isDirectory ? '📁' : '📄'}</span>
                  <span className="min-w-0 flex-1 truncate" title={path}>
                    {path}
                  </span>
                </>
              ) : (
                <span className="truncate">{t.pathPlaceholder}</span>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              onClick={() => dispatch({ type: 'patch', patch: { pickerOpen: true } })}
            >
              <FileText className="size-4" />
              {path ? t.pathBrowseChange : t.pathBrowse}
            </Button>
          </div>
        </div>

        {!cloudMode && !isDirectory ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg">{t.deliveryLabel}</span>
            <Select
              className="rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-accent"
              value={delivery}
              onChange={(e) =>
                dispatch({
                  type: 'patch',
                  patch: { delivery: e.target.value === 'private_local' ? 'private_local' : 'hosted' },
                })
              }
            >
              <SelectOption value="hosted">{t.deliveryHosted}</SelectOption>
              <SelectOption value="private_local">{t.deliveryPrivateLocal}</SelectOption>
            </Select>
          </label>
        ) : null}

        {!cloudMode && isDirectory ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg">{t.directoryModeLabel}</span>
            <Select
              className="rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-accent"
              value={directoryMode}
              onChange={(e) =>
                dispatch({
                  type: 'patch',
                  patch: { directoryMode: e.target.value === 'zip-only' ? 'zip-only' : 'browse' },
                })
              }
            >
              <SelectOption value="browse">{t.directoryModeBrowse}</SelectOption>
              <SelectOption value="zip-only">{t.directoryModeZipOnly}</SelectOption>
            </Select>
          </label>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg">{t.ttlLabel}</span>
            <Select
              className="rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-accent"
              value={ttlMs}
              onChange={(e) => dispatch({ type: 'patch', patch: { ttlMs: Number(e.target.value) } })}
            >
              {TTL_OPTIONS.map((opt) => (
                <SelectOption key={opt.key} value={opt.value}>
                  {t.ttlOptions[opt.key]}
                </SelectOption>
              ))}
            </Select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg">{t.maxViewsLabel}</span>
            <Select
              className="rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-accent"
              value={maxViews ?? 'unlimited'}
              onChange={(e) =>
                dispatch({
                  type: 'patch',
                  patch: {
                    maxViews: e.target.value === 'unlimited' ? null : Number(e.target.value),
                  },
                })
              }
            >
              <SelectOption value="unlimited">{t.maxViewsUnlimited}</SelectOption>
              <SelectOption value="1">1</SelectOption>
              <SelectOption value="5">5</SelectOption>
              <SelectOption value="10">10</SelectOption>
              <SelectOption value="50">50</SelectOption>
              <SelectOption value="100">100</SelectOption>
            </Select>
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-fg">{t.descriptionLabel}</span>
          <input
            type="text"
            className="rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-2 focus:ring-accent"
            placeholder={t.descriptionPlaceholder}
            value={description}
            onChange={(e) => dispatch({ type: 'patch', patch: { description: e.target.value } })}
          />
        </label>

        <div className="flex items-center gap-2 pt-1">
          <Button type="button" disabled={creating || !path.trim()} onClick={() => void handleCreate()}>
            {creating ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            {creating ? t.creating : t.createButton}
          </Button>
          <Button type="button" variant="ghost" onClick={() => { resetForm(); dispatch({ type: 'patch', patch: { expanded: false } }); }}>
            {t.cancel}
          </Button>
        </div>

        {errorMsg && <p className="text-sm text-red-600 dark:text-red-400">{errorMsg}</p>}
      </div>

      <ShareLinkDialog
        open={resultDialogOpen}
        onOpenChange={(open) => {
          dispatch({ type: 'patch', patch: { resultDialogOpen: open, ...(open ? {} : { result: null }) } });
        }}
        result={result}
      />

      <WorkspacePathPickerDialog
        open={pickerOpen}
        onOpenChange={(open) => dispatch({ type: 'patch', patch: { pickerOpen: open } })}
        initialPath={path || undefined}
        selectKind={cloudMode ? 'file' : 'any'}
        onConfirm={(picked) =>
          dispatch({
            type: 'patch',
            patch: {
              path: picked.path,
              isDirectory: picked.isDirectory,
              agentId: picked.agentId,
              directoryMode: 'browse',
            },
          })
        }
      />
    </SettingsFormSection>
  );
}

// ── Share Row ─────────────────────────────────────────────────────────────────

type ShareRowUi = {
  revokeOpen: boolean;
  revoking: boolean;
  linksOpen: boolean;
  urlCopied: boolean;
  copyFailed: boolean;
  extending: boolean;
};

const initialShareRowUi: ShareRowUi = {
  revokeOpen: false,
  revoking: false,
  linksOpen: false,
  urlCopied: false,
  copyFailed: false,
  extending: false,
};

function ShareRow({
  share,
  t,
  language,
  onRevoked,
  onExtended,
}: {
  share: ShareItem;
  t: ReturnType<typeof messages>['sharesSettings'];
  language: string;
  onRevoked: () => void;
  onExtended: () => void;
}) {
  const [ui, dispatch] = useReducer(uiPatchReducer<ShareRowUi>, initialShareRowUi);
  const { revokeOpen, revoking, linksOpen, urlCopied, copyFailed, extending } = ui;

  const isActive = !share.expired && !share.revoked;
  const statusLabel = share.revoked ? t.statusRevoked : share.expired ? t.statusExpired : t.statusActive;
  const statusColor = share.revoked
    ? 'text-red-600 dark:text-red-400'
    : share.expired
      ? 'text-fg-subtle'
      : 'text-emerald-600 dark:text-emerald-400';

  const handleRevoke = useCallback(async () => {
    dispatch({ type: 'patch', patch: { revokeOpen: false, revoking: true } });
    try {
      await revokeShare(share.id);
      onRevoked();
    } catch {
      /* silent */
    } finally {
      dispatch({ type: 'patch', patch: { revoking: false } });
    }
  }, [share.id, onRevoked]);

  const handleCopy = useCallback(async () => {
    dispatch({ type: 'patch', patch: { linksOpen: true, copyFailed: false } });
    const ok = await copyTextToClipboard(share.shareUrl);
    if (!ok) {
      dispatch({ type: 'patch', patch: { copyFailed: true } });
      window.setTimeout(() => dispatch({ type: 'patch', patch: { copyFailed: false } }), 2500);
      return;
    }
    dispatch({ type: 'patch', patch: { urlCopied: true } });
    window.setTimeout(() => dispatch({ type: 'patch', patch: { urlCopied: false } }), 2000);
  }, [share.shareUrl]);

  const handleExtend = useCallback(async () => {
    dispatch({ type: 'patch', patch: { extending: true } });
    try {
      await extendShare(share.id, 86_400_000);
      onExtended();
    } catch {
      /* silent */
    } finally {
      dispatch({ type: 'patch', patch: { extending: false } });
    }
  }, [share.id, onExtended]);

  const linksPanelId = `share-links-${share.id}`;

  return (
    <>
      <div className="rounded-lg bg-surface-panel/80 px-3 py-2.5 shadow-surface">
        <div className="flex items-start gap-3">
          <button
            type="button"
            className={cn(
              'flex min-w-0 flex-1 items-start gap-3 rounded-md text-left',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            )}
            aria-expanded={linksOpen}
            aria-controls={linksPanelId}
            onClick={() => dispatch({ type: 'patch', patch: { linksOpen: !linksOpen } })}
          >
            <ChevronDown
              className={cn(
                'mt-0.5 size-4 shrink-0 text-fg-muted transition-transform',
                linksOpen ? 'rotate-0' : '-rotate-90',
              )}
              aria-hidden
            />
            {share.kind === 'directory'
              ? <FolderOpen className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />
              : <FileText className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden />}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium text-fg">{share.fileName}</span>
                <span className={cn('text-xs font-medium', statusColor)}>{statusLabel}</span>
              </div>
              <p className="truncate text-xs text-fg-subtle">{share.workspaceRelativePath}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                <span>{formatFileSize(share.fileSize)}</span>
                <span className="flex items-center gap-1">
                  <Clock className="size-3" />
                  {share.expired
                    ? (language === 'zh' ? '已过期' : 'expired')
                    : formatRelativeTime(share.expiresAt, language)}
                </span>
                <span>
                  {t.views}: {share.downloadCount}
                  {share.maxViews !== null && ` ${t.viewsOf} ${share.maxViews}`}
                </span>
                {share.description && (
                  <span className="italic text-fg-subtle">{share.description}</span>
                )}
              </div>
            </div>
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {isActive && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  className="px-2 py-1"
                  title={t.copyUrl}
                  onClick={() => void handleCopy()}
                >
                  {urlCopied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="px-2 py-1"
                  onClick={() => void handleExtend()}
                  disabled={extending}
                  title={t.extend}
                >
                  {extending ? <Loader2 className="size-3.5 animate-spin" /> : <Clock className="size-3.5" />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="px-2 py-1 text-danger-fg hover:text-danger-fg"
                  onClick={() => dispatch({ type: 'patch', patch: { revokeOpen: true } })}
                  disabled={revoking}
                >
                  {revoking ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                </Button>
              </>
            )}
          </div>
        </div>
        {isActive && linksOpen ? (
          <div
            id={linksPanelId}
            className="mt-3 bg-surface-base/45 py-3 pl-7 pr-3"
          >
            <ShareUrlCopyRows
              shareUrl={share.shareUrl}
              lanUrl={share.lanUrl}
              reachability={share.reachability}
              compact
            />
            {copyFailed ? (
              <p className="mt-2 text-xs text-red-600 dark:text-red-400">{t.copyFailed}</p>
            ) : null}
            <div className="mt-2">
              <ReachabilityHint reachability={share.reachability} />
            </div>
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={revokeOpen}
        title={t.revokeConfirmTitle}
        description={t.revokeConfirmBody}
        confirmLabel={t.revokeConfirmLabel}
        cancelLabel={t.cancel}
        destructive
        onConfirm={() => void handleRevoke()}
        onCancel={() => dispatch({ type: 'patch', patch: { revokeOpen: false } })}
      />
    </>
  );
}

// ── Clean Expired Button ──────────────────────────────────────────────────────

function CleanExpiredButton({
  t,
  onCleaned,
}: {
  t: ReturnType<typeof messages>['sharesSettings'];
  onCleaned: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const handleClean = useCallback(async () => {
    setConfirmOpen(false);
    setCleaning(true);
    try {
      await cleanExpiredShares();
      onCleaned();
    } catch {
      /* silent */
    } finally {
      setCleaning(false);
    }
  }, [onCleaned]);

  return (
    <>
      <div className="mt-3 flex justify-end">
        <Button
          type="button"
          variant="secondary"
          disabled={cleaning}
          onClick={() => setConfirmOpen(true)}
          className="border-danger/40 px-2 py-1 text-xs text-danger hover:bg-danger/10"
        >
          {cleaning ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
          {t.cleanExpired}
        </Button>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title={t.cleanExpiredConfirmTitle}
        description={t.cleanExpiredConfirmBody}
        confirmLabel={t.cleanExpiredConfirmLabel}
        cancelLabel={t.cancel}
        destructive
        onConfirm={() => void handleClean()}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  );
}

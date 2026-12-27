import {
  CalendarClock,
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { OAuthProviderConnect } from '@/features/settings/models-hub/oauth-provider-connect';
import { fetchHostedShareAuthStatus } from '@/features/shares/shares-api';

import {
  exportSpaceBlueprint,
  getSpaceShareStatus,
  inviteSpaceShareCollaborator,
  publishSpaceShare,
  renewSpaceShare,
  revokeSpaceShare,
  revokeSpaceShareCollaborator,
  syncSpaceShareCollabRecords,
  updateSpaceSharePolicy,
  type SpaceShareAccessPolicy,
  type SpaceShareMode,
  type SpaceShareStatus,
} from './api';

function formatExpiryDate(iso: string, zh: boolean): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(ts));
  } catch {
    return iso.slice(0, 10);
  }
}

export function SpaceShareRemixPanel({
  appId,
  zh,
  bare = false,
}: {
  appId: string;
  zh: boolean;
  bare?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<SpaceShareStatus | null>(null);
  const [hostedConnected, setHostedConnected] = useState<boolean | null>(null);
  const [spaceMode, setSpaceMode] = useState<SpaceShareMode>('snapshot');
  const [accessPolicy, setAccessPolicy] = useState<SpaceShareAccessPolicy>('public_ro');
  const [allowGuestSandboxPlay, setAllowGuestSandboxPlay] = useState(true);
  const [allowRemix, setAllowRemix] = useState(true);
  const [includeRealRecords, setIncludeRealRecords] = useState(true);
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [customSlug, setCustomSlug] = useState('');

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getSpaceShareStatus(appId);
      setStatus(next);
      if (typeof next.hostedShareConnected === 'boolean') {
        setHostedConnected(next.hostedShareConnected);
      } else {
        void fetchHostedShareAuthStatus()
          .then((ok) => setHostedConnected(ok))
          .catch(() => setHostedConnected(false));
      }
      const meta = next.binding?.spaceMeta;
      if (meta) {
        setSpaceMode(meta.spaceMode);
        setAccessPolicy(meta.accessPolicy);
        setAllowGuestSandboxPlay(meta.allowGuestSandboxPlay);
        setAllowRemix(meta.allowRemix);
        setSelectedCollections(meta.allowedCollections);
      } else {
        setSelectedCollections(next.collections.map((c) => c.name));
      }
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, [appId]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
    } catch {
      setFeedback(zh ? '复制失败，请手动选中链接' : 'Failed to copy link');
    }
  }

  async function handlePublishOrUpdate() {
    setBusyAction('publish');
    setFeedback(null);
    try {
      const effectivePolicy: SpaceShareAccessPolicy =
        spaceMode === 'snapshot' ? 'public_ro' : (accessPolicy === 'public_ro' ? 'link_edit' : accessPolicy);
      const binding = await publishSpaceShare(appId, {
        spaceMode,
        accessPolicy: effectivePolicy,
        allowGuestSandboxPlay,
        allowRemix,
        includeRealRecords,
        publicCollections: selectedCollections,
        ...(customSlug.trim() && !status?.active ? { appSlug: customSlug.trim() } : {}),
      });
      await loadStatus();
      setFeedback(
        zh
          ? `已发布到独立沙箱域名：${binding.shareUrl}（v${binding.snapshotRevision}）`
          : `Published to isolated subdomain: ${binding.shareUrl} (v${binding.snapshotRevision})`,
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSavePolicy() {
    setBusyAction('policy');
    setFeedback(null);
    try {
      const effectivePolicy: SpaceShareAccessPolicy =
        spaceMode === 'snapshot' ? 'public_ro' : (accessPolicy === 'public_ro' ? 'link_edit' : accessPolicy);
      await updateSpaceSharePolicy(appId, {
        spaceMode,
        accessPolicy: effectivePolicy,
        allowedCollections: selectedCollections,
      });
      await loadStatus();
      setFeedback(zh ? '分享模式与权限设置已实时生效（无需重新上传文件）' : 'Share mode and access policy updated live');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRevoke() {
    setBusyAction('revoke');
    setFeedback(null);
    try {
      await revokeSpaceShare(appId);
      setLastInviteUrl(null);
      await loadStatus();
      setFeedback(zh ? '已撤销分享链接，公网访问已立即下线' : 'Share link revoked immediately');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRenew() {
    setBusyAction('renew');
    setFeedback(null);
    try {
      const updated = await renewSpaceShare(appId, 90 * 86_400_000);
      await loadStatus();
      setFeedback(
        zh
          ? `链接有效期已续期至 ${formatExpiryDate(updated.expiresAt, true)}`
          : `Link renewed through ${formatExpiryDate(updated.expiresAt, false)}`,
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleInviteCollaborator() {
    const email = inviteEmail.trim().toLowerCase();
    if (!email) return;
    setBusyAction('invite');
    setFeedback(null);
    try {
      const res = await inviteSpaceShareCollaborator(appId, { email, role: inviteRole });
      setInviteEmail('');
      setLastInviteUrl(res.inviteUrl);
      await loadStatus();
      setFeedback(
        zh
          ? `已添加协作者 ${email}，可复制专属邀请链接发给对方`
          : `Invited ${email}. Share the magic invite link below.`,
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRevokeCollaborator(email: string) {
    setBusyAction(`rm:${email}`);
    setFeedback(null);
    try {
      await revokeSpaceShareCollaborator(appId, email);
      await loadStatus();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSyncCollab(pushOwnerRecords: boolean) {
    setBusyAction(pushOwnerRecords ? 'push' : 'sync');
    setFeedback(null);
    try {
      const res = await syncSpaceShareCollabRecords(appId, {
        reviewMode: 'inbox',
        pushOwnerRecords,
      });
      setFeedback(
        zh
          ? `同步完成：拉取 ${res.pulled} 条，新增 ${res.imported} 条待审核记录（Inbox: ${res.pendingInboxCount}）`
          : `Synced: pulled ${res.pulled}, imported ${res.imported} into review inbox (${res.pendingInboxCount} pending)`,
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExportBlueprint() {
    setBusyAction('export');
    setFeedback(null);
    try {
      const bp = await exportSpaceBlueprint(appId);
      const blob = new Blob([JSON.stringify(bp, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${bp.slug}.xopc-space.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setFeedback(zh ? '已导出脱敏蓝图（不含任何真实数据与凭据）' : 'Exported sanitized blueprint (zero personal records or secrets)');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  }

  const toggleCollection = (name: string) => {
    setSelectedCollections((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]);
  };

  const binding = status?.binding ?? null;
  const collections = status?.collections ?? [];
  const collaborators = status?.collaborators ?? [];

  return (
    <section className={bare ? 'space-y-4 text-xs' : 'space-y-4 border-t border-edge-subtle pt-4 text-xs'}>
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 font-semibold text-fg">
          <Globe className="size-3.5 text-accent-fg" aria-hidden />
          <span>{zh ? '云端独立子域分享 (*.xopc.space)' : 'Cloud Subdomain Sharing (*.xopc.space)'}</span>
        </div>
        <p className="text-[11px] text-fg-muted">
          {zh
            ? '发布到独立跨站隔离域名，不唤醒个人云端实例、不暴露私密凭据，支持只读快照、多人实时协作与一键 Remix。'
            : 'Publish to an isolated cross-site subdomain without waking your personal Cell or exposing private credentials.'}
        </p>
      </div>

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-8 w-full rounded-lg" />
          <Skeleton className="h-16 w-full rounded-lg" />
        </div>
      ) : (
        <>
          {binding ? (
            <div className="space-y-2 rounded-lg border border-edge bg-surface-inset p-3">
              <div className="flex items-center justify-between gap-2">
                <a
                  href={binding.shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="truncate font-mono text-[11px] font-medium text-accent-fg hover:underline"
                >
                  {binding.shareUrl}
                </a>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="secondary"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => void copyText('shareUrl', binding.shareUrl)}
                  >
                    {copiedKey === 'shareUrl' ? <Check className="size-3" /> : <Copy className="size-3" />}
                    <span>{copiedKey === 'shareUrl' ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</span>
                  </Button>
                  <a
                    href={binding.shareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-edge bg-surface-panel px-2 text-[11px] text-fg hover:bg-surface-hover"
                  >
                    <ExternalLink className="size-3" />
                    <span>{zh ? '打开' : 'Open'}</span>
                  </a>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-muted">
                <span>v{binding.snapshotRevision}</span>
                <span>
                  {binding.spaceMeta?.spaceMode === 'collaborative'
                    ? (zh ? '模式：多人实时协作' : 'Mode: Live Collaborative')
                    : (zh ? '模式：只读快照' : 'Mode: Read-Only Snapshot')}
                </span>
                <span>{zh ? `访问：${binding.viewCount}` : `Views: ${binding.viewCount}`}</span>
                <span>
                  {zh
                    ? `有效期至：${formatExpiryDate(binding.expiresAt, true)}`
                    : `Expires: ${formatExpiryDate(binding.expiresAt, false)}`}
                </span>
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <span className="text-[11px] font-medium text-fg-muted">{zh ? '分享模式' : 'Share mode'}</span>
              <PopoverSelect
                value={spaceMode}
                placeholder={zh ? '选择分享模式' : 'Select share mode'}
                onChange={(val) => {
                  const next = val as SpaceShareMode;
                  setSpaceMode(next);
                  setAccessPolicy(next === 'collaborative' ? 'link_edit' : 'public_ro');
                }}
                options={[
                  { value: 'snapshot', label: zh ? '只读快照（零算力消耗）' : 'Read-Only Snapshot (Zero Wake)' },
                  { value: 'collaborative', label: zh ? '多人实时协作（云端同步室）' : 'Live Collaborative Room' },
                ]}
              />
            </div>

            {spaceMode === 'collaborative' ? (
              <div className="space-y-1">
                <span className="text-[11px] font-medium text-fg-muted">{zh ? '协作权限' : 'Access policy'}</span>
                <PopoverSelect
                  value={accessPolicy === 'public_ro' ? 'link_edit' : accessPolicy}
                  placeholder={zh ? '选择访问权限' : 'Select access policy'}
                  onChange={(val) => setAccessPolicy(val as SpaceShareAccessPolicy)}
                  options={[
                    { value: 'link_edit', label: zh ? '凭链接可读写' : 'Anyone with link can edit' },
                    { value: 'invite_only', label: zh ? '仅受邀邮箱（邀请链 / OTP）' : 'Invite-only emails (Magic link / OTP)' },
                  ]}
                />
              </div>
            ) : !binding ? (
              <div className="space-y-1">
                <span className="text-[11px] font-medium text-fg-muted">{zh ? '子域前缀（可选）' : 'Subdomain prefix (optional)'}</span>
                <input
                  type="text"
                  value={customSlug}
                  onChange={(e) => setCustomSlug(e.target.value)}
                  placeholder="tokyo-trip"
                  maxLength={32}
                  className="h-8 w-full rounded-md border border-edge bg-surface-panel px-2.5 text-xs text-fg focus:border-accent focus:outline-none"
                />
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-fg">
            {spaceMode === 'snapshot' ? (
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={allowGuestSandboxPlay}
                  onChange={(e) => setAllowGuestSandboxPlay(e.target.checked)}
                  className="accent-accent"
                />
                <span>{zh ? '允许访客本地试玩（刷新重置）' : 'Allow local guest sandbox play'}</span>
              </label>
            ) : null}
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={allowRemix}
                onChange={(e) => setAllowRemix(e.target.checked)}
                className="accent-accent"
              />
              <span>{zh ? '允许一键 Remix 脱敏蓝图' : 'Allow 1-click Remix blueprint'}</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={includeRealRecords}
                onChange={(e) => setIncludeRealRecords(e.target.checked)}
                className="accent-accent"
              />
              <span>{zh ? '附带已选集合初始数据' : 'Include selected collection records'}</span>
            </label>
          </div>

          {collections.length > 0 ? (
            <div className="space-y-1">
              <span className="text-[11px] font-medium text-fg-muted">
                {zh ? '开放共享的数据集合（白名单）' : 'Shared collections (allowlist)'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {collections.map((col) => {
                  const active = selectedCollections.includes(col.name);
                  return (
                    <button
                      key={col.name}
                      type="button"
                      onClick={() => toggleCollection(col.name)}
                      className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                        active
                          ? 'border-accent bg-accent/10 text-accent-fg'
                          : 'border-edge bg-surface-panel text-fg-muted hover:text-fg'
                      }`}
                    >
                      {col.title || col.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              className="h-7 px-3 text-xs"
              disabled={busyAction !== null || hostedConnected === false}
              onClick={() => void handlePublishOrUpdate()}
            >
              {busyAction === 'publish' ? <Loader2 className="size-3 animate-spin" /> : <Globe className="size-3" />}
              <span>
                {binding
                  ? (zh ? '推送更新版本' : 'Push update')
                  : (zh ? '发布到 *.xopc.space' : 'Publish to *.xopc.space')}
              </span>
            </Button>

            {hostedConnected === false ? (
              <Link
                to="/settings/shares"
                className="inline-flex h-7 items-center gap-1 rounded-md border border-accent/40 bg-accent/5 px-2.5 text-xs font-medium text-accent-fg hover:bg-accent/10"
              >
                <span>{zh ? '连接 XOPC 账号以启用公网分享' : 'Connect XOPC account to enable public sharing'}</span>
                <ExternalLink className="size-3" aria-hidden />
              </Link>
            ) : null}

            {binding ? (
              <Button
                variant="secondary"
                className="h-7 px-2.5 text-xs"
                disabled={busyAction !== null || hostedConnected === false}
                onClick={() => void handleSavePolicy()}
              >
                {busyAction === 'policy' ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
                <span>{zh ? '保存权限设置' : 'Save policy'}</span>
              </Button>
            ) : null}

            {binding ? (
              <Button
                variant="secondary"
                className="h-7 px-2.5 text-xs"
                disabled={busyAction !== null || hostedConnected === false}
                onClick={() => void handleRenew()}
              >
                {busyAction === 'renew' ? <Loader2 className="size-3 animate-spin" /> : <CalendarClock className="size-3" />}
                <span>{zh ? '续期 +90 天' : 'Renew +90d'}</span>
              </Button>
            ) : null}

            {binding?.spaceMeta?.spaceMode === 'collaborative' ? (
              <>
                <Button
                  variant="secondary"
                  className="h-7 px-2.5 text-xs"
                  disabled={busyAction !== null || hostedConnected === false}
                  onClick={() => void handleSyncCollab(false)}
                >
                  {busyAction === 'sync' ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
                  <span>{zh ? '同步外部提交至收件箱' : 'Sync collab inbox'}</span>
                </Button>
                <Button
                  variant="secondary"
                  className="h-7 px-2.5 text-xs"
                  disabled={busyAction !== null || hostedConnected === false}
                  onClick={() => void handleSyncCollab(true)}
                >
                  {busyAction === 'push' ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
                  <span>{zh ? '双向同步' : 'Two-way sync'}</span>
                </Button>
              </>
            ) : null}

            {binding ? (
              <Button
                variant="secondary"
                className="h-7 px-2.5 text-xs text-danger hover:text-danger"
                disabled={busyAction !== null || hostedConnected === false}
                onClick={() => void handleRevoke()}
              >
                {busyAction === 'revoke' ? <Loader2 className="size-3 animate-spin" /> : <Trash2 className="size-3" />}
                <span>{zh ? '撤销下线' : 'Revoke'}</span>
              </Button>
            ) : null}
          </div>

          {hostedConnected === false ? (
            <div className="space-y-2 rounded-lg border border-edge bg-surface-inset p-3">
              <p className="text-[11px] text-fg-muted">
                {zh
                  ? '当前为本地离线模式，未连接 XOPC 账号。你可以直接在下方一键连接以发布到 *.xopc.space，或继续使用底部免费的离线 .xopc-space.json 蓝图导出。'
                  : 'Local mode is not connected to an XOPC account yet. Connect below to publish to *.xopc.space, or use offline .xopc-space.json blueprint export below.'}
              </p>
              <OAuthProviderConnect
                providerId="xopc-share"
                displayName={zh ? 'XOPC 公网分享账号' : 'XOPC Hosted Share'}
                connected={false}
                onConnected={() => {
                  setHostedConnected(true);
                  setFeedback(zh ? '已连接 XOPC 账号，现在可以发布到 *.xopc.space 了' : 'Connected XOPC account — ready to publish to *.xopc.space');
                  void loadStatus();
                }}
              />
            </div>
          ) : null}

          {binding?.spaceMeta?.spaceMode === 'collaborative' ? (
            <div className="space-y-2 rounded-lg border border-edge bg-surface-panel p-3">
              <div className="flex items-center gap-1.5 font-medium text-fg">
                <Users className="size-3.5 text-accent-fg" />
                <span>{zh ? '受邀协作者管理' : 'Collaborators'}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@example.com"
                  className="h-7 min-w-[160px] flex-1 rounded-md border border-edge bg-surface-inset px-2 text-xs text-fg focus:border-accent focus:outline-none"
                />
                <div className="w-24">
                  <PopoverSelect
                    value={inviteRole}
                    placeholder={zh ? '权限' : 'Role'}
                    onChange={(v) => setInviteRole(v as 'editor' | 'viewer')}
                    options={[
                      { value: 'editor', label: zh ? '可编辑' : 'Editor' },
                      { value: 'viewer', label: zh ? '只读' : 'Viewer' },
                    ]}
                  />
                </div>
                <Button
                  variant="secondary"
                  className="h-7 px-2.5 text-xs"
                  disabled={busyAction !== null || !inviteEmail.trim()}
                  onClick={() => void handleInviteCollaborator()}
                >
                  {busyAction === 'invite' ? <Loader2 className="size-3 animate-spin" /> : <UserPlus className="size-3" />}
                  <span>{zh ? '生成邀请链' : 'Invite'}</span>
                </Button>
              </div>

              {lastInviteUrl ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-accent/30 bg-accent/5 px-2.5 py-1.5 text-[11px]">
                  <span className="truncate font-mono text-fg">{lastInviteUrl}</span>
                  <Button
                    variant="secondary"
                    className="h-6 shrink-0 px-2 text-[11px]"
                    onClick={() => void copyText('inviteUrl', lastInviteUrl)}
                  >
                    {copiedKey === 'inviteUrl' ? <Check className="size-3" /> : <Copy className="size-3" />}
                    <span>{copiedKey === 'inviteUrl' ? (zh ? '已复制' : 'Copied') : (zh ? '复制邀请链' : 'Copy link')}</span>
                  </Button>
                </div>
              ) : null}

              {collaborators.length > 0 ? (
                <ul className="divide-y divide-edge-subtle">
                  {collaborators.map((collab) => (
                    <li key={collab.email} className="flex items-center justify-between py-1.5 text-[11px]">
                      <div className="flex items-center gap-2 truncate">
                        <span className="truncate text-fg">{collab.email}</span>
                        <span className="rounded bg-surface-inset px-1.5 py-0.5 text-[10px] text-fg-muted">
                          {collab.role}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleRevokeCollaborator(collab.email)}
                        className="text-fg-muted hover:text-danger"
                      >
                        {zh ? '移除' : 'Remove'}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11px] text-fg-muted">
                  {zh ? '暂无受邀成员。若设为「仅受邀邮箱」，添加成员后即可通过邀请链接或邮箱验证码加入。' : 'No invited collaborators yet.'}
                </p>
              )}
            </div>
          ) : null}
        </>
      )}

      {feedback ? (
        <div className="rounded-lg border border-edge bg-surface-inset px-3 py-2 text-[11px] text-fg">
          {feedback}
        </div>
      ) : null}

      <div className="flex items-center justify-between border-t border-edge-subtle pt-3">
        <span className="text-[11px] text-fg-muted">
          {zh ? '离线脱敏蓝图文件' : 'Offline sanitized blueprint'}
        </span>
        <Button
          variant="secondary"
          className="h-7 px-2.5 py-1 text-xs"
          disabled={busyAction !== null}
          onClick={() => void handleExportBlueprint()}
        >
          {busyAction === 'export' ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
          <span>{zh ? '导出 .xopc-space.json' : 'Export blueprint'}</span>
        </Button>
      </div>
    </section>
  );
}

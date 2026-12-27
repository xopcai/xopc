import { Check, CloudLightning, Copy, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface CloudWebhookRouteItem {
  hookId: string;
  channel: string;
  targetPath: string;
  label: string | null;
  publicUrl: string;
  triggerCount: number;
  lastTriggeredAt: number | null;
}

interface CloudWebhookTargetSpec {
  targetPath: string;
  autoApplyTelegramConfig?: boolean;
  zhPlatformHint: string;
  enPlatformHint: string;
}

const CLOUD_WEBHOOK_SPECS: Record<string, CloudWebhookTargetSpec> = {
  telegram: {
    targetPath: '/webhooks/telegram',
    autoApplyTelegramConfig: true,
    zhPlatformHint: '开启后会自动把专属唤醒地址和随机签名密钥写入 Telegram 配置，云端空间休眠时收到私聊或群消息也能自动唤醒回复（闲时 $0 算力）。',
    enPlatformHint: 'Automatically writes your private wake URL and random secret token into Telegram config so hibernated Cloud workspaces wake on demand ($0 idle compute).',
  },
  slack: {
    targetPath: '/slack/events',
    zhPlatformHint: '复制下方专属唤醒地址，填入 Slack App 的 Event Subscriptions / Interactivity Request URL，空间休眠时收到消息会自动唤醒。',
    enPlatformHint: 'Paste this wake URL into Slack Event Subscriptions / Interactivity Request URL so your hibernated Cloud workspace wakes automatically.',
  },
  feishu: {
    targetPath: '/webhooks/feishu',
    zhPlatformHint: '复制下方专属唤醒地址，填入飞书开放平台「事件与回调 → 请求地址」，空间休眠时收到消息会自动唤醒回复。',
    enPlatformHint: 'Paste this wake URL into Feishu Open Platform Event Subscription Request URL so your hibernated Cloud workspace wakes automatically.',
  },
  dingtalk: {
    targetPath: '/webhooks/dingtalk',
    zhPlatformHint: '复制下方专属唤醒地址，填入钉钉机器人消息接收地址，空间休眠时收到消息会自动唤醒回复。',
    enPlatformHint: 'Paste this wake URL into DingTalk Bot callback URL so your hibernated Cloud workspace wakes automatically.',
  },
};

export function supportsCloudWakeWebhook(channelId: string): boolean {
  return Object.hasOwn(CLOUD_WEBHOOK_SPECS, channelId);
}

function generateWebhookSecret(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function resolveTelegramTargetAccount(config: Record<string, unknown>): {
  accountId: string;
  accounts: Record<string, Record<string, unknown>>;
  account: Record<string, unknown>;
} {
  const rawAccounts = config.accounts;
  const accounts: Record<string, Record<string, unknown>> = {};
  if (rawAccounts && typeof rawAccounts === 'object' && !Array.isArray(rawAccounts)) {
    for (const [id, value] of Object.entries(rawAccounts as Record<string, unknown>)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        accounts[id] = value as Record<string, unknown>;
      }
    }
  }
  const accountId = Object.hasOwn(accounts, 'default')
    ? 'default'
    : Object.keys(accounts)[0] ?? 'default';
  return {
    accountId,
    accounts,
    account: accounts[accountId] ?? {},
  };
}

export interface CloudChannelWebhookCardProps {
  channelId: string;
  config: Record<string, unknown>;
  language: 'zh' | 'en';
  onConfigUpdated?: () => Promise<void> | void;
}

export function CloudChannelWebhookCard({
  channelId,
  config,
  language,
  onConfigUpdated,
}: CloudChannelWebhookCardProps) {
  const spec = CLOUD_WEBHOOK_SPECS[channelId];
  const cloudMode = isCloudModeEnabled();
  const zh = language === 'zh';

  const telegramTarget = spec?.autoApplyTelegramConfig ? resolveTelegramTargetAccount(config) : null;
  const effectiveTargetPath = spec
    ? spec.autoApplyTelegramConfig && telegramTarget && telegramTarget.accountId !== 'default'
      ? `/webhooks/telegram/${telegramTarget.accountId}`
      : spec.targetPath
    : '';

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'enable' | 'disable' | null>(null);
  const [route, setRoute] = useState<CloudWebhookRouteItem | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const loadRoutes = useCallback(async (signal?: AbortSignal) => {
    if (!cloudMode || !spec) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setRoute(null);
    setCopied(false);
    setError(null);
    try {
      const res = await fetch('/api/cloud/webhooks', {
        method: 'GET',
        credentials: 'same-origin',
        redirect: 'error',
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) return;
      if (!res.ok) {
        setRoute(null);
        return;
      }
      const body = (await res.json()) as { ok?: boolean; routes?: CloudWebhookRouteItem[] };
      if (signal?.aborted) return;
      const match = (body.routes ?? []).find(
        (item) => item.channel === channelId && item.targetPath === effectiveTargetPath,
      );
      setRoute(match ?? null);
    } catch {
      if (!signal?.aborted) setRoute(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [channelId, cloudMode, effectiveTargetPath, spec]);

  useEffect(() => {
    const controller = new AbortController();
    void loadRoutes(controller.signal);
    return () => controller.abort();
  }, [loadRoutes]);

  if (!cloudMode || !spec) return null;

  const telegramConfiguredUrl =
    typeof telegramTarget?.account.webhookUrl === 'string'
      ? telegramTarget.account.webhookUrl.trim()
      : '';
  const telegramSynced = Boolean(
    spec.autoApplyTelegramConfig && route && telegramConfiguredUrl === route.publicUrl,
  );

  const handleEnable = async () => {
    setBusy('enable');
    setError(null);
    try {
      const createRes = await fetch('/api/cloud/webhooks', {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: channelId,
          targetPath: effectiveTargetPath,
          label: `${channelId} Cloud Wake`,
          reuseExisting: true,
        }),
      });
      const createBody = (await createRes.json().catch(() => null)) as
        | { ok?: boolean; route?: CloudWebhookRouteItem; error?: { message?: string } }
        | null;
      if (!createRes.ok || !createBody?.ok || !createBody.route) {
        throw new Error(createBody?.error?.message ?? (zh ? '生成云端 Webhook 失败' : 'Failed to create cloud webhook'));
      }
      const nextRoute = createBody.route;
      // Persist route immediately so a transient config PATCH failure still lets the user retry sync.
      setRoute(nextRoute);

      if (spec.autoApplyTelegramConfig && telegramTarget) {
        const existingAccount = telegramTarget.account;
        const existingSecret =
          typeof existingAccount.webhookSecret === 'string' && existingAccount.webhookSecret.trim().length > 0
            ? existingAccount.webhookSecret.trim()
            : generateWebhookSecret();
        const patchRes = await apiFetch(apiUrl('/api/config'), {
          method: 'PATCH',
          body: JSON.stringify({
            channels: {
              telegram: {
                accounts: {
                  ...telegramTarget.accounts,
                  [telegramTarget.accountId]: {
                    ...existingAccount,
                    webhookUrl: nextRoute.publicUrl,
                    webhookSecret: existingSecret,
                  },
                },
              },
            },
          }),
        });
        if (!patchRes.ok) {
          const patchErr = (await patchRes.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw new Error(patchErr?.error?.message ?? (zh ? '写入 Telegram Webhook 配置失败' : 'Failed to save Telegram webhook config'));
        }
        await onConfigUpdated?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleDisable = async () => {
    if (!route) return;
    setBusy('disable');
    setError(null);
    try {
      const delRes = await fetch(`/api/cloud/webhooks/${encodeURIComponent(route.hookId)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        redirect: 'error',
      });
      if (!delRes.ok && delRes.status !== 404) {
        const body = (await delRes.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? (zh ? '停用云端 Webhook 失败' : 'Failed to revoke cloud webhook'));
      }

      if (spec.autoApplyTelegramConfig && telegramTarget && telegramConfiguredUrl) {
        const existingAccount = telegramTarget.account;
        const patchRes = await apiFetch(apiUrl('/api/config'), {
          method: 'PATCH',
          body: JSON.stringify({
            channels: {
              telegram: {
                accounts: {
                  ...telegramTarget.accounts,
                  [telegramTarget.accountId]: {
                    ...existingAccount,
                    webhookUrl: '',
                    webhookSecret: '',
                  },
                },
              },
            },
          }),
        });
        if (!patchRes.ok) {
          const patchErr = (await patchRes.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw new Error(patchErr?.error?.message ?? (zh ? '清理 Telegram Webhook 配置失败' : 'Failed to clear Telegram webhook config'));
        }
        await onConfigUpdated?.();
      }

      setRoute(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleCopy = async () => {
    if (!route) return;
    try {
      await navigator.clipboard.writeText(route.publicUrl);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  return (
    <section
      data-cloud-webhook-card={channelId}
      className="space-y-3 rounded-xl border border-edge bg-surface-inset p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CloudLightning className="size-4 text-accent" aria-hidden />
            <h3 className="text-sm font-semibold text-fg">
              {zh ? '云端自动唤醒 Webhook' : 'Cloud Auto-Wake Webhook'}
            </h3>
            {route && (!spec.autoApplyTelegramConfig || telegramSynced) ? (
              <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                {zh ? '已开启 · 休眠可唤醒' : 'Active · Wake-on-message'}
              </span>
            ) : null}
          </div>
          <p className="text-xs leading-relaxed text-fg-muted">
            {zh ? spec.zhPlatformHint : spec.enPlatformHint}
          </p>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-7 w-40 rounded-lg" />
        </div>
      ) : route ? (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 rounded-lg border border-edge bg-surface-panel px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-fg">
              {route.publicUrl}
            </code>
            <Button
              type="button"
              variant="ghost"
              className="h-7 shrink-0 gap-1 px-2 text-xs"
              onClick={() => void handleCopy()}
            >
              {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
              <span>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</span>
            </Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-fg-muted">
              {route.triggerCount > 0
                ? (zh ? `已累计唤醒投递 ${route.triggerCount} 次` : `${route.triggerCount} wake deliveries received`)
                : (zh ? '等待首次消息唤醒' : 'Waiting for first inbound webhook')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {spec.autoApplyTelegramConfig && !telegramSynced ? (
                <Button
                  type="button"
                  variant="primary"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  disabled={busy !== null}
                  onClick={() => void handleEnable()}
                >
                  {busy === 'enable' ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                  <span>{zh ? '同步写入 Telegram 配置' : 'Sync to Telegram config'}</span>
                </Button>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={busy !== null}
                onClick={() => void handleDisable()}
              >
                {busy === 'disable' ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                <span>
                  {spec.autoApplyTelegramConfig
                    ? (zh ? '停用唤醒并切回轮询' : 'Disable wake webhook')
                    : (zh ? '撤销此唤醒地址' : 'Revoke webhook URL')}
                </span>
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            className="h-8 gap-1.5 px-3 text-xs"
            disabled={busy !== null}
            onClick={() => void handleEnable()}
          >
            {busy === 'enable' ? <Loader2 className="size-3.5 animate-spin" /> : <CloudLightning className="size-3.5" />}
            <span>
              {spec.autoApplyTelegramConfig
                ? (zh ? '一键开启云端 Webhook 唤醒' : 'Enable 1-click Cloud Wake Webhook')
                : (zh ? '一键生成云端唤醒 Webhook' : 'Generate Cloud Wake Webhook')}
            </span>
          </Button>
        </div>
      )}

      {error ? (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
    </section>
  );
}

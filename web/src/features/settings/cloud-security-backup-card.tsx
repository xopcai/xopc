import { Download, KeyRound, Loader2, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SettingsGroup } from '@/features/settings/settings-group';
import { cn } from '@/lib/cn';
import { apiFetch } from '@/lib/fetch';
import { interaction } from '@/lib/interaction';
import {
  defaultPasskeyDeviceName,
  deleteUserPasskey,
  isWebAuthnSupported,
  listUserPasskeys,
  registerUserPasskey,
  type UserPasskeyRecord,
} from '@/lib/passkey-client';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

function formatPasskeyDate(raw: string | number | null | undefined, zh: boolean): string {
  if (!raw) return '';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(zh ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function parseFilenameFromDisposition(header: string | null): string {
  const match = header?.match(/filename="([^"]+)"/i);
  if (match?.[1]) return match[1];
  const stamp = new Date().toISOString().slice(0, 10);
  return `xopc-backup-${stamp}.tar.gz`;
}

/**
 * Security & Data Sovereignty section for Settings -> System:
 * 1. Cloud Mode: Passkey (WebAuthn) one-click registration & management.
 * 2. All Modes: One-click AES-256-GCM encrypted backup export (.tar.gz) for local self-host migration.
 */
export function CloudSecurityBackupCard() {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const cloudMode = useGatewayStore((s) => s.cloudMode);

  // Passkey state (Cloud Mode only)
  const webAuthnReady = isWebAuthnSupported();
  const [passkeys, setPasskeys] = useState<UserPasskeyRecord[]>([]);
  const [loadingPasskeys, setLoadingPasskeys] = useState(cloudMode);
  const [passkeyName, setPasskeyName] = useState(() => defaultPasskeyDeviceName());
  const [passkeyBusy, setPasskeyBusy] = useState<'register' | string | null>(null);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [passkeySuccess, setPasskeySuccess] = useState<string | null>(null);

  // Encrypted backup export state
  const [backupExpanded, setBackupExpanded] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportDoneFilename, setExportDoneFilename] = useState<string | null>(null);

  const loadPasskeys = useCallback(async () => {
    if (!cloudMode) return;
    setLoadingPasskeys(true);
    setPasskeyError(null);
    try {
      const items = await listUserPasskeys();
      setPasskeys(items);
    } catch {
      setPasskeys([]);
    } finally {
      setLoadingPasskeys(false);
    }
  }, [cloudMode]);

  useEffect(() => {
    if (cloudMode) {
      void loadPasskeys();
    }
  }, [cloudMode, loadPasskeys]);

  const handleRegisterPasskey = async () => {
    setPasskeyBusy('register');
    setPasskeyError(null);
    setPasskeySuccess(null);
    try {
      await registerUserPasskey(passkeyName, { zh });
      await loadPasskeys();
      setPasskeySuccess(zh ? 'Passkey 已添加，下次可直接面容/指纹一键登录。' : 'Passkey added. You can now sign in with one tap.');
      window.dispatchEvent(new CustomEvent('xopc-passkey-registered'));
    } catch (err) {
      setPasskeyError(err instanceof Error ? err.message : (zh ? 'Passkey 注册失败' : 'Failed to add passkey'));
    } finally {
      setPasskeyBusy(null);
    }
  };

  const handleDeletePasskey = async (id: string) => {
    setPasskeyBusy(id);
    setPasskeyError(null);
    setPasskeySuccess(null);
    try {
      await deleteUserPasskey(id);
      setPasskeys((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setPasskeyError(err instanceof Error ? err.message : (zh ? '删除 Passkey 失败' : 'Failed to delete passkey'));
    } finally {
      setPasskeyBusy(null);
    }
  };

  const handleExportBackup = async (event: FormEvent) => {
    event.preventDefault();
    setExportError(null);
    setExportDoneFilename(null);

    if (passphrase.length < 12) {
      setExportError(zh ? '加密口令至少需要 12 位字符。' : 'Passphrase must be at least 12 characters.');
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setExportError(zh ? '两次输入的加密口令不一致。' : 'Passphrases do not match.');
      return;
    }

    setExporting(true);
    try {
      const res = await apiFetch(apiUrl('/api/backup/export'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `HTTP ${res.status}`);
      }
      const filename = parseFilenameFromDisposition(res.headers.get('content-disposition'));
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

      setPassphrase('');
      setConfirmPassphrase('');
      setExportDoneFilename(filename);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : (zh ? '导出备份失败，请稍后重试。' : 'Backup export failed.'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {cloudMode ? (
        <SettingsGroup title={zh ? 'Passkey 无密码登录' : 'Passkey Sign-In'}>
          <div className="px-4 py-3.5 sm:px-5">
            <p className="text-xs leading-5 text-fg-muted">
              {zh
                ? '使用本机面容 ID、触控 ID 或安全密钥绑定 Passkey，下次登录无需等待邮件验证码。'
                : 'Bind Face ID, Touch ID, or a security key to sign in instantly without email codes.'}
            </p>

            {passkeyError ? (
              <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
                {passkeyError}
              </p>
            ) : null}
            {passkeySuccess ? (
              <p className="mt-3 rounded-lg bg-success-soft px-3 py-2 text-xs text-success-fg" role="status">
                {passkeySuccess}
              </p>
            ) : null}

            <div className="mt-3">
              {loadingPasskeys ? (
                <div className="space-y-2" aria-busy="true">
                  <Skeleton className="h-11 w-full rounded-xl" />
                </div>
              ) : passkeys.length > 0 ? (
                <ul className="space-y-2">
                  {passkeys.map((pk) => (
                    <li
                      key={pk.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-edge-subtle bg-surface-panel px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-fg">
                          {pk.name?.trim() || (zh ? '未命名 Passkey' : 'Unnamed Passkey')}
                        </div>
                        <div className="mt-0.5 text-xs text-fg-muted">
                          {[
                            pk.deviceType ? pk.deviceType : null,
                            pk.backedUp ? (zh ? '已云端同步' : 'Synced') : null,
                            formatPasskeyDate(pk.createdAt, zh) || null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={passkeyBusy !== null}
                        onClick={() => void handleDeletePasskey(pk.id)}
                        aria-label={zh ? '移除此 Passkey' : 'Remove passkey'}
                        className="inline-flex items-center gap-1 rounded-lg border border-edge px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-danger-fg/35 hover:bg-danger-soft hover:text-danger-fg disabled:opacity-50"
                      >
                        {passkeyBusy === pk.id ? (
                          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
                        ) : (
                          <Trash2 className="size-3.5" aria-hidden />
                        )}
                        {zh ? '移除' : 'Remove'}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-lg border border-dashed border-edge bg-surface-panel/60 px-3 py-2.5 text-xs text-fg-muted">
                  {zh ? '尚未绑定 Passkey。推荐立即为当前设备添加一个。' : 'No passkeys registered yet. Add one for this device.'}
                </p>
              )}
            </div>

            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                value={passkeyName}
                onChange={(e) => setPasskeyName(e.target.value)}
                maxLength={64}
                disabled={!webAuthnReady || passkeyBusy !== null}
                placeholder={zh ? '设备名称（如 MacBook Touch ID）' : 'Device label (e.g. Mac Touch ID)'}
                className="h-9 flex-1 rounded-lg border border-edge bg-surface-panel px-3 text-sm text-fg placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent"
              />
              <Button
                type="button"
                variant="primary"
                disabled={!webAuthnReady || passkeyBusy !== null}
                onClick={() => void handleRegisterPasskey()}
                className="h-9 shrink-0 gap-1.5 px-3.5 text-xs"
              >
                {passkeyBusy === 'register' ? (
                  <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
                ) : (
                  <KeyRound className="size-3.5" aria-hidden />
                )}
                {zh ? '添加 Passkey' : 'Add Passkey'}
              </Button>
            </div>
            {!webAuthnReady ? (
              <p className="mt-2 text-xs text-fg-muted">
                {zh ? '当前环境不支持 WebAuthn Passkey。' : 'WebAuthn Passkeys are not supported in this browser.'}
              </p>
            ) : null}
          </div>
        </SettingsGroup>
      ) : null}

      <SettingsGroup title={zh ? '数据主权与加密备份' : 'Data Sovereignty & Encrypted Backup'}>
        <div className="overflow-hidden">
          <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-fg">
                {zh ? '导出端到端加密备份（.tar.gz）' : 'Export encrypted archive (.tar.gz)'}
              </div>
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                {zh
                  ? '使用 AES-256-GCM 打包对话、记忆、笔记、任务与工作区文件，随时可迁回任意自托管实例。'
                  : 'Package chats, memory, notes, tasks, and workspace files with AES-256-GCM for portable self-hosted restore.'}
              </p>
            </div>
            <button
              type="button"
              aria-expanded={backupExpanded}
              onClick={() => setBackupExpanded((prev) => !prev)}
              className={cn(
                'inline-flex shrink-0 items-center justify-center self-start rounded-lg border border-edge bg-surface-panel px-2.5 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover sm:self-center',
                interaction.press,
              )}
            >
              {backupExpanded
                ? (zh ? '收起' : 'Hide')
                : (zh ? '配置导出' : 'Configure export')}
            </button>
          </div>

          {backupExpanded ? (
            <form
              onSubmit={handleExportBackup}
              className="space-y-3 border-t border-edge-subtle bg-surface-grouped/75 px-4 py-3.5 sm:px-5"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="xopc-backup-passphrase" className="block text-xs font-medium text-fg-muted">
                    {zh ? '备份加密口令（至少 12 位）' : 'Encryption passphrase (min 12 chars)'}
                  </label>
                  <input
                    id="xopc-backup-passphrase"
                    type="password"
                    autoComplete="new-password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    disabled={exporting}
                    placeholder={zh ? '请妥善保管，丢失无法找回' : 'Keep safe — cannot be recovered'}
                    className="mt-1 h-9 w-full rounded-lg border border-edge bg-surface-panel px-3 text-sm text-fg placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent"
                  />
                </div>
                <div>
                  <label htmlFor="xopc-backup-passphrase-confirm" className="block text-xs font-medium text-fg-muted">
                    {zh ? '确认加密口令' : 'Confirm passphrase'}
                  </label>
                  <input
                    id="xopc-backup-passphrase-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassphrase}
                    onChange={(e) => setConfirmPassphrase(e.target.value)}
                    disabled={exporting}
                    placeholder={zh ? '再次输入加密口令' : 'Re-enter passphrase'}
                    className="mt-1 h-9 w-full rounded-lg border border-edge bg-surface-panel px-3 text-sm text-fg placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent"
                  />
                </div>
              </div>

              {exportError ? (
                <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-fg" role="alert">
                  {exportError}
                </p>
              ) : null}

              {exportDoneFilename ? (
                <div className="rounded-lg bg-success-soft px-3 py-2 text-xs text-success-fg" role="status">
                  <div>
                    {zh
                      ? `已开始下载加密备份：${exportDoneFilename}`
                      : `Encrypted backup download started: ${exportDoneFilename}`}
                  </div>
                  <code className="mt-1 block break-all font-mono text-[11px] opacity-90">
                    tar -xzf {exportDoneFilename} &amp;&amp; xopc backup restore {exportDoneFilename.replace(/\.tar\.gz$/, '')} --target ~/.xopc-restored
                  </code>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <span className="text-xs text-fg-muted">
                  {zh ? '口令仅用于本次本地加密，不会被服务器记录。' : 'Passphrase is used once for encryption and never logged.'}
                </span>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={exporting || passphrase.length < 12 || passphrase !== confirmPassphrase}
                  className="h-8 gap-1.5 px-3 text-xs"
                >
                  {exporting ? (
                    <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
                  ) : (
                    <Download className="size-3.5" aria-hidden />
                  )}
                  {exporting
                    ? (zh ? '正在加密打包…' : 'Encrypting archive…')
                    : (zh ? '导出加密备份' : 'Export encrypted backup')}
                </Button>
              </div>
            </form>
          ) : null}
        </div>
      </SettingsGroup>
    </div>
  );
}

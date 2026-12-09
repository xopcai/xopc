import { modelDisplayName } from '@/lib/model-display-name';
import * as Dialog from '@radix-ui/react-dialog';
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  LogIn,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { ConfiguredModel } from '@/features/chat/api/registry-api';
import { ModelEditDialogContent } from '@/features/settings/models/models-model-edit-dialog';
import { ProviderApiKeyField } from '@/features/settings/provider-api-key-field';
import {
  cancelOAuth,
  cleanupOAuthSession,
  fetchOAuthSessionStatus,
  revokeOAuth,
  startAsyncOAuthLogin,
  submitOAuthCode,
} from '@/features/settings/oauth-api';
import {
  closeOAuthAuthorizationWindow,
  openOAuthAuthorizationUrl,
  reserveOAuthAuthorizationWindow,
} from '@/features/settings/oauth-authorization-window';
import {
  deleteProviderApiKey,
  isMaskedKey,
  patchProviderApiKeys,
  type ProviderRowModel,
} from '@/features/settings/providers-api';
import {
  getOrderedApiKeyLinks,
  PROVIDER_ENRICHMENT,
  providerApiKeyLinkLabel,
} from '@/features/settings/provider-enrichment';
import {
  saveModelsJson,
  type CustomModel,
  type ModelsJsonConfig,
  type ProviderConfig,
} from '@/features/settings/models-json-api';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import type { StoredLanguage } from '@/lib/storage';
import { messages } from '@/i18n/messages';

import { type DefaultModelTarget } from './default-model-candidates';
import { DefaultModelSuccessStep } from './default-model-success-step';
import { ProviderSetupPanel } from './provider-setup-panel';
import { ProviderConnectionStatus, ProviderAuthMethodPicker, resolvePairedAuthProviders } from './provider-auth-method';


export interface ProviderManageDialogMessages {
  apiKeyLabel: string;
  apiKeyPlaceholder: string;
  apiUrlLabel: string;
  apiUrlExtensionHint: string;
  baseUrlLabel: string;
  modelsLabel: string;
  noModels: string;
  modelsCount: string;
  save: string;
  saving: string;
  saved: string;
  cancel: string;
  close: string;
  remove: string;
  removeConfirmTitle: string;
  removeConfirmDescription: string;
  removeConfirmAction: string;
  saveError: string;
  getApiKey: string;
  getApiKeyIntl: string;
  getApiKeyCn: string;
  showKey: string;
  hideKey: string;
  copy: string;
  copied: string;
  maskedHelp: string;
  notInConfigFile: string;
  extensionKeyHint: string;
  openExtensionSettings: string;
  extensionSettingsLinkTitle: string;
  loadFailed: string;
  custom: string;
}

interface ProviderManageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providerId: string;
  isCustom: boolean;
  builtinRows: ProviderRowModel[];
  customConfig: ModelsJsonConfig | null;
  allModels: ConfiguredModel[];
  labels: ProviderManageDialogMessages;
  language: StoredLanguage;
  onSaved: () => void;
}

export function ProviderManageDialog({
  open,
  onOpenChange,
  providerId,
  isCustom,
  builtinRows,
  customConfig,
  allModels,
  labels,
  language,
  onSaved,
}: ProviderManageDialogProps) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const [subscriptionSetupProviderId, setSubscriptionSetupProviderId] = useState<string | null>(null);
  const [successTarget, setSuccessTarget] = useState<DefaultModelTarget | null>(null);
  const handleOpenChange = (next: boolean) => {
    if (!next) { setSuccessTarget(null); setSubscriptionSetupProviderId(null); }
    onOpenChange(next);
  };
  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            'xopc-dialog-overlay fixed inset-0 bg-scrim',
            SETTINGS_SHELL_OVERLAY_Z,
          )}
        />
        <Dialog.Content
          onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
          onCloseAutoFocus={event => {
            if (!returnFocus.current?.isConnected) return;
            event.preventDefault();
            returnFocus.current.focus({ preventScroll: true });
          }}
          className={cn(
            'xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(85vh,720px)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay',
            SETTINGS_SHELL_CONTENT_Z,
          )}
        >
          {successTarget ? (
            <DefaultModelSuccessStep target={successTarget} zh={language === 'zh'} onDone={() => handleOpenChange(false)} />
          ) : !isCustom && subscriptionSetupProviderId ? (
            <ProviderSetupPanel
              providerId={subscriptionSetupProviderId}
              existingConnection
              row={builtinRows.find(row => row.id === subscriptionSetupProviderId)}
              language={language}
              onApplied={onSaved}
              onBack={() => setSubscriptionSetupProviderId(null)}
              onDone={() => handleOpenChange(false)}
            />
          ) : isCustom ? (
            <ManageCustomProvider
              providerId={providerId}
              customConfig={customConfig}
              labels={labels}
              language={language}
              onClose={() => onOpenChange(false)}
              onSaved={onSaved}
              onModelAdded={(modelId) => setSuccessTarget({ providerId, modelIds: [modelId] })}
            />
          ) : (
            <ManageBuiltinProvider
              key={providerId}
              providerId={providerId}
              builtinRows={builtinRows}
              allModels={allModels}
              labels={labels}
              language={language}
              onClose={() => onOpenChange(false)}
              onSaved={onSaved}
              onQuickSetup={(targetId) => setSubscriptionSetupProviderId(targetId)}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* ── Built-in provider management ── */

function ManageBuiltinProvider({
  providerId,
  builtinRows,
  allModels,
  labels,
  language,
  onClose,
  onSaved,
  onQuickSetup,
}: {
  providerId: string;
  builtinRows: ProviderRowModel[];
  allModels: ConfiguredModel[];
  labels: ProviderManageDialogMessages;
  language: StoredLanguage;
  onClose: () => void;
  onSaved: () => void;
  onQuickSetup?: (targetProviderId: string) => void;
}) {
  const initialRow = builtinRows.find((r) => r.id === providerId);
  const pairedAuth = resolvePairedAuthProviders(initialRow, builtinRows);
  const initialSupportsApiKey = initialRow?.supportsApiKey !== false;
  const [authMethod, setAuthMethod] = useState<'api-key' | 'oauth'>(
    pairedAuth
      ? (providerId === pairedAuth.oauthProvider.id ? 'oauth' : 'api-key')
      : (initialRow?.authMode === 'oauth' || !initialSupportsApiKey ? 'oauth' : 'api-key'),
  );
  const activeProviderId = pairedAuth
    ? (authMethod === 'oauth' ? pairedAuth.oauthProvider.id : pairedAuth.apiKeyProvider.id)
    : providerId;
  const row = builtinRows.find((r) => r.id === activeProviderId) ?? initialRow;
  const enrichment = PROVIDER_ENRICHMENT[activeProviderId];
  const providerModels = allModels.filter((m) => m.provider === activeProviderId);
  const [computerOnly, setComputerOnly] = useState(false);

  const [apiKey, setApiKey] = useState(row?.apiKey ?? '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const providerLabels = messages(language).providersSettings;
  const supportsApiKey = Boolean(pairedAuth) || row?.supportsApiKey !== false;
  const supportsOAuth = Boolean(pairedAuth) || row?.supportsOAuth === true;
  const pairedHint = pairedAuth
    ? (language === 'zh'
      ? `选择接入方式：API Key（${pairedAuth.apiKeyProvider.name}）按量计费；账号登录（${pairedAuth.oauthProvider.setupProfile?.name ?? pairedAuth.oauthProvider.name}）使用套餐月度额度。`
      : `Choose how to connect: API Key (${pairedAuth.apiKeyProvider.name}) bills per use; Account OAuth (${pairedAuth.oauthProvider.setupProfile?.name ?? pairedAuth.oauthProvider.name}) uses your plan allowance.`)
    : undefined;
  const handleAuthMethodChange = (next: 'api-key' | 'oauth') => {
    setAuthMethod(next);
    if (pairedAuth) {
      const nextRow = next === 'oauth' ? pairedAuth.oauthProvider : pairedAuth.apiKeyProvider;
      setApiKey(nextRow.apiKey ?? '');
      setSaved(false);
      setError(null);
      setConfirmRemove(false);
    }
  };
  const isOAuthConnected = row?.authMode === 'oauth' && row.authStatus === 'connected';
  const canRemoveProviderCredential =
    row?.configured === true &&
    row.authMode !== 'oauth' &&
    row.activeKeySource !== 'env' &&
    row.activeKeySource !== 'extension' &&
    row.activeKeySource !== 'models_json';

  const [oauthSessionId, setOAuthSessionId] = useState<string | null>(null);
  const [oauthMessage, setOAuthMessage] = useState<string | null>(null);
  const [oauthStatus, setOAuthStatus] = useState<'idle' | 'waiting' | 'waiting_code' | 'success' | 'error'>('idle');
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [instructions, setInstructions] = useState<string | null>(null);
  const [deviceCode, setDeviceCode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const oauthPopupRef = useRef<Window | null>(null);
  const openedAuthUrlRef = useRef<string | null>(null);
  const oauthLoading = oauthStatus === 'waiting' || oauthStatus === 'waiting_code';

  const apiKeyLinks = useMemo(
    () => getOrderedApiKeyLinks(activeProviderId, language),
    [activeProviderId, language],
  );

  const dirty = apiKey !== (row?.apiKey ?? '');

  const handleSave = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed || !supportsApiKey || isMaskedKey(trimmed)) return;
    setSaving(true);
    setError(null);
    try {
      await patchProviderApiKeys({ [activeProviderId]: trimmed });
      setSaved(true);
      window.setTimeout(() => {
        onSaved();
        onClose();
      }, 600);
    } catch (e) {
      setError(e instanceof Error ? e.message : labels.saveError);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!oauthSessionId || !oauthLoading) return;
    let active = true;
    const intervalId = window.setInterval(() => {
      void (async () => {
        try {
          const status = await fetchOAuthSessionStatus(oauthSessionId);
          if (!active) return;
          if (status.status === 'waiting_auth' || status.status === 'waiting_code') {
            setOAuthStatus(status.status === 'waiting_code' ? 'waiting_code' : 'waiting');
            setOAuthMessage(status.message ?? null);
            setAuthUrl(status.authUrl ?? null);
            setInstructions(status.instructions ?? null);
            setDeviceCode(status.deviceCode ?? null);
            if (status.authUrl && status.authUrl !== openedAuthUrlRef.current) {
              openedAuthUrlRef.current = status.authUrl;
              void openOAuthAuthorizationUrl(status.authUrl, oauthPopupRef.current).catch(() => {});
            }
          } else if (status.status === 'completed') {
            active = false;
            window.clearInterval(intervalId);
            closeOAuthAuthorizationWindow(oauthPopupRef.current);
            oauthPopupRef.current = null;
            setOAuthStatus('success');
            setOAuthMessage(status.message ?? providerLabels.saved);
            window.setTimeout(() => {
              onSaved();
              onClose();
            }, 600);
          } else if (status.status === 'failed' || status.status === 'cancelled') {
            active = false;
            window.clearInterval(intervalId);
            closeOAuthAuthorizationWindow(oauthPopupRef.current);
            oauthPopupRef.current = null;
            setOAuthSessionId(null);
            setOAuthStatus('error');
            const rejectedGrant = (activeProviderId === 'openai' || activeProviderId === 'google-ai-ultra') && /invalid_grant/.test(status.error ?? '');
            setOAuthMessage(rejectedGrant
              ? providerLabels.oauthGrantRejected
              : status.error ?? status.message ?? providerLabels.revokeFailed);
          }
        } catch {
          // Keep polling; transient gateway reloads should not kill the flow.
        }
      })();
    }, 1000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [oauthSessionId, oauthLoading, onClose, onSaved, activeProviderId, providerLabels.oauthGrantRejected, providerLabels.revokeFailed, providerLabels.saved]);

  useEffect(() => {
    return () => {
      if (oauthSessionId) {
        void cleanupOAuthSession(oauthSessionId).catch(() => {});
      }
    };
  }, [oauthSessionId]);

  useEffect(() => () => {
    closeOAuthAuthorizationWindow(oauthPopupRef.current);
    oauthPopupRef.current = null;
  }, []);

  const handleRemove = async () => {
    try {
      await deleteProviderApiKey(activeProviderId);
      onSaved();
      onClose();
    } catch {
      // silent — not critical
    }
  };

  const startOAuth = async () => {
    closeOAuthAuthorizationWindow(oauthPopupRef.current);
    oauthPopupRef.current = reserveOAuthAuthorizationWindow();
    openedAuthUrlRef.current = null;
    setOAuthStatus('waiting');
    setOAuthMessage(providerLabels.oauthStarting);
    setAuthUrl(null);
    setInstructions(null);
    setDeviceCode(null);
    setCodeInput('');
    setError(null);
    try {
      const result = await startAsyncOAuthLogin(activeProviderId);
      setOAuthSessionId(result.sessionId);
    } catch (e) {
      closeOAuthAuthorizationWindow(oauthPopupRef.current);
      oauthPopupRef.current = null;
      setOAuthStatus('error');
      setOAuthMessage(e instanceof Error ? e.message : providerLabels.revokeFailed);
    }
  };

  const cancelFlow = async () => {
    if (!oauthSessionId) return;
    try {
      await cancelOAuth(oauthSessionId);
    } catch {
      // Best effort cancellation.
    }
    closeOAuthAuthorizationWindow(oauthPopupRef.current);
    oauthPopupRef.current = null;
    openedAuthUrlRef.current = null;
    setOAuthStatus('idle');
    setOAuthMessage(null);
    setOAuthSessionId(null);
    setAuthUrl(null);
    setInstructions(null);
    setDeviceCode(null);
  };

  const submitCode = async () => {
    if (!oauthSessionId || !codeInput.trim()) return;
    try {
      await submitOAuthCode(oauthSessionId, codeInput.trim());
      setCodeInput('');
      setOAuthMessage(providerLabels.oauthProcessingCode);
    } catch (e) {
      setOAuthStatus('error');
      setOAuthMessage(e instanceof Error ? e.message : providerLabels.revokeFailed);
    }
  };

  const disconnectOAuth = async () => {
    try {
      await revokeOAuth(activeProviderId);
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : providerLabels.revokeFailed);
    }
  };

  return (
    <>
      <div className="flex shrink-0 items-center justify-between border-b border-edge-subtle px-5 py-4">
        <Dialog.Title className="text-base font-semibold text-fg">
          {row?.name ?? activeProviderId}
        </Dialog.Title>
        <Dialog.Close asChild>
          <button
            type="button"
            className={cn('rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg', interaction.press)}
          >
            <X className="size-4" aria-hidden />
          </button>
        </Dialog.Close>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {enrichment?.description ? (
          <p className="text-sm text-fg-muted">{enrichment.description}</p>
        ) : null}

        <ProviderConnectionStatus row={row} language={language} />
        {supportsApiKey && supportsOAuth ? (
          <ProviderAuthMethodPicker value={authMethod} onChange={handleAuthMethodChange} language={language} disabled={oauthLoading || saving} hint={pairedHint} />
        ) : null}

        {supportsApiKey && authMethod === 'api-key' ? (
          <ProviderApiKeyField
            providerId={activeProviderId}
            inputId="manage-api-key"
            value={apiKey}
            onChange={(next) => {
              setApiKey(next);
              setSaved(false);
            }}
            labels={{
              apiKeyLabel: labels.apiKeyLabel,
              apiKeyPlaceholder: labels.apiKeyPlaceholder,
              maskedHelp: labels.maskedHelp,
              copy: labels.copy,
              copied: labels.copied,
              show: labels.showKey,
              hide: labels.hideKey,
              notInConfigFile: labels.notInConfigFile,
              loadFailed: labels.loadFailed,
            }}
          />
        ) : !supportsApiKey && row?.category === 'extension' ? (
          <div className="flex flex-col gap-2 rounded-lg border border-edge-subtle bg-surface-panel/60 px-3 py-2 text-sm text-fg-muted">
            <p>{labels.extensionKeyHint}</p>
            {row?.extensionId ? (
              <Link
                to={`/settings/ext/${encodeURIComponent(row.extensionId)}`}
                className="inline-flex w-fit items-center gap-1 font-medium text-accent hover:underline"
                title={labels.extensionSettingsLinkTitle}
                onClick={onClose}
              >
                {labels.openExtensionSettings}
                <ExternalLink className="size-3" aria-hidden />
              </Link>
            ) : null}
          </div>
        ) : null}

        {supportsOAuth && authMethod === 'oauth' ? (
          <div className="flex flex-col gap-2 rounded-lg border border-edge-subtle bg-surface-panel/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-medium text-fg">{providerLabels.oauth}</p>
                <p className="mt-0.5 text-xs text-fg-muted">
                  {isOAuthConnected ? (language === 'zh' ? '账号已连接' : 'Account connected') : row?.authMode === 'oauth' && row.authStatus === 'expired' ? (language === 'zh' ? '授权已过期，请重新登录' : 'Authorization expired. Sign in again.') : (language === 'zh' ? '通过浏览器授权连接账号' : 'Authorize your account in the browser')}
                </p>
              </div>
              {isOAuthConnected ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="gap-1.5 text-red-600 dark:text-red-400"
                  onClick={() => void disconnectOAuth()}
                >
                  {providerLabels.revoke}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  className="gap-1.5"
                  disabled={oauthLoading}
                  onClick={() => void startOAuth()}
                >
                  {oauthLoading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <LogIn className="size-3.5" aria-hidden />}
                  {providerLabels.oauth}
                </Button>
              )}
            </div>
            {oauthMessage ? (
              <p className={cn('text-xs', oauthStatus === 'error' ? 'text-red-600 dark:text-red-400' : 'text-fg-muted')}>
                {oauthMessage}
              </p>
            ) : null}
            {(oauthStatus === 'waiting' || oauthStatus === 'waiting_code') ? (
              <div className="flex flex-wrap gap-2">
                {authUrl ? (
                  <a
                    href={authUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-2 text-sm font-medium text-on-accent hover:bg-accent-hover"
                  >
                    <ExternalLink className="size-4" aria-hidden />
                    {providerLabels.openAuthPage}
                  </a>
                ) : null}
                <Button type="button" variant="secondary" onClick={() => void cancelFlow()}>
                  {providerLabels.cancelOAuth}
                </Button>
              </div>
            ) : null}
            {oauthLoading && instructions ? <p className="text-xs text-fg-muted">{instructions}</p> : null}
            {oauthLoading && deviceCode ? (
              <div className="rounded-lg border border-edge-subtle bg-surface-panel px-3 py-2">
                <p className="text-xs text-fg-muted">{providerLabels.deviceCodeLabel}</p>
                <code className="mt-1 block select-all font-mono text-lg font-semibold tracking-widest text-fg">
                  {deviceCode}
                </code>
                <p className="mt-1 text-xs text-fg-subtle">{providerLabels.deviceCodeHint}</p>
              </div>
            ) : null}
            {oauthStatus === 'waiting_code' ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={codeInput}
                  onChange={(event) => setCodeInput(event.target.value)}
                  onKeyDown={(event) => event.key === 'Enter' && void submitCode()}
                  aria-label={providerLabels.pasteRedirectUrl}
                  placeholder={providerLabels.pasteRedirectUrl}
                  className={cn(
                    'min-w-0 flex-1 rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle',
                    settingsInputFocusClass,
                  )}
                />
                <Button type="button" variant="primary" onClick={() => void submitCode()}>
                  {providerLabels.submitCode}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {apiKeyLinks.length > 0 && supportsApiKey && authMethod === 'api-key' ? (
          <div className="flex flex-wrap gap-2">
            {apiKeyLinks.map(({ kind, href }) => (
              <a
                key={kind}
                href={href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
              >
                {providerApiKeyLinkLabel(kind, labels)}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            ))}
          </div>
        ) : null}

        {authMethod === 'api-key' && row?.baseUrl ? (
          <details className="rounded-lg border border-edge-subtle p-3">
            <summary className="cursor-pointer text-sm font-medium text-fg">{language === 'zh' ? '高级设置' : 'Advanced settings'}</summary>
            <div className="mt-3 flex flex-col gap-1.5">
              <span className="text-xs text-fg-muted">{labels.apiUrlLabel}</span>
              <code className="break-all font-mono text-xs text-fg-muted">{row.baseUrl}</code>
            </div>
          </details>
        ) : row?.category === 'extension' ? <p className="text-xs text-fg-muted">{labels.apiUrlExtensionHint}</p> : null}

        {/* Models */}
        {providerModels.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-fg">
              {language === 'zh' ? '模型目录' : 'Model catalog'} ({providerModels.length})
            </span>
            <p className="text-xs text-fg-muted">{language === 'zh' ? '此服务的模型目录；实际访问权限取决于当前生效的凭据和账号。' : 'Models registered for this provider. Access depends on the active credentials and account.'}</p>
            <label className="mb-2 flex items-center gap-2 text-xs text-fg-muted"><input type="checkbox" className="ui-checkbox" checked={computerOnly} onChange={event => setComputerOnly(event.target.checked)} />{language === 'zh' ? '仅电脑控制模型' : 'Computer Use only'}</label>
            <div className="max-h-40 overflow-y-auto rounded-lg border border-edge-subtle bg-surface-panel/40 p-2">
              <div className="flex flex-wrap gap-1.5">
                {providerModels.filter(model => !computerOnly || model.computerUse).map((model) => (
                  <span
                    key={model.id}
                    className="inline-block rounded-md bg-surface-hover px-2 py-1 text-xs text-fg-muted"
                  >
                    {modelDisplayName(model, language)}
                    {model.computerUse ? ' · Computer Use' : ''}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-xs text-fg-subtle">{labels.noModels}</p>
        )}

        {onQuickSetup ? <Button variant="secondary" disabled={dirty || oauthLoading || row?.authStatus !== 'connected'} onClick={() => onQuickSetup(activeProviderId)}>{language === 'zh' ? '配置模型用途' : 'Configure model uses'}</Button> : null}

        {error ? (
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center justify-between border-t border-edge-subtle px-5 py-3">
        {canRemoveProviderCredential ? (
          <Button
            type="button"
            variant="ghost"
            className="gap-1.5 text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
            onClick={() => setConfirmRemove(true)}
          >
            <Trash2 className="size-3.5" aria-hidden />
            {language === 'zh' ? '移除 API Key' : 'Remove API key'}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          {supportsApiKey && authMethod === 'api-key' && dirty && !isMaskedKey(apiKey.trim()) ? (
            <Button
              type="button"
              variant="primary"
              disabled={!apiKey.trim() || saving || saved}
              onClick={() => void handleSave()}
            >
              {saved ? (
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 className="size-3.5" aria-hidden />
                  {labels.saved}
                </span>
              ) : saving ? (
                <span className="flex items-center gap-1.5">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  {labels.saving}
                </span>
              ) : (
                labels.save
              )}
            </Button>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        title={labels.removeConfirmTitle}
        description={labels.removeConfirmDescription.replace('{{provider}}', row?.name ?? providerId)}
        confirmLabel={labels.removeConfirmAction}
        cancelLabel={labels.cancel}
        destructive
        onConfirm={() => void handleRemove()}
        onCancel={() => setConfirmRemove(false)}
      />
    </>
  );
}

/* ── Custom provider management ── */

function ManageCustomProvider({
  providerId,
  customConfig,
  labels,
  language,
  onClose,
  onSaved,
  onModelAdded,
}: {
  providerId: string;
  customConfig: ModelsJsonConfig | null;
  labels: ProviderManageDialogMessages;
  language: StoredLanguage;
  onClose: () => void;
  onSaved: () => void;
  onModelAdded: (modelId: string) => void;
}) {
  const ms = messages(language).modelsSettings;
  const existingProvider = customConfig?.providers[providerId];
  const [baseUrl, setBaseUrl] = useState(existingProvider?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState(existingProvider?.apiKey ?? '');
  const [models, setModels] = useState<CustomModel[]>(existingProvider?.models ?? []);
  const [computerOnly, setComputerOnly] = useState(false);
  const [modelDiscoveryEnabled, setModelDiscoveryEnabled] = useState(
    existingProvider?.modelDiscovery?.enabled === true,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRemoveModel, setConfirmRemoveModel] = useState<string | null>(null);
  const [modelDialogOpen, setModelDialogOpen] = useState(false);
  const [modelDialogCtx, setModelDialogCtx] = useState<{ model: CustomModel | null; isNew: boolean } | null>(null);

  const buildUpdatedConfig = (providerPatch: Partial<ProviderConfig>): ModelsJsonConfig | null => {
    if (!customConfig) return null;
    const trimmedKey = apiKey.trim();
    const updatedProvider: ProviderConfig = {
      ...existingProvider,
      baseUrl: baseUrl.trim() || undefined,
      apiKey: isMaskedKey(trimmedKey) ? existingProvider?.apiKey : trimmedKey || undefined,
      ...providerPatch,
    };
    return {
      providers: {
        ...customConfig.providers,
        [providerId]: updatedProvider,
      },
    };
  };

  const handleSave = async () => {
    const config = buildUpdatedConfig({
      models,
      modelDiscovery: { enabled: modelDiscoveryEnabled },
    });
    if (!config) return;
    setSaving(true);
    setError(null);
    try {
      await saveModelsJson(config);
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : labels.saveError);
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!customConfig) return;
    try {
      const { [providerId]: _removed, ...rest } = customConfig.providers;
      await saveModelsJson({ providers: rest });
      onSaved();
      onClose();
    } catch {
      // silent
    }
  };

  const openModelDialog = (model: CustomModel | null, isNew: boolean) => {
    setModelDialogCtx({ model, isNew });
    setModelDialogOpen(true);
  };

  const handleModelSaved = async (updated: CustomModel) => {
    if (!modelDialogCtx) return;
    const isNew = modelDialogCtx.isNew && !models.some(model => model.id === updated.id);
    const nextModels = modelDialogCtx.isNew
      ? [...models, updated]
      : models.map((m) => (m.id === updated.id ? updated : m));
    setModels(nextModels);

    const config = buildUpdatedConfig({ models: nextModels });
    if (!config) return;
    try {
      await saveModelsJson(config);
      onSaved();
      if (isNew && !updated.computerUse) onModelAdded(updated.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : labels.saveError);
    }
  };

  const handleModelRemove = async (modelId: string) => {
    const nextModels = models.filter((m) => m.id !== modelId);
    setModels(nextModels);
    setConfirmRemoveModel(null);

    const config = buildUpdatedConfig({ models: nextModels });
    if (!config) return;
    try {
      await saveModelsJson(config);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : labels.saveError);
    }
  };

  return (
    <>
      <div className="flex items-center justify-between border-b border-edge-subtle px-5 py-4">
        <div className="flex items-center gap-2">
          <Dialog.Title className="text-base font-semibold text-fg">{providerId}</Dialog.Title>
          <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[10px] font-medium text-fg-subtle">
            {labels.custom}
          </span>
        </div>
        <Dialog.Close asChild>
          <button
            type="button"
            className={cn('rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg', interaction.press)}
          >
            <X className="size-4" aria-hidden />
          </button>
        </Dialog.Close>
      </div>

      <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
        {/* Base URL */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="manage-base-url" className="text-sm font-medium text-fg">
            {labels.baseUrlLabel}
          </label>
          <input
            id="manage-base-url"
            type="url"
            autoComplete="off"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            className={cn(
              'rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle',
              settingsInputFocusClass,
            )}
          />
        </div>

        {/* API Key */}
        <ProviderApiKeyField
          providerId={providerId}
          inputId="manage-custom-api-key"
          value={apiKey}
          onChange={setApiKey}
          labels={{
            apiKeyLabel: labels.apiKeyLabel,
            apiKeyPlaceholder: labels.apiKeyPlaceholder,
            maskedHelp: labels.maskedHelp,
            copy: labels.copy,
            copied: labels.copied,
            show: labels.showKey,
            hide: labels.hideKey,
            notInConfigFile: labels.notInConfigFile,
            loadFailed: labels.loadFailed,
          }}
        />

        <label className="flex items-start gap-3 rounded-xl border border-edge-subtle bg-surface-panel/40 p-3">
          <input
            type="checkbox"
            checked={modelDiscoveryEnabled}
            onChange={(event) => setModelDiscoveryEnabled(event.target.checked)}
            className="mt-0.5 size-4 rounded border-edge accent-accent"
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-fg">
              {language === 'zh' ? '自动同步模型目录' : 'Automatically sync model catalog'}
            </span>
            <span className="mt-0.5 block text-xs text-fg-muted">
              {language === 'zh'
                ? '启动时及定时从此服务的 /models 接口更新模型。'
                : 'Update models from this service’s /models endpoint at startup and on schedule.'}
            </span>
          </span>
        </label>

        {/* Models */}
        <div className="border-t border-edge-subtle pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-fg">
              {ms.modelsSection}{models.length > 0 ? ` (${models.length})` : ''}
            </span>
            <Button
              type="button"
              variant="primary"
              className="gap-1.5 px-2 py-1 text-xs"
              onClick={() => openModelDialog(null, true)}
            >
              <Plus className="size-3.5" aria-hidden />
              {ms.addModel}
            </Button>
          </div>
          <label className="mb-2 flex items-center gap-2 text-xs text-fg-muted"><input type="checkbox" className="ui-checkbox" checked={computerOnly} onChange={event => setComputerOnly(event.target.checked)} />{language === 'zh' ? '仅电脑控制模型' : 'Computer Use only'}</label>
          {models.filter(model => !computerOnly || model.computerUse).length === 0 ? (
            <p className="text-xs text-fg-muted">{ms.modelsEmpty}</p>
          ) : (
            <ul className="space-y-2">
              {models.filter(model => !computerOnly || model.computerUse).map((mod) => (
                <li
                  key={mod.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-panel/40 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-fg">{mod.id}</div>
                    {mod.computerUse && <span className="text-xs text-fg-muted">Computer Use</span>}
                    {mod.name && mod.name !== mod.id ? (
                      <div className="truncate text-xs text-fg-muted">{mod.name}</div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      className={cn(
                        'rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg',
                        interaction.press,
                      )}
                      onClick={() => openModelDialog(mod, false)}
                      aria-label={ms.editModel}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className={cn(
                        'rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-red-600 dark:hover:text-red-400',
                        interaction.press,
                      )}
                      onClick={() => setConfirmRemoveModel(mod.id)}
                      aria-label={ms.removeModel}
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {error ? (
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        ) : null}
      </div>

      <div className="flex items-center justify-between border-t border-edge-subtle px-5 py-3">
        <Button
          type="button"
          variant="ghost"
          className="gap-1.5 text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
          onClick={() => setConfirmRemove(true)}
        >
          <Trash2 className="size-3.5" aria-hidden />
          {labels.remove}
        </Button>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="primary"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? (
              <span className="flex items-center gap-1.5">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {labels.saving}
              </span>
            ) : (
              labels.save
            )}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        title={labels.removeConfirmTitle}
        description={labels.removeConfirmDescription.replace('{{provider}}', providerId)}
        confirmLabel={labels.removeConfirmAction}
        cancelLabel={labels.cancel}
        destructive
        onConfirm={() => void handleRemove()}
        onCancel={() => setConfirmRemove(false)}
      />

      <ConfirmDialog
        open={confirmRemoveModel !== null}
        title={ms.removeModel}
        description={ms.removeModelConfirm.replace('{{id}}', confirmRemoveModel ?? '')}
        confirmLabel={labels.removeConfirmAction}
        cancelLabel={labels.cancel}
        destructive
        onConfirm={() => { if (confirmRemoveModel) void handleModelRemove(confirmRemoveModel); }}
        onCancel={() => setConfirmRemoveModel(null)}
      />

      <ModelEditDialogContent
        open={modelDialogOpen}
        onOpenChange={(o) => {
          setModelDialogOpen(o);
          if (!o) setModelDialogCtx(null);
        }}
        providerId={providerId}
        model={modelDialogCtx?.model ?? null}
        isNew={modelDialogCtx?.isNew ?? false}
        onSave={(m) => void handleModelSaved(m)}
        m={ms}
      />
    </>
  );
}

import * as Dialog from '@radix-ui/react-dialog';
import { Check, KeyRound, Link2, Loader2, LockKeyhole, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { SecretInput } from '@/components/ui/secret-input';
import { Skeleton } from '@/components/ui/skeleton';
import { McpHeaderFields, mcpInputClass } from '@/features/connectors/mcp/mcp-auth-fields';
import { createMcpHeaderEntry, type McpHeaderEntry } from '@/features/connectors/mcp/mcp-headers-utils';
import { transportLabel, type SetupTransport } from '@/features/connectors/mcp/mcp-setup-transport';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { useDeadlineReached } from '@/lib/use-deadline-reached';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

type ReauthMethod = 'bearer' | 'apiKey' | 'headers' | 'oauth' | 'none';
type Setup = { transport?: SetupTransport; setupId: string; serverId: string; conversationId: string; version: number;
  displayName?: string; returnChannel?: string; approval?: { accountId: string; peerId: string; endpoint: string; purpose: string };
  endpointOrigin: string;
  reauth?: boolean; defaultAuthMethod?: ReauthMethod;
  canReplaceToken?: boolean; canProvideToken?: boolean; approveWithToken?: boolean; documentedTokenPortal?: boolean;
  purpose?: string;
  secretFields?: Array<{ id: string; label: string }>; helpUrl?: string; nextRetryAt?: number;
  diagnosis?: { recovery?: { reason?: string } };
  planApproval?: { sources: Array<{ url: string }>; execution?: { command: string; args: string[]; cwd?: string; sourceUrl: string }; endpoint?: string; purpose: string };
  phase: string; expired: boolean; expiresAt?: number; requiresRecheck?: boolean; authorizationUrl?: string; authState?: string;
  errorCode?: string; replyDelivery?: string; reloadRequired?: boolean; continuationQueued?: boolean; objective?: string };
const copy = {
  zh: { starting: '正在启动本地服务并检查连接。首次运行可能需要下载依赖。', executable: '程序', args: '启动参数', cwd: '工作目录', guide: '安装说明', run: '允许运行并连接',
    localWarning: '程序将在 Gateway 主机运行，可下载依赖并按进程权限访问文件和网络。请核对来源和参数。',
    title: '连接服务', secret: '访问密钥', hint: '仅保存到凭据服务，不进入聊天或模型。',
    tokenPortal: '去服务方获取 MCP Token', tokenReady: '连接已准备好。获取 Token 后粘贴到下方。', tokenRecipient: '提交后将连接到',
    sourceUnverified: '来源归属尚未独立核实。',
    invalidToken: '密钥未被接受，请核对后重新输入。',
    submit: '保存并连接', login: '继续登录', waiting: '在服务页面完成授权，这里会自动继续。',
    check: '重新检查', checking: '正在验证连接', cancel: '取消连接', back: '返回对话', close: '暂时关闭', later: '稍后继续', done: '完成',
    failed: '暂时无法连接，请检查服务地址或权限后重试。', expired: '请求已过期，请回到对话重新发起。',
    cancelled: '此连接请求已取消。', reload: '配置已保存。重启 Gateway 后，连接才能生效。',
    details: '连接详情', approve: '允许这次连接', approval: '确认连接到这个服务', shared: '连接将供此网关的智能体使用，不会授予微信用户管理权限。',
    identity: '来自微信私聊', endpoint: '服务地址', purpose: '要完成的事',
    tokenDescription: '输入服务提供的访问密钥，即可继续原来的任务。',
    reauthDescription: '选择认证方式并更新 Authorization、自定义请求头或 OAuth，验证通过后将自动继续原任务。',
    authMethod: '认证方式',
    authMethods: { bearer: 'Bearer Token', apiKey: 'API Key', headers: '自定义请求头', oauth: 'OAuth 浏览器授权', none: '无需认证' },
    bearerHint: '将作为 Authorization: Bearer <token> 请求头发送。',
    apiKeyHeaderLabel: '请求头名称',
    oauthHint: '点击下方按钮后将打开服务商授权页，授权完成会自动继续。',
    noneHint: '清除当前请求头与 OAuth 凭据并以无认证方式连接。',
    submitReauth: '验证并继续',
    accessDeniedToken: '服务拒绝了当前访问。若此服务需要 Token，请在这里输入；账号或服务权限也可能需要检查。',
    connected: '已连接', continuing: '正在原微信对话中继续处理，无需发送“继续”。', delivered: '结果已发送到原微信对话。',
    returnWeixin: '现在可以关闭此页，返回微信。', closed: '返回微信即可继续对话', reopen: '继续配置',
    deliveryFailed: '连接已完成，结果暂未发送到微信。重发不会重新执行任务。', retryDelivery: '重试发送结果',
    secure: '安全连接', loading: '正在准备连接', checkingDescription: '正在检查服务和所需权限。' },
  en: { starting: 'Starting the local service and checking the connection. The first run may download dependencies.', executable: 'Program', args: 'Arguments', cwd: 'Working directory', guide: 'Installation guide', run: 'Allow and connect',
    localWarning: 'This program runs on the Gateway host. It may download dependencies and access files and the network with the process permissions. Review its source and arguments.',
    title: 'Connect service', secret: 'Access key', hint: 'Saved to credential storage, never chat or the model.',
    tokenPortal: 'Get an MCP Token from the provider', tokenReady: 'Connection is prepared. Get your Token and paste it below.', tokenRecipient: 'Submitting connects to',
    sourceUnverified: 'Publisher ownership has not been independently verified.',
    invalidToken: 'This key was rejected. Check it and try again.',
    submit: 'Save and connect', login: 'Continue sign-in', waiting: 'Finish authorizing on the service page. This will continue automatically.',
    check: 'Check again', checking: 'Verifying connection', cancel: 'Cancel connection', back: 'Return to chat', close: 'Close for now', later: 'Continue later', done: 'Done',
    failed: 'Unable to connect. Check the service address or permissions and try again.', expired: 'This request expired. Return to chat to start again.',
    cancelled: 'This connection request was cancelled.', reload: 'Configuration is saved. Restart the Gateway to activate the connection.',
    details: 'Connection details', approve: 'Approve this connection', approval: 'Confirm this service connection', shared: 'The connection is shared with this Gateway’s agents. It grants no administration rights to Weixin users.',
    identity: 'From a Weixin chat', endpoint: 'Service address', purpose: 'Your request',
    tokenDescription: 'Enter the access key from your service to continue your task.',
    reauthDescription: 'Choose an authentication method and update Authorization, custom headers, or OAuth. Your task resumes automatically once verified.',
    authMethod: 'Authentication',
    authMethods: { bearer: 'Bearer Token', apiKey: 'API Key', headers: 'Custom request headers', oauth: 'OAuth in browser', none: 'No authentication' },
    bearerHint: 'Sent as the Authorization: Bearer <token> header.',
    apiKeyHeaderLabel: 'Header name',
    oauthHint: 'Submitting opens the provider sign-in flow and resumes automatically.',
    noneHint: 'Clear current headers and OAuth credentials to connect without auth.',
    submitReauth: 'Verify and continue',
    accessDeniedToken: 'The service refused access. If it requires a Token, enter it here. Account or service permissions may also need attention.',
    connected: 'Connected', continuing: 'Continuing in the original Weixin chat. No follow-up message needed.', delivered: 'The result was sent to your original Weixin chat.',
    returnWeixin: 'You can close this page and return to Weixin.', closed: 'Return to Weixin to continue chatting', reopen: 'Continue setup',
    deliveryFailed: 'Connected, but the result could not be sent to Weixin. Resending will not run the task again.', retryDelivery: 'Retry result delivery',
    secure: 'Secure connection', loading: 'Preparing connection', checkingDescription: 'Checking the service and required permissions.' },
};

/** Both chat entry and authenticated deep links share the same credential-only dialog. */
export function McpConversationSetupDialog({ setupId, onClose }: { setupId: string; onClose: (setup?: Setup) => void }) {
  const language = useLocaleStore(state => state.language);
  const t = copy[language];
  const path = `/api/mcp/setup/${encodeURIComponent(setupId)}`;
  const { data: setup, error, mutate } = useSWR(path, async url => (await fetchJson<{ payload: Setup }>(apiUrl(url))).payload,
    { refreshInterval: value => value?.phase === 'authorizing' && !value.expired ? 1000 : 0,
      revalidateOnReconnect: false, revalidateOnFocus: false });
  const expired = useDeadlineReached(setup?.expiresAt);
  const data = expired && setup && setup.phase !== 'ready' ? { ...setup, expired: true } : setup;
  const retryDue = useDeadlineReached(setup?.nextRetryAt);
  useEffect(() => {
    const refresh = () => { void mutate(); };
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ conversationId?: string }>).detail?.conversationId === setup?.conversationId) refresh();
    };
    window.addEventListener('session-mcp-setup-changed', changed);
    window.addEventListener('gateway-realtime-connected', refresh);
    return () => {
      window.removeEventListener('session-mcp-setup-changed', changed);
      window.removeEventListener('gateway-realtime-connected', refresh);
    };
  }, [setup?.conversationId, mutate]);
  const [token, setToken] = useState('');
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [reauthMethod, setReauthMethod] = useState<ReauthMethod>('bearer');
  const [reauthMethodInitialized, setReauthMethodInitialized] = useState(false);
  const [apiKeyHeader, setApiKeyHeader] = useState('X-API-Key');
  const [apiKey, setApiKey] = useState('');
  const [customHeaders, setCustomHeaders] = useState<McpHeaderEntry[]>(() => [createMcpHeaderEntry()]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(false);
  const automatic = useRef('');
  const previousPhase = useRef<string | undefined>(undefined);
  const contentRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (data?.reauth && data.defaultAuthMethod && !reauthMethodInitialized) {
      setReauthMethod(data.defaultAuthMethod);
      setReauthMethodInitialized(true);
    }
  }, [data?.reauth, data?.defaultAuthMethod, reauthMethodInitialized]);
  const act = async (action: string, value?: string | Record<string, string>) => {
    if (!data || busy) return;
    setBusy(true); setActionError(false);
    try {
      await fetchJson(apiUrl(path), { method: 'POST', body: JSON.stringify({ action, expectedVersion: data.version, ...(value ? { value } : {}) }) });
      await mutate();
    } catch { setActionError(true); await mutate(); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!data || busy || data.expired || data.phase === 'cancelled') return;
    if (data.phase === 'ready' && !data.reloadRequired && data.returnChannel !== 'weixin') {
      // Router navigation can lag behind SWR updates and parent renders.
      const key = setupId + ':close';
      if (automatic.current !== key) {
        automatic.current = key;
        onClose(data);
      }
      return;
    }
    if (actionError) return;
    const action = data.requiresRecheck || data.phase === 'planned' || ['connected', 'error', 'cancelled'].includes(data.authState ?? '') ? 'advance'
      : data.phase === 'oauth_required' ? 'authorize' : undefined;
    const key = `${setupId}:${data.version}:${action}`;
    if (action && automatic.current !== key) { automatic.current = key; void act(action); }
    // Automatic transitions stay version-bound; the host verifies identity and cancellation.
  }, [data, busy, actionError, onClose, setupId]);

  const terminal = Boolean(data?.expired || data?.phase === 'cancelled');
  const guidedToken = Boolean(data?.approveWithToken || data?.documentedTokenPortal && data.canReplaceToken && !data.returnChannel);
  const flexibleReauth = Boolean(data?.reauth);
  const fields = data?.secretFields?.length ? data.secretFields : [{ id: 'token', label: t.secret }];
  const hasSecret = Boolean(
    token || apiKey || Object.values(secrets).some(Boolean)
    || customHeaders.some(entry => entry.key.trim() || entry.value.trim()),
  );
  const waitingRetry = Boolean(data?.nextRetryAt && !retryDue);
  const nonEmptyHeaders = customHeaders.filter(entry => entry.key.trim() || entry.value.trim());
  const fieldsReady = flexibleReauth
    ? reauthMethod === 'oauth' || reauthMethod === 'none'
      ? true
      : reauthMethod === 'bearer'
        ? Boolean(token.trim())
        : reauthMethod === 'apiKey'
          ? Boolean(apiKeyHeader.trim() && apiKey.trim())
          : nonEmptyHeaders.length > 0 && nonEmptyHeaders.every(entry => entry.key.trim() && entry.value.trim())
    : fields.every(field => (field.id === 'token' ? token : secrets[field.id] ?? '').trim());
  const submitDisabled = busy || waitingRetry || !fieldsReady;
  const connected = data?.phase === 'ready' && !data.reloadRequired && !terminal;
  const approval = data?.phase === 'approval_required' && !terminal ? data.approval : undefined;
  const planApproval = data?.phase === 'approval_required' && !terminal ? data.planApproval : undefined;
  const execution = planApproval?.execution;
  const protocol = transportLabel(data?.transport ?? (execution ? 'stdio' : undefined), language);
  const needsApproval = Boolean(approval || planApproval && !data?.approveWithToken);
  const tokenRequired = data && (data.approveWithToken || data.phase === 'token_required' || data.phase === 'auth_unknown' && data.canProvideToken || data.phase === 'blocked' && (data.canReplaceToken || data.canProvideToken)) && !data.requiresRecheck && !terminal && !data.reloadRequired;
  useEffect(() => {
    if (contentRef.current && previousPhase.current !== data?.phase) contentRef.current.scrollTop = 0;
    if (tokenRequired && previousPhase.current === 'approval_required' && !busy) {
      contentRef.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
    }
    if (!busy) previousPhase.current = data?.phase;
  }, [data?.phase, tokenRequired, busy]);
  const authorizing = data?.phase === 'authorizing' && !terminal && !data.reloadRequired;
  const deliveryFailed = connected && data?.returnChannel === 'weixin' && data.replyDelivery === 'failed';
  const blocked = (data?.phase === 'blocked' || data?.phase === 'auth_unknown') && !tokenRequired && !terminal;
  const description = data?.expired ? t.expired : data?.phase === 'cancelled' ? t.cancelled : data?.reloadRequired ? t.reload
    : connected ? deliveryFailed ? t.deliveryFailed : data?.replyDelivery === 'delivered' ? t.delivered : data?.returnChannel === 'weixin' && data.continuationQueued ? t.continuing : t.connected
      : data?.transport === 'stdio' && data.phase === 'planned' && !actionError && !error ? t.starting
      : busy ? t.checkingDescription
      : needsApproval ? actionError ? t.failed : execution ? t.localWarning : t.approval : waitingRetry ? (language === 'zh' ? `服务要求等待，将在 ${new Date(data!.nextRetryAt!).toLocaleTimeString()} 后有限重试。` : `Waiting until ${new Date(data!.nextRetryAt!).toLocaleTimeString()} before a bounded retry.`)
      : data?.phase === 'auth_unknown' && !data.canProvideToken ? (language === 'zh' ? '无法确认服务的认证方式。请核对官方接入文档和服务地址后重新检查。' : 'Could not verify the authentication method. Check the official setup guide and service address, then recheck.')
      : data?.phase === 'auth_unknown' ? (language === 'zh' ? '认证方式尚未确定。若服务提供 Token，可在此输入；如需 OAuth，请核实接入资料后重新检查。' : 'Authentication is not yet determined. Enter a Token only if your service provides one; for OAuth, verify the integration guide and recheck.')
      : tokenRequired ? data.errorCode === 'credential_rejected' ? t.invalidToken : flexibleReauth ? t.reauthDescription : guidedToken ? t.tokenReady : data.canProvideToken ? t.accessDeniedToken : t.tokenDescription : authorizing ? t.waiting : error || blocked || actionError ? t.failed : t.checkingDescription;
  const review = planApproval && needsApproval ? <section className="space-y-3 text-sm">
    <dl className="space-y-3 rounded-xl bg-surface-base p-4">
      {!approval && <div><dt className="text-xs text-fg-muted">{t.purpose}</dt><dd className="break-words">{planApproval.purpose}</dd></div>}
      {execution ? <>
        <div><dt className="text-xs text-fg-muted">{t.executable}</dt>
          <dd><code dir="ltr" className="whitespace-pre-wrap break-all">{execution.command}</code></dd></div>
        {execution.args.length > 0 && <div><dt className="text-xs text-fg-muted">{t.args}</dt>
          <dd dir="ltr" className="mt-1 flex flex-wrap gap-1">{execution.args.map((arg, index) =>
            <code key={index} className="min-w-0 whitespace-pre-wrap break-all rounded border border-edge bg-surface-panel px-1.5 py-0.5 text-xs">{JSON.stringify(arg)}</code>)}</dd></div>}
        {execution.cwd && <div><dt className="text-xs text-fg-muted">{t.cwd}</dt>
          <dd><code dir="ltr" className="whitespace-pre-wrap break-all">{execution.cwd}</code></dd></div>}
        <div><dt className="text-xs text-fg-muted">{t.guide}</dt>
          <dd><a href={execution.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center break-all text-accent-fg hover:underline">{execution.sourceUrl}</a></dd></div>
      </> : !approval && <div><dt className="text-xs text-fg-muted">{t.endpoint}</dt><dd className="break-all">{planApproval.endpoint}</dd></div>}
    </dl>
    {!execution && <p className="text-xs text-fg-muted">{t.sourceUnverified}</p>}
    {planApproval.sources.filter(source => source.url !== execution?.sourceUrl).map(source =>
      <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center break-all text-accent-fg hover:underline">{source.url}</a>)}
  </section> : null;
  const dismiss = () => { if (!busy) { setToken(''); setApiKey(''); setSecrets({}); setCustomHeaders([createMcpHeaderEntry()]); onClose(data); } };
  const primaryClass = 'min-h-12 w-full rounded-xl text-[15px]';
  const Icon = connected ? Check : tokenRequired ? KeyRound : LockKeyhole;
  const mcpMessages = messages(language).mcpSettings;
  return <Dialog.Root open onOpenChange={open => { if (!open) dismiss(); }}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[70] bg-scrim" />
    <Dialog.Content
      onOpenAutoFocus={event => { event.preventDefault(); titleRef.current?.focus(); }}
      onPointerDownOutside={event => { if (busy || hasSecret) event.preventDefault(); }}
      onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
      className="fixed inset-x-0 bottom-0 z-[70] flex h-[min(36rem,calc(100dvh-1rem))] flex-col overflow-hidden rounded-t-3xl border border-edge bg-surface-overlay text-fg shadow-elevated sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:h-[min(36rem,calc(100dvh-3rem))] sm:w-[28rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl">
      <header className="relative max-h-[40%] shrink-0 overflow-y-auto px-6 pb-4 pt-6 text-center sm:px-8">
        <Button variant="ghost" className="absolute right-2 top-2 size-11 rounded-full p-0" aria-label={t.close} disabled={busy} onClick={dismiss}><X className="size-4" aria-hidden /></Button>
        {!needsApproval && <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl bg-surface-hover"><Icon className="size-6 text-accent-fg" strokeWidth={1.6} aria-hidden /></div>}
        <Dialog.Title ref={titleRef} tabIndex={-1} className="px-6 break-words text-xl font-semibold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          {connected ? t.connected : data?.displayName || data?.serverId || t.title}
        </Dialog.Title>
        {data && !guidedToken ? <p className="mt-1 truncate text-[13px] text-fg-muted" title={data.endpointOrigin}>{[protocol, data.transport === 'stdio' ? null : data.endpointOrigin].filter(Boolean).join(' · ')}</p> : null}
        {data?.purpose && !guidedToken && !needsApproval && !connected ? <p className="mt-2 break-words text-sm text-fg">{data.purpose}</p> : null}
        <Dialog.Description aria-live="polite" role={(data?.errorCode === 'credential_rejected' || !tokenRequired && (error || actionError || blocked || data?.expired || data?.reloadRequired)) ? 'alert' : undefined} className="mt-3 text-sm leading-relaxed text-fg-muted">{description}</Dialog.Description>
      </header>
      <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-4 sm:px-8" aria-busy={busy}>
        {!data && !error ? <div role="status" aria-label={t.loading} className="space-y-3"><Skeleton className="h-12 w-full rounded-xl" /><Skeleton className="h-4 w-3/4" /></div> : null}
        {approval ? <section className="space-y-3">
          <dl className="space-y-3 rounded-2xl bg-surface-base p-4 text-sm">
            <div><dt className="mb-1 text-xs text-fg-muted">{t.identity}</dt><dd className="break-all">{approval.accountId} / {approval.peerId}</dd></div>
            <div><dt className="mb-1 text-xs text-fg-muted">{t.endpoint}</dt><dd className="break-all">{approval.endpoint}</dd></div>
            <div><dt className="mb-1 text-xs text-fg-muted">{t.purpose}</dt><dd className="break-words leading-relaxed">{approval.purpose}</dd></div>
          </dl>
          <p className="text-xs leading-relaxed text-fg-muted">{t.shared}</p>
          {review}
        </section> : review ? review : tokenRequired && flexibleReauth ? <form id="mcp-setup-secret-form" className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (submitDisabled) return;
          const payload: Record<string, string> = { method: reauthMethod };
          if (reauthMethod === 'bearer') payload.token = token;
          else if (reauthMethod === 'apiKey') { payload.apiKeyHeader = apiKeyHeader; payload.apiKey = apiKey; }
          else if (reauthMethod === 'headers') {
            payload.requestHeaders = JSON.stringify(nonEmptyHeaders.map(entry => [entry.key, entry.value]));
          }
          setToken(''); setApiKey(''); setCustomHeaders([createMcpHeaderEntry()]);
          void act('token', payload);
        }}>
          <label className="block text-sm font-medium text-fg">{t.authMethod}
            <Select aria-label={t.authMethod} className={cn(mcpInputClass, 'mt-1.5')} value={reauthMethod} disabled={busy || waitingRetry}
              onChange={event => { setReauthMethod(event.target.value as ReauthMethod); setActionError(false); }}>
              {(['bearer', 'apiKey', 'headers', 'oauth', 'none'] as const).map(mode => (
                <SelectOption key={mode} value={mode}>{t.authMethods[mode]}</SelectOption>
              ))}
            </Select>
          </label>
          {reauthMethod === 'bearer' ? <div className="space-y-2">
            <label htmlFor="mcp-setup-token" className="block text-sm font-medium">Access Token / Bearer Token</label>
            <SecretInput id="mcp-setup-token" value={token} onChange={value => { setToken(value); setActionError(false); }} disabled={busy || waitingRetry} autoComplete="off" hideCopy className="[&_button]:size-11 [&_button]:p-3"
              ariaDescribedBy="mcp-secret-hint" ariaInvalid={data.errorCode === 'credential_rejected' || actionError}
              inputClassName="min-h-12 rounded-xl pr-14 text-base" labels={messages(language).connectorsSettings.secretInputLabels} />
            <p className="text-xs text-fg-muted">{t.bearerHint}</p>
          </div> : null}
          {reauthMethod === 'apiKey' ? <div className="space-y-3">
            <label className="block text-sm font-medium text-fg">{t.apiKeyHeaderLabel}
              <input className={cn(mcpInputClass, 'mt-1.5')} placeholder="X-API-Key" value={apiKeyHeader} disabled={busy || waitingRetry} onChange={event => { setApiKeyHeader(event.target.value); setActionError(false); }} />
            </label>
            <div className="space-y-2">
              <label htmlFor="mcp-setup-apikey" className="block text-sm font-medium">API Key</label>
              <SecretInput id="mcp-setup-apikey" value={apiKey} onChange={value => { setApiKey(value); setActionError(false); }} disabled={busy || waitingRetry} autoComplete="off" hideCopy className="[&_button]:size-11 [&_button]:p-3"
                ariaDescribedBy="mcp-secret-hint" ariaInvalid={data.errorCode === 'credential_rejected' || actionError}
                inputClassName="min-h-12 rounded-xl pr-14 text-base" labels={messages(language).connectorsSettings.secretInputLabels} />
            </div>
          </div> : null}
          {reauthMethod === 'headers' ? <McpHeaderFields headers={customHeaders} onChange={next => { setCustomHeaders(next); setActionError(false); }} t={mcpMessages} /> : null}
          {reauthMethod === 'oauth' ? <p className="text-xs leading-relaxed text-fg-muted">{t.oauthHint}</p> : null}
          {reauthMethod === 'none' ? <p className="text-xs leading-relaxed text-fg-muted">{t.noneHint}</p> : null}
          <p id="mcp-secret-hint" className="flex items-start gap-1.5 text-xs leading-relaxed text-fg-muted"><LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span>{t.hint}</span></p>
          {actionError || data.phase === 'blocked' && !data.canProvideToken ? <p role="alert" className="text-sm text-danger">{t.failed}</p> : null}
        </form> : tokenRequired ? <form id="mcp-setup-secret-form" className="space-y-3" onSubmit={event => { event.preventDefault(); if (submitDisabled) return; const value = data.secretFields?.length ? Object.fromEntries(fields.map(field => [field.id, field.id === 'token' ? token : secrets[field.id] ?? ''])) : token; setToken(''); setSecrets({}); void act('token', value); }}>
          {guidedToken && data.helpUrl ? <a href={data.helpUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 flex-wrap items-center gap-x-2 text-sm font-medium text-accent-fg hover:underline">
            {t.tokenPortal} <span className="break-all text-xs font-normal text-fg-muted">{new URL(data.helpUrl).hostname} ↗</span>
          </a> : null}
          {fields.map(field => <div key={field.id} className="space-y-2"><label htmlFor={`mcp-setup-${field.id}`} className="block text-sm font-medium">{guidedToken ? 'MCP Token' : field.label}</label>
            <SecretInput id={`mcp-setup-${field.id}`} value={field.id === 'token' ? token : secrets[field.id] ?? ''} onChange={value => { if (field.id === 'token') setToken(value); else setSecrets(previous => ({ ...previous, [field.id]: value })); setActionError(false); }} disabled={busy || waitingRetry} autoComplete="off" hideCopy className="[&_button]:size-11 [&_button]:p-3"
            ariaDescribedBy="mcp-secret-hint" ariaInvalid={data.errorCode === 'credential_rejected' || actionError}
            inputClassName="min-h-12 rounded-xl pr-14 text-base" labels={messages(language).connectorsSettings.secretInputLabels} /></div>)}
          {!guidedToken && data.helpUrl ? <a href={data.helpUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-accent-fg">{language === 'zh' ? '获取访问密钥' : 'Get an access key'}</a> : null}
          <p id="mcp-secret-hint" className="flex items-start gap-1.5 text-xs leading-relaxed text-fg-muted"><LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span>
            {guidedToken ? <>{t.tokenRecipient} <span className="break-all">{data.planApproval?.endpoint ?? data.endpointOrigin}</span><br /></> : null}{t.hint}
          </span></p>
          {actionError || data.phase === 'blocked' && !data.canProvideToken ? <p role="alert" className="text-sm text-danger">{t.failed}</p> : null}
        </form> : connected && data?.returnChannel === 'weixin' ? <p role="status" className="py-5 text-center text-sm text-fg-muted">{t.returnWeixin}</p>
          : error || actionError || blocked || data?.expired || data?.reloadRequired ? null
            : data && !terminal && !authorizing ? <div role="status" aria-label={t.checking} className="space-y-3"><Skeleton className="h-12 w-full rounded-xl" /><Skeleton className="h-4 w-2/3" /></div> : null}
        {data && !terminal && !connected ? <details className="mt-5 text-sm text-fg-muted">
          <summary className="min-h-11 cursor-pointer py-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">{t.details}</summary>
          <div className="space-y-2 pb-2">
            {!approval && !guidedToken ? <p className="break-all text-xs">{data.endpointOrigin}</p> : null}
            {guidedToken && data.planApproval ? <>
              <p className="text-xs">{t.sourceUnverified}</p>
              {data.planApproval.sources.map(source => <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center break-all text-xs text-accent-fg hover:underline">{source.url}</a>)}
            </> : null}
            {data.phase !== 'approval_required' && !guidedToken && !flexibleReauth ? <Button variant="ghost" className="min-h-11 w-full justify-start text-xs" disabled={busy || waitingRetry} onClick={() => { automatic.current = ''; void act('advance'); }}>{t.check}</Button> : null}
            <Button variant="ghost" className="min-h-11 w-full justify-start text-xs" disabled={busy} onClick={() => void act('cancel')}>{t.cancel}</Button>
          </div>
        </details> : null}
      </div>
      <footer className="shrink-0 space-y-2 border-t border-edge/60 px-6 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-8">
        {needsApproval ? <Button variant="primary" className={primaryClass} disabled={busy} onClick={() => void act('approve')}>{busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}{busy ? t.checking : execution ? t.run : t.approve}</Button>
          : tokenRequired ? <Button variant="primary" className={primaryClass} form="mcp-setup-secret-form" type="submit" disabled={submitDisabled}>{busy ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}{busy ? t.checking : flexibleReauth ? t.submitReauth : t.submit}</Button>
            : authorizing && data?.authorizationUrl ? <Button asChild variant="primary" className={primaryClass}><a href={data.authorizationUrl} target="_blank" rel="noopener noreferrer">{t.login}</a></Button>
              : deliveryFailed ? <Button variant="primary" className={primaryClass} disabled={busy} onClick={() => void act('retry_delivery')}>{t.retryDelivery}</Button>
                : !connected && (blocked || data?.reloadRequired || error || actionError) ? <Button variant="primary" className={primaryClass} disabled={busy || waitingRetry} onClick={() => { automatic.current = ''; if (data?.phase === 'oauth_required') void act('authorize'); else if (data) void act('advance'); else void mutate(); }}>{t.check}</Button>
                  : connected || terminal ? <Button variant="primary" className={primaryClass} onClick={dismiss}>{data?.returnChannel === 'weixin' ? t.done : t.back}</Button> : null}
        {!connected && !terminal ? <Button variant="ghost" className="min-h-11 w-full rounded-xl text-sm" disabled={busy} onClick={dismiss}>{t.later}</Button> : null}
      </footer>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

export function McpConversationSetupPage() {
  const { setupId = '' } = useParams();
  const navigate = useNavigate();
  const language = useLocaleStore(state => state.language);
  const [closed, setClosed] = useState(false);
  useEffect(() => setClosed(false), [setupId]);
  return <main className="flex h-full min-h-0 items-center justify-center bg-surface-base p-6">
    {closed ? <section className="max-w-xs space-y-4 text-center"><Link2 className="mx-auto size-6 text-fg-muted" aria-hidden /><h1 className="text-lg font-medium text-fg">{copy[language].closed}</h1><Button onClick={() => setClosed(false)}>{copy[language].reopen}</Button></section> : <McpConversationSetupDialog setupId={setupId} onClose={setup => {
      if (setup?.returnChannel === 'weixin') setClosed(true);
      else navigate(setup ? `/chat/${setup.conversationId}` : '/chat', { replace: true });
    }} />}
  </main>;
}

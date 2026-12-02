import { ChevronDown, Globe, Loader2 } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { CopyTextRow } from '@/components/ui/copy-text-row';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import { cn } from '@/lib/cn';

import {
  deleteOAuthClientApi,
  revokeRemoteMcpGrantApi,
  saveRemoteMcpConfig,
  type McpServerOverviewDto,
} from './mcp-server-api';
import { mcpInputClass, mcpLabelClass } from './mcp-server-settings-fields';

type RemoteDraft = {
  enabled: boolean;
  mode: 'builtin' | 'external';
  resource: string;
  issuer: string;
  jwksUrl: string;
  origins: string;
  rateLimit: string;
  legacyJwt: boolean;
};

export function RemoteMcpSettings({ overview, reloadOverview, zh }: {
  overview: McpServerOverviewDto;
  reloadOverview: () => Promise<unknown>;
  zh: boolean;
}) {
  const { remote, remoteGrants, oauthClients } = overview;
  const [draft, setDraft] = useState<Partial<RemoteDraft>>({});
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [accessError, setAccessError] = useState<string>();
  const editButton = useRef<HTMLButtonElement>(null);
  const form: RemoteDraft = {
    enabled: remote.enabled,
    mode: remote.enabled ? remote.mode : 'builtin',
    resource: remote.enabled ? remote.resource : overview.suggestedRemoteResource,
    issuer: remote.enabled && remote.mode === 'external' ? remote.issuer : '',
    jwksUrl: remote.enabled ? remote.jwksUrl ?? '' : '',
    origins: remote.enabled ? remote.allowedOrigins.join('\n') : '',
    rateLimit: remote.enabled ? String(remote.rateLimitMax) : '120',
    legacyJwt: remote.enabled && remote.acceptedTokenTypes.includes('JWT'),
    ...draft,
  };

  const update = (patch: Partial<RemoteDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const closeEditor = () => {
    setEditing(false);
    setDraft({});
    setSaveError(undefined);
    requestAnimationFrame(() => editButton.current?.focus());
  };

  const save = async () => {
    setSaving(true);
    setSaveError(undefined);
    try {
      const origins = form.origins.split(/[\n,]+/).map((value) => value.trim()).filter(Boolean);
      const rateLimit = Number(form.rateLimit);
      await saveRemoteMcpConfig(form.enabled ? {
        enabled: true,
        config: {
          mode: form.mode,
          resource: form.resource.trim(),
          ...(form.mode === 'external' ? { issuer: form.issuer.trim(), jwksUrl: form.jwksUrl.trim() || undefined } : {}),
          ...(origins.length ? { allowedOrigins: origins } : {}),
          ...(form.mode === 'external' && form.legacyJwt
            ? { acceptedTokenTypes: ['at+jwt', 'JWT'], clientIdClaims: ['client_id', 'azp'], requireJti: false }
            : {}),
          ...(Number.isInteger(rateLimit) && rateLimit >= 1 ? { rateLimitMax: rateLimit } : {}),
        },
      } : { enabled: false });
      await reloadOverview();
      closeEditor();
      setSaved(true);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const changeAccess = async (action: () => Promise<void>) => {
    setAccessError(undefined);
    try {
      await action();
      await reloadOverview();
    } catch (error) {
      setAccessError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="space-y-6">
      <SettingsFormSection>
        <SettingsFormSectionHeader
          icon={Globe}
          title={zh ? '远程 MCP 服务' : 'Remote MCP server'}
          subtitle={remote.enabled
            ? (zh ? '在支持 MCP 的客户端添加此地址，然后按提示授权。' : 'Add this address to an MCP client, then follow its authorization prompts.')
            : (zh ? '启用服务后，外部客户端可通过 Streamable HTTP 和 OAuth 接入。' : 'Enable the server to connect external clients using Streamable HTTP and OAuth.')}
          titleAccessory={
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted">
              <span className={cn('size-1.5 rounded-full', remote.enabled ? 'bg-success-solid' : 'bg-fg-disabled')} aria-hidden />
              {remote.enabled ? (zh ? '已启用' : 'Enabled') : (zh ? '未启用' : 'Disabled')}
            </span>
          }
        />
        {remote.enabled ? (
          <CopyTextRow
            label={zh ? '连接地址' : 'Connection URL'}
            text={remote.resource}
            labels={{
              copy: zh ? '复制' : 'Copy',
              copied: zh ? '已复制' : 'Copied',
              copyFailed: zh ? '无法写入剪贴板，请手动复制。' : 'Could not copy to the clipboard. Copy the address manually.',
            }}
          />
        ) : null}
        <div className={cn('flex flex-wrap items-center justify-between gap-2', remote.enabled && 'mt-3')}>
          <Button
            ref={editButton}
            variant="tonal"
            aria-expanded={editing}
            aria-controls="mcp-remote-settings-form"
            disabled={saving}
            onClick={() => {
              if (editing) closeEditor();
              else {
                setSaved(false);
                setEditing(true);
              }
            }}
          >
            {zh ? '远程设置' : 'Remote settings'}
            <ChevronDown className={cn('size-4', editing && 'rotate-180')} aria-hidden />
          </Button>
          {saved ? <p role="status" className="text-xs text-success-fg">{zh ? '远程设置已保存。' : 'Remote settings saved.'}</p> : null}
        </div>

        <form
          id="mcp-remote-settings-form"
          hidden={!editing}
          noValidate
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!saving) void save();
          }}
        >
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-medium text-fg">
              <input type="checkbox" className="ui-checkbox" checked={form.enabled} onChange={(event) => update({ enabled: event.target.checked })} />
              {zh ? '启用远程接入' : 'Enable remote access'}
            </label>
            {form.enabled ? (
              <>
                <div className="space-y-1.5">
                  <label className={mcpLabelClass} htmlFor="mcp-resource-url">{zh ? '对外连接地址' : 'Public connection URL'}</label>
                  <input
                    id="mcp-resource-url"
                    className={cn(mcpInputClass, 'font-mono text-xs')}
                    value={form.resource}
                    onChange={(event) => update({ resource: event.target.value })}
                    placeholder="https://gateway.example.com/mcp"
                    aria-describedby="mcp-resource-url-hint"
                  />
                  <p id="mcp-resource-url-hint" className="text-xs text-fg-muted">
                    {zh ? '使用客户端可访问的地址，以 /mcp 结尾。' : 'Use an address reachable by the client and ending in /mcp.'}
                  </p>
                </div>
                <div className="space-y-1.5 @md:max-w-md">
                  <label className={mcpLabelClass} htmlFor="mcp-remote-mode">{zh ? 'OAuth 认证模式' : 'OAuth mode'}</label>
                  <Select
                    id="mcp-remote-mode"
                    className="w-full"
                    disabled={saving}
                    value={form.mode}
                    onChange={(event) => update({ mode: event.target.value === 'external' ? 'external' : 'builtin' })}
                  >
                    <SelectOption value="builtin">{zh ? '内置 OAuth（支持动态注册）' : 'Built-in OAuth (dynamic registration)'}</SelectOption>
                    <SelectOption value="external">{zh ? '外部 OAuth 授权服务器' : 'External OAuth authorization server'}</SelectOption>
                  </Select>
                </div>
                {form.mode === 'external' ? (
                  <div className="grid gap-4 @lg:grid-cols-2">
                    <div className="space-y-1.5">
                      <label className={mcpLabelClass} htmlFor="mcp-issuer-url">Issuer URL</label>
                      <input
                        id="mcp-issuer-url"
                        className={cn(mcpInputClass, 'font-mono text-xs')}
                        value={form.issuer}
                        onChange={(event) => update({ issuer: event.target.value })}
                        placeholder="https://login.example.com/"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className={mcpLabelClass} htmlFor="mcp-jwks-url">JWKS URL</label>
                      <input
                        id="mcp-jwks-url"
                        className={cn(mcpInputClass, 'font-mono text-xs')}
                        value={form.jwksUrl}
                        onChange={(event) => update({ jwksUrl: event.target.value })}
                        placeholder="https://login.example.com/.well-known/jwks.json"
                      />
                    </div>
                  </div>
                ) : null}
                <details>
                  <summary className="w-fit cursor-pointer rounded-sm py-1 text-sm font-medium text-fg">
                    {zh ? '高级选项' : 'Advanced options'}
                  </summary>
                  <div className="mt-2 grid gap-4 @lg:grid-cols-[minmax(0,1fr)_minmax(0,12rem)]">
                    <div className="space-y-1.5">
                      <label className={mcpLabelClass} htmlFor="mcp-allowed-origins">{zh ? '允许的浏览器 Origin（每行一个）' : 'Allowed browser origins (one per line)'}</label>
                      <textarea
                        id="mcp-allowed-origins"
                        rows={2}
                        className={cn(mcpInputClass, 'block font-mono text-xs')}
                        value={form.origins}
                        onChange={(event) => update({ origins: event.target.value })}
                        placeholder={'https://claude.ai\nhttp://localhost:6274'}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className={mcpLabelClass} htmlFor="mcp-rate-limit">{zh ? '单连接限流（次/分钟）' : 'Rate limit (requests/min)'}</label>
                      <input
                        id="mcp-rate-limit"
                        type="number"
                        min={1}
                        max={10000}
                        className={mcpInputClass}
                        value={form.rateLimit}
                        onChange={(event) => update({ rateLimit: event.target.value })}
                      />
                    </div>
                    {form.mode === 'external' ? (
                      <label className="flex cursor-pointer items-start gap-2 text-xs text-fg @lg:col-span-2">
                        <input
                          type="checkbox"
                          className="ui-checkbox shrink-0"
                          checked={form.legacyJwt}
                          onChange={(event) => update({ legacyJwt: event.target.checked })}
                        />
                        {zh ? '兼容通用 IdP（允许 typ=JWT、azp 作为 client_id、可选 jti）' : 'Compatibility mode (accept typ=JWT, azp as client_id, optional jti)'}
                      </label>
                    ) : null}
                  </div>
                </details>
              </>
            ) : null}
            {saveError ? <p role="alert" className="text-sm text-danger-fg">{saveError}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={closeEditor}>{zh ? '取消' : 'Cancel'}</Button>
              <Button variant="primary" type="submit">
                {saving ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {zh ? '保存远程设置' : 'Save remote settings'}
              </Button>
            </div>
          </fieldset>
        </form>
      </SettingsFormSection>

      <section aria-labelledby="mcp-remote-grants-heading">
        <h2 id="mcp-remote-grants-heading" className="text-sm font-semibold text-fg">{zh ? '远程 OAuth 授权' : 'Remote OAuth grants'}</h2>
        {accessError ? <p role="alert" className="mt-2 text-sm text-danger-fg">{accessError}</p> : null}
        {remoteGrants.length ? (
          <ul className="mt-2 divide-y divide-edge-subtle">
            {remoteGrants.map((grant) => (
              <li key={grant.connectionId} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0 text-sm">
                  <p className="break-all font-medium text-fg">{grant.name ?? grant.clientId}</p>
                  <p className="mt-1 break-all text-xs text-fg-muted">
                    <span className="font-mono">{grant.subject}</span>
                    {' · '}{grant.capabilityIds.length} {zh ? '项能力' : 'capabilities'}
                    {grant.stats ? ` · ${grant.stats.totalCalls} ${zh ? '次调用' : 'calls'}` : ''}
                  </p>
                  {grant.name ? <p className="mt-1 break-all font-mono text-xs text-fg-subtle">{grant.clientId}</p> : null}
                </div>
                <Button
                  variant="ghost"
                  className="shrink-0 px-2 py-1.5 text-xs"
                  aria-label={zh ? `吊销 ${grant.name ?? grant.clientId}` : `Revoke ${grant.name ?? grant.clientId}`}
                  onClick={() => void changeAccess(() => revokeRemoteMcpGrantApi(grant.connectionId))}
                >
                  {zh ? '吊销' : 'Revoke'}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-fg-muted">{zh ? '尚无远程客户端获得授权。' : 'No remote clients have been authorized yet.'}</p>
        )}
      </section>

      {oauthClients.length ? (
        <section aria-labelledby="mcp-oauth-clients-heading">
          <h2 id="mcp-oauth-clients-heading" className="text-sm font-semibold text-fg">{zh ? '已注册的 OAuth 客户端' : 'Registered OAuth clients'}</h2>
          <ul className="mt-2 divide-y divide-edge-subtle">
            {oauthClients.map((client) => (
              <li key={client.clientId} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="break-all text-sm font-medium text-fg">{client.clientName}</p>
                  <p className="mt-1 break-all font-mono text-xs text-fg-muted">{client.clientId} · {client.redirectUris.join(', ')}</p>
                </div>
                <Button
                  variant="ghost"
                  className="shrink-0 px-2 py-1.5 text-xs"
                  aria-label={zh ? `删除 ${client.clientName}` : `Remove ${client.clientName}`}
                  onClick={() => void changeAccess(() => deleteOAuthClientApi(client.clientId))}
                >
                  {zh ? '删除' : 'Remove'}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

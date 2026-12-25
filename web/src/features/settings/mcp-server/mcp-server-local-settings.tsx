import { Check, ChevronUp, Copy, Loader2, Plus, Terminal } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { SettingsFormSection, SettingsFormSectionHeader } from '@/features/settings/settings-form-section';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';

import {
  createLocalMcpGrant,
  revokeLocalMcpGrant,
  type CreatedLocalGrantDto,
  type McpServerOverviewDto,
} from './mcp-server-api';
import { formatMcpTime, mcpInputClass, mcpLabelClass } from './mcp-server-settings-fields';

const localClients = {
  claudeDesktop: 'Claude Desktop',
  cursor: 'Cursor',
  codexToml: 'Codex',
  claudeCodeCli: 'Claude Code CLI',
} as const;

type LocalClient = keyof typeof localClients;

export function LocalMcpSettings({ overview, reloadOverview, zh }: {
  overview: McpServerOverviewDto;
  reloadOverview: () => Promise<unknown>;
  zh: boolean;
}) {
  const [issuing, setIssuing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [grantName, setGrantName] = useState('');
  const [toolset, setToolset] = useState('core-read');
  const [projectId, setProjectId] = useState('');
  const [expiryDays, setExpiryDays] = useState('');
  const [maxRuns, setMaxRuns] = useState('10');
  const [createdGrant, setCreatedGrant] = useState<CreatedLocalGrantDto | null>(null);
  const [issueError, setIssueError] = useState<string>();
  const [revokeError, setRevokeError] = useState<string>();
  const [client, setClient] = useState<LocalClient>('claudeDesktop');
  const [copiedSnippet, setCopiedSnippet] = useState<string>();
  const [copyError, setCopyError] = useState(false);
  const issueButton = useRef<HTMLButtonElement>(null);
  const snippetHeading = useRef<HTMLHeadingElement>(null);
  const snippet = (createdGrant?.snippets ?? overview.snippets)[client];
  const copied = snippet === copiedSnippet;

  const closeForm = () => {
    setIssuing(false);
    setIssueError(undefined);
    issueButton.current?.focus();
  };

  const createGrant = async () => {
    setIssueError(undefined);
    setCreating(true);
    try {
      const expiresInDays = expiryDays.trim() ? Number(expiryDays) : undefined;
      const maxConcurrentRuns = maxRuns.trim() ? Number(maxRuns) : undefined;
      const created = await createLocalMcpGrant({
        name: grantName.trim() || undefined,
        toolset,
        projectIds: projectId ? [projectId] : undefined,
        expiresInDays: Number.isInteger(expiresInDays) ? expiresInDays : undefined,
        maxConcurrentRuns: Number.isInteger(maxConcurrentRuns) ? maxConcurrentRuns : undefined,
      });
      setGrantName('');
      setCreatedGrant(created);
      setIssuing(false);
      setCopyError(false);
      requestAnimationFrame(() => snippetHeading.current?.focus());
      await reloadOverview();
    } catch (error) {
      setIssueError(error instanceof Error ? error.message : String(error));
    } finally {
      setCreating(false);
    }
  };

  const revokeGrant = async (connectionId: string) => {
    setRevokeError(undefined);
    try {
      await revokeLocalMcpGrant(connectionId);
      setCreatedGrant((current) => current?.connectionId === connectionId ? null : current);
      await reloadOverview();
    } catch (error) {
      setRevokeError(error instanceof Error ? error.message : String(error));
    }
  };

  const copySnippet = async () => {
    const ok = await copyTextToClipboard(snippet);
    setCopyError(!ok);
    if (!ok) return;
    setCopiedSnippet(snippet);
    window.setTimeout(() => setCopiedSnippet((current) => current === snippet ? undefined : current), 1800);
  };

  return (
    <div className="space-y-6">
      <SettingsFormSection>
        <SettingsFormSectionHeader
          icon={Terminal}
          title={zh ? '本机连接授权' : 'Local connection grants'}
          subtitle={zh ? '为同一台设备上的客户端签发 stdio 连接凭据。' : 'Issue stdio credentials for clients running on this device.'}
          className="mb-3"
        />
        <Button
          ref={issueButton}
          variant={issuing ? 'tonal' : 'primary'}
          aria-expanded={issuing}
          aria-controls="mcp-create-grant-form"
          disabled={creating}
          onClick={() => issuing ? closeForm() : setIssuing(true)}
        >
          {issuing ? <ChevronUp className="size-4" aria-hidden /> : <Plus className="size-4" aria-hidden />}
          {issuing ? (zh ? '收起表单' : 'Hide form') : (zh ? '新建连接凭据' : 'New connection grant')}
        </Button>
        <form
          id="mcp-create-grant-form"
          hidden={!issuing}
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!creating) void createGrant();
          }}
        >
          <fieldset className="min-w-0 space-y-4" disabled={creating}>
            <div className="grid gap-4 @lg:grid-cols-2">
              <div className="space-y-1.5">
                <label className={mcpLabelClass} htmlFor="mcp-grant-name">{zh ? '连接名称' : 'Connection name'}</label>
                <input
                  id="mcp-grant-name"
                  className={mcpInputClass}
                  value={grantName}
                  onChange={(event) => setGrantName(event.target.value)}
                  placeholder={zh ? '例如 Cursor' : 'e.g. Cursor'}
                />
              </div>
              <div className="space-y-1.5">
                <label className={mcpLabelClass} htmlFor="mcp-grant-toolset">{zh ? '能力组合' : 'Capability toolset'}</label>
                <Select
                  id="mcp-grant-toolset"
                  className="w-full"
                  disabled={creating}
                  value={toolset}
                  onChange={(event) => setToolset(event.target.value)}
                >
                  {overview.toolsets.map((item) => (
                    <SelectOption key={item.id} value={item.id}>{item.label} ({item.capabilityIds.length})</SelectOption>
                  ))}
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className={mcpLabelClass} htmlFor="mcp-grant-project">{zh ? '项目范围' : 'Project scope'}</label>
                <Select
                  id="mcp-grant-project"
                  className="w-full"
                  disabled={creating}
                  value={projectId}
                  onChange={(event) => setProjectId(event.target.value)}
                >
                  <SelectOption value="">{zh ? '整个个人工作区' : 'Entire workspace'}</SelectOption>
                  {overview.projects.map((project) => (
                    <SelectOption key={project.id} value={project.id}>{project.name}</SelectOption>
                  ))}
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className={mcpLabelClass} htmlFor="mcp-grant-expiry">{zh ? '有效期（天）' : 'Expiry (days)'}</label>
                  <input
                    id="mcp-grant-expiry"
                    type="number"
                    min={1}
                    max={3650}
                    className={mcpInputClass}
                    value={expiryDays}
                    onChange={(event) => setExpiryDays(event.target.value)}
                    placeholder={zh ? '永久' : 'Never'}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className={mcpLabelClass} htmlFor="mcp-grant-max-runs">{zh ? '并发上限' : 'Max concurrent runs'}</label>
                  <input
                    id="mcp-grant-max-runs"
                    type="number"
                    min={1}
                    max={50}
                    className={mcpInputClass}
                    value={maxRuns}
                    onChange={(event) => setMaxRuns(event.target.value)}
                  />
                </div>
              </div>
            </div>
            {issueError ? <p role="alert" className="text-sm text-danger-fg">{issueError}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={closeForm}>{zh ? '取消' : 'Cancel'}</Button>
              <Button variant="primary" type="submit">
                {creating ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {zh ? '签发凭据' : 'Issue grant'}
              </Button>
            </div>
          </fieldset>
        </form>
        {revokeError ? <p className="mt-3 text-sm text-danger-fg" role="alert">{revokeError}</p> : null}
        {overview.localGrants.length ? (
          <ul className="mt-3 divide-y divide-edge-subtle">
            {overview.localGrants.map((grant) => (
              <li key={grant.connectionId} className="flex items-start justify-between gap-3 py-3 last:pb-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <p className="break-all text-sm font-medium text-fg">{grant.name ?? grant.connectionId.slice(0, 8)}</p>
                    {grant.expired ? <span className="text-xs text-danger-fg">{zh ? '已过期' : 'Expired'}</span> : null}
                  </div>
                  <p className="mt-1 text-xs text-fg-muted">
                    {grant.toolset ? <><span className="font-mono">{grant.toolset}</span>{' · '}</> : null}
                    {grant.capabilityIds.length} {zh ? '项能力' : 'capabilities'}
                    {grant.projectIds?.length ? (zh ? ` · 限定 ${grant.projectIds.length} 个项目` : ` · ${grant.projectIds.length} project(s)`) : ''}
                  </p>
                  <p className="mt-1 break-all text-xs text-fg-subtle">
                    <span className="font-mono">{grant.connectionId}</span>
                    {grant.stats ? ` · ${grant.stats.totalCalls} ${zh ? '次调用' : 'calls'} (${grant.stats.errorCount} ${zh ? '次错误' : 'errors'})` : ''}
                    {grant.stats?.lastUsedAt ? ` · ${zh ? '最近使用' : 'Last used'} ${formatMcpTime(grant.stats.lastUsedAt, zh)}` : ''}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  className="shrink-0 px-2 py-1.5 text-xs"
                  aria-label={zh ? `吊销 ${grant.name ?? grant.connectionId}` : `Revoke ${grant.name ?? grant.connectionId}`}
                  onClick={() => void revokeGrant(grant.connectionId)}
                >
                  {zh ? '吊销' : 'Revoke'}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-fg-muted">{zh ? '尚无本机连接授权。' : 'No local connection grants yet.'}</p>
        )}
      </SettingsFormSection>

      <section aria-labelledby="mcp-snippet-heading" className="space-y-3">
        <div>
          <h2 ref={snippetHeading} id="mcp-snippet-heading" tabIndex={-1} className="w-fit text-sm font-semibold text-fg">
            {zh ? '客户端配置' : 'Client configuration'}
          </h2>
          {createdGrant ? (
            <p role="status" className="mt-1 text-sm text-warning-fg">
              {zh ? '新凭据已填入下方配置。令牌只显示这一次，请现在复制并妥善保存。' : 'Your new credential is in the configuration below. The token is shown once. Copy it now and store it securely.'}
            </p>
          ) : (
            <p className="mt-1 text-sm text-fg-muted">
              {zh ? '选择客户端并复制模板，用连接凭据替换占位符。' : 'Choose a client, copy the template, and replace the placeholder with a connection credential.'}
            </p>
          )}
        </div>

        <div className="min-w-0 rounded-xl bg-surface-hover/35">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3">
            <Select
              aria-label={zh ? '客户端' : 'Client'}
              value={client}
              onChange={(event) => {
                setClient(event.target.value as LocalClient);
                setCopyError(false);
              }}
            >
              {Object.entries(localClients).map(([id, label]) => <SelectOption key={id} value={id}>{label}</SelectOption>)}
            </Select>
            <Button variant="ghost" onClick={() => void copySnippet()}>
              {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
              {copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制配置' : 'Copy config')}
            </Button>
          </div>
          {copyError ? (
            <p role="alert" className="px-3 pt-2 text-xs text-danger-fg">
              {zh ? '无法写入剪贴板，请手动复制。' : 'Could not copy to the clipboard. Copy the configuration manually.'}
            </p>
          ) : null}
          <pre tabIndex={0} className="overflow-x-auto px-4 py-3 font-mono text-xs leading-relaxed text-fg"><code>{snippet}</code></pre>
        </div>
      </section>
    </div>
  );
}

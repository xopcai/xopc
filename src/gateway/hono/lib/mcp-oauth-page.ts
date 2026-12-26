import { OAUTH_BRAND_HTML } from '../../../auth/oauth/oauth-brand.js';
import { formatI18n } from '../../../i18n/format.js';
import type { ServerLocale } from '../../../i18n/locale.js';
import { mcpOAuthMessages } from '../../../i18n/mcp-oauth.js';
import { MCP_TOOLSETS } from '../../../mcp/product-tools.js';
import { MCP_OAUTH_BASE_PATH, MCP_WRITE_SCOPE } from '../../../mcp/remote-config.js';
import { renderStandaloneBaseCssVars } from '../../../generated/standalone-html-tokens.js';

const pageCss = `
  ${renderStandaloneBaseCssVars()}
  *, *::before, *::after { box-sizing: border-box; }
  body {
    min-height: 100vh; min-height: 100dvh; margin: 0; padding: 24px 16px;
    display: grid; place-items: center;
    background: var(--canvas); color: var(--text); font: 14px/1.55 var(--font-sans);
  }
  main {
    width: min(100%, 34rem); padding: clamp(20px, 5vw, 32px);
    background: var(--panel); border: 1px solid var(--edge);
    border-radius: var(--radius-2xl); box-shadow: var(--shadow-surface);
    overflow-wrap: anywhere;
  }
  .brand { display: flex; align-items: center; gap: 8px; margin-bottom: 20px; font-size: 16px; font-weight: 650; }
  .logo-mark { width: 26px; height: 26px; flex: none; }
  h1 { margin: 0; font-size: clamp(21px, 5vw, 25px); line-height: 1.25; font-weight: 650; }
  .intro { margin: 8px 0 0; color: var(--muted); }
  .intro strong { color: var(--text); font-weight: 600; }
  .details { margin: 20px 0; padding: 2px 12px; border-radius: var(--radius-xl); background: var(--grouped); }
  .details div { display: grid; grid-template-columns: minmax(0, 9rem) minmax(0, 1fr); gap: 12px; padding: 8px 0; }
  .details div + div { border-top: 1px solid var(--edge-subtle); }
  dt { color: var(--muted); font-size: 13px; }
  dd { margin: 0; }
  code { color: var(--muted); font: 12px/1.5 var(--font-mono); }
  .fields { display: grid; gap: 14px; }
  .field { min-width: 0; }
  label { display: block; margin-bottom: 5px; font-weight: 600; }
  input, select, button { font: inherit; }
  input, select {
    width: 100%; min-height: 44px; padding: 8px 12px;
    border: 1px solid var(--edge); border-radius: var(--radius-lg);
    background: var(--panel); color: var(--text);
  }
  :is(input, select, button):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  input[aria-invalid="true"] { border-color: var(--danger-fg); }
  .error { margin: 8px 0 0; color: var(--danger-fg); font-size: 13px; }
  .actions {
    display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px;
    margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--edge-subtle);
  }
  button { min-height: 44px; padding: 8px 14px; border: 1px solid transparent; border-radius: var(--radius-lg); cursor: pointer; font-weight: 600; }
  .approve { background: var(--accent); color: var(--on-accent); }
  .approve:hover { background: var(--accent-hover); }
  .deny { background: var(--panel); color: var(--text); border-color: var(--edge); }
  .deny:hover { background: var(--hover); }
  @media (max-width: 400px) {
    .details div { grid-template-columns: 1fr; gap: 2px; }
    .actions button { flex: 1 1 auto; }
  }
`;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderPage(locale: ServerLocale, title: string, content: string): string {
  return `<!doctype html>
<html lang="${locale === 'zh' ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · xopc</title>
  <style>${pageCss}</style>
</head>
<body>
  <main>
    ${OAUTH_BRAND_HTML}
    <h1>${escapeHtml(title)}</h1>
    ${content}
  </main>
</body>
</html>`;
}

export type McpOAuthPageError = 'invalidClient' | 'invalidProof' | 'invalidTarget' | 'authorizationFailed';

export function renderMcpOAuthErrorPage(locale: ServerLocale, reason: McpOAuthPageError): string {
  const messages = mcpOAuthMessages[locale];
  return renderPage(locale, messages.failed, `<p class="intro">${escapeHtml(messages[reason])}</p>`);
}

export function renderMcpOAuthConsentPage(params: {
  locale: ServerLocale;
  clientName: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  resource: string;
  scopes: string[];
  needsOwnerSecret: boolean;
  projects: Array<{ id: string; name: string }>;
  csrfToken?: string;
  selectedToolset?: string;
  selectedProjectId?: string;
  invalidOwnerSecret?: boolean;
}): string {
  const { locale } = params;
  const messages = mcpOAuthMessages[locale];
  const scopeList = params.scopes.join(' ');
  const includesWrite = params.scopes.includes(MCP_WRITE_SCOPE);
  const localizedToolsets: Readonly<Partial<Record<string, string>>> = messages.toolsets;
  const toolsetOptions = [
    ...MCP_TOOLSETS.filter(toolset => includesWrite || !toolset.includesWrite)
      .map(({ id, label }) => ({ id, label: localizedToolsets[id] ?? label })),
    includesWrite
      ? { id: 'full-write', label: messages.toolsets['full-write'] }
      : { id: 'full-read', label: messages.toolsets['full-read'] },
  ];
  const projectOptions = [{ id: '', name: messages.allProjects }, ...params.projects];
  const request = formatI18n(messages.request, { client: `<strong><bdi>${escapeHtml(params.clientName)}</bdi></strong>` });
  const hiddenFields = Object.entries({
    locale,
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    resource: params.resource,
    scope: scopeList,
    ...(params.csrfToken ? { csrf_token: params.csrfToken } : {}),
  }).map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`).join('\n    ');

  // Enter in the credential field should approve, even though Deny is the first visible action.
  const defaultSubmit = params.needsOwnerSecret ? '<button type="submit" name="decision" value="approve" hidden></button>' : '';

  return renderPage(locale, messages.heading, `<p class="intro">${request}</p>
    <dl class="details">
      <div><dt>${messages.scopes}</dt><dd>${includesWrite ? messages.write : messages.read} <code>${escapeHtml(scopeList)}</code></dd></div>
      <div><dt>${messages.redirect}</dt><dd><code dir="ltr">${escapeHtml(params.redirectUri)}</code></dd></div>
      <div><dt>${messages.resource}</dt><dd><code dir="ltr">${escapeHtml(params.resource)}</code></dd></div>
      <div><dt>${messages.clientId}</dt><dd><code dir="ltr">${escapeHtml(params.clientId)}</code></dd></div>
    </dl>
    <form method="POST" action="${MCP_OAUTH_BASE_PATH}/authorize">
      ${hiddenFields}
      ${defaultSubmit}
      <div class="fields">
        <div class="field">
          <label for="toolset">${messages.toolset}</label>
          <select id="toolset" name="toolset">
            ${toolsetOptions.map(({ id, label }) => renderOption(id, label, params.selectedToolset)).join('')}
          </select>
        </div>
        ${params.projects.length ? `<div class="field">
          <label for="project_id">${messages.project}</label>
          <select id="project_id" name="project_id">
            ${projectOptions.map(({ id, name }) => renderOption(id, name, params.selectedProjectId)).join('')}
          </select>
        </div>` : ''}
        ${params.needsOwnerSecret ? `<div class="field">
          <label for="owner_secret">${messages.ownerSecret}</label>
          <input id="owner_secret" type="password" name="owner_secret" required autocomplete="current-password"${params.invalidOwnerSecret ? ' aria-invalid="true" aria-describedby="owner-error"' : ''} />
          ${params.invalidOwnerSecret ? `<p id="owner-error" class="error" role="alert">${messages.invalidOwnerSecret}</p>` : ''}
        </div>` : ''}
      </div>
      <div class="actions">
        <button class="deny" type="submit" name="decision" value="deny" formnovalidate>${messages.deny}</button>
        <button class="approve" type="submit" name="decision" value="approve">${messages.approve}</button>
      </div>
    </form>`);
}

function renderOption(value: string, label: string, selected: string | undefined): string {
  return `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
}

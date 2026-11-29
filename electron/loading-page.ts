/**
 * Minimal startup screen shown while the embedded gateway process becomes healthy.
 * Loaded as a data: URL so no extra asset packaging is required.
 *
 * Copy mirrors web default-locale rule: `en` / `en-*` → English UI; otherwise Chinese.
 */

import {
  SHELL_FONT_MONO,
  SHELL_FONT_SANS,
  SHELL_PALETTES,
  SHELL_RADII,
  SHELL_SHADOWS,
  SHELL_STATUS,
  normalizeShellColorScheme,
  type ShellColorScheme,
} from './generated/shell-tokens.js';
import type { GatewayStartupFailure } from './startup-failure.js';

function uiLangFromAppLocale(locale: string): 'en' | 'zh' {
  const t = locale.trim().toLowerCase().replace(/_/g, '-');
  if (!t || t === 'en' || t.startsWith('en-')) return 'en';
  return 'zh';
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return ch;
    }
  });
}

function valueOrDash(value: unknown): string {
  if (value === undefined || value === null || value === '') return '-';
  return String(value);
}

function detailRow(label: string, value: unknown): string {
  return `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(valueOrDash(value))}</dd>`;
}

function recoveryCopy(lang: 'en' | 'zh', failure: GatewayStartupFailure): Record<string, string> {
  if (lang === 'en') {
    const schemaTooOld = failure.kind === 'database_schema_too_old';
    const migrationFailed = failure.kind === 'database_migration_failed';
    const schemaTooNew = failure.kind === 'database_schema_too_new';
    const migrationGap = failure.kind === 'database_migration_gap';
    const portInUse = failure.kind === 'port_in_use';
    const incompatible = failure.kind === 'gateway_protocol_incompatible';
    return {
      eyebrow: 'Startup recovery',
      title: schemaTooOld ? 'This database needs an earlier upgrade path' : migrationFailed ? 'The database upgrade could not finish' : incompatible ? 'Desktop and Gateway versions are incompatible' : schemaTooNew
        ? 'Update xopc to open your local data'
        : migrationGap
          ? 'This build is missing a database migration'
          : portInUse
            ? 'The local service port is already in use'
            : 'xopc could not start',
      body: schemaTooOld
        ? 'This database predates the supported upgrade range. Keep your data folder and use a release that supports this database, or contact support for an upgrade path.'
        : migrationFailed
        ? 'The database upgrade was rolled back. Keep the original database and the pre-upgrade backup, and copy the diagnostic report for support.'
        : incompatible
        ? 'A running Gateway uses a different desktop protocol. Update the desktop and Gateway to the same build, restart the Gateway, then retry. xopc has not stopped the existing service.'
        : schemaTooNew
        ? 'Your local database was created by a newer xopc version. To protect your data, this app stopped before opening it.'
        : migrationGap
          ? 'The app cannot safely migrate the local database because a required migration file is missing from this build.'
          : portInUse
            ? 'Another process is using the port xopc needs. Stop that process, choose another local port, or retry after the port is free.'
            : 'xopc kept the recovery screen open so you can retry, update, or copy a redacted diagnostic report.',
      kindLabel: 'Reason',
      dbVersionLabel: 'Database version',
      appVersionLabel: 'App schema version',
      minimumVersionLabel: 'Minimum supported upgrade version',
      portLabel: 'Local service port',
      dbPathLabel: 'Database path',
      configPathLabel: 'Config path',
      updateGuidance: 'Install the latest xopc version before retrying. A newer release may already include a fix for this startup issue.',
      databaseRecoveryGuide: 'View database recovery steps',
      safetyNote: schemaTooOld || migrationFailed ? 'Do not delete xopc.db, change its schema version, or separate it from its WAL/SHM files. Back up the entire data folder before recovery.' : incompatible ? 'Do not delete your data, reset device identity, or change model keys. For a packaged install, stop the separately running Gateway so xopc can start its bundled service.' : schemaTooNew
        ? 'Your data has not been downgraded or modified. Update xopc, then retry opening it.'
        : migrationGap
          ? 'Your data has not been modified. Install a build that includes the missing migration, then retry.'
          : portInUse
            ? 'Your data is safe. Free the port or choose another local port, then retry.'
            : 'Your data is safe. Use the diagnostic details if the issue keeps happening.',
      checkUpdate: failure.isPackaged ? 'Check and download update' : 'Check for packaged updates',
      installUpdate: 'Restart and install',
      retry: 'Retry startup',
      openDataDir: 'Open data folder',
      copyDiagnostic: 'Collect and copy report',
      devHint: 'Development build: rebuild the desktop and local service bundles, then retry.',
      advancedTitle: 'Advanced options',
      diagnosticTitle: 'Diagnostic details',
      checking: 'Checking for updates…',
      updateAvailable: 'Update {version} is available. Downloading…',
      downloading: 'Downloading update: {percent}%',
      downloaded: 'Update {version} is ready to install.',
      notAvailable: 'No packaged update is available from the configured feed.',
      updateError: 'Update check failed: {message}',
      retrying: 'Retrying xopc startup…',
      retryFailed: 'xopc still could not start.',
      openDirFailed: 'Could not open the data folder.',
      copied: 'Redacted diagnostic report copied.',
      copyFailed: 'Could not collect diagnostics. Run `xopc support report` in a terminal.',
      collectingDiagnostic: 'Collecting diagnostics…',
      noApi: 'Desktop recovery API is unavailable.',
    };
  }

  const schemaTooOld = failure.kind === 'database_schema_too_old';
  const migrationFailed = failure.kind === 'database_migration_failed';
  const schemaTooNew = failure.kind === 'database_schema_too_new';
  const migrationGap = failure.kind === 'database_migration_gap';
  const portInUse = failure.kind === 'port_in_use';
  const incompatible = failure.kind === 'gateway_protocol_incompatible';
  return {
    eyebrow: '启动恢复',
    title: schemaTooOld ? '数据库需要更早版本的升级路径' : migrationFailed ? '数据库升级未能完成' : incompatible ? '桌面端与网关版本不兼容' : schemaTooNew
      ? '升级 xopc 后才能打开本地数据'
      : migrationGap
        ? '当前构建缺少数据库迁移'
        : portInUse
          ? '本地服务端口已被占用'
          : 'xopc 未能启动',
    body: schemaTooOld
      ? '数据库早于当前支持的升级范围。请保留数据目录，使用支持该数据库版本的应用，或联系支持获取升级方案。'
      : migrationFailed
      ? '数据库升级已回滚。请保留原数据库和升级前备份，复制诊断报告以便排查。'
      : incompatible
      ? '正在运行的网关使用了不同的桌面协议。请将桌面端与网关更新至同一版本，重启网关后重试。xopc 没有结束现有服务。'
      : schemaTooNew
      ? '你的本地数据库由更新版本的 xopc 创建。为了避免损坏数据，当前应用已停止打开它。'
      : migrationGap
        ? '当前构建缺少必要的迁移文件，应用无法安全迁移本地数据库。'
        : portInUse
          ? '另一个进程正在使用 xopc 所需的端口。请结束该进程、选择其他本地端口，或在端口释放后重试。'
          : 'xopc 已保留桌面恢复界面，你可以重试、更新，或复制脱敏后的诊断报告。',
    kindLabel: '原因',
    dbVersionLabel: '数据库版本',
    appVersionLabel: '应用所需数据库版本',
    minimumVersionLabel: '最低可升级版本',
    portLabel: '本地服务端口',
    dbPathLabel: '数据库路径',
    configPathLabel: '配置路径',
    updateGuidance: '请先安装最新版本的 xopc 再重试，新版本可能已经修复了此次启动问题。',
    databaseRecoveryGuide: '查看数据库恢复步骤',
    safetyNote: schemaTooOld || migrationFailed ? '请勿删除 xopc.db、修改数据库版本号，或将其与 WAL/SHM 文件拆开。恢复前请备份整个数据目录。' : incompatible ? '无需删除数据、重置设备身份或更换模型密钥。正式安装时，可先停止独立运行的网关，再重试，让 xopc 启动随应用附带的服务。' : schemaTooNew
      ? '你的数据没有被降级或修改。升级 xopc 后重试即可继续打开。'
      : migrationGap
        ? '你的数据没有被修改。请安装包含缺失迁移的构建，然后重试。'
        : portInUse
          ? '你的数据是安全的。释放端口或选择其他本地端口后重试。'
          : '你的数据是安全的。如果问题持续发生，请使用诊断信息排查。',
    checkUpdate: failure.isPackaged ? '检查并下载最新版' : '检查正式版更新',
    installUpdate: '重启并安装',
    retry: '重新启动',
    openDataDir: '打开数据目录',
    copyDiagnostic: '收集并复制报告',
    devHint: '开发构建：请重新构建桌面端和本地服务产物，然后重试。',
    advancedTitle: '高级选项',
    diagnosticTitle: '诊断详情',
    checking: '正在检查更新…',
    updateAvailable: '发现更新 {version}，正在下载…',
    downloading: '正在下载更新：{percent}%',
    downloaded: '更新 {version} 已准备好安装。',
    notAvailable: '当前更新源没有可用的正式版更新。',
    updateError: '检查更新失败：{message}',
    retrying: '正在重新启动 xopc…',
    retryFailed: 'xopc 仍然未能启动。',
    openDirFailed: '无法打开数据目录。',
    copied: '已复制脱敏后的诊断报告。',
    copyFailed: '诊断信息收集失败，请在终端运行 `xopc support report`。',
    collectingDiagnostic: '正在收集诊断信息…',
    noApi: '桌面恢复 API 不可用。',
  };
}

export function getStartupRecoveryPageDataUrl(
  appLocale: string,
  failure: GatewayStartupFailure,
  themePreference: 'light' | 'dark' | 'system' = 'system',
  colorScheme: ShellColorScheme = 'default',
): string {
  const lang = uiLangFromAppLocale(appLocale || 'en');
  const isEn = lang === 'en';
  const htmlLang = isEn ? 'en' : 'zh-CN';
  const copy = recoveryCopy(lang, failure);
  const diagnostic = JSON.stringify(failure, null, 2);
  const showUpdatePrimary = Boolean(failure.isPackaged);
  const scheme = normalizeShellColorScheme(colorScheme);
  const light = SHELL_PALETTES[scheme].light;
  const dark = SHELL_PALETTES[scheme].dark;
  const radii = SHELL_RADII[scheme];
  const darkMediaQuery =
    themePreference === 'dark'
      ? 'all'
      : themePreference === 'light'
        ? 'not all'
        : '(prefers-color-scheme: dark)';
  const devCommand = [
    'pnpm install',
    'pnpm run build',
    'pnpm run electron:vite:build',
    'pnpm run electron:server:build',
    'pnpm run electron:extensions:build',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>xopc</title>
  <style>
    :root {
      color-scheme: light dark;
      --canvas: ${light.surface.canvas};
      --panel: ${light.surface.panel};
      --grouped: ${light.surface.grouped};
      --inset: ${light.surface.inset};
      --text: ${light.text.fg};
      --muted: ${light.text.muted};
      --subtle: ${light.text.subtle};
      --edge: ${light.edge.default};
      --accent: ${light.accent.solid};
      --accent-hover: ${light.accent.hover};
      --accent-soft: ${light.accent.soft};
      --accent-fg: ${light.accent.fg};
      --on-accent: ${light.accent.on};
      --shadow: ${SHELL_SHADOWS.light.elevated};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 2rem;
      font-family: ${SHELL_FONT_SANS};
      background: var(--canvas);
      color: var(--text);
      -webkit-app-region: drag;
    }
    main {
      width: min(48rem, 100%);
      border: 1px solid var(--edge);
      border-radius: ${radii.xl}px;
      background: var(--panel);
      padding: 1.5rem;
      box-shadow: var(--shadow);
      -webkit-app-region: no-drag;
    }
    .eyebrow {
      margin: 0 0 0.5rem;
      font-size: 0.75rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--accent-fg);
    }
    h1 {
      margin: 0;
      font-size: 1.5rem;
      line-height: 1.25;
      font-weight: 600;
    }
    p {
      margin: 0.75rem 0 0;
      color: var(--muted);
      line-height: 1.6;
      font-size: 0.9375rem;
    }
    dl {
      display: grid;
      grid-template-columns: minmax(9rem, max-content) 1fr;
      gap: 0.5rem 1rem;
      margin: 1.25rem 0;
      padding: 1rem;
      border-radius: ${radii.lg}px;
      background: var(--grouped);
      font-size: 0.875rem;
    }
    dt { color: var(--subtle); }
    dd {
      margin: 0;
      min-width: 0;
      color: var(--text);
      word-break: break-word;
      font-family: ${SHELL_FONT_MONO};
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      margin-top: 1.25rem;
    }
    button {
      border: 1px solid var(--edge);
      border-radius: ${radii.md}px;
      background: var(--panel);
      color: var(--text);
      padding: 0.625rem 0.875rem;
      font: inherit;
      font-size: 0.875rem;
      font-weight: 500;
      cursor: pointer;
    }
    button.primary {
      border-color: var(--accent);
      background: var(--accent);
      color: var(--on-accent);
      font-weight: 600;
    }
    button.primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    button:disabled {
      cursor: not-allowed;
      opacity: 0.55;
    }
    .dev {
      display: ${failure.isPackaged ? 'none' : 'block'};
      margin-top: 1.25rem;
    }
    .notice {
      margin-top: 1rem;
      border-radius: ${radii.md}px;
      background: var(--accent-soft);
      color: var(--accent-fg);
      padding: 0.75rem 0.875rem;
      font-size: 0.875rem;
      line-height: 1.5;
    }
    pre {
      overflow: auto;
      max-height: 11rem;
      margin: 0.75rem 0 0;
      border-radius: ${radii.md}px;
      background: var(--inset);
      color: var(--text);
      padding: 0.875rem;
      font-family: ${SHELL_FONT_MONO};
      font-size: 0.8125rem;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
    details {
      margin-top: 1.25rem;
      color: var(--muted);
      font-size: 0.875rem;
    }
    summary { cursor: pointer; }
    #status {
      margin-top: 1rem;
      min-height: 1.25rem;
      font-size: 0.875rem;
      color: var(--muted);
    }
    @media ${darkMediaQuery} {
      :root {
        --canvas: ${dark.surface.canvas};
        --panel: ${dark.surface.panel};
        --grouped: ${dark.surface.grouped};
        --inset: ${dark.surface.inset};
        --text: ${dark.text.fg};
        --muted: ${dark.text.muted};
        --subtle: ${dark.text.subtle};
        --edge: ${dark.edge.default};
        --accent: ${dark.accent.solid};
        --accent-hover: ${dark.accent.hover};
        --accent-soft: ${dark.accent.soft};
        --accent-fg: ${dark.accent.fg};
        --on-accent: ${dark.accent.on};
        --shadow: ${SHELL_SHADOWS.dark.elevated};
      }
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">${escapeHtml(copy.eyebrow)}</p>
    <h1>${escapeHtml(copy.title)}</h1>
    <p>${escapeHtml(copy.body)}</p>
    ${failure.kind === 'database_schema_too_old'
      ? `<p><a href="https://xopcai.github.io/xopc/update#database-upgrades" target="_blank" rel="noopener noreferrer">${escapeHtml(copy.databaseRecoveryGuide)}</a></p>`
      : failure.isPackaged ? `<div class="notice update-guidance">${escapeHtml(copy.updateGuidance)}</div>` : ''}
    <div class="notice">${escapeHtml(copy.safetyNote)}</div>
    <dl>
      ${detailRow(copy.kindLabel, failure.kind)}
      ${detailRow(copy.dbVersionLabel, valueOrDash(failure.dbVersion))}
      ${detailRow(copy.appVersionLabel, valueOrDash(failure.appVersion))}
      ${failure.minimumVersion === undefined ? '' : detailRow(copy.minimumVersionLabel, failure.minimumVersion)}
      ${detailRow(copy.portLabel, valueOrDash(failure.port))}
      ${detailRow(copy.dbPathLabel, failure.dbPath)}
      ${detailRow(copy.configPathLabel, failure.configPath)}
    </dl>
    <div class="actions">
      ${showUpdatePrimary ? `<button id="check" class="primary">${escapeHtml(copy.checkUpdate)}</button>` : ''}
      <button id="install" class="primary" style="display:none">${escapeHtml(copy.installUpdate)}</button>
      <button id="retry" class="${showUpdatePrimary ? '' : 'primary'}">${escapeHtml(copy.retry)}</button>
      <button id="copy">${escapeHtml(copy.copyDiagnostic)}</button>
    </div>
    <p id="status"></p>
    <section class="dev">
      <p>${escapeHtml(copy.devHint)}</p>
      <pre>${escapeHtml(devCommand)}</pre>
    </section>
    <details>
      <summary>${escapeHtml(copy.advancedTitle)}</summary>
      <div class="actions">
        <button id="open-dir">${escapeHtml(copy.openDataDir)}</button>
      </div>
      <p>${escapeHtml(copy.diagnosticTitle)}</p>
      <pre>${escapeHtml(diagnostic)}</pre>
    </details>
  </main>
  <script>
    (function () {
      var copy = ${JSON.stringify(copy)};
      var api = window.electronAPI && window.electronAPI.startup;
      var statusEl = document.getElementById('status');
      var checkBtn = document.getElementById('check');
      var installBtn = document.getElementById('install');
      var retryBtn = document.getElementById('retry');
      var openDirBtn = document.getElementById('open-dir');
      var copyBtn = document.getElementById('copy');

      function setStatus(text) {
        if (statusEl) statusEl.textContent = text || '';
      }

      function renderUpdateStatus(status) {
        if (!status || !status.state) return;
        if (status.state === 'checking') setStatus(copy.checking);
        else if (status.state === 'available') setStatus(copy.updateAvailable.replace('{version}', status.version || ''));
        else if (status.state === 'downloading') setStatus(copy.downloading.replace('{percent}', Math.max(0, Math.min(100, status.percent || 0)).toFixed(0)));
        else if (status.state === 'downloaded') {
          setStatus(copy.downloaded.replace('{version}', status.version || ''));
          if (installBtn) installBtn.style.display = '';
        } else if (status.state === 'not-available') setStatus(copy.notAvailable);
        else if (status.state === 'error') setStatus(copy.updateError.replace('{message}', status.message || ''));
      }

      if (!api) {
        setStatus(copy.noApi);
        return;
      }

      api.getUpdateStatus().then(renderUpdateStatus).catch(function () {});
      if (typeof api.onUpdateStatusChanged === 'function') api.onUpdateStatusChanged(renderUpdateStatus);

      checkBtn && checkBtn.addEventListener('click', function () {
        setStatus(copy.checking);
        api.checkUpdate().then(function (result) {
          if (result && result.ok === false) setStatus(result.message || copy.updateError.replace('{message}', ''));
        }).catch(function (err) {
          setStatus(String(err && err.message ? err.message : err));
        });
      });
      installBtn && installBtn.addEventListener('click', function () {
        api.quitAndInstall().catch(function (err) {
          setStatus(String(err && err.message ? err.message : err));
        });
      });
      retryBtn && retryBtn.addEventListener('click', function () {
        retryBtn.disabled = true;
        setStatus(copy.retrying);
        retryGateway().then(function (result) {
          if (!result || result.ok === false) {
            retryBtn.disabled = false;
            setStatus((result && result.message) || copy.retryFailed);
          }
        }).catch(function (err) {
          retryBtn.disabled = false;
          setStatus(String(err && err.message ? err.message : err));
        });
      });
      openDirBtn && openDirBtn.addEventListener('click', function () {
        api.openDataDir().then(function (result) {
          if (result && result.ok === false) setStatus(result.message || copy.openDirFailed);
        }).catch(function (err) {
          setStatus(String(err && err.message ? err.message : err));
        });
      });
      copyBtn && copyBtn.addEventListener('click', function () {
        copyBtn.disabled = true;
        setStatus(copy.collectingDiagnostic);
        api.copyDiagnostic().then(function (result) {
          setStatus(result && result.ok ? copy.copied : (result && result.message) || copy.copyFailed);
        }).catch(function (err) {
          setStatus(String(err && err.message ? err.message : err));
        }).finally(function () {
          copyBtn.disabled = false;
        });
      });

      function retryGateway() {
        return api.retryGateway();
      }
    })();
  </script>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function getLoadingPageDataUrl(
  appLocale: string,
  themePreference: 'light' | 'dark' | 'system' = 'system',
  colorScheme: ShellColorScheme = 'default',
): string {
  const lang = uiLangFromAppLocale(appLocale || 'en');
  const isEn = lang === 'en';
  const htmlLang = isEn ? 'en' : 'zh-CN';
  const scheme = normalizeShellColorScheme(colorScheme);
  const light = SHELL_PALETTES[scheme].light;
  const dark = SHELL_PALETTES[scheme].dark;
  const radii = SHELL_RADII[scheme];
  const eyebrow = isEn ? 'LOCAL SERVICE' : '本地服务';
  const title = isEn ? 'Starting xopc' : '正在启动 xopc';
  const hint = isEn ? 'Preparing local services…' : '正在准备本地服务…';
  const service = isEn ? 'xopc · Running locally' : 'xopc · 本地运行';
  const privacy = isEn ? 'Local-first · Your data stays yours' : '本地优先 · 你的数据由你掌控';
  const slowHint = isEn
    ? 'First launch or an update can take a little longer.'
    : '首次启动或更新后可能需要更长时间。';
  const verySlowHint = isEn
    ? 'Still working locally — xopc will keep trying.'
    : '仍在本地处理中，xopc 会继续尝试。';
  const phaseCopy = isEn
    ? {
        'preparing-workspace': 'Preparing your workspace…',
        'checking-core': 'Checking local services…',
        'starting-core': 'Starting local intelligence…',
        'connecting-assistant': 'Connecting your assistant…',
        'opening-workspace': 'Opening your workspace…',
      }
    : {
        'preparing-workspace': '正在准备工作区…',
        'checking-core': '正在检查本地服务…',
        'starting-core': '正在启动本地智能服务…',
        'connecting-assistant': '正在连接你的助手…',
        'opening-workspace': '正在打开工作区…',
      };
  const darkMediaQuery =
    themePreference === 'dark'
      ? 'all'
      : themePreference === 'light'
        ? 'not all'
        : '(prefers-color-scheme: dark)';

  const html = `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>xopc</title>
  <style>
    :root {
      --startup-progress: 8%;
      --canvas: ${light.surface.canvas};
      --panel: ${light.surface.panel};
      --ink: ${light.text.fg};
      --muted: ${light.text.muted};
      --faint: ${light.text.subtle};
      --edge: ${light.edge.default};
      --track: ${light.surface.inset};
      --ai: ${light.text.fg};
      --ai-highlight: ${light.text.muted};
      --ai-shadow: ${light.text.fg};
      --human: ${light.accent.solid};
      --human-highlight: ${light.accent.hover};
      --human-shadow: ${light.accent.fg};
      --success-dot: ${SHELL_STATUS.light.success.solid};
      --card-shadow: ${SHELL_SHADOWS.light.elevated};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 2rem;
      overflow: hidden;
      background: var(--canvas);
      color: var(--ink);
      font-family: ${SHELL_FONT_SANS};
      -webkit-font-smoothing: antialiased;
    }
    .card {
      position: relative;
      z-index: 1;
      width: min(30rem, 100%);
      padding: 2.25rem 2.25rem 2rem;
      border-radius: ${radii.xl}px;
      background: var(--panel);
      box-shadow: var(--card-shadow);
      text-align: center;
      transition:
        opacity 120ms ease,
        transform 140ms cubic-bezier(0.4, 0, 1, 1);
    }
    .is-ready .card {
      opacity: 0;
      transform: translateY(-0.25rem) scale(0.985);
    }
    .eyebrow {
      margin-bottom: 1.35rem;
      color: var(--faint);
      font-size: 0.68rem;
      font-weight: 600;
      letter-spacing: 0.14em;
    }
    .mark-wrap {
      position: relative;
      display: grid;
      width: 8.25rem;
      height: 8.25rem;
      margin: 0 auto 1.45rem;
      place-items: center;
    }
    .mark-wrap::before {
      content: "";
      position: absolute;
      inset: 0.45rem;
      border-radius: 50%;
      background: color-mix(in srgb, var(--human) 8%, transparent);
      animation: shell-breathe 2.4s ease-in-out infinite;
    }
    .loop-logo {
      position: relative;
      z-index: 1;
      display: block;
      width: 6.15rem;
      height: 6.15rem;
      overflow: visible;
      filter: drop-shadow(0 0.75rem 1.25rem rgba(0, 0, 0, 0.08));
    }
    .loop-logo circle {
      fill: none;
      stroke-linecap: round;
    }
    .loop-ambient {
      stroke: var(--human);
      stroke-width: 174;
      opacity: 0;
      filter: blur(28px);
      animation: loop-ambient 4.8s cubic-bezier(.22, 1, .36, 1) infinite;
    }
    .loop-origin {
      stroke: url(#startup-human-glass);
      stroke-width: 136;
      opacity: 0;
      animation: loop-origin 4.8s cubic-bezier(.22, 1, .36, 1) infinite;
    }
    .loop-ai,
    .loop-ai-glow {
      stroke-width: 136;
      animation: loop-ai-fill 4.8s cubic-bezier(.4, 0, .16, 1) infinite;
    }
    .loop-ai-glow {
      stroke: var(--human-highlight);
      stroke-width: 166;
      opacity: 0;
      filter: blur(18px);
      animation-name: loop-ai-glow;
    }
    .loop-human {
      stroke-width: 136;
      opacity: 1;
      animation: loop-human-settle 4.8s cubic-bezier(.22, 1, .36, 1) infinite;
    }
    .loop-liquid-front {
      stroke: rgba(255, 255, 255, 0.96);
      stroke-width: 36;
      opacity: 0;
      filter: drop-shadow(0 0 16px var(--human-highlight));
      animation: loop-liquid-front 4.8s cubic-bezier(.4, 0, .16, 1) infinite;
    }
    h1 {
      margin: 0;
      font-size: clamp(1.45rem, 4vw, 1.85rem);
      font-weight: 650;
      letter-spacing: -0.035em;
      line-height: 1.2;
    }
    .service {
      margin-top: 0.55rem;
      color: var(--faint);
      font-size: 0.76rem;
      font-weight: 520;
    }
    .status {
      width: min(18rem, 84%);
      margin: 1.55rem auto 0;
    }
    #hint {
      min-height: 1.3rem;
      margin: 0 0 0.75rem;
      color: var(--muted);
      font-size: 0.84rem;
      line-height: 1.5;
      transition: opacity 180ms ease;
    }
    .progress-track {
      position: relative;
      height: 0.25rem;
      overflow: hidden;
      border-radius: 999px;
      background: var(--track);
    }
    .progress-fill {
      position: absolute;
      inset: 0 auto 0 0;
      width: var(--startup-progress);
      border-radius: inherit;
      background: linear-gradient(90deg, var(--human-shadow), var(--human));
      transition: width 520ms cubic-bezier(.2, .8, .2, 1);
    }
    .progress-fill::after {
      content: "";
      position: absolute;
      inset: 0;
      width: 42%;
      background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.82), transparent);
      animation: progress-flow 1.15s ease-in-out infinite;
    }
    #slow {
      display: none;
      margin: 0.75rem 0 0;
      color: var(--faint);
      font-size: 0.74rem;
      line-height: 1.45;
    }
    .privacy {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      margin-top: 1.85rem;
      color: var(--faint);
      font-size: 0.69rem;
      letter-spacing: 0.01em;
    }
    .privacy::before {
      content: "";
      width: 0.34rem;
      height: 0.34rem;
      border-radius: 50%;
      background: var(--success-dot);
    }
    @keyframes shell-breathe {
      0%, 100% { opacity: 0.76; transform: scale(0.96); }
      50% { opacity: 1; transform: scale(1.025); }
    }
    @keyframes loop-origin {
      0%, 38% { opacity: 1; }
      49%, 79% { opacity: 0; }
      91%, 100% { opacity: 1; }
    }
    @keyframes loop-ai-fill {
      0%, 5% { opacity: 0; stroke-dasharray: 0 2073.451151; }
      11% { opacity: 1; }
      44%, 80% { opacity: 1; stroke-dasharray: 1419.162121 654.289030; }
      91% { opacity: 0; stroke-dasharray: 1419.162121 654.289030; }
      100% { opacity: 0; stroke-dasharray: 0 2073.451151; }
    }
    @keyframes loop-ai-glow {
      0%, 5% { opacity: 0; stroke-dasharray: 0 2073.451151; }
      14%, 38% { opacity: 0.24; }
      48%, 100% { opacity: 0; stroke-dasharray: 1419.162121 654.289030; }
    }
    @keyframes loop-human-settle {
      0%, 38% { opacity: 0; }
      49%, 80% { opacity: 1; }
      91%, 100% { opacity: 0; }
    }
    @keyframes loop-liquid-front {
      0%, 5% { opacity: 0; stroke-dashoffset: 0; }
      11%, 38% { opacity: 0.9; }
      48%, 100% { opacity: 0; stroke-dashoffset: -1394; }
    }
    @keyframes loop-ambient {
      0% { opacity: 0.18; transform: scale(0.92); transform-origin: center; }
      44% { opacity: 0.07; }
      52%, 82% { opacity: 0; transform: scale(1.04); transform-origin: center; }
      94%, 100% { opacity: 0.18; transform: scale(0.92); transform-origin: center; }
    }
    @keyframes progress-flow {
      from { transform: translateX(-130%); }
      to { transform: translateX(340%); }
    }
    @media (max-height: 620px) {
      .card { padding-block: 1.5rem; }
      .mark-wrap { width: 6.75rem; height: 6.75rem; margin-bottom: 1rem; }
      .loop-logo { width: 5rem; height: 5rem; }
      .privacy { margin-top: 1.3rem; }
    }
    @media ${darkMediaQuery} {
      :root {
        --canvas: ${dark.surface.canvas};
        --panel: ${dark.surface.panel};
        --ink: ${dark.text.fg};
        --muted: ${dark.text.muted};
        --faint: ${dark.text.subtle};
        --edge: ${dark.edge.default};
        --track: ${dark.surface.inset};
        --ai: ${dark.text.fg};
        --ai-highlight: #ffffff;
        --ai-shadow: ${dark.text.muted};
        --human: ${dark.accent.solid};
        --human-highlight: ${dark.accent.hover};
        --human-shadow: ${dark.accent.fg};
        --success-dot: ${SHELL_STATUS.dark.success.solid};
        --card-shadow: ${SHELL_SHADOWS.dark.elevated};
      }
      .card {
        border: 1px solid var(--edge);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .mark-wrap::before,
      .loop-logo circle,
      .progress-fill::after {
        animation: none;
      }
      .loop-origin, .loop-ai-glow, .loop-liquid-front { opacity: 0; }
      .loop-ai { opacity: 1; stroke-dasharray: 1419.162121 654.289030; }
      .loop-human { opacity: 1; }
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="eyebrow">${eyebrow}</div>
    <div class="mark-wrap" aria-hidden="true">
      <svg class="loop-logo" viewBox="0 0 1024 1024" aria-hidden="true">
        <defs>
          <linearGradient id="startup-ai-glass" x1="198" y1="180" x2="826" y2="844" gradientUnits="userSpaceOnUse">
            <stop stop-color="var(--ai-highlight)" />
            <stop offset="0.46" stop-color="var(--ai)" />
            <stop offset="1" stop-color="var(--ai-shadow)" />
          </linearGradient>
          <linearGradient id="startup-human-glass" x1="340" y1="224" x2="700" y2="816" gradientUnits="userSpaceOnUse">
            <stop stop-color="var(--human-highlight)" />
            <stop offset="0.52" stop-color="var(--human)" />
            <stop offset="1" stop-color="var(--human-shadow)" />
          </linearGradient>
        </defs>
        <circle class="loop-ambient" cx="512" cy="512" r="330" />
        <circle class="loop-origin" cx="512" cy="512" r="330" />
        <circle class="loop-ai-glow" cx="512" cy="512" r="330" stroke-dasharray="1419.162121 654.289030" transform="rotate(11.8 512 512)" />
        <circle class="loop-ai" cx="512" cy="512" r="330" stroke="url(#startup-ai-glass)" stroke-dasharray="1419.162121 654.289030" transform="rotate(11.8 512 512)" />
        <circle class="loop-human" cx="512" cy="512" r="330" stroke="url(#startup-human-glass)" stroke-dasharray="354.790530 1718.660621" transform="rotate(284.2 512 512)" />
        <circle class="loop-liquid-front" cx="512" cy="512" r="330" stroke-dasharray="58 2015.451151" transform="rotate(11.8 512 512)" />
      </svg>
    </div>
    <h1>${title}</h1>
    <p class="service">${service}</p>
    <div class="status" role="status" aria-live="polite" aria-atomic="true">
      <p id="hint">${hint}</p>
      <div class="progress-track" aria-hidden="true">
        <div class="progress-fill"></div>
      </div>
      <p id="slow"></p>
    </div>
    <p class="privacy">${privacy}</p>
  </div>
  <script>
    (function () {
      var phases = ${JSON.stringify(phaseCopy)};
      var progressByPhase = {
        'preparing-workspace': 12,
        'checking-core': 30,
        'starting-core': 52,
        'connecting-assistant': 76,
        'opening-workspace': 100
      };
      var slowHint = ${JSON.stringify(slowHint)};
      var verySlowHint = ${JSON.stringify(verySlowHint)};
      var hint = document.getElementById('hint');
      var slow = document.getElementById('slow');
      var api = window.electronAPI && window.electronAPI.startup;

      if (api && typeof api.onProgress === 'function') {
        api.onProgress(function (detail) {
          var text = detail && phases[detail.phase];
          if (hint && text) hint.textContent = text;
          var progress = detail && progressByPhase[detail.phase];
          if (progress) document.documentElement.style.setProperty('--startup-progress', progress + '%');
          if (detail && detail.phase === 'opening-workspace') {
            document.documentElement.classList.add('is-ready');
          }
        });
      }

      window.setTimeout(function () {
        if (!slow) return;
        slow.textContent = slowHint;
        slow.style.display = 'block';
      }, 10000);
      window.setTimeout(function () {
        if (slow) slow.textContent = verySlowHint;
      }, 20000);
    })();
  </script>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function getRendererCrashPageDataUrl(
  appLocale: string,
  detail: string,
  options: { openedExternal?: boolean; themePreference?: 'light' | 'dark' | 'system'; colorScheme?: ShellColorScheme } = {},
): string {
  const lang = uiLangFromAppLocale(appLocale || 'en');
  const isEn = lang === 'en';
  const htmlLang = isEn ? 'en' : 'zh-CN';
  const scheme = normalizeShellColorScheme(options.colorScheme);
  const light = SHELL_PALETTES[scheme].light;
  const dark = SHELL_PALETTES[scheme].dark;
  const radii = SHELL_RADII[scheme];
  const darkMediaQuery =
    options.themePreference === 'dark'
      ? 'all'
      : options.themePreference === 'light'
        ? 'not all'
        : '(prefers-color-scheme: dark)';
  const title = isEn ? 'Renderer crashed' : '渲染进程已崩溃';
  const body = isEn
    ? 'The local service is running, but the desktop view crashed while loading.'
    : '本地服务已启动，但桌面界面在加载时崩溃。';
  const hint = isEn
    ? 'Restart the app. If it still happens, send the startup log and crash dump path below.'
    : '请重启应用。若仍然发生，请提供下方启动日志信息和崩溃转储路径。';
  const external = options.openedExternal
    ? isEn
      ? 'The console was also opened in your default browser as a fallback.'
      : '已自动在默认浏览器中打开控制台。'
    : '';
  const escapedDetail = detail.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return ch;
    }
  });
  const html = `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>xopc</title>
  <style>
    :root {
      color-scheme: light dark;
      --canvas: ${light.surface.canvas};
      --panel: ${light.surface.panel};
      --inset: ${light.surface.inset};
      --text: ${light.text.fg};
      --muted: ${light.text.muted};
      --edge: ${light.edge.default};
      --shadow: ${SHELL_SHADOWS.light.elevated};
    }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 2rem;
      font-family: ${SHELL_FONT_SANS};
      background: var(--canvas);
      color: var(--text);
    }
    main {
      width: min(42rem, 100%);
      border: 1px solid var(--edge);
      border-radius: ${radii.xl}px;
      background: var(--panel);
      box-shadow: var(--shadow);
      padding: 1.5rem;
    }
    h1 { margin: 0; font-size: 1.25rem; font-weight: 600; }
    p { color: var(--muted); line-height: 1.55; }
    pre {
      overflow: auto;
      border-radius: ${radii.md}px;
      background: var(--inset);
      color: var(--text);
      padding: 1rem;
      font-family: ${SHELL_FONT_MONO};
      font-size: 0.8125rem;
      white-space: pre-wrap;
      word-break: break-word;
    }
    @media ${darkMediaQuery} {
      :root {
        --canvas: ${dark.surface.canvas};
        --panel: ${dark.surface.panel};
        --inset: ${dark.surface.inset};
        --text: ${dark.text.fg};
        --muted: ${dark.text.muted};
        --edge: ${dark.edge.default};
        --shadow: ${SHELL_SHADOWS.dark.elevated};
      }
    }
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p>${body}</p>
    ${external ? `<p>${external}</p>` : ''}
    <p>${hint}</p>
    <pre>${escapedDetail}</pre>
  </main>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

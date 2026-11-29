import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ExtensionCapabilityBindingsSchema, extensionCapabilityPermissions } from '@xopcai/gateway-contract';

import { renderStandaloneBaseCssVars } from '../shared/standalone-html-tokens.js';
import { LOCAL_APP_RUNTIME_ENTRY, LOCAL_APP_RUNTIME_SOURCE } from './runtime-entry.js';

const LOCAL_APP_PERMISSIONS = ['theme', 'storage'] as const;

function writeText(root: string, relativePath: string, content: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

function htmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}

export function scaffoldLocalApp(input: {
  workspaceRoot: string;
  extensionId: string;
  name: string;
  idea: string;
  description?: string;
  uiSource?: { markup: string; styles: string; script: string };
}): void {
  const { workspaceRoot, extensionId, name, idea, description, uiSource } = input;
  const manifest = {
    id: extensionId,
    name,
    description: description || idea,
    version: '0.1.0',
    kind: 'utility',
    main: LOCAL_APP_RUNTIME_ENTRY,
    ui: {
      main: 'ui/index.html',
      permissions: [...LOCAL_APP_PERMISSIONS],
      contributions: {
        pages: [{
          id: 'app',
          title: name,
          path: `/extensions/${extensionId}`,
          entrypoint: 'ui/index.html',
          showInNav: true,
          navIcon: 'layout-dashboard',
        }],
      },
    },
    engines: { xopc: '>=0.0.106 <1.0.0' },
  };

  writeText(workspaceRoot, 'xopc.extension.json', `${JSON.stringify(manifest, null, 2)}\n`);
  writeText(workspaceRoot, 'package.json', `${JSON.stringify({
    name: extensionId,
    private: true,
    version: '0.1.0',
    type: 'module',
  }, null, 2)}\n`);
  writeText(workspaceRoot, LOCAL_APP_RUNTIME_ENTRY, LOCAL_APP_RUNTIME_SOURCE);
  writeText(workspaceRoot, 'APP_BRIEF.md', `# ${name}\n\n${idea}\n\n## Product constraints\n\n- Keep the app local to this XOPC installation.\n- Preserve the extension id: \`${extensionId}\`.\n- Phase 1 is UI-only. Use declared UI permissions and explicitly approved host capability bindings only. Data access defaults to none; the user reviews resource scopes in the host.\n- Do not edit the manifest \`main\` field or \`${LOCAL_APP_RUNTIME_ENTRY}\`; xopc owns the trusted runtime entry.\n- Use the bundled extension UI SDK client.storage for app data; browser localStorage/sessionStorage are unavailable in the opaque-origin sandbox.\n- Native form submission is blocked: use type="button" actions and explicit Enter handlers.\n- Keep critical user journeys in \`.xopc/acceptance.json\`. Target only elements marked with \`data-xopc-test-id\`.\n- Run the local-app validation script before asking the user to install an update.\n`);
  writeText(workspaceRoot, '.xopc/app.json', `${JSON.stringify({
    schemaVersion: 1,
    extensionId,
    capabilityLevel: 'ui',
    entrypoint: 'ui/index.html',
  }, null, 2)}\n`);
  writeText(workspaceRoot, '.xopc/acceptance.json', `${JSON.stringify({
    schemaVersion: 1,
    scenarios: uiSource ? [] : [{
      id: 'start-app',
      name: 'Start the app',
      steps: [
        { action: 'click', target: 'primary-action' },
        { assert: 'text_visible', text: '应用已就绪' },
      ],
    }],
  }, null, 2)}\n`);
  writeText(workspaceRoot, 'ui/index.html', uiSource ? `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${htmlEscape(name)}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
${uiSource.markup}
  <script type="module" src="./app.js"></script>
</body>
</html>
` : `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${htmlEscape(name)}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <main class="app-shell">
    <section class="hero">
      <h1>${htmlEscape(name)}</h1>
      <p>${htmlEscape(description || idea)}</p>
      <button id="primary-action" data-xopc-test-id="primary-action" type="button">开始使用</button>
      <p id="feedback" data-xopc-test-id="feedback" class="feedback" aria-live="polite"></p>
    </section>
  </main>
  <script type="module" src="./app.js"></script>
</body>
</html>
`);
  writeText(workspaceRoot, 'ui/styles.css', uiSource?.styles ?? `${renderStandaloneBaseCssVars()}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; font-family: var(--font-sans); background: var(--canvas); color: var(--text); }
.app-shell { min-height: 100vh; display: grid; place-items: center; padding: 32px; }
.hero { width: min(680px, 100%); padding: 40px; border-radius: var(--radius-2xl); background: var(--panel); box-shadow: var(--shadow-surface); }
h1 { margin: 0 0 12px; font-size: clamp(32px, 6vw, 56px); line-height: 1.05; letter-spacing: -.03em; font-weight: 600; text-wrap: balance; }
p { color: var(--muted); line-height: 1.7; }
button { margin-top: 18px; border: 0; border-radius: var(--radius-lg); padding: 11px 18px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 600; cursor: pointer; }
button:hover { background: var(--accent-hover); }
.feedback { min-height: 24px; font-size: 14px; }
`);
  writeText(workspaceRoot, 'ui/app.js', uiSource?.script ?? `const button = document.querySelector('#primary-action');
const feedback = document.querySelector('#feedback');
button?.addEventListener('click', () => {
  feedback.textContent = '应用已就绪。接下来可以在 Project 中继续告诉 Coder 你的想法。';
});
`);
}

export function readLocalAppPermissions(workspaceRoot: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(join(workspaceRoot, 'xopc.extension.json'), 'utf8')) as {
      ui?: { permissions?: unknown; capabilities?: unknown };
    };
    const permissions = Array.isArray(raw.ui?.permissions)
      ? raw.ui.permissions.filter((permission): permission is string => typeof permission === 'string')
      : [];
    return [...permissions, ...extensionCapabilityPermissions(ExtensionCapabilityBindingsSchema.parse(raw.ui?.capabilities ?? []))];
  } catch {
    return [];
  }
}

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ExtensionCapabilityBindingsSchema, extensionCapabilityPermissions } from '@xopcai/gateway-contract';

import { renderStandaloneBaseCssVars } from '../generated/standalone-html-tokens.js';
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
  writeText(workspaceRoot, 'APP_BRIEF.md', `# ${name}\n\n${idea}\n\n## Product constraints\n\n- Keep the app local to this XOPC installation.\n- Preserve the extension id: \`${extensionId}\`.\n- Phase 1 is UI-only. Use declared UI permissions and explicitly approved host capability bindings only. Data access defaults to none; the user reviews resource scopes in the host.\n- Do not edit the manifest \`main\` field or \`${LOCAL_APP_RUNTIME_ENTRY}\`; xopc owns the trusted runtime entry.\n- Use the bundled extension UI SDK \`client.records\` for structured data shared with Ada and Automations, or \`client.storage\` for lightweight preferences; browser localStorage/sessionStorage are unavailable in the opaque-origin sandbox.
- Build mobile-first responsive layouts that fit \`390x844\` without horizontal overflow, honor \`--xopc-safe-top\`, \`--xopc-safe-bottom\`, and \`--xopc-tabbar-inset\`, keep interactive controls >= 44px tall, and mark online-only buttons with \`data-requires-online\`.\n- Native form submission is blocked: use type="button" actions and explicit Enter handlers.\n- Prefer native \`<button type="button">\` over \`<div role="button">\`. Every interactive control must be keyboard-focusable and have an accessible name (use \`aria-label\` on icon-only buttons). Never use inline \`onclick=\` attributes.\n- Keep critical user journeys in \`.xopc/acceptance.json\`. Target only elements marked with \`data-xopc-test-id\`.\n- Run the local-app validation script (\`--smoke\`) before asking the user to install an update.\n`);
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
:root {
  --xopc-safe-top: 0px;
  --xopc-safe-bottom: 0px;
  --xopc-tabbar-inset: 0px;
}
* { box-sizing: border-box; }
html, body { margin: 0; max-width: 100%; overflow-x: hidden; }
body {
  min-height: 100dvh;
  font-family: var(--font-sans);
  background: var(--canvas);
  color: var(--text);
  padding: calc(16px + var(--xopc-safe-top)) 16px calc(24px + var(--xopc-safe-bottom) + var(--xopc-tabbar-inset));
}
.app-shell { min-height: calc(100dvh - 48px); display: grid; place-items: center; }
.hero { width: min(680px, 100%); padding: clamp(20px, 5vw, 40px); border-radius: var(--radius-2xl); background: var(--panel); box-shadow: var(--shadow-surface); }
h1 { margin: 0 0 12px; font-size: clamp(24px, 6vw, 44px); line-height: 1.12; letter-spacing: -.03em; font-weight: 600; text-wrap: balance; }
p { color: var(--muted); line-height: 1.65; }
button { min-height: 44px; min-width: 44px; margin-top: 16px; border: 0; border-radius: var(--radius-lg); padding: 11px 18px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 600; cursor: pointer; }
button:hover { background: var(--accent-hover); }
input, select, textarea { min-height: 44px; max-width: 100%; font: inherit; }
:where(button, a[href], input, select, textarea, [role="button"], [tabindex]):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
html[data-xopc-connectivity="offline"] [data-requires-online] { opacity: 0.45; pointer-events: none; }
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

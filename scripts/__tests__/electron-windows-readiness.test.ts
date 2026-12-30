import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { load } from 'js-yaml';

const root = fileURLToPath(new URL('../..', import.meta.url));
const quoteNsis = (value: string) => value.replaceAll('$', '$$').replaceAll('"', '$\\"');

describe('Windows signing readiness build configuration', () => {
  it('never falls back to a PFX when unconfigured Foundation signing is requested', () => {
    const result = spawnSync(process.execPath, ['scripts/electron-builder.mjs', '--win', '--x64'], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, XOPC_WINDOWS_SIGNING_PROVIDER: 'signpath', WIN_CSC_LINK: 'not-a-real-certificate' }, timeout: 30_000,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no PFX fallback');
    expect(result.stdout).not.toContain('Staged');
  });
  it('offers to launch xopc, creates desktop shortcut, and retains the privacy document', () => {
    const config = load(readFileSync(new URL('../electron-builder.pack.yml', import.meta.url), 'utf8')) as any;
    expect(config.nsis).toMatchObject({
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      runAfterFinish: true,
      createDesktopShortcut: 'always',
      createStartMenuShortcut: true,
      shortcutName: 'xopc',
    });
    expect(config.extraResources).toContainEqual({ from: '_pack-resources/compliance', to: 'compliance', filter: ['**/*'] });
  });
  it('compiles installer and uninstaller NSIS desktop shortcut hooks cleanly with -WX', async () => {
    const requireHere = createRequire(import.meta.url);
    const builder = createRequire(requireHere.resolve('electron-builder/package.json'));
    const { getMakeNsisPath, getNsisPluginsPath } = builder('app-builder-lib/out/toolsets/windows.js');
    const templates = join(dirname(builder.resolve('app-builder-lib/package.json')), 'templates/nsis');
    const tool = await getMakeNsisPath();
    const plugins = await getNsisPluginsPath();
    const resourcesDir = join(root, 'electron/resources');
    const fixture = mkdtempSync(join(tmpdir(), 'xopc-nsis-shortcut-'));
    try {
      const stagedResources = join(fixture, 'resources');
      writeFileSync(join(fixture, 'dummy.txt'), 'ok');
      const copyTarget = (name: string, content: string | Buffer) => writeFileSync(join(stagedResources, name), content);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(stagedResources, { recursive: true });
      copyTarget('desktop-privacy.txt', readFileSync(join(resourcesDir, 'desktop-privacy.txt')));
      copyTarget('desktop-privacy.utf16.txt', Buffer.from('\ufeff' + readFileSync(join(resourcesDir, 'desktop-privacy.txt'), 'utf8'), 'utf16le'));
      copyTarget('installer-processes.ps1', readFileSync(join(resourcesDir, 'installer-processes.ps1')));
      copyTarget('installer-file-locks.ps1', readFileSync(join(resourcesDir, 'installer-file-locks.ps1')));

      const commonHeader = `\uFEFFUnicode true
!addincludedir "${quoteNsis(join(templates, 'include'))}"
!addincludedir "${quoteNsis(templates)}"
!addplugindir /x86-unicode "${quoteNsis(join(plugins, 'x86-unicode'))}"
!include StdUtils.nsh
!include LogicLib.nsh
!include MUI2.nsh
!include FileFunc.nsh
!macro _isUpdated _a _b _t _f
  \${StdUtils.TestParameter} $R9 "updated"
  StrCmp "$R9" "true" \`\${_t}\` \`\${_f}\`
!macroend
!define isUpdated \`"" isUpdated ""\`
!macro _isNoDesktopShortcut _a _b _t _f
  \${StdUtils.TestParameter} $R9 "no-desktop-shortcut"
  StrCmp "$R9" "true" \`\${_t}\` \`\${_f}\`
!macroend
!define isNoDesktopShortcut \`"" isNoDesktopShortcut ""\`
!define APP_ID "ai.xopc.xopc"
!define APP_EXECUTABLE_FILENAME "xopc.exe"
!define APP_DESCRIPTION "xopc desktop app"
!define PRODUCT_NAME "xopc"
!define SHORTCUT_NAME "xopc"
!define INSTALL_REGISTRY_KEY "Software\\xopc\\Test"
!define UNINSTALL_REGISTRY_KEY "Software\\xopc\\Test\\Uninstall"
!define BUILD_RESOURCES_DIR "${quoteNsis(stagedResources)}"
Name "xopc"
RequestExecutionLevel user
`;

      const installerNsi = join(fixture, 'installer.nsi');
      writeFileSync(installerNsi, `${commonHeader}
OutFile "${quoteNsis(join(fixture, 'installer.exe'))}"
Var newDesktopLink
Var appExe
!include "${quoteNsis(join(resourcesDir, 'external-intake.nsh'))}"
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
LangString appRunning 1033 "xopc running"
LangString appClosing 1033 "Closing xopc"
LangString appCannotBeClosed 1033 "Cannot close xopc"
Function .onInit
  !insertmacro customInit
FunctionEnd
Section "install"
  StrCpy $appExe "$INSTDIR\\xopc.exe"
  StrCpy $newDesktopLink "$DESKTOP\\xopc.lnk"
  !insertmacro customCheckAppRunning
  !insertmacro customInstall
SectionEnd
`);

      const uninstallerNsi = join(fixture, 'uninstaller.nsi');
      writeFileSync(uninstallerNsi, `${commonHeader}
!define BUILD_UNINSTALLER
OutFile "${quoteNsis(join(fixture, 'uninstaller.exe'))}"
!include "${quoteNsis(join(resourcesDir, 'external-intake.nsh'))}"
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
LangString appRunning 1033 "xopc running"
LangString appClosing 1033 "Closing xopc"
LangString appCannotBeClosed 1033 "Cannot close xopc"
Section
  WriteUninstaller "$TEMP\\xopc-test-uninstall.exe"
SectionEnd
Section "Uninstall"
  !insertmacro customCheckAppRunning
  !insertmacro customUnInstall
SectionEnd
`);

      for (const nsi of [installerNsi, uninstallerNsi]) {
        const compiled = spawnSync(tool.path, ['-INPUTCHARSET', 'UTF8', '-WX', '-V2', nsi], {
          encoding: 'utf8',
          env: {
            ...process.env,
            ...tool.env,
            LANG: process.env.LANG || 'en_US.UTF-8',
          },
          timeout: 60_000,
        });
        expect(compiled.error).toBeUndefined();
        expect(compiled.status, `${nsi}\n${compiled.stdout}\n${compiled.stderr}`).toBe(0);
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});

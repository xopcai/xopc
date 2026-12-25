import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { automaticDesktopUpdatesEnabled, DESKTOP_UPDATE_REGISTRY_KEY } from '../electron/update-preferences.ts';
import { launchInstalledApplication, packagedAcceptanceEnvironment } from './electron-packaged-acceptance.mjs';
import { localConnectionEnvironment } from './electron-local-connection-support.mjs';
import { readWindowsPeVersionInfo } from './lib/windows-pe-version-info.mjs';

assert.equal(process.platform, 'win32');
const root = resolve(import.meta.dirname, '..');
const version = JSON.parse(await readFile(join(root, 'package.json'))).version;
const installer = resolve(process.argv[2] ?? `dist/release/xopc-${version}-${process.arch}.exe`);
const output = process.argv[3] ?? `reports/windows-signpath-${process.arch}.json`;
const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const run = (file, args, timeout = 180_000, input) => { const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout, input }); assert.equal(r.status, 0, r.error?.message ?? `${r.stderr}\n${r.stdout}`); return r.stdout; };
const psRun = (code, timeout) => run(ps, ['-NoProfile', '-NonInteractive', '-Command', code], timeout);
// Production NSIS identity must never replace an existing user's installation or consent.
psRun("if ((Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object DisplayName -EQ 'xopc') -or (Get-Process xopc -ErrorAction SilentlyContinue) -or (Test-Path 'HKCU:\\Software\\xopc\\Desktop')) { exit 9 }");
const state = await mkdtemp(join(tmpdir(), 'xopc-signpath-installed-'));
const installed = join(state, 'app');
const installedExecutable = join(installed, 'xopc.exe');
const uninstaller = join(installed, 'Uninstall xopc.exe');
const helper = join(installed, 'resources/bin/voice-hotkey-helper.exe');
const desktopShortcut = join(psRun("[Environment]::GetFolderPath('Desktop')").trim(), 'xopc.lnk');
function desktopShortcutTarget() {
  if (!existsSync(desktopShortcut)) return null;
  return psRun(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${desktopShortcut.replaceAll("'", "''")}'); $s.TargetPath`).trim();
}
const report = { passed: false, version, arch: process.arch, state, installations: [], checks: {}, scope: 'Real NSIS privacy page, consent persistence, installed packaged app/Gateway; no Foundation signing or signed update claim' };

async function installedFileState(path) {
  try {
    const info = await stat(path);
    return { path, isFile: info.isFile(), bytes: info.size };
  } catch (error) {
    return { path, error: error.code ?? String(error) };
  }
}

async function installDiagnostics(startedAt) {
  const details = {
    directoryEntries: await readdir(installed).catch(error => ({ error: error.code })),
    canonicalDirectory: await realpath(installed).catch(error => ({ error: error.code })),
  };
  if (typeof details.canonicalDirectory === 'string') {
    details.canonicalExecutable = await installedFileState(join(details.canonicalDirectory, 'xopc.exe'));
  }
  try {
    details.uninstallRegistry = JSON.parse(psRun(`
      $ErrorActionPreference = 'Stop'
      $entries = @(foreach ($view in @('Registry32', 'Registry64')) {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', $view)
        $uninstall = $base.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall')
        if (!$uninstall) { continue }
        foreach ($name in $uninstall.GetSubKeyNames()) {
          $key = $uninstall.OpenSubKey($name)
          if (!$key -or $key.GetValue('DisplayName') -ne 'xopc') { continue }
          $install = $base.OpenSubKey("Software\\$name")
          [PSCustomObject]@{
            view = $view; key = $name; displayIcon = $key.GetValue('DisplayIcon')
            uninstallString = $key.GetValue('UninstallString')
            installLocation = $(if ($install) { $install.GetValue('InstallLocation') })
          }
        }
      })
      ConvertTo-Json -InputObject $entries -Compress
    `, 15_000));
  } catch (error) {
    details.uninstallRegistry = { error: error.message };
  }
  try {
    details.defender = JSON.parse(psRun(`
      $ErrorActionPreference = 'Stop'
      $detections = @(Get-MpThreatDetection | Where-Object {
        $_.InitialDetectionTime -ge [DateTime]'${startedAt}' -or $_.LastThreatStatusChangeTime -ge [DateTime]'${startedAt}'
      } | ForEach-Object {
        $resources = @($_.Resources | Where-Object { $_ -match '\\\\xopc\\.exe$' })
        if ($resources.Count -gt 0) {
          [PSCustomObject]@{threatId=$_.ThreatID; actionSucceeded=$_.ActionSuccess; resources=$resources}
        }
      })
      ConvertTo-Json -InputObject $detections -Compress
    `, 15_000));
  } catch (error) {
    details.defender = { error: error.message };
  }
  return details;
}

async function install(phase, args, expectedConsent) {
  const startedAt = new Date().toISOString();
  const result = spawnSync(installer, ['/S', ...args, `/D=${installed}`], { encoding: 'utf8', windowsHide: true, timeout: 180_000 });
  const step = { phase, startedAt, exitCode: result.status, pid: result.pid };
  report.installations.push(step);
  step.files = await Promise.all([installedExecutable, uninstaller, helper].map(installedFileState));
  step.installerLog = await readFile(join(tmpdir(), `xopc-install-${result.pid}.log`), 'utf16le')
    .then(log => log.replace(/^\uFEFF/, '')).catch(error => ({ error: error.code }));
  const missing = step.files.find(file => !file.isFile || file.bytes === 0);
  if (result.status !== 0 || missing) {
    step.diagnostics = await installDiagnostics(startedAt);
  }
  assert.equal(result.status, 0, result.error?.message ?? `${phase} installer failed\n${result.stderr}\n${result.stdout}`);
  if (missing) {
    assert.fail(`${phase} left an invalid installed file ${missing.path} (${missing.error ?? 'expected a nonempty regular file'})`);
  }
  step.automaticDesktopUpdates = await automaticDesktopUpdatesEnabled();
  assert.equal(step.automaticDesktopUpdates, expectedConsent, `${phase} stored the wrong automatic-update consent`);
}

let app;
try {
  report.checks.nativePrivacy = run(ps, ['-NoProfile', '-File', join(root, 'scripts/verify-windows-installer-ui.ps1'), '-Installer', installer], 90_000).includes('PASS:');
  await install('fresh install', [], false);
  assert((await readFile(join(installed, 'desktop-privacy.txt'), 'utf8')).includes('Automatic desktop updates'));
  assert.equal((await realpath(desktopShortcutTarget() ?? '')).toLowerCase(), (await realpath(installedExecutable)).toLowerCase(), 'Fresh install must create desktop shortcut targeting installed xopc.exe');
  report.checks.desktopShortcutCreated = true;
  report.checks.defaultOff = true;
  await install('upgrade with desktop shortcut opt-out', ['/DESKTOPSHORTCUT=0'], false);
  assert.equal(existsSync(desktopShortcut), false, 'DESKTOPSHORTCUT=0 must remove/skip desktop shortcut');
  await install('upgrade preserving desktop shortcut opt-out', [], false);
  assert.equal(existsSync(desktopShortcut), false, 'Upgrade must preserve desktop shortcut opt-out');
  await install('upgrade with desktop shortcut opt-in', ['/DESKTOPSHORTCUT=1'], false);
  assert.equal((await realpath(desktopShortcutTarget() ?? '')).toLowerCase(), (await realpath(installedExecutable)).toLowerCase(), 'DESKTOPSHORTCUT=1 must recreate desktop shortcut');
  report.checks.desktopShortcutToggle = true;
  await install('upgrade with explicit opt-in', ['/AUTOMATICUPDATES=1'], true);
  await install('upgrade preserving opt-in', [], true);
  await install('upgrade with explicit opt-out', ['/AUTOMATICUPDATES=0'], false);
  await install('upgrade preserving opt-out', [], false);
  report.checks.upgradePreservesBothChoices = true;
  const metadata = JSON.parse(psRun(`$v=[Diagnostics.FileVersionInfo]::GetVersionInfo('${helper.replaceAll("'", "''")}'); @{product=$v.ProductName;version=$v.ProductVersion;file=$v.FileVersion} | ConvertTo-Json -Compress`));
  assert.deepEqual(metadata, { product: 'xopc', version, file: `${version}.0` });
  report.checks.helperMetadata = metadata;
  report.checks.projectPeMetadata = [];
  const acceptedVersions = [version, `${version}.0`];
  for (const path of [installedExecutable, installer, uninstaller]) {
    const name = basename(path);
    // Read the embedded version resources consistently across Windows architectures.
    const values = readWindowsPeVersionInfo(await readFile(path));
    assert(values.length > 0, `${name} does not declare any PE version string tables`);
    for (const value of values) {
      assert.equal(value.product, 'xopc', `${name} has an unexpected ProductName`);
      assert(acceptedVersions.includes(value.file), `${name} has an unexpected FileVersion: ${value.file}`);
      assert(acceptedVersions.includes(value.version), `${name} has an unexpected ProductVersion: ${value.version}`);
    }
    report.checks.projectPeMetadata.push(values[0]);
  }
  const inventory = JSON.parse(await readFile(join(installed, 'resources/compliance/dependency-inventory.json')));
  assert.equal(inventory.target.platform, 'win32'); assert.equal(inventory.target.arch, process.arch); assert(inventory.packages.length);
  assert.equal(inventory.signPathReady, false);
  const boundary = JSON.parse(await readFile(join(installed, 'resources/compliance/signing-boundary.json')));
  assert(boundary.binaries.filter(b => /rg\.exe|\.node$/.test(b.file)).every(b => b.signing === 'third-party-do-not-resign'));
  report.checks.inventory = { packages: inventory.packages.length, files: Object.keys(inventory.files).length, reviewRequired: inventory.reviewRequired.length };
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const config = join(state, 'xopc.json'), workspace = join(state, 'workspace'); await mkdir(workspace);
  const token = randomUUID(); await writeFile(config, JSON.stringify({ gateway: { bind: 'loopback', port, auth: { mode: 'token', token } }, browser: { enabled: false } }));
  const env = packagedAcceptanceEnvironment(localConnectionEnvironment(process.env, root, state, config, workspace));
  env.XOPC_UPDATE_FEED_URL = 'https://updates.invalid.example/signpath-readiness';
  app = await launchInstalledApplication({ executablePath: installedExecutable, application: installed,
    resources: join(installed, 'resources'), fuses: 'production' }, [], env, state, 60_000);
  let ready = false;
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/config`, { headers: { Authorization: `Bearer ${token}` } }); if (r.ok) { ready = true; break; } } catch {}
    await delay(100);
  }
  assert(ready, 'Installed local Gateway must become ready');
  await delay(35_000);
  const logs = await readFile(join(state, 'electron/electron-startup.log'), 'utf8').catch(() => '');
  const runtimeLogs = app.output() + logs;
  // Unit tests prove no timer/download/check invocation; this verifies the actual stored consent and normal startup.
  report.checks.localGatewayReadyWithUpdatesOff = true;
  const page = await app.firstWindow();
  const updater = await page.evaluate(() => window.electronAPI.updater.getStatus());
  assert.equal(updater.state, 'idle', 'Opted-out installed app must not start background update traffic');
  report.checks.updateStatusAfterStartupDelay = updater.state;
  const manual = await page.evaluate(() => window.electronAPI.updater.check());
  assert.equal(manual.ok, true);
  await delay(1000);
  const manualState = await page.evaluate(() => window.electronAPI.updater.getStatus());
  assert.notEqual(manualState.state, 'idle');
  report.checks.explicitManualUpdateCheck = manualState.state;
  report.checks.updaterObserved = runtimeLogs.includes('Automatic desktop updates disabled');
  await app.close(); app = undefined;
  const upgradeUi = run(ps, ['-NoProfile', '-File', join(root, 'scripts/verify-windows-installer-ui.ps1'),
    '-Installer', installer, '-UpgradeInstallDirectory', installed], 180_000);
  assert(upgradeUi.includes('PASS: assisted upgrade opened xopc from the finish page'));
  assert.equal(await automaticDesktopUpdatesEnabled(), false);
  report.checks.assistedUpgradeLaunch = true;
  assert(existsSync(uninstaller)); run(uninstaller, ['/S']);
  assert.equal(existsSync(desktopShortcut), false, 'Uninstall must remove the desktop shortcut');
  report.checks.uninstall = true;
  report.installerSha256 = createHash('sha256').update(await readFile(installer)).digest('hex');
  report.passed = true;
} catch (error) {
  report.error = String(error.stack ?? error);
  if (error.code === 'ENOENT' && error.path === installedExecutable) {
    report.failureDiagnostics = await installDiagnostics(report.installations.at(-1)?.startedAt ?? new Date().toISOString());
  }
  throw error;
}
finally {
  await app?.close().catch(() => {});
  // Disposable runner: remove only the dedicated consent key created after the preflight.
  spawnSync('reg.exe', ['delete', DESKTOP_UPDATE_REGISTRY_KEY, '/f', '/reg:64'], { stdio: 'ignore' });
  await mkdir(resolve(output, '..'), { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2) + '\n');
}

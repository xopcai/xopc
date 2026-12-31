#!/usr/bin/env node
/**
 * CLI entry: verify the Node.js version before loading CLI and Gateway modules,
 * and apply the log-level preset before any module initializes the logger.
 * (Bundlers may reorder imports in `index.ts`; this file stays dependency-minimal.)
 */
import { existsSync, readFileSync } from 'node:fs';
import { ensureSupportedNodeVersion } from './node-version-guard.js';

ensureSupportedNodeVersion();

await import('./cli-log-level-preset.js');

const [{ ensureXopcCliOnPath }, { formatRootHelp }, { isGatewayRunFastPathArgv }] = await Promise.all([
  import('../infra/path-env.js'),
  import('./command-manifest.js'),
  import('./gateway-run-argv.js'),
]);

ensureXopcCliOnPath();

function printRootHelp(): void {
  console.log(formatRootHelp());
}

const rootArgs = process.argv.slice(2).filter((arg) => arg !== '--');
if (rootArgs.length === 1 && (rootArgs[0] === '--version' || rootArgs[0] === '-V')) {
  const pkgUrl = [
    new URL('../../package.json', import.meta.url),
    new URL('../../../package.json', import.meta.url),
  ].find((candidate) => existsSync(candidate));
  if (!pkgUrl) {
    throw new Error('Unable to locate package.json for version lookup');
  }
  const pkg = JSON.parse(readFileSync(pkgUrl, 'utf8')) as {
    version: string;
  };
  console.log(pkg.version);
  process.exit(0);
}
if (rootArgs.length === 1 && (rootArgs[0] === '--help' || rootArgs[0] === '-h' || rootArgs[0] === 'help')) {
  printRootHelp();
  process.exit(0);
}

const filteredArgv = process.argv.filter((arg, index) => {
  if (arg !== '--') return true;
  return index < 2;
});

const foregroundGateway = isGatewayRunFastPathArgv(filteredArgv);
if (foregroundGateway) {
  const { enableCompileCache } = await import('node:module');
  enableCompileCache?.();
}
const bundles = new URL('../../gateway/server/', import.meta.url);
if (foregroundGateway && existsSync(new URL('chunks.json', bundles))) {
  const { runGatewayBundle } = await import('./gateway-bundle-loader.js');
  if (await runGatewayBundle(bundles, filteredArgv)) {
    process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);
  }
}
const { registerPiOAuthPageHook } = await import('../auth/oauth/pi-oauth-page-hook.js');
registerPiOAuthPageHook();
await import('../infra/http-proxy-env.js');
if (foregroundGateway) {
  const { tryRunGatewayRunFastPath } = await import('./gateway-run-fast-path.js');
  if (await tryRunGatewayRunFastPath(filteredArgv)) {
    process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);
  }
}

const { runCli } = await import('./index.js');
await runCli(process.argv);

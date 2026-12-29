import { flushCompileCache } from 'node:module';

import { tryRunGatewayRunFastPath } from './gateway-run-fast-path.js';

const PREWARM_LAZY_ROUTE_BUNDLE_IDS = new Set([
  'config',
  'agents',
  'models',
  'session-unread',
  'chat-starters',
  'capabilities',
]);

export async function runBundledGateway(argv: string[]): Promise<boolean> {
  await import('../infra/http-proxy-env.js');
  if (process.env.XOPC_PREWARM_COMPILE_CACHE === '1') {
    const [, , , lazyBundlesMod] = await Promise.all([
      import('./commands/gateway/run-foreground.js'),
      import('../gateway/run-loop.js'),
      import('../gateway/server.js'),
      import('../gateway/hono/routes/lazy-bundles.js'),
    ]);
    await Promise.all(
      lazyBundlesMod.AUTHENTICATED_LAZY_ROUTE_BUNDLES
        .filter((bundle) => PREWARM_LAZY_ROUTE_BUNDLE_IDS.has(bundle.id))
        .map((bundle) => bundle.load()),
    );
    flushCompileCache();
    return true;
  }
  return tryRunGatewayRunFastPath(argv);
}

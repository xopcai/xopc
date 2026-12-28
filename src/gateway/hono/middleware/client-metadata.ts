import {
  type ClientKind,
  type PartialClientMetadata,
  parseClientMetadataFromHeaders,
} from '@xopcai/gateway-contract';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';

import { updateAsyncLogContext } from '../../../utils/logger/context.js';

const CLIENT_METADATA_CONTEXT_KEY = 'gatewayClientMetadata';

export function setRequestClientMetadata(c: Context, metadata: PartialClientMetadata): void {
  c.set(CLIENT_METADATA_CONTEXT_KEY, metadata);
}

export function getRequestClientMetadata(c: Context): PartialClientMetadata {
  return (c.get(CLIENT_METADATA_CONTEXT_KEY) as PartialClientMetadata | undefined) ?? {};
}

/**
 * Authoritatively overrides `clientKind` on the current request (e.g. from a signed
 * Cloud Edge Assertion) and keeps AsyncLocalStorage log context in sync.
 */
export function overrideRequestClientKind(c: Context, kind: ClientKind): void {
  const current = getRequestClientMetadata(c);
  const next: PartialClientMetadata = { ...current, kind };
  setRequestClientMetadata(c, next);
  updateAsyncLogContext({ clientKind: kind });
}

/**
 * Parses `X-Xopc-Client-*` request headers once per HTTP request and binds
 * validated fields into both Hono context and AsyncLocalStorage log context.
 */
export function clientMetadataMiddleware() {
  return createMiddleware(async (c, next) => {
    const metadata = parseClientMetadataFromHeaders((name) => c.req.header(name));
    setRequestClientMetadata(c, metadata);
    if (metadata.kind || metadata.version || metadata.build || metadata.platform) {
      updateAsyncLogContext({
        ...(metadata.kind ? { clientKind: metadata.kind } : {}),
        ...(metadata.version ? { clientVersion: metadata.version } : {}),
        ...(metadata.build ? { clientBuild: metadata.build } : {}),
        ...(metadata.platform ? { clientPlatform: metadata.platform } : {}),
      });
    }
    await next();
  });
}

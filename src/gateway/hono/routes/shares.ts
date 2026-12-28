import type { Hono } from 'hono';

import { HostedFileArtifactBuilder } from '../../../share/hosted-file-publication.js';
import { HostedNotePublicationBuilder } from '../../../share/hosted-note-publication.js';
import {
  HostedPublicationPublisher,
  HostedSessionShareBuilder,
  HostedShareBindingStore,
} from '../../../share/hosted-session-share.js';
import { HostedStaticSitePublicationBuilder } from '../../../share/hosted-static-site-publication.js';
import { cleanupStagedSite, forgetStagedSite } from '../../../share/share-auto.js';
import { getShareStore } from '../../../share/share-store.js';
import { resolveSiteShareConfig } from '../../../share/site-share-config.js';
import { getSiteShareStore } from '../../../share/site-share-store.js';
import type { GatewayService } from '../../service.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import {
  registerAutoShareRoute,
  registerLocalFileShareRoutes,
} from './shares/file-and-auto-share-routes.js';
import { registerHostedPublicationRoutes } from './shares/hosted-publication-routes.js';
import { registerSharePublicDirectoryRoutes } from './shares/public-directory-routes.js';
import { registerSharePublicFileAndSnapshotRoutes } from './shares/public-file-and-snapshot-routes.js';
import { createSessionShareSource, resolveShareConfig } from './shares/shared.js';

function createHostedDeps(service: GatewayService) {
  return {
    hostedBuilder: new HostedSessionShareBuilder(createSessionShareSource(service)),
    hostedNoteBuilder: new HostedNotePublicationBuilder(service.notesServiceInstance),
    hostedSiteBuilder: new HostedStaticSitePublicationBuilder(),
    hostedFileBuilder: new HostedFileArtifactBuilder(),
    hostedPublisher: new HostedPublicationPublisher(() => resolveShareConfig(service).hosted),
    hostedBindings: new HostedShareBindingStore(),
  };
}

function attachSiteStagingCleanup(service: GatewayService): void {
  const siteStoreEager = getSiteShareStore(resolveSiteShareConfig(service));
  siteStoreEager.setCleanupHook((rec) => {
    const dir = forgetStagedSite(rec.id);
    if (dir) void cleanupStagedSite(dir);
  });
}

export function registerSharePublicRoutes(app: Hono, service: GatewayService): void {
  const store = getShareStore(resolveShareConfig(service));
  registerSharePublicFileAndSnapshotRoutes(app, store, service);
  registerSharePublicDirectoryRoutes(app, store, service);
}

export function registerHostedShareRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const store = getShareStore(resolveShareConfig(service));
  const hostedDeps = createHostedDeps(service);
  attachSiteStagingCleanup(service);

  registerHostedPublicationRoutes(authenticated, service, hostedDeps);
  registerAutoShareRoute(authenticated, service, {
    store,
    hostedSiteBuilder: hostedDeps.hostedSiteBuilder,
    hostedFileBuilder: hostedDeps.hostedFileBuilder,
    hostedPublisher: hostedDeps.hostedPublisher,
    hostedBindings: hostedDeps.hostedBindings,
  });
}

export function registerLocalShareRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const store = getShareStore(resolveShareConfig(service));
  attachSiteStagingCleanup(service);
  registerLocalFileShareRoutes(authenticated, service, store);
}

/** Combined registration helper for direct unit tests mounting share routes without lazy bundles. */
export function registerShareRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  registerHostedShareRoutes(authenticated, deps);
  registerLocalShareRoutes(authenticated, deps);
}

import type { Hono } from 'hono';

import { HostedNotePublicationBuilder } from '../../../share/hosted-note-publication.js';
import {
  HostedPublicationPublisher,
  HostedSessionShareBuilder,
  HostedShareBindingStore,
} from '../../../share/hosted-session-share.js';
import { HostedStaticSitePublicationBuilder } from '../../../share/hosted-static-site-publication.js';
import { NoteShareService } from '../../../share/note-share-service.js';
import { cleanupStagedSite, forgetStagedSite } from '../../../share/share-auto.js';
import { getShareStore } from '../../../share/share-store.js';
import { resolveSiteShareConfig } from '../../../share/site-share-config.js';
import { getSiteShareStore } from '../../../share/site-share-store.js';
import type { GatewayService } from '../../service.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { registerFileAndAutoShareRoutes } from './shares/file-and-auto-share-routes.js';
import { registerHostedPublicationRoutes } from './shares/hosted-publication-routes.js';
import { registerSharePublicDirectoryRoutes } from './shares/public-directory-routes.js';
import { registerSharePublicFileAndSnapshotRoutes } from './shares/public-file-and-snapshot-routes.js';
import { registerSessionShareRoutes } from './shares/session-share-routes.js';
import {
  createSessionShareService,
  createSessionShareSource,
  resolveShareConfig,
} from './shares/shared.js';

export function registerSharePublicRoutes(app: Hono, service: GatewayService): void {
  const store = getShareStore(resolveShareConfig(service));
  const noteShares = new NoteShareService(store, service.notesServiceInstance);
  const sessionShares = createSessionShareService(service, store);

  registerSharePublicFileAndSnapshotRoutes(app, store, service, noteShares, sessionShares);
  registerSharePublicDirectoryRoutes(app, store, service);
}

export function registerShareRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const store = getShareStore(resolveShareConfig(service));
  const noteShares = new NoteShareService(store, service.notesServiceInstance);
  const sessionShares = createSessionShareService(service, store);
  const hostedBuilder = new HostedSessionShareBuilder(createSessionShareSource(service));
  const hostedNoteBuilder = new HostedNotePublicationBuilder(service.notesServiceInstance);
  const hostedSiteBuilder = new HostedStaticSitePublicationBuilder();
  const hostedPublisher = new HostedPublicationPublisher();
  const hostedBindings = new HostedShareBindingStore();
  const siteStoreEager = getSiteShareStore(resolveSiteShareConfig(service));
  siteStoreEager.setCleanupHook((rec) => {
    const dir = forgetStagedSite(rec.id);
    if (dir) void cleanupStagedSite(dir);
  });

  registerSessionShareRoutes(authenticated, service, sessionShares);
  registerHostedPublicationRoutes(authenticated, service, {
    hostedBuilder,
    hostedNoteBuilder,
    hostedSiteBuilder,
    hostedPublisher,
    hostedBindings,
  });
  registerFileAndAutoShareRoutes(authenticated, service, {
    store,
    noteShares,
    sessionShares,
    hostedSiteBuilder,
    hostedPublisher,
    hostedBindings,
  });
}

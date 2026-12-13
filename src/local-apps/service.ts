import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {
  ExtensionCapabilityBindingsSchema,
  extensionCapabilityPermissions,
  LocalAppResourceScopesSchema,
  MobileAppAccentPresetSchema,
  type LocalAppResourceScopes,
  type LocalAppPreviewSnapshot,
  type MobileAppAccentPreset,
  type SpaceRecord,
  type SpacesGlancesResponse,
  type StoreAppCatalogResponse,
  type StoreAppDetail,
  type StoreAppRemoveResult,
} from '@xopcai/gateway-contract';
import {
  extractStoreAppZipToStaging,
  isAutoGrantablePermissions,
} from './app-pack.js';
import {
  downloadOrPackStoreApp,
  getStoreAppCatalogDetail,
  listStoreAppCatalog,
  type StoreAppListParams,
} from './store-catalog.js';
import { CapabilityError } from '../capabilities/runtime/errors.js';
import { getAutomation } from '../automations/storage/index.js';
import { getConnectorAccount } from '../storage/sqlite/connector-account-repository.js';
import { getConnectorConnection } from '../storage/sqlite/connector-repository.js';
import { automationRunApproved } from './capabilities/automation-policy.js';
import { validateLocalAppCapabilityContracts } from './capabilities/contracts.js';
import { recordPublicAssets, resolvePublicAsset } from './public-assets.js';
import { LocalAppPreviewSessions, type PreviewSource } from './preview-sessions.js';
import { readPreviewFixtures } from './preview-fixtures.js';
import { buildLocalAppFixGuidance } from './fix-guidance.js';

import { resolveExtensionsDir, resolveStateDir } from '../config/paths.js';
import type { Config } from '../config/schema.js';
import type { ExtensionLoader } from '../extensions/index.js';
import type { ProjectService } from '../projects/index.js';
import { slugifyProjectName } from '../projects/project-store.js';
import { createLogger } from '../utils/logger.js';
import { afterSqliteCommit, getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { currentOperationId } from '../infra/operation-context.js';
import { createConversation } from '../storage/sqlite/conversation-repository.js';
import { getSessionMetadata } from '../storage/sqlite/session-repository.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import { DomainOutboxDispatcher } from '../infra/domain-outbox-dispatcher.js';
import { readLocalAppAcceptanceConfig } from './acceptance.js';
import {
  hashLocalAppDirectory,
  localAppFileHashes,
  shouldCopyLocalAppPath,
} from './artifact-files.js';
import {
  LOCAL_APP_RUNTIME_ENTRY,
  LOCAL_APP_RUNTIME_SOURCE,
} from './runtime-entry.js';
import { readLocalAppPermissions, scaffoldLocalApp } from './scaffold.js';
import { buildLocalAppBundleManifest } from './bundle-archive.js';
import { SpacesLayoutStore } from './layout-store.js';
import { SpaceFeedStore } from './feed-store.js';
import { SpaceFeedIngestionService } from './feed-ingestion-service.js';
import { SpacePromotionService } from './promotion-service.js';
import { SpaceRecipeStore } from './recipe-store.js';
import { SpaceRecipeExecutor } from './recipe-executor.js';
import { SpaceBlueprintService } from './blueprint-service.js';
import { SpaceShareService } from './share-service.js';
import { evaluateSpaceGlances } from './surfacing-evaluator.js';
import { readCollectionsFromWorkspace, SpaceRecordsStore } from './records-store.js';
import { LocalAppStore } from './store.js';
import { LocalAppSnapshotStore } from './snapshot-store.js';
import { withLocalAppReleaseLock } from './release-lock.js';
import type {
  CreateLocalAppInput,
  LocalAppChangedFile,
  LocalApp,
  LocalAppAcceptanceRun,
  LocalAppDetail,
  LocalAppFixGuidance,
  LocalAppFixGuidanceInput,
  LocalAppPreviewTarget,
  LocalAppValidationResult,
  LocalAppUiGrant,
  RecordLocalAppAcceptanceInput,
} from './types.js';

const log = createLogger('LocalApps');
const UI_ONLY_PERMISSIONS = new Set(['theme', 'storage', 'notification']);

function cleanupReleaseStaging(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (err) {
    log.warn({ err, path }, 'Local app staging cleanup failed; retained for inspection');
  }
}

export class LocalAppRevisionConflictError extends Error {}
export class LocalAppAcceptanceValidationError extends Error {}

export interface LocalAppServiceOptions {
  projects: ProjectService;
  workspaceRoot: string;
  getConfig: () => Config;
  saveConfig: (config: Config) => Promise<{ saved: boolean; error?: string }>;
  getExtensionLoader: () => ExtensionLoader | null;
  emit: (type: string, payload: unknown) => void;
}

function requireText(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required`);
  return trimmed;
}

function extensionConfigRecord(config: Config): Record<string, unknown> {
  return config.extensions && typeof config.extensions === 'object' && !Array.isArray(config.extensions)
    ? { ...(config.extensions as Record<string, unknown>) }
    : {};
}

function stringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function setExtensionActivation(config: Config, extensionId: string, enabled: boolean): Config {
  const extensions = extensionConfigRecord(config);
  const enabledIds = stringIds(extensions.enabled).filter((id) => id !== extensionId);
  const disabledIds = stringIds(extensions.disabled).filter((id) => id !== extensionId);
  if (enabled) enabledIds.push(extensionId);
  else disabledIds.push(extensionId);
  const nextExtensions: Record<string, unknown> = { ...extensions, enabled: enabledIds };
  if (disabledIds.length) nextExtensions.disabled = disabledIds;
  else delete nextExtensions.disabled;
  return { ...config, extensions: nextExtensions } as Config;
}

function removeExtensionActivation(config: Config, extensionId: string): Config {
  const extensions = extensionConfigRecord(config);
  return {
    ...config,
    extensions: {
      ...extensions,
      enabled: stringIds(extensions.enabled).filter((id) => id !== extensionId),
      disabled: stringIds(extensions.disabled).filter((id) => id !== extensionId),
    },
  } as Config;
}

function changedFiles(current: Map<string, string>, active: Map<string, string>): LocalAppChangedFile[] {
  const paths = new Set([...current.keys(), ...active.keys()]);
  const changes: LocalAppChangedFile[] = [];
  for (const path of [...paths].toSorted()) {
    const currentHash = current.get(path);
    const activeHash = active.get(path);
    if (!activeHash) changes.push({ path, status: 'added' });
    else if (!currentHash) changes.push({ path, status: 'deleted' });
    else if (currentHash !== activeHash) changes.push({ path, status: 'modified' });
  }
  return changes;
}

function permissionsFromManifestJson(manifestJson: string | undefined): string[] {
  if (!manifestJson) return [];
  try {
    const manifest = JSON.parse(manifestJson) as { ui?: { permissions?: unknown; capabilities?: unknown } };
    const permissions = Array.isArray(manifest.ui?.permissions)
      ? manifest.ui.permissions.filter((value): value is string => typeof value === 'string')
      : [];
    return [...permissions, ...extensionCapabilityPermissions(ExtensionCapabilityBindingsSchema.parse(manifest.ui?.capabilities ?? []))];
  } catch {
    return [];
  }
}

function validateLocalAppPackage(root: string, extensionId: string): {
  manifestJson: string;
  entryPath: string;
  acceptanceScenarios: Array<{ id: string; name: string; stepCount: number }>;
} {
  const manifestPath = join(root, 'xopc.extension.json');
  if (!existsSync(manifestPath)) throw new Error('Local app manifest is missing');
  const manifestJson = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestJson) as {
    id?: string;
    name?: string;
    main?: string;
    ui?: { main?: string; permissions?: unknown; capabilities?: unknown };
  };
  if (manifest.id !== extensionId) throw new Error('Extension id cannot change after the app is created');
  if (!manifest.main || !manifest.ui?.main) throw new Error('Local app manifest must declare main and ui.main');
  const resolvedRoot = resolve(root);
  for (const declaredPath of [manifest.main, manifest.ui.main]) {
    const resolvedPath = resolve(root, declaredPath);
    if (!resolvedPath.startsWith(`${resolvedRoot}${sep}`) || !existsSync(resolvedPath) || !lstatSync(resolvedPath).isFile()) {
      throw new Error(`Declared app file is missing or unsafe: ${declaredPath}`);
    }
  }
  const trustedRuntime = manifest.main === LOCAL_APP_RUNTIME_ENTRY
    ? LOCAL_APP_RUNTIME_SOURCE
    : null;
  if (trustedRuntime === null || readFileSync(join(root, manifest.main), 'utf8') !== trustedRuntime) {
    throw new Error(`Phase 1 local apps must use the xopc-owned runtime entry: ${LOCAL_APP_RUNTIME_ENTRY}`);
  }
  const permissions = Array.isArray(manifest.ui.permissions)
    ? manifest.ui.permissions.filter((value): value is string => typeof value === 'string')
    : [];
  const unsupported = permissions.filter((permission) => !UI_ONLY_PERMISSIONS.has(permission));
  if (unsupported.length) {
    throw new Error(`Phase 1 local apps cannot request: ${unsupported.join(', ')}`);
  }
  validateLocalAppCapabilityContracts(manifest.ui.capabilities);
  readPreviewFixtures(root);
  const html = readFileSync(join(root, manifest.ui.main), 'utf8');
  const htmlWithoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  if (/<script\b(?![^>]*\bsrc=)[^>]*>/i.test(htmlWithoutComments)) {
    throw new Error('Inline scripts are blocked in local app previews');
  }
  if (/<[a-z][a-z0-9-]*\b[^>]*\son[a-z]{2,}\s*=/i.test(htmlWithoutComments)) {
    throw new Error('Inline event handlers are blocked in local app previews; bind listeners in ui/*.js');
  }
  if (/(?:src|href)\s*=\s*["']https?:\/\//i.test(htmlWithoutComments)) {
    throw new Error('Remote scripts, styles, and frames are blocked in Phase 1 local apps');
  }
  const acceptance = readLocalAppAcceptanceConfig(root);
  return {
    manifestJson,
    entryPath: manifest.ui.main,
    acceptanceScenarios: acceptance.scenarios.map((scenario) => ({
      id: scenario.id,
      name: scenario.name,
      stepCount: scenario.steps.length,
    })),
  };
}

export class LocalAppService {
  readonly records = new SpaceRecordsStore();
  readonly layout = new SpacesLayoutStore();
  readonly feeds = new SpaceFeedStore();
  readonly feedIngestion: SpaceFeedIngestionService;
  readonly recipes = new SpaceRecipeStore();
  readonly recipeExecutor: SpaceRecipeExecutor;
  readonly blueprints: SpaceBlueprintService;
  readonly shares: SpaceShareService;
  readonly promotion: SpacePromotionService;
  readonly previews = new LocalAppPreviewSessions(() => resolveStateDir(),
    (appId, hash) => this.previewSource(appId, hash), (appId, hash) => {
      if (this.validate(appId).sourceHash !== hash) throw new CapabilityError('CONTRACT_CHANGED', 'Draft changed; refresh the preview');
    });
  constructor(
    private readonly options: LocalAppServiceOptions,
    private readonly store = new LocalAppStore(),
    private readonly snapshots = new LocalAppSnapshotStore(),
  ) {
    this.feedIngestion = new SpaceFeedIngestionService({
      feeds: this.feeds,
      records: this.records,
      emit: (event, payload) => this.options.emit(event, payload),
      getConfig: () => this.options.getConfig(),
    });
    this.recipeExecutor = new SpaceRecipeExecutor({
      recipes: this.recipes,
      records: this.records,
      emit: (event, payload) => this.options.emit(event, payload),
      getConfig: () => this.options.getConfig(),
    });
    this.blueprints = new SpaceBlueprintService({
      localApps: {
        create: (input) => this.create(input),
        install: (appId) => this.install(appId),
        records: this.records,
        layout: this.layout,
        feeds: this.feeds,
        recipes: this.recipes,
      },
      emit: (event, payload) => this.options.emit(event, payload),
    });
    this.shares = new SpaceShareService({
      records: this.records,
      getAppById: (appId) => this.get(appId),
      emit: (event, payload) => this.options.emit(event, payload),
    });
    this.promotion = new SpacePromotionService({
      localApps: {
        list: () => this.list(),
        get: (appId) => this.get(appId),
        findByExtensionId: (extensionId) => this.findByExtensionId(extensionId),
        create: (input) => this.create(input),
        install: (appId) => this.install(appId),
        installFromStore: async (input) => (await this.installFromStore(input)).app,
        records: this.records,
        layout: this.layout,
        feeds: this.feeds,
      },
      emit: (event, payload) => this.options.emit(event, payload),
    });
  }

  getGlances(nowMs?: number): SpacesGlancesResponse {
    return evaluateSpaceGlances({
      apps: this.list(),
      layoutStore: this.layout,
      recordsStore: this.records,
      nowMs,
    });
  }

  private recoveryRoot(): string {
    return join(resolveStateDir(), 'local-apps', 'pending-releases');
  }

  private recoveryMarker(id: string): string {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Invalid local app id');
    return join(this.recoveryRoot(), id);
  }

  /** Reconcile interrupted mutations before any extension code or request can run. */
  async recoverPendingReleases(): Promise<void> {
    return withLocalAppReleaseLock(resolveExtensionsDir(), () => this.recoverReleases());
  }

  private async recoverReleases(): Promise<void> {
    if (!existsSync(this.recoveryRoot())) return;
    for (const id of readdirSync(this.recoveryRoot())) {
      await this.recoverRelease(id);
    }
  }

  private async recoverRelease(id: string): Promise<void> {
    const marker = this.recoveryMarker(id);
    const app = this.store.get(id);
    if (!app) {
      // Legacy markers only identify the app row, so retain the marker for inspection.
      const orphanRoot = join(resolveStateDir(), 'local-apps', 'orphaned-releases');
      mkdirSync(orphanRoot, { recursive: true });
      const retained = mkdtempSync(join(orphanRoot, `${id}-`));
      const retainedMarker = join(retained, 'marker');
      renameSync(marker, retainedMarker);
      log.warn({ appId: id, path: retainedMarker }, 'Moved local app recovery marker with no database record');
      return;
    }
    if (!/^local-[\p{L}\p{N}-]+$/u.test(app.extensionId)) throw new Error('Invalid local app extension id');
    const extensionsDir = resolveExtensionsDir();
    mkdirSync(extensionsDir, { recursive: true });
    const target = join(extensionsDir, app.extensionId);
    if (app.installationState === 'installed') {
      const release = app.activeReleaseId ? this.store.getRelease(id, app.activeReleaseId) : null;
      if (!release || resolve(release.artifactPath) !== resolve(this.releaseRoot(id), `v${release.version}`)) {
        throw new Error(`Local app recovery release is unavailable: ${id}`);
      }
      validateLocalAppPackage(release.artifactPath, app.extensionId);
      if (hashLocalAppDirectory(release.artifactPath) !== release.sourceHash) throw new Error(`Local app recovery integrity check failed: ${id}`);
      const staging = mkdtempSync(join(extensionsDir, '.local-app-recover-'));
      try {
        const replacement = join(staging, app.extensionId);
        cpSync(release.artifactPath, replacement, { recursive: true, filter: shouldCopyLocalAppPath });
        rmSync(target, { recursive: true, force: true });
        renameSync(replacement, target);
      } finally {
        cleanupReleaseStaging(staging);
      }
    } else {
      rmSync(target, { recursive: true, force: true });
    }
    const config = this.options.getConfig();
    const saved = await this.options.saveConfig(app.installationState === 'installed'
      ? setExtensionActivation(config, app.extensionId, app.enabled)
      : removeExtensionActivation(config, app.extensionId));
    if (!saved.saved) throw new Error(saved.error ?? `Local app recovery config save failed: ${id}`);
    const orphan = join(this.releaseRoot(id), `v${app.draftVersion}`);
    const recorded = this.store.listReleases(id).some((release) => resolve(release.artifactPath) === resolve(orphan));
    if (!recorded && existsSync(orphan)) {
      const retained = mkdtempSync(join(this.releaseRoot(id), '.interrupted-'));
      renameSync(orphan, join(retained, 'package'));
    }
    this.refreshExtensions('local-app-recovery');
    rmSync(marker);
    log.info({ appId: id, releaseId: app.activeReleaseId }, 'Interrupted local app release recovered');
  }

  private async mutateRelease(id: string, action: () => Promise<LocalAppDetail>): Promise<LocalAppDetail> {
    return withLocalAppReleaseLock(resolveExtensionsDir(), async () => {
      await this.recoverReleases();
      return this.runReleaseMutation(id, action);
    });
  }

  /** Run a mutation after recovery while holding the release lock. */
  private async runReleaseMutation(id: string, action: () => Promise<LocalAppDetail>): Promise<LocalAppDetail> {
    if (!this.store.get(id)) throw new Error('Local app not found');
    const marker = this.recoveryMarker(id);
    mkdirSync(this.recoveryRoot(), { recursive: true });
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600, flush: true });
    const result = await action();
    rmSync(marker);
    return result;
  }

  private readWorkspaceIconDataUrl(workspaceRoot: string): string | undefined {
    const resolvedRoot = resolve(workspaceRoot);
    const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : `${resolvedRoot}${sep}`;
    const candidates: string[] = [];
    const manifestPath = join(resolvedRoot, 'xopc.extension.json');
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { branding?: { icon?: unknown } };
        if (typeof parsed.branding?.icon === 'string') {
          const norm = parsed.branding.icon.replace(/\\/g, '/').trim();
          if (norm && !norm.startsWith('/') && !norm.includes('..')) {
            candidates.push(norm);
          }
        }
      } catch {
        // Ignore unreadable manifest.
      }
    }
    candidates.push(
      'assets/icon.png',
      'assets/icon.webp',
      'assets/icon.svg',
      'icon.png',
      'icon.webp',
      'icon.svg',
    );
    for (const rel of candidates) {
      const ext = rel.toLowerCase().split('.').pop();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'svg' ? 'image/svg+xml' : null;
      if (!mime) continue;
      const fullPath = resolve(resolvedRoot, rel);
      if (!fullPath.startsWith(rootPrefix) || !existsSync(fullPath)) continue;
      try {
        const stat = lstatSync(fullPath);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        const bytes = readFileSync(fullPath);
        if (bytes.length === 0 || bytes.length > 128 * 1024) continue;
        return `data:${mime};base64,${bytes.toString('base64')}`;
      } catch {
        // Ignore unreadable icon candidate.
      }
    }
    return undefined;
  }

  private readWorkspaceExtras(app: LocalApp): Pick<LocalApp, 'icon' | 'iconUrl' | 'accentPreset' | 'seedRecordCount' | 'suggestedRefinements'> {
    const extras: Pick<LocalApp, 'icon' | 'iconUrl' | 'accentPreset' | 'seedRecordCount' | 'suggestedRefinements'> = {};
    const iconUrl = this.readWorkspaceIconDataUrl(app.workspaceRoot);
    if (iconUrl) extras.iconUrl = iconUrl;
    const appearancePath = join(app.workspaceRoot, '.xopc', 'appearance.json');
    if (existsSync(appearancePath)) {
      try {
        const parsed = JSON.parse(readFileSync(appearancePath, 'utf8')) as { icon?: unknown; accentPreset?: unknown };
        if (typeof parsed.icon === 'string' && parsed.icon.trim().length > 0 && parsed.icon.trim().length <= 16) {
          extras.icon = parsed.icon.trim();
        }
        const preset = MobileAppAccentPresetSchema.safeParse(parsed.accentPreset);
        if (preset.success) {
          extras.accentPreset = preset.data;
        }
      } catch {
        // Ignore unreadable optional appearance file.
      }
    }
    const suggestionsPath = join(app.workspaceRoot, '.xopc', 'suggestions.json');
    if (existsSync(suggestionsPath)) {
      try {
        const parsed = JSON.parse(readFileSync(suggestionsPath, 'utf8')) as { suggestedRefinements?: unknown };
        if (Array.isArray(parsed.suggestedRefinements)) {
          const items = parsed.suggestedRefinements
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter((item) => item.length > 0 && item.length <= 40)
            .slice(0, 6);
          if (items.length > 0) extras.suggestedRefinements = items;
        }
      } catch {
        // Ignore unreadable optional suggestions file.
      }
    }
    try {
      const seedCount = this.records.countSeedRecords(app.extensionId);
      if (seedCount > 0) extras.seedRecordCount = seedCount;
    } catch {
      // Ignore if DB table is not initialized in an isolated mock test.
    }
    return extras;
  }

  list(): LocalApp[] {
    return this.store.list().map((app) => ({ ...app, ...this.readWorkspaceExtras(app) }));
  }

  private previewSource(appId: string, hash: string): PreviewSource {
    const app = this.store.get(appId);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    const snapshot = this.getSnapshot(appId, hash) ?? this.materializeSnapshot(appId);
    if (snapshot.sourceHash !== hash || snapshot.status !== 'ready' || !snapshot.previewUrl) {
      throw new CapabilityError('CONTRACT_CHANGED', 'A validated current snapshot is required');
    }
    const root = this.snapshots.packageRoot(appId, hash)!;
    const manifest = JSON.parse(readFileSync(join(root, 'xopc.extension.json'), 'utf8'));
    return { appId, extensionId: app.extensionId, sourceHash: hash, previewUrl: snapshot.previewUrl,
      root, bindings: ExtensionCapabilityBindingsSchema.parse(manifest.ui?.capabilities ?? []),
      permissions: readLocalAppPermissions(root), scenarioIds: readLocalAppAcceptanceConfig(root).scenarios.map(scenario => scenario.id) };
  }

  isLocalApp(extensionId: string): boolean {
    return Boolean(this.store.findByExtensionId(extensionId));
  }

  resolveUiAsset(extensionId: string, assetPath: string): string | null | undefined {
    const app = this.store.findByExtensionId(extensionId);
    if (!app) return undefined;
    if (!app.enabled || !app.activeReleaseId || app.installationState !== 'installed' || existsSync(this.recoveryMarker(app.id))) return null;
    const release = this.store.getRelease(app.id, app.activeReleaseId);
    if (!release) return null;
    // Existing releases get a public inventory only from their validated immutable artifact.
    const manifest = JSON.parse(release.manifestJson) as { ui: { main: string } };
    if (!new DurableState('local-app-public-assets', app.id).get(release.sourceHash)) {
      validateLocalAppPackage(release.artifactPath, extensionId);
      if (hashLocalAppDirectory(release.artifactPath) !== release.sourceHash) return null;
      recordPublicAssets(app.id, release.sourceHash, release.artifactPath, manifest.ui.main);
    }
    return resolvePublicAsset(app.id, release.sourceHash, release.artifactPath, assetPath);
  }

  get(id: string): LocalAppDetail | null {
    const app = this.store.get(id);
    const token = app ? this.store.getPreviewToken(id) : null;
    if (!app || !token) return null;
    return {
      ...app,
      ...this.readWorkspaceExtras(app),
      developmentConversationId: this.findDevelopmentConversation(app),
      draftPreviewUrl: `/api/local-apps/preview/${token}/draft/ui/index.html`,
      permissions: readLocalAppPermissions(app.workspaceRoot),
      releases: this.store.listReleases(id).map(({ artifactPath: _artifactPath, manifestJson: _manifestJson, ...release }) => release),
      acceptanceRuns: this.store.listAcceptanceRuns(id),
    };
  }

  getUiGrant(extensionId: string): LocalAppUiGrant {
    const app = this.store.findByExtensionId(extensionId);
    const release = app?.activeReleaseId ? this.store.getRelease(app.id, app.activeReleaseId) : null;
    const discovered = !release
      ? this.options.getExtensionLoader()?.discoverExtensions().find((extension) => extension.id === extensionId)
      : null;
    if (!release && !discovered) throw new Error('Extension UI manifest not found');
    const manifestJson = release?.manifestJson ?? JSON.stringify(discovered!.manifest);
    const manifestDigest = createHash('sha256').update(release
      ? JSON.stringify({ manifestJson, sourceHash: release.sourceHash }) : manifestJson).digest('hex');
    const permissions = release
      ? permissionsFromManifestJson(manifestJson).toSorted()
      : [...(discovered!.manifest.ui?.permissions ?? []),
        ...extensionCapabilityPermissions(discovered!.manifest.ui?.capabilities ?? [])].toSorted();
    const grant = this.store.getUiGrant(extensionId, manifestDigest);
    const granted = Boolean(grant
      && JSON.stringify(grant.permissions.toSorted()) === JSON.stringify(permissions));
    return {
      granted,
      extensionId,
      appId: app?.id,
      manifestDigest,
      permissions,
      grantedAt: granted ? grant?.grantedAt : undefined,
      grantRevision: granted ? grant?.grantRevision : undefined,
      resourceScopes: grant?.resourceScopes ?? LocalAppResourceScopesSchema.parse({}),
    };
  }

  getCapabilityAccess(extensionId: string, expectedManifestDigest: string, expectedGrantRevision?: string) {
    const app = this.store.findByExtensionId(extensionId);
    const config = extensionConfigRecord(this.options.getConfig());
    if (app && existsSync(this.recoveryMarker(app.id))) {
      throw new CapabilityError('FORBIDDEN', 'Local app release mutation or recovery is pending');
    }
    if (!app || !app.enabled || app.installationState !== 'installed' || !app.activeReleaseId
      || stringIds(config.disabled).includes(extensionId) || !stringIds(config.enabled).includes(extensionId)) {
      throw new CapabilityError('FORBIDDEN', 'Local app is not enabled and installed');
    }
    const grant = this.getUiGrant(extensionId);
    if (!grant.granted) throw new CapabilityError('FORBIDDEN', 'Local app permissions have not been granted');
    if (grant.manifestDigest !== expectedManifestDigest) throw new CapabilityError('CONTRACT_CHANGED', 'Local app release changed');
    if (expectedGrantRevision && grant.grantRevision !== expectedGrantRevision) {
      throw new CapabilityError('FORBIDDEN', 'Local app authorization changed; review permissions again');
    }
    const release = this.store.getRelease(app.id, app.activeReleaseId);
    if (!release) throw new CapabilityError('FORBIDDEN', 'Local app release is unavailable');
    const manifest = JSON.parse(release.manifestJson) as { ui?: { capabilities?: unknown } };
    return { releaseId: release.id, grantRevision: grant.grantRevision, resourceScopes: grant.resourceScopes!,
      bindings: ExtensionCapabilityBindingsSchema.parse(manifest.ui?.capabilities ?? []) };
  }

  grantUiPermissions(extensionId: string, expectedManifestDigest: string, resourceScopes?: LocalAppResourceScopes): LocalAppUiGrant {
    const current = this.getUiGrant(extensionId);
    if (!current.manifestDigest) throw new Error('Extension UI manifest not found');
    if (current.manifestDigest !== expectedManifestDigest) throw new Error('Extension release changed; review permissions again');
    const scopes = LocalAppResourceScopesSchema.parse(resourceScopes ?? {});
    if (scopes.connectors.mode === 'selected') {
      for (const binding of scopes.connectors.bindings) {
        const account = getConnectorAccount(binding.accountId), connection = getConnectorConnection(binding.connectionId);
        if (!account || account.currentConnectionId !== binding.connectionId || !connection || connection.status !== 'active'
          || connection.connectorId !== binding.connectorId || connection.accountId !== binding.accountId || connection.principalId !== 'local-owner') {
          throw new CapabilityError('CONTRACT_CHANGED', 'Connector account changed; review its current connection again');
        }
      }
    }
    if (scopes.automationsRun.mode === 'selected') {
      for (const approval of scopes.automationsRun.approvals) {
        if (approval.authority.expiresAt > Date.now() + 30 * 86400000) throw new CapabilityError('INVALID_INPUT', 'Execution approvals last at most 30 days');
        const automation = getAutomation(approval.id);
        if (!automation || !automationRunApproved(scopes, automation)) {
          throw new CapabilityError('CONTRACT_CHANGED', 'Automation changed or cannot run; review its current configuration again');
        }
      }
    }
    return this.store.saveUiGrant({
      extensionId,
      appId: current.appId,
      manifestDigest: current.manifestDigest,
      permissions: current.permissions,
      resourceScopes: scopes,
    });
  }

  revokeUiPermissions(extensionId: string, expectedManifestDigest: string): LocalAppUiGrant {
    const current = this.getUiGrant(extensionId);
    if (current.manifestDigest !== expectedManifestDigest) throw new CapabilityError('CONTRACT_CHANGED', 'Local app release changed');
    this.store.revokeUiGrant(extensionId);
    if (current.appId) this.previews.revokeApp(current.appId);
    this.options.emit('local_app.permissions_changed', { extensionId });
    return this.getUiGrant(extensionId);
  }

  assertUiPermission(extensionId: string, manifestDigest: string | undefined, grantRevision: string | undefined, permission: string): void {
    if (!this.store.findByExtensionId(extensionId)) return;
    if (!manifestDigest || !grantRevision) throw new CapabilityError('FORBIDDEN', 'Current Local App authorization is required');
    this.getCapabilityAccess(extensionId, manifestDigest, grantRevision);
    if (!this.getUiGrant(extensionId).permissions.includes(permission)) throw new CapabilityError('FORBIDDEN', 'Local app permission denied');
  }

  create(input: CreateLocalAppInput, conversationId?: string): LocalAppDetail {
    const app = this.createInternal(input);
    const origin = conversationId ? getSessionMetadata(conversationId) : undefined;
    if (conversationId && origin?.agentId === 'coder' && (!origin.projectId || origin.projectId === app.projectId)) {
      this.options.projects.attachSession(conversationId, app.projectId);
      new DurableState<string>('local-app-development').set(app.id, conversationId);
    }
    return this.get(app.id)!;
  }

  private findDevelopmentConversation(app: LocalApp): string | undefined {
    const bound = new DurableState<string>('local-app-development').get(app.id);
    const origin = getSqliteDatabase().prepare(`SELECT p.conversation_id FROM chat_previews p
      JOIN chat_preview_revisions r ON r.preview_id = p.preview_id WHERE r.promoted_app_id = ?`).get(app.id) as { conversation_id: string } | undefined;
    for (const candidate of [bound, origin?.conversation_id]) {
      const metadata = candidate ? getSessionMetadata(candidate) : undefined;
      if (metadata?.agentId === 'coder' && metadata.projectId === app.projectId) return metadata.key;
    }
    // Recover the old workbench's first-build handoff only when its provenance is unambiguous.
    const legacy = getSqliteDatabase().prepare(`SELECT DISTINCT s.conversation_id FROM sessions s
      JOIN transcripts t ON t.conversation_id = s.conversation_id
      JOIN transcript_entries e ON e.transcript_id = t.transcript_id
      WHERE s.project_id = ? AND s.agent_id = 'coder' AND e.role = 'user'
      AND e.seq = (SELECT MIN(first.seq) FROM transcript_entries first WHERE first.transcript_id = t.transcript_id AND first.role = 'user')
      AND (instr(e.payload_json, ?) > 0 OR instr(e.payload_json, ?) > 0) LIMIT 2`).all(app.projectId,
      '请基于 APP_BRIEF.md 完成这个本地应用的首版。先检查现有草稿，再实现最小可用版本并运行校验；完成后告诉我可以如何预览。',
      'Build the first usable version of this local app from APP_BRIEF.md. Inspect the existing draft, implement the smallest useful version, run validation, and tell me how to preview it.') as Array<{ conversation_id: string }>;
    return legacy.length === 1 ? legacy[0].conversation_id : undefined;
  }

  resolveDevelopmentConversation(id: string): string {
    const app = this.store.get(id);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    return runSqliteWriteTransaction(() => {
      if (app.sourceKind === 'store' && !app.customized) {
        this.store.markCustomized(id);
      }
      const bindings = new DurableState<string>('local-app-development');
      const existing = this.findDevelopmentConversation(app);
      if (existing) {
        bindings.set(id, existing);
        return existing;
      }
      const session = createConversation({ agentId: 'coder', projectId: app.projectId,
        sourceChannel: 'webchat', name: app.name, customData: { localAppId: id } }, app.workspaceRoot);
      bindings.set(id, session.key);
      return session.key;
    });
  }

  createFromPreview(input: CreateLocalAppInput & {
    markup: string;
    styles: string;
    script: string;
  }): LocalAppDetail {
    return this.createInternal(input, {
      markup: input.markup,
      styles: input.styles,
      script: input.script,
    });
  }

  private deriveNameFromIdea(idea: string): string {
    const cleaned = idea
      .replace(/^(?:(?:请|帮我|帮忙|我想|我要|想要|做一个|做个|创建一个|新建一个|设计一个|build me a|create a|make a|build a|i want a|i need a)\s*)+/i, '')
      .replace(/[\r\n]+/g, ' ')
      .split(/[，。,.；;！？!?\n]/)[0]
      ?.trim() ?? '';
    if (!cleaned) return 'My App';
    return cleaned.length > 24 ? cleaned.slice(0, 24).trim() : cleaned;
  }

  private createInternal(
    input: CreateLocalAppInput,
    uiSource?: { markup: string; styles: string; script: string },
  ): LocalAppDetail {
    const idea = requireText(input.idea, 'App idea');
    const providedName = typeof input.name === 'string' ? input.name.trim() : '';
    const name = providedName || this.deriveNameFromIdea(idea);
    const suffix = randomBytes(4).toString('hex');
    const slug = slugifyProjectName(name).slice(0, 48);
    const extensionId = `local-${slug}-${suffix}`;
    const workspaceRoot = join(this.options.workspaceRoot, 'local-apps', extensionId);
    const previewToken = randomBytes(24).toString('base64url');

    mkdirSync(workspaceRoot, { recursive: true });
    try {
      scaffoldLocalApp({
        workspaceRoot,
        extensionId,
        name,
        idea,
        description: input.description?.trim() || undefined,
        uiSource,
      });
      validateLocalAppPackage(workspaceRoot, extensionId);
    } catch (error) {
      rmSync(workspaceRoot, { recursive: true, force: true });
      throw error;
    }
    const project = this.options.projects.create({
      name,
      slug: extensionId,
      description: input.description?.trim() || `Local app: ${idea}`,
      brief: idea,
      instructions: 'Use the $build-xopc-local-app skill. Preserve the extension id and validate the app before each install.',
      defaultAgentId: 'coder',
      workspaceRoot,
      projectKind: 'coding',
    });
    const app = this.store.create({
      extensionId,
      projectId: project.id,
      name,
      description: input.description?.trim() || undefined,
      idea,
      workspaceRoot: project.workspaceRoot ?? workspaceRoot,
      previewToken,
    });
    this.options.emit('local_app.created', { appId: app.id, projectId: project.id });
    return this.get(app.id)!;
  }

  resolveDraftPreview(previewToken: string): LocalAppPreviewTarget | null {
    const app = this.store.findByPreviewToken(previewToken);
    if (!app) return null;
    return { app, previewToken, uiRoot: app.workspaceRoot };
  }

  resolveSnapshotPreview(previewToken: string, sourceHash: string): LocalAppPreviewTarget | null {
    const app = this.store.findByPreviewToken(previewToken);
    if (!app) return null;
    const uiRoot = this.snapshots.packageRoot(app.id, sourceHash);
    return uiRoot ? { app, previewToken, uiRoot } : null;
  }

  private validateRoot(
    app: LocalApp,
    root: string,
    knownSourceHash?: string,
    checkedAt = Date.now(),
  ): LocalAppValidationResult {
    const issues: LocalAppValidationResult['issues'] = [];
    let manifestJson: string | undefined;
    let acceptanceScenarios: LocalAppValidationResult['acceptanceScenarios'] = [];
    let sourceHash = knownSourceHash;
    let currentFiles = new Map<string, string>();
    try {
      currentFiles = localAppFileHashes(root);
      sourceHash ??= hashLocalAppDirectory(root);
      ({ manifestJson, acceptanceScenarios } = validateLocalAppPackage(root, app.extensionId));
    } catch (error) {
      issues.push({
        code: 'package_validation_failed',
        severity: 'error',
        message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
      });
    }

    const activeRelease = app.activeReleaseId
      ? this.store.getRelease(app.id, app.activeReleaseId)
      : null;
    let files: LocalAppChangedFile[] = [];
    if (activeRelease?.artifactPath && existsSync(activeRelease.artifactPath) && currentFiles.size) {
      try {
        files = changedFiles(currentFiles, localAppFileHashes(activeRelease.artifactPath));
      } catch (error) {
        issues.push({
          code: 'release_comparison_failed',
          severity: 'warning',
          message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        });
      }
    } else if (!activeRelease && currentFiles.size) {
      files = [...currentFiles.keys()].toSorted().map((path) => ({ path, status: 'added' }));
    }

    const permissions = permissionsFromManifestJson(manifestJson);
    const activePermissions = permissionsFromManifestJson(activeRelease?.manifestJson);
    return {
      status: issues.some((issue) => issue.severity === 'error') ? 'failed' : 'healthy',
      checkedAt,
      sourceHash,
      hasDraftChanges: activeRelease ? sourceHash !== activeRelease.sourceHash : true,
      changedFiles: files.slice(0, 50),
      changedFileCount: files.length,
      permissions,
      permissionDelta: {
        added: permissions.filter((permission) => !activePermissions.includes(permission)),
        removed: activePermissions.filter((permission) => !permissions.includes(permission)),
      },
      acceptanceScenarioCount: acceptanceScenarios.length,
      acceptanceScenarios,
      issues,
    };
  }

  validate(id: string): LocalAppValidationResult {
    const app = this.store.get(id);
    if (!app) throw new Error('Local app not found');
    return this.validateRoot(app, app.workspaceRoot);
  }

  materializeSnapshot(id: string): LocalAppPreviewSnapshot {
    const app = this.store.get(id);
    const token = app ? this.store.getPreviewToken(id) : null;
    if (!app || !token) throw new Error('Local app not found');
    const stored = this.snapshots.materialize(app.id, app.workspaceRoot, (packageRoot, sourceHash, createdAt) => {
      const validation = this.validateRoot(app, packageRoot, sourceHash, createdAt);
      const packageResult = validation.status === 'healthy'
        ? validateLocalAppPackage(packageRoot, app.extensionId)
        : null;
      return {
        appId: app.id,
        sourceHash,
        status: packageResult ? 'ready' : 'invalid',
        createdAt,
        ...(packageResult ? { entryPath: packageResult.entryPath } : {}),
        validation,
      };
    });
    return this.withSnapshotPreviewUrl(stored, token);
  }

  getSnapshot(id: string, sourceHash: string): LocalAppPreviewSnapshot | null {
    const app = this.store.get(id);
    const token = app ? this.store.getPreviewToken(id) : null;
    if (!app || !token) return null;
    const snapshot = this.snapshots.get(app.id, sourceHash);
    return snapshot ? this.withSnapshotPreviewUrl(snapshot, token) : null;
  }

  private withSnapshotPreviewUrl(snapshot: LocalAppPreviewSnapshot, token: string): LocalAppPreviewSnapshot {
    if (snapshot.status !== 'ready' || !snapshot.entryPath) return snapshot;
    const entryPath = snapshot.entryPath.split('/').map(encodeURIComponent).join('/');
    return {
      ...snapshot,
      previewUrl: `/api/local-apps/preview/${token}/snapshots/${snapshot.sourceHash}/${entryPath}`,
    };
  }

  getFixGuidance(id: string, input: LocalAppFixGuidanceInput): LocalAppFixGuidance {
    const app = this.store.get(id);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    return buildLocalAppFixGuidance(app, this.validate(id), input);
  }

  recordAcceptance(id: string, input: RecordLocalAppAcceptanceInput): LocalAppAcceptanceRun {
    const app = this.store.get(id);
    if (!app) throw new Error('Local app not found');
    const validation = this.validate(id);
    if (validation.status !== 'healthy' || !validation.sourceHash) {
      throw new LocalAppAcceptanceValidationError('The current draft must pass static validation before acceptance can be recorded');
    }
    if (input.sourceHash !== validation.sourceHash) {
      throw new LocalAppRevisionConflictError('Acceptance result is stale because the draft changed');
    }
    if (input.status !== 'passed' && input.status !== 'failed') {
      throw new LocalAppAcceptanceValidationError('Invalid acceptance status');
    }
    if (!Number.isInteger(input.interactiveCount) || input.interactiveCount < 0 || input.interactiveCount > 10_000) {
      throw new LocalAppAcceptanceValidationError('Invalid acceptance interactive count');
    }
    const requiredIds = new Set(['document', 'content', 'interaction']);
    if (validation.acceptanceScenarioCount > 0) requiredIds.add('criteria');
    const allowedIds = new Set([...requiredIds, 'criteria', 'mobile_viewport']);
    const allowedStatuses = new Set(['passed', 'failed', 'skipped']);
    if (!Array.isArray(input.checks)
      || input.checks.length < requiredIds.size
      || input.checks.length > allowedIds.size) {
      throw new LocalAppAcceptanceValidationError('Automatic acceptance must include every required check');
    }
    const seenIds = new Set<string>();
    for (const check of input.checks) {
      if (!allowedIds.has(check.id) || seenIds.has(check.id)) throw new LocalAppAcceptanceValidationError('Invalid automatic acceptance check');
      if (!allowedStatuses.has(check.status)) throw new LocalAppAcceptanceValidationError('Invalid automatic acceptance check status');
      if (typeof check.message !== 'string' || !check.message.trim() || check.message.length > 500) {
        throw new LocalAppAcceptanceValidationError('Invalid automatic acceptance check message');
      }
      seenIds.add(check.id);
    }
    if ([...requiredIds].some((checkId) => !seenIds.has(checkId))) {
      throw new LocalAppAcceptanceValidationError('Automatic acceptance must include every required check');
    }
    const derivedStatus = input.checks.some((check) => check.status === 'failed') ? 'failed' : 'passed';
    if (derivedStatus !== input.status) throw new LocalAppAcceptanceValidationError('Acceptance status does not match its checks');
    if (input.status === 'passed' && input.checks.some(check => requiredIds.has(check.id) && check.status !== 'passed'
      && !(check.id === 'interaction' && check.status === 'skipped' && input.interactiveCount === 0))) {
      throw new LocalAppAcceptanceValidationError('Passed acceptance cannot skip required checks');
    }
    return runSqliteWriteTransaction(db => {
      const run = this.store.recordAcceptance(app.id, input);
      db.prepare(`INSERT INTO domain_outbox
        (event_id, event_type, subject_kind, subject_id, correlation_id, payload_json, created_at, operation_id)
        VALUES (?, 'local_app.acceptance_recorded', 'local_app', ?, ?, ?, ?, ?)`).run(randomUUID(), app.id, run.id,
        JSON.stringify({ appId: app.id, sourceHash: run.sourceHash, status: run.status, acceptanceId: run.id }),
        run.createdAt, currentOperationId() ?? null);
      afterSqliteCommit(() => this.flushAcceptanceEvents());
      return run;
    });
  }

  flushAcceptanceEvents(): void {
    new DomainOutboxDispatcher().drain(100, 'local_app');
  }

  private releaseRoot(appId: string): string {
    return join(resolveStateDir(), 'local-apps', 'releases', appId);
  }

  private refreshExtensions(source: string): void {
    this.options.getExtensionLoader()?.invalidateManifestCache();
    this.options.emit('config.reload', { section: 'extensions', source });
  }

  private assertInstalledRuntime(app: LocalApp, target: string): void {
    const loader = this.options.getExtensionLoader();
    if (!loader) return;
    loader.invalidateManifestCache();
    const installed = loader.discoverExtensions().find((extension) => extension.id === app.extensionId);
    if (!installed || resolve(installed.path) !== resolve(target) || !installed.manifest.ui?.main) {
      throw new Error('Installed local app was not discovered by the extension runtime');
    }
    const extensionRoot = resolve(installed.path);
    const entrypoint = resolve(extensionRoot, installed.manifest.ui.main);
    if (!entrypoint.startsWith(`${extensionRoot}${sep}`) || !existsSync(entrypoint)) {
      throw new Error('Installed local app UI entrypoint is unavailable');
    }
    loader.buildManifestRegistry();
  }

  private async activateArtifact(input: {
    app: LocalApp;
    artifactPath: string;
    nextConfig: Config;
    source: string;
    commit: () => void;
  }): Promise<void> {
    const previousConfig = this.options.getConfig();
    const extensionsDir = resolveExtensionsDir();
    mkdirSync(extensionsDir, { recursive: true });
    const transactionRoot = mkdtempSync(join(extensionsDir, '.local-app-activate-'));
    const staged = join(transactionRoot, input.app.extensionId);
    const backup = join(transactionRoot, 'previous');
    const target = join(extensionsDir, input.app.extensionId);
    let hadPrevious = false;
    let targetInstalled = false;
    let canCleanup = false;
    let configSaved = false;
    try {
      cpSync(input.artifactPath, staged, { recursive: true, filter: shouldCopyLocalAppPath });
      if (existsSync(target)) {
        renameSync(target, backup);
        hadPrevious = true;
      }
      renameSync(staged, target);
      targetInstalled = true;
      validateLocalAppPackage(target, input.app.extensionId);
      const saved = await this.options.saveConfig(input.nextConfig);
      if (!saved.saved) throw new Error(saved.error ?? 'Failed to update local app activation');
      configSaved = true;
      this.refreshExtensions(input.source);
      this.assertInstalledRuntime(input.app, target);
      runSqliteWriteTransaction(() => {
        input.commit();
        this.store.revokeUiGrant(input.app.extensionId);
      });
      canCleanup = true;
    } catch (error) {
      if (targetInstalled && existsSync(target)) rmSync(target, { recursive: true, force: true });
      if (hadPrevious && existsSync(backup)) renameSync(backup, target);
      canCleanup = true;
      if (configSaved) {
        const restored = await this.options.saveConfig(previousConfig);
        if (!restored.saved) {
          log.error({ appId: input.app.id, error: restored.error }, 'Local app config rollback failed');
        }
      }
      this.refreshExtensions(`${input.source}-rollback`);
      throw error;
    } finally {
      if (canCleanup) cleanupReleaseStaging(transactionRoot);
    }
  }

  async install(id: string): Promise<LocalAppDetail> {
    return this.mutateRelease(id, () => this.installRelease(id));
  }

  private async installRelease(id: string): Promise<LocalAppDetail> {
    const app = this.store.get(id);
    if (!app) throw new Error('Local app not found');
    const releaseRoot = this.releaseRoot(app.id);
    mkdirSync(releaseRoot, { recursive: true });
    const artifactPath = join(releaseRoot, `v${app.draftVersion}`);
    if (existsSync(artifactPath)) throw new Error(`Release v${app.draftVersion} already exists`);
    const stagingRoot = mkdtempSync(join(releaseRoot, '.draft-'));
    const stagedArtifact = join(stagingRoot, 'package');
    let artifactCreated = false;
    try {
      cpSync(app.workspaceRoot, stagedArtifact, { recursive: true, filter: shouldCopyLocalAppPath });
      const { manifestJson, entryPath } = validateLocalAppPackage(stagedArtifact, app.extensionId);
      const sourceHash = hashLocalAppDirectory(stagedArtifact);
      renameSync(stagedArtifact, artifactPath);
      artifactCreated = true;
      await this.activateArtifact({
        app,
        artifactPath,
        nextConfig: setExtensionActivation(this.options.getConfig(), app.extensionId, true),
        source: 'local-app-install',
        commit: () => {
          recordPublicAssets(app.id, sourceHash, artifactPath, entryPath);
          this.store.markInstalled({
            id: app.id,
            version: app.draftVersion,
            sourceHash,
            artifactPath,
            manifestJson,
          });
        },
      });
    } catch (error) {
      if (artifactCreated) rmSync(artifactPath, { recursive: true, force: true });
      throw error;
    } finally {
      cleanupReleaseStaging(stagingRoot);
    }

    const next = this.get(id)!;
    this.options.emit('local_app.installed', {
      appId: app.id,
      extensionId: app.extensionId,
      version: next.activeVersion,
    });
    log.info({ appId: app.id, extensionId: app.extensionId, version: next.activeVersion }, 'Local app installed');
    return next;
  }

  async rollback(id: string, releaseId: string): Promise<LocalAppDetail> {
    return this.mutateRelease(id, () => this.rollbackRelease(id, releaseId));
  }

  private async rollbackRelease(id: string, releaseId: string): Promise<LocalAppDetail> {
    const app = this.store.get(id);
    if (!app) throw new Error('Local app not found');
    const release = this.store.getRelease(id, releaseId);
    if (!release || !release.artifactPath || !existsSync(release.artifactPath)) {
      throw new Error('Local app release artifact is unavailable');
    }
    validateLocalAppPackage(release.artifactPath, app.extensionId);
    if (hashLocalAppDirectory(release.artifactPath) !== release.sourceHash) {
      throw new Error('Release artifact integrity check failed; rollback was not applied');
    }
    await this.activateArtifact({
      app,
      artifactPath: release.artifactPath,
      nextConfig: setExtensionActivation(this.options.getConfig(), app.extensionId, true),
      source: 'local-app-rollback',
      commit: () => { this.store.activateRelease(id, releaseId); },
    });
    this.options.emit('local_app.rolled_back', { appId: id, releaseId, version: release.version });
    return this.get(id)!;
  }

  async setEnabled(id: string, enabled: boolean): Promise<LocalAppDetail> {
    return this.mutateRelease(id, () => this.setReleaseEnabled(id, enabled));
  }

  private async setReleaseEnabled(id: string, enabled: boolean): Promise<LocalAppDetail> {
    const app = this.store.get(id);
    if (!app) throw new Error('Local app not found');
    if (app.installationState !== 'installed') throw new Error('Install the local app before changing its enabled state');
    const previousConfig = this.options.getConfig();
    const saved = await this.options.saveConfig(setExtensionActivation(previousConfig, app.extensionId, enabled));
    if (!saved.saved) throw new Error(saved.error ?? 'Failed to update local app state');
    try {
      runSqliteWriteTransaction(() => {
        this.store.setEnabled(id, enabled);
        if (!enabled) this.store.revokeUiGrant(app.extensionId);
      });
    } catch (error) {
      await this.options.saveConfig(previousConfig);
      throw error;
    }
    this.refreshExtensions(enabled ? 'local-app-enable' : 'local-app-disable');
    this.options.emit(enabled ? 'local_app.enabled' : 'local_app.disabled', { appId: id });
    return this.get(id)!;
  }

  async uninstall(id: string): Promise<LocalAppDetail> {
    return this.mutateRelease(id, () => this.uninstallRelease(id));
  }

  private async uninstallRelease(id: string): Promise<LocalAppDetail> {
    const app = this.store.get(id);
    if (!app) throw new Error('Local app not found');
    const extensionsDir = resolveExtensionsDir();
    mkdirSync(extensionsDir, { recursive: true });
    const target = join(extensionsDir, app.extensionId);
    const transactionRoot = mkdtempSync(join(extensionsDir, '.local-app-uninstall-'));
    const backup = join(transactionRoot, app.extensionId);
    const previousConfig = this.options.getConfig();
    let moved = false;
    let canCleanup = false;
    let configSaved = false;
    try {
      if (existsSync(target)) {
        renameSync(target, backup);
        moved = true;
      }
      const saved = await this.options.saveConfig(removeExtensionActivation(previousConfig, app.extensionId));
      if (!saved.saved) throw new Error(saved.error ?? 'Failed to uninstall local app');
      configSaved = true;
      runSqliteWriteTransaction(() => {
        this.store.markUninstalled(id);
        this.store.revokeUiGrant(app.extensionId);
      });
      canCleanup = true;
    } catch (error) {
      if (moved && existsSync(backup)) renameSync(backup, target);
      canCleanup = true;
      if (configSaved) await this.options.saveConfig(previousConfig);
      throw error;
    } finally {
      if (canCleanup) cleanupReleaseStaging(transactionRoot);
    }
    this.refreshExtensions('local-app-uninstall');
    this.options.emit('local_app.uninstalled', { appId: id, projectId: app.projectId });
    return this.get(id)!;
  }

  findByExtensionId(extensionId: string) {
    return this.store.findByExtensionId(extensionId);
  }

  getBundleManifest(appId: string, releaseId: string) {
    const app = this.store.get(appId);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Space (local app) not found');
    const release = this.store.getRelease(app.id, releaseId);
    if (!release) throw new CapabilityError('NOT_FOUND', 'Space release not found');
    return buildLocalAppBundleManifest(app, release);
  }

  updateMetadata(id: string, patch: { name?: string; description?: string }): LocalAppDetail {
    const existing = this.store.get(id);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    const nextName = patch.name !== undefined ? requireText(patch.name, 'App name') : undefined;
    const nextDescription = patch.description !== undefined ? (patch.description.trim() || null) : undefined;
    const updated = this.store.updateMetadata(id, {
      ...(nextName !== undefined ? { name: nextName } : {}),
      ...(nextDescription !== undefined ? { description: nextDescription } : {}),
    });
    const manifestPath = join(existing.workspaceRoot, 'xopc.extension.json');
    if (existsSync(manifestPath)) {
      try {
        const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
        if (nextName !== undefined) {
          raw.name = nextName;
          if (raw.ui && typeof raw.ui === 'object' && !Array.isArray(raw.ui)) {
            (raw.ui as Record<string, unknown>).title = nextName;
          }
        }
        if (nextDescription !== undefined) raw.description = nextDescription ?? '';
        writeFileSync(manifestPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
      } catch {
        // Keep DB metadata authoritative even if draft manifest is currently mid-edit.
      }
    }
    this.options.emit('local_app.updated', {
      appId: updated.id,
      extensionId: updated.extensionId,
      name: updated.name,
    });
    return this.get(id)!;
  }

  updateQuickSettings(
    id: string,
    patch: { name?: string; description?: string; icon?: string; accentPreset?: MobileAppAccentPreset },
  ): LocalAppDetail {
    const existing = this.store.get(id);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'Local app not found');

    if (patch.name !== undefined || patch.description !== undefined) {
      this.updateMetadata(id, {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
      });
    }

    if (patch.icon !== undefined || patch.accentPreset !== undefined) {
      const xopcDir = join(existing.workspaceRoot, '.xopc');
      const appearancePath = join(xopcDir, 'appearance.json');
      let current: { icon?: string; accentPreset?: MobileAppAccentPreset } = {};
      if (existsSync(appearancePath)) {
        try {
          current = JSON.parse(readFileSync(appearancePath, 'utf8')) as typeof current;
        } catch {
          current = {};
        }
      }
      const next: { icon?: string; accentPreset?: MobileAppAccentPreset } = {
        ...current,
        ...(patch.icon !== undefined ? { icon: patch.icon.trim() || undefined } : {}),
        ...(patch.accentPreset !== undefined ? { accentPreset: patch.accentPreset } : {}),
      };
      mkdirSync(xopcDir, { recursive: true });
      writeFileSync(appearancePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
      this.options.emit('local_app.updated', {
        appId: existing.id,
        extensionId: existing.extensionId,
        icon: next.icon,
        accentPreset: next.accentPreset,
      });
    }

    return this.get(id)!;
  }

  seedFromWorkspaceIfPresent(id: string): number {
    const app = this.store.get(id);
    if (!app) return 0;
    const seedPath = join(app.workspaceRoot, '.xopc', 'seed-records.json');
    if (!existsSync(seedPath)) return this.records.countSeedRecords(app.extensionId);
    try {
      const parsed = JSON.parse(readFileSync(seedPath, 'utf8')) as Record<string, Array<Record<string, unknown>>>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.records.countSeedRecords(app.extensionId);
      }
      const collections = readCollectionsFromWorkspace(app.workspaceRoot);
      const byName = new Map(collections.map((item) => [item.name, item]));
      const { insertedByCollection } = this.records.seedRecords(app.extensionId, parsed, byName);
      for (const [collection, records] of insertedByCollection) {
        this.options.emit('local_app.records.delta', {
          appId: app.id,
          extensionId: app.extensionId,
          collection,
          records,
        });
      }
    } catch {
      // Ignore malformed optional seed file.
    }
    return this.records.countSeedRecords(app.extensionId);
  }

  clearSeedRecords(id: string): { appId: string; extensionId: string; clearedCount: number } {
    const app = this.store.get(id);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    const { clearedCount, clearedByCollection } = this.records.clearSeedRecords(app.extensionId);
    for (const [collection, records] of clearedByCollection) {
      this.options.emit('local_app.records.delta', {
        appId: app.id,
        extensionId: app.extensionId,
        collection,
        records,
      });
    }
    if (clearedCount > 0) {
      this.options.emit('local_app.updated', {
        appId: app.id,
        extensionId: app.extensionId,
        seedRecordCount: 0,
      });
    }
    return { appId: app.id, extensionId: app.extensionId, clearedCount };
  }

  async rollbackToPrevious(id: string, releaseId?: string): Promise<LocalAppDetail> {
    const app = this.store.get(id);
    if (!app) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    let targetReleaseId = releaseId?.trim();
    if (!targetReleaseId) {
      const releases = this.store.listReleases(id);
      const fallback = releases.find((item) => !item.isActive && item.healthStatus === 'healthy');
      if (!fallback) {
        throw new CapabilityError('NOT_FOUND', 'No previous release is available to roll back to');
      }
      targetReleaseId = fallback.id;
    }
    return this.rollback(id, targetReleaseId);
  }

  markCustomizedIfStore(id: string): void {
    const app = this.store.get(id);
    if (app?.sourceKind === 'store' && !app.customized) {
      this.store.markCustomized(id);
    }
  }

  deleteDraft(id: string): { deleted: true; appId: string; extensionId: string } {
    const existing = this.store.get(id);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    if (existing.installationState === 'installed') {
      throw new CapabilityError('REVISION_CONFLICT', 'Uninstall the app before deleting its draft');
    }
    const currentLayout = this.layout.getLayout();
    const nextDesktopPins = currentLayout.desktopPins.filter((ext) => ext !== existing.extensionId);
    const nextMobilePins = currentLayout.mobilePins
      .filter((entry) => entry.extensionId !== existing.extensionId)
      .slice(0, 2)
      .map((entry, idx) => ({ ...entry, slot: (idx === 0 ? 0 : 1) as 0 | 1 }));
    const hasSchedule = Boolean(currentLayout.schedules[existing.extensionId]?.length);
    if (
      nextDesktopPins.length !== currentLayout.desktopPins.length
      || nextMobilePins.length !== currentLayout.mobilePins.length
      || hasSchedule
    ) {
      const nextSchedules = { ...currentLayout.schedules };
      delete nextSchedules[existing.extensionId];
      const patchedLayout = this.layout.patchLayout({
        desktopPins: nextDesktopPins,
        mobilePins: nextMobilePins,
        schedules: nextSchedules,
      });
      this.options.emit('spaces.layout.updated', patchedLayout);
    }
    this.store.deleteApp(existing.id, existing.extensionId);
    if (existsSync(existing.workspaceRoot)) {
      rmSync(existing.workspaceRoot, { recursive: true, force: true });
    }
    this.options.emit('local_app.deleted', {
      appId: existing.id,
      extensionId: existing.extensionId,
    });
    return { deleted: true, appId: existing.id, extensionId: existing.extensionId };
  }

  async listStoreApps(params: StoreAppListParams = {}): Promise<StoreAppCatalogResponse> {
    return listStoreAppCatalog(this.options.getConfig(), this.store.list(), params);
  }

  async getStoreAppDetail(packageName: string): Promise<StoreAppDetail | null> {
    return getStoreAppCatalogDetail(this.options.getConfig(), this.store.list(), packageName);
  }

  async installFromStore(input: {
    packageName: string;
    version?: string;
    remix?: boolean;
    verifiedOnly?: boolean;
  }): Promise<{ app: LocalAppDetail; alreadyInstalled: boolean }> {
    const packageName = requireText(input.packageName, 'Package name');
    if (!input.remix) {
      const existing = this.store.findByStorePackageName(packageName, { onlyUncustomized: true });
      if (existing && existing.installationState === 'installed') {
        return { app: this.get(existing.id)!, alreadyInstalled: true };
      }
    }

    const downloaded = await downloadOrPackStoreApp(this.options.getConfig(), packageName, input.version);
    if (input.verifiedOnly && !downloaded.verified) {
      throw new CapabilityError('FORBIDDEN', 'Only verified official store apps can be installed directly from mobile');
    }

    const suffix = randomBytes(4).toString('hex');
    const slug = slugifyProjectName(packageName).slice(0, 48);
    const extensionId = `local-${slug}-${suffix}`;
    const workspaceRoot = join(this.options.workspaceRoot, 'local-apps', extensionId);
    const previewToken = randomBytes(24).toString('base64url');
    const stagingRoot = mkdtempSync(join(tmpdir(), 'xopc-store-app-stage-'));

    let createdProjectId: string | null = null;
    let createdAppId: string | null = null;
    try {
      const extracted = extractStoreAppZipToStaging(downloaded.buffer, stagingRoot, extensionId);
      validateLocalAppPackage(stagingRoot, extensionId);

      mkdirSync(workspaceRoot, { recursive: true });
      cpSync(stagingRoot, workspaceRoot, { recursive: true, filter: shouldCopyLocalAppPath });

      const displayName = downloaded.displayName || extracted.manifest.name || packageName;
      const description = downloaded.description || extracted.manifest.description || undefined;
      const project = this.options.projects.create({
        name: displayName,
        slug: extensionId,
        description: description || `Store app: ${packageName}`,
        brief: description || `Installed from xopc-store package ${packageName}@${downloaded.version}`,
        instructions: 'Use the $build-xopc-local-app skill. Preserve the extension id and validate the app before each install.',
        defaultAgentId: 'coder',
        workspaceRoot,
        projectKind: 'coding',
      });
      createdProjectId = project.id;

      const app = this.store.create({
        extensionId,
        projectId: project.id,
        name: displayName,
        description,
        idea: description || displayName,
        workspaceRoot: project.workspaceRoot ?? workspaceRoot,
        previewToken,
        sourceKind: 'store',
        storePackageName: packageName,
        storeVersion: downloaded.version,
        storeSourceHash: extracted.sourceHash,
        customized: Boolean(input.remix),
      });
      createdAppId = app.id;
      this.options.emit('local_app.created', { appId: app.id, projectId: project.id });

      await this.install(app.id);

      if (isAutoGrantablePermissions(extracted.permissions, extracted.manifest.ui.capabilities)) {
        const grant = this.getUiGrant(extensionId);
        if (grant.manifestDigest && !grant.granted) {
          this.grantUiPermissions(extensionId, grant.manifestDigest);
        }
      }

      log.info(
        { appId: app.id, extensionId, packageName, version: downloaded.version, source: downloaded.source },
        'Installed local app from store',
      );
      return { app: this.get(app.id)!, alreadyInstalled: false };
    } catch (error) {
      if (createdAppId) {
        const appId = createdAppId;
        try {
          await withLocalAppReleaseLock(resolveExtensionsDir(), async () => {
            if (existsSync(this.recoveryMarker(appId))) await this.recoverRelease(appId);
            if (this.store.get(appId)?.installationState === 'installed') {
              await this.runReleaseMutation(appId, () => this.uninstallRelease(appId));
            }
            this.store.deleteApp(appId, extensionId, { deleteRecords: true });
          });
        } catch (err) {
          log.warn({ err, appId, extensionId }, 'Failed store app install cleanup could not complete');
          throw error;
        }
      }
      if (createdProjectId) {
        try {
          this.options.projects.delete(createdProjectId);
        } catch {
          // Best-effort cleanup.
        }
      }
      rmSync(workspaceRoot, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(stagingRoot, { recursive: true, force: true });
    }
  }

  async upgradeFromStore(
    id: string,
    input: { version?: string; verifiedOnly?: boolean } = {},
  ): Promise<LocalAppDetail> {
    const existing = this.store.get(id);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'Local app not found');
    if (existing.sourceKind !== 'store' || !existing.storePackageName) {
      throw new CapabilityError('INVALID_INPUT', 'Only store-installed apps can be upgraded from the store');
    }
    if (existing.customized) {
      throw new CapabilityError('REVISION_CONFLICT', 'Customized apps cannot be auto-overwritten by store upgrades');
    }

    const downloaded = await downloadOrPackStoreApp(
      this.options.getConfig(),
      existing.storePackageName,
      input.version,
    );
    if (input.verifiedOnly && !downloaded.verified) {
      throw new CapabilityError('FORBIDDEN', 'Only verified official store apps can be upgraded from mobile');
    }

    const stagingRoot = mkdtempSync(join(tmpdir(), 'xopc-store-app-upgrade-'));
    const backupWorkspace = mkdtempSync(join(tmpdir(), 'xopc-store-app-backup-'));
    let workspaceReplaced = false;
    try {
      const extracted = extractStoreAppZipToStaging(downloaded.buffer, stagingRoot, existing.extensionId);
      validateLocalAppPackage(stagingRoot, existing.extensionId);

      if (existsSync(existing.workspaceRoot)) {
        cpSync(existing.workspaceRoot, backupWorkspace, { recursive: true });
        rmSync(existing.workspaceRoot, { recursive: true, force: true });
      }
      mkdirSync(existing.workspaceRoot, { recursive: true });
      cpSync(stagingRoot, existing.workspaceRoot, { recursive: true, filter: shouldCopyLocalAppPath });
      workspaceReplaced = true;

      await this.install(existing.id);

      this.store.updateStoreMetadata(existing.id, {
        storeVersion: downloaded.version,
        storeSourceHash: extracted.sourceHash,
        name: downloaded.displayName || existing.name,
        description: downloaded.description || existing.description || null,
      });

      if (isAutoGrantablePermissions(extracted.permissions, extracted.manifest.ui.capabilities)) {
        const grant = this.getUiGrant(existing.extensionId);
        if (grant.manifestDigest && !grant.granted) {
          this.grantUiPermissions(existing.extensionId, grant.manifestDigest);
        }
      }

      log.info(
        { appId: existing.id, packageName: existing.storePackageName, version: downloaded.version },
        'Upgraded store app',
      );
      return this.get(existing.id)!;
    } catch (error) {
      if (workspaceReplaced) {
        try {
          rmSync(existing.workspaceRoot, { recursive: true, force: true });
          cpSync(backupWorkspace, existing.workspaceRoot, { recursive: true });
        } catch {
          // Best-effort restore.
        }
      }
      throw error;
    } finally {
      rmSync(stagingRoot, { recursive: true, force: true });
      rmSync(backupWorkspace, { recursive: true, force: true });
    }
  }

  patchSpacesLayout(rawPatch: Parameters<SpacesLayoutStore['patchLayout']>[0]) {
    const updated = this.layout.patchLayout(rawPatch);
    this.options.emit('spaces.layout.updated', updated);
    return updated;
  }

  emitRecordDelta(event: {
    appId: string;
    extensionId: string;
    collection: string;
    records: SpaceRecord[];
  }): void {
    this.options.emit('local_app.records.delta', event);
  }

  async removeStoreApp(
    id: string,
    options: { deleteRecords?: boolean } = {},
  ): Promise<StoreAppRemoveResult> {
    const existing = this.store.get(id);
    if (!existing) throw new CapabilityError('NOT_FOUND', 'Local app not found');

    if (existing.installationState === 'installed') {
      await this.uninstall(existing.id);
    }

    const nextLayout = this.layout.removeExtension(existing.extensionId);
    this.options.emit('spaces.layout.updated', nextLayout);

    const deleteRecords = Boolean(options.deleteRecords);
    this.store.deleteApp(existing.id, existing.extensionId, { deleteRecords });

    const releaseDir = this.releaseRoot(existing.id);
    if (existsSync(releaseDir)) {
      rmSync(releaseDir, { recursive: true, force: true });
    }
    if (existsSync(existing.workspaceRoot)) {
      rmSync(existing.workspaceRoot, { recursive: true, force: true });
    }
    try {
      this.options.projects.delete(existing.projectId);
    } catch {
      // Backing project may already be removed.
    }

    this.options.emit('local_app.deleted', {
      appId: existing.id,
      extensionId: existing.extensionId,
    });
    log.info(
      { appId: existing.id, extensionId: existing.extensionId, deleteRecords },
      'Removed local app',
    );
    return {
      removed: true,
      appId: existing.id,
      extensionId: existing.extensionId,
      deletedRecords: deleteRecords,
    };
  }
}

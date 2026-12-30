/** Skills catalog — managed global skills (~/.xopc/skills) and workspace skills (.xopc/skills). */
import type { SkillLocalizations } from '@xopcai/composer-core/skill-localization';

export type SkillInstallTarget = 'workspace' | 'global';

export interface SkillHubProvenance {
  kind: 'git' | 'archive';
  source: string;
  ref?: string;
  subpath?: string;
  contentHash: string;
  installedAt: string;
  updatedAt: string;
}

export type SkillOsId = 'darwin' | 'linux' | 'win32';

export interface SkillRequiresApi {
  bins?: string[];
  env?: string[];
  anyBins?: string[];
}

export interface SkillInstallSpecApi {
  id?: string;
  kind: string;
  package?: string;
  formula?: string;
  module?: string;
  url?: string;
  bins?: string[];
  label?: string;
  os?: SkillOsId[];
}

export interface SkillMetadataApi {
  name: string;
  description: string;
  localizations?: SkillLocalizations;
  emoji?: string;
  homepage?: string;
  os?: SkillOsId[];
  requires?: SkillRequiresApi;
  install?: SkillInstallSpecApi[];
  xopc?: {
    emoji?: string;
    requires?: SkillRequiresApi;
    install?: SkillInstallSpecApi[];
    os?: SkillOsId[];
  };
}

export interface SkillToolConditionsApi {
  requiresTools: string[];
  requiresToolsets: string[];
  fallbackForTools: string[];
  fallbackForToolsets: string[];
}

/** GET /api/skills/:name/content — matches gateway `SkillMarkdownPreviewPayload`. */
export interface SkillMarkdownPreviewPayload {
  name: string;
  description: string;
  bodyMarkdown: string;
  disableModelInvocation: boolean;
  metadata: SkillMetadataApi;
  toolConditions?: SkillToolConditionsApi;
  requiredEnvVarNames?: string[];
}

export interface SkillCatalogEntry {
  plugin?: { id: string; name: string; title?: string; authorizationStatus: string; active: boolean; readiness: string };
  directoryId: string;
  name: string;
  description: string;
  localizations?: SkillLocalizations;
  /** Category derived from parent directory (e.g. skills/creative/chat-charts → 'creative') */
  category?: string;
  source: 'builtin' | 'workspace' | 'global' | 'extra';
  origin: `plugin:${string}` | 'extra' | 'bundled' | 'agents-global' | 'agents-workspace' | 'custom-global' | 'xopc-global' | 'xopc-workspace';
  path: string;
  managed: boolean;
  writable: boolean;
  /** User toggle (default true). */
  enabled: boolean;
  /** When true, skill is never shown to the model (SKILL.md). */
  disableModelInvocation: boolean;
  /** Present when installed via CLI `skills hub pull` (skills-lock.json). */
  hub?: SkillHubProvenance;
}

export interface SkillDiagnostic {
  type: 'skipped' | 'warning' | 'collision' | 'error';
  skillName?: string;
  message: string;
  path?: string;
}

export interface SkillRuntimeStatus {
  version: string;
  loadedAt: number;
  reloadInProgress: boolean;
  reloadPending: boolean;
  lastReloadStartedAt?: number;
  lastReloadFinishedAt?: number;
  lastReloadReason?: 'initial' | 'disk' | 'config' | 'trust';
  lastReloadOk?: boolean;
  lastReloadError?: string;
}

export interface ManagedSkillDir {
  id: string;
  name: string;
  description: string;
  path: string;
  hub?: SkillHubProvenance;
}

export interface SkillsPayload {
  catalog: SkillCatalogEntry[];
  managed: ManagedSkillDir[];
  version: string;
  loadedAt: number;
  diagnostics: SkillDiagnostic[];
  status: SkillRuntimeStatus;
}

export interface SkillInstallAvailability {
  skillId: string;
  skillName?: string;
  loaded: boolean;
  enabled?: boolean;
  defaultAgentId: string;
  availableForDefaultAgent?: boolean;
  unavailableReason?: 'agent-denied' | 'disabled' | 'requirements-unmet' | 'model-invocation-disabled' | 'tool-gated' | null;
  diagnostics: SkillDiagnostic[];
}

export interface SkillInstallResultPayload {
  skillId: string;
  path: string;
  target?: SkillInstallTarget;
  availability?: SkillInstallAvailability;
}

export interface SkillSourceInstallResultPayload extends SkillInstallResultPayload {
  source: string;
  kind: 'git' | 'archive';
  contentHash: string;
}

/** GET /api/skills/marketplace/categories — XOPC Store skill categories. */
export interface MarketplaceCategoryItem {
  id: string;
  label: string;
}

/** GET /api/skills/marketplace — proxied XOPC Store package list (type=skill). */
export interface MarketplacePackageItem {
  id: string;
  name: string;
  type: string;
  description: string;
  downloads: number;
  author: { username: string; avatarUrl: string | null };
  latestVersion?: string;
  updatedAt: string;
  category?: string | null;
  categories?: string[];
  tags?: string[];
  stars?: number;
  branding?: { iconUrl: string; iconSha256: string };
  origin?: 'community' | 'xopc_official' | 'catalog';
  publisher?: { verification: 'community' | 'verified'; sourceRepository: string | null };
}

export interface SkillsMarketplacePayload {
  items: MarketplacePackageItem[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  provider?: 'store';
}

/** GET /api/skills/marketplace/packages/:name — XOPC Store package detail for preview. */
export interface MarketplacePackageDetailPayload {
  id: string;
  name: string;
  type: string;
  description: string;
  branding?: { iconUrl: string; iconSha256: string };
  readme: string | null;
  /** Gateway-normalized structured meta + body. */
  skillDocPreview: SkillMarkdownPreviewPayload;
  downloads: number;
  author: { username: string; avatarUrl: string | null };
  origin?: 'community' | 'xopc_official' | 'catalog';
  publisher?: { verification: 'community' | 'verified'; sourceRepository: string | null };
  latestVersion: {
    version: string;
    changelog: string | null;
    publishedAt: string;
  };
  provider?: 'store';
}

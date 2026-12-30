import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import AdmZip from 'adm-zip';
import { SpecialistProfileSchema } from '@xopcai/gateway-contract';

import type { AgentEntry, AgentProfile, SkillOverride } from '../agent-config/index.js';
import { AgentProfileSchema, SkillOverrideSchema, ToolPoliciesSchema } from '../agent-config/index.js';
import {
  resolveAgentBundledSkillsDir,
  resolveAgentProfileDir,
} from '../agent/agent-scope.js';
import {
  downloadAgentStoreZipBuffer,
  fetchStoreAgentPackageDetail,
  listAgentCategories,
  listAgentPackages,
  MAX_AGENT_STORE_ZIP_BYTES,
  resolveAgentZipDownloadUrl,
  resolveSkillsStoreBaseUrl,
  type MarketplaceCategoryOption,
  type SkillsStorePackageListItem,
  type StoreAgentDependencies,
  type StoreAgentDependencyRef,
  type StoreAgentPackageDetail,
  type StoreAgentPackageMeta,
} from '../agent/skills/marketplace/adapters/store/store-api-client.js';
import { resolveSkillsDir } from '../config/paths.js';
import type { Config } from '../config/schema.js';
import { listConnectorInstances } from '../connectors/instances.js';
import type { AutomationService } from '../automations/service/automation-service.js';
import { createLogger } from '../utils/logger.js';
import { normalizeAgentId, validateAgentIdForNewAgent } from './id.js';
import { AgentCatalogRepository } from './repository.js';
import { AgentCatalogService } from './service.js';
import type { StoredAgent } from './types.js';

const log = createLogger('AgentStore');

const MAX_AGENT_ARCHIVE_FILES = 60;
const MAX_AGENT_MD_BYTES = 64 * 1024;
const AGENT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const SENSITIVE_TOOLS = new Set([
  'exec_command',
  'browser',
  'browser_use',
  'send_message',
  'send_media',
  'automation',
  'apply_patch',
  'write_file',
]);

const TOOL_MODE_STRICTNESS: Record<'allow' | 'ask' | 'deny', number> = {
  allow: 1,
  ask: 2,
  deny: 3,
};

export class AgentStoreError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 403 | 404 | 409 | 502 = 400,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'AgentStoreError';
  }
}

export interface AgentDependencyStatusItem {
  kind: 'connector' | 'skill' | 'app';
  name: string;
  displayName?: string;
  required: boolean;
  reason?: string;
  status: 'installed' | 'missing' | 'needs_auth';
}

export interface StoreAgentCatalogItem extends SkillsStorePackageListItem {
  installed: boolean;
  installedAgentId?: string;
  installedVersion?: string;
  customized?: boolean;
  updateAvailable?: boolean;
  verified: boolean;
}

export interface StoreAgentCatalogResponse {
  items: StoreAgentCatalogItem[];
  categories: MarketplaceCategoryOption[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  storeBaseUrl: string;
}

export interface StoreAgentDetailResponse {
  agent: StoreAgentPackageDetail & {
    installed: boolean;
    installedAgentId?: string;
    installedVersion?: string;
    customized?: boolean;
    updateAvailable?: boolean;
    verified: boolean;
    dependencyStatus: AgentDependencyStatusItem[];
  };
}

export interface StoreAgentInstallResult {
  agent: StoredAgent;
  alreadyInstalled: boolean;
  dependencyStatus: AgentDependencyStatusItem[];
  createdRoutineIds: string[];
  onboardingPrompt?: string;
  starterPrompts?: string[];
}

export interface StoreAgentRoutineBlueprint {
  id: string;
  name: string;
  description?: string;
  scheduleSummary?: string;
  trigger:
    | { kind: 'manual' }
    | { kind: 'schedule'; schedule: { kind: 'cron'; expr: string; tz?: string } | { kind: 'interval'; everyMs: number } };
  instruction: string;
  conversationMode?: 'new_session' | 'continuous';
  safety?: { mode?: 'suggest_only' | 'ask_before_apply' | 'auto_apply' };
  notificationPolicy?: 'attention' | 'all' | 'none';
  enabled: false;
}

export type StoreAgentLocalizationEntry = {
  displayName?: string;
  description?: string;
};

export type StoreAgentLocalizations = Record<string, StoreAgentLocalizationEntry>;

export interface ParsedAgentBlueprint {
  slug: string;
  version: string;
  category?: string;
  categories: string[];
  profile: AgentProfile;
  localizations?: StoreAgentLocalizations;
  specialistProfile?: AgentEntry['specialistProfile'];
  toolAllowlist?: string[];
  suggestedToolPolicies?: NonNullable<AgentEntry['tools']>;
  skillsPolicy?: SkillOverride;
  dependencies?: StoreAgentDependencies;
  routines: StoreAgentRoutineBlueprint[];
  onboardingPrompt?: string;
  starterPrompts?: string[];
  profileFiles: Record<string, string>;
  bundledSkills: Array<{ relativePath: string; content: string }>;
  avatarAsset?: { ext: 'svg' | 'png' | 'webp'; bytes: Buffer };
  rawManifest: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeStoreLocale(locale: string | undefined): 'zh-CN' | 'en' | undefined {
  const normalized = locale?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh-CN';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  return undefined;
}

function parseStoreLocalizations(raw: unknown): StoreAgentLocalizations | undefined {
  if (!isRecord(raw)) return undefined;
  const out: StoreAgentLocalizations = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    const displayName = typeof value.displayName === 'string' && value.displayName.trim()
      ? value.displayName.trim()
      : undefined;
    const description = typeof value.description === 'string' && value.description.trim()
      ? value.description.trim()
      : undefined;
    if (!displayName && !description) continue;
    const canonicalKey = normalizeStoreLocale(key) ?? key.trim();
    if (!canonicalKey) continue;
    out[canonicalKey] = {
      ...(displayName ? { displayName } : {}),
      ...(description ? { description } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mergeStoreLocalizations(
  blueprint: Pick<ParsedAgentBlueprint, 'profile' | 'localizations'>,
  pkgLocalizations: unknown,
): StoreAgentLocalizations | undefined {
  const merged: StoreAgentLocalizations = {};
  const fromBlueprint = blueprint.localizations ?? {};
  const fromPkg = parseStoreLocalizations(pkgLocalizations) ?? {};
  for (const source of [fromPkg, fromBlueprint]) {
    for (const [key, entry] of Object.entries(source)) {
      merged[key] = {
        ...merged[key],
        ...(entry.displayName ? { displayName: entry.displayName } : {}),
        ...(entry.description ? { description: entry.description } : {}),
      };
    }
  }
  if (Object.keys(merged).length > 0 && !merged.en) {
    merged.en = {
      displayName: blueprint.profile.name,
      ...(blueprint.profile.description ? { description: blueprint.profile.description } : {}),
    };
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function applyLocalizedProfile(
  profile: AgentProfile,
  localizations: StoreAgentLocalizations | undefined,
  locale: string | undefined,
): AgentProfile {
  const target = normalizeStoreLocale(locale);
  if (!target || !localizations) return profile;
  const localized = localizations[target];
  if (!localized) return profile;
  return {
    ...profile,
    ...(localized.displayName ? { name: localized.displayName } : {}),
    ...(localized.description ? { description: localized.description } : {}),
  };
}

function isAllowedAgentRelPath(rel: string): boolean {
  if (rel === 'xopc.agent.json' || rel === 'README.md') return true;
  if (rel === 'profile/SOUL.md' || rel === 'profile/TOOLS.md' || rel === 'profile/AGENTS.md') return true;
  if (/^assets\/(?:avatar|icon)\.(?:svg|png|webp)$/.test(rel)) return true;
  if (/^skills\/[a-z0-9][a-z0-9-]{0,63}\/SKILL\.md$/.test(rel)) return true;
  if (/^skills\/[a-z0-9][a-z0-9-]{0,63}\/references\/[a-zA-Z0-9._-]+\.md$/.test(rel)) return true;
  return false;
}

function isSafeSvg(bytes: Buffer): boolean {
  const source = bytes.toString('utf8');
  if (!/<svg\b/i.test(source)) return false;
  return (
    !/<(?:script|foreignObject|iframe|object|embed)\b/i.test(source) &&
    !/\son[a-z]+\s*=/i.test(source) &&
    !/(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/|data:)/i.test(source)
  );
}

function normalizeZipEntryName(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0')) {
    throw new AgentStoreError(`Agent archive contains unsafe entry path: ${raw}`, 400);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..')) {
    throw new AgentStoreError(`Agent archive contains path traversal entry: ${raw}`, 400);
  }
  return normalized;
}

/**
 * Clamp store-suggested tool policies so a Store Agent blueprint can only narrow
 * or match global `agents.defaults.tools` and never escalate sensitive tools.
 */
export function clampStoreToolPolicies(
  suggested: NonNullable<AgentEntry['tools']> | undefined,
  globalDefaults: NonNullable<AgentEntry['tools']>,
): NonNullable<AgentEntry['tools']> | undefined {
  if (!suggested || Object.keys(suggested).length === 0) return undefined;
  const clamped: NonNullable<AgentEntry['tools']> = {};
  for (const [toolName, policy] of Object.entries(suggested)) {
    const globalPolicy = globalDefaults[toolName];
    let mode = policy.mode;
    if (globalPolicy) {
      if (TOOL_MODE_STRICTNESS[mode] < TOOL_MODE_STRICTNESS[globalPolicy.mode]) {
        mode = globalPolicy.mode;
      }
    } else if (SENSITIVE_TOOLS.has(toolName) && mode === 'allow') {
      mode = 'ask';
    }
    if (globalPolicy && mode === globalPolicy.mode && policy.maxCallsPerTurn === undefined && policy.timeoutMs === undefined) {
      continue;
    }
    clamped[toolName] = {
      mode,
      ...(policy.readOnly !== undefined ? { readOnly: policy.readOnly } : {}),
      ...(policy.maxCallsPerTurn !== undefined ? { maxCallsPerTurn: policy.maxCallsPerTurn } : {}),
      ...(policy.timeoutMs !== undefined ? { timeoutMs: policy.timeoutMs } : {}),
    };
  }
  return Object.keys(clamped).length > 0 ? clamped : undefined;
}

export function extractAndValidateAgentBlueprint(
  zipBuffer: Buffer,
  expectedSlug: string,
): ParsedAgentBlueprint {
  if (zipBuffer.length === 0 || zipBuffer.length > MAX_AGENT_STORE_ZIP_BYTES) {
    throw new AgentStoreError(
      `Agent archive size must be between 1 and ${MAX_AGENT_STORE_ZIP_BYTES} bytes`,
      400,
    );
  }
  let zip: AdmZip;
  try {
    zip = new AdmZip(zipBuffer);
  } catch {
    throw new AgentStoreError('Invalid or corrupted agent ZIP archive', 400);
  }

  const fileEntries = zip.getEntries().filter((e) => !e.isDirectory);
  if (fileEntries.length === 0) {
    throw new AgentStoreError('Agent archive is empty', 400);
  }
  if (fileEntries.length > MAX_AGENT_ARCHIVE_FILES) {
    throw new AgentStoreError(`Agent archive exceeds file limit (${MAX_AGENT_ARCHIVE_FILES})`, 400);
  }

  const normalizedEntries = fileEntries.map((entry) => {
    // Reject symlinks stored with Unix S_IFLNK mode bits in external attributes.
    const unixMode = (entry.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new AgentStoreError(`Agent archive must not contain symlinks: ${entry.entryName}`, 400);
    }
    return { entry, name: normalizeZipEntryName(entry.entryName) };
  });

  let prefix = '';
  if (!normalizedEntries.some((e) => e.name === 'xopc.agent.json')) {
    const candidates = normalizedEntries
      .filter((e) => e.name.endsWith('/xopc.agent.json'))
      .map((e) => e.name.slice(0, -'xopc.agent.json'.length))
      .filter((p) => !p.slice(0, -1).includes('/'));
    if (candidates.length !== 1) {
      throw new AgentStoreError('xopc.agent.json must exist at archive root or inside one wrapper directory', 400);
    }
    prefix = candidates[0]!;
  }

  const byRel = new Map<string, Buffer>();
  for (const { entry, name } of normalizedEntries) {
    if (prefix && !name.startsWith(prefix)) {
      throw new AgentStoreError(`Agent archive contains entry outside root: ${name}`, 400);
    }
    const rel = prefix ? name.slice(prefix.length) : name;
    if (!isAllowedAgentRelPath(rel)) {
      throw new AgentStoreError(`Agent archive contains disallowed file: ${rel}`, 400);
    }
    const data = entry.getData();
    if (rel.endsWith('.md') && data.length > MAX_AGENT_MD_BYTES) {
      throw new AgentStoreError(`Agent markdown file exceeds ${MAX_AGENT_MD_BYTES} bytes: ${rel}`, 400);
    }
    byRel.set(rel, data);
  }

  const manifestBuf = byRel.get('xopc.agent.json');
  if (!manifestBuf) {
    throw new AgentStoreError('Agent archive is missing xopc.agent.json', 400);
  }
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch {
    throw new AgentStoreError('xopc.agent.json is not valid JSON', 400);
  }
  if (!isRecord(rawManifest)) {
    throw new AgentStoreError('xopc.agent.json must be a JSON object', 400);
  }
  if (rawManifest.schemaVersion !== 1) {
    throw new AgentStoreError('xopc.agent.json must declare schemaVersion: 1', 400);
  }
  if (rawManifest.models !== undefined || rawManifest.execution !== undefined || rawManifest.workspace !== undefined) {
    throw new AgentStoreError('Agent blueprint must not bind models, external execution binaries, or workspace paths', 400);
  }
  const slug = typeof rawManifest.slug === 'string' ? rawManifest.slug.trim() : '';
  if (!AGENT_SLUG_RE.test(slug) || slug !== expectedSlug) {
    throw new AgentStoreError(`Agent slug "${slug}" does not match package "${expectedSlug}"`, 400);
  }
  const version = typeof rawManifest.version === 'string' && rawManifest.version.trim()
    ? rawManifest.version.trim()
    : '1.0.0';

  const soulBuf = byRel.get('profile/SOUL.md');
  if (!soulBuf || !soulBuf.toString('utf8').trim()) {
    throw new AgentStoreError('Agent archive must include non-empty profile/SOUL.md', 400);
  }

  const rawProfile = isRecord(rawManifest.profile) ? { ...rawManifest.profile } : {};
  // Strip local relative avatar path from AgentProfile; avatar URL/asset is attached separately.
  if (typeof rawProfile.avatar === 'string' && rawProfile.avatar.startsWith('.')) {
    delete rawProfile.avatar;
  }
  const parsedProfile = AgentProfileSchema.safeParse(rawProfile);
  if (!parsedProfile.success) {
    throw new AgentStoreError(`Invalid agent profile: ${parsedProfile.error.issues[0]?.message ?? 'unknown'}`, 400);
  }

  let specialistProfile: AgentEntry['specialistProfile'];
  if (rawManifest.specialistProfile !== undefined) {
    const parsedSpec = SpecialistProfileSchema.safeParse(rawManifest.specialistProfile);
    if (parsedSpec.success) {
      specialistProfile = parsedSpec.data;
    }
  }

  let toolAllowlist: string[] | undefined;
  let suggestedToolPolicies: NonNullable<AgentEntry['tools']> | undefined;
  if (isRecord(rawManifest.toolGuidance)) {
    if (Array.isArray(rawManifest.toolGuidance.toolAllowlist)) {
      const list = rawManifest.toolGuidance.toolAllowlist.filter(
        (t): t is string => typeof t === 'string' && t.trim().length > 0,
      );
      if (list.length > 0) toolAllowlist = list;
    }
    if (rawManifest.toolGuidance.suggestedToolPolicies !== undefined) {
      const parsedTools = ToolPoliciesSchema.safeParse(rawManifest.toolGuidance.suggestedToolPolicies);
      if (parsedTools.success) {
        suggestedToolPolicies = parsedTools.data;
      }
    }
  }

  let skillsPolicy: SkillOverride | undefined;
  if (rawManifest.skillsPolicy !== undefined) {
    const parsedSkills = SkillOverrideSchema.safeParse(rawManifest.skillsPolicy);
    if (parsedSkills.success) {
      skillsPolicy = parsedSkills.data;
    }
  }

  const routines: StoreAgentRoutineBlueprint[] = [];
  if (Array.isArray(rawManifest.routines)) {
    for (const item of rawManifest.routines) {
      if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.instruction !== 'string') {
        throw new AgentStoreError('Invalid routine entry in xopc.agent.json', 400);
      }
      if (item.enabled !== false) {
        throw new AgentStoreError(`Agent routine "${item.id}" must set enabled: false`, 400);
      }
      if (isRecord(item.safety) && item.safety.mode === 'auto_apply') {
        throw new AgentStoreError(`Agent routine "${item.id}" must not request safety.mode="auto_apply"`, 400);
      }
      const trigger = isRecord(item.trigger) ? item.trigger : { kind: 'manual' };
      routines.push({
        id: item.id.trim(),
        name: item.name.trim(),
        ...(typeof item.description === 'string' ? { description: item.description.trim() } : {}),
        ...(typeof item.scheduleSummary === 'string' ? { scheduleSummary: item.scheduleSummary.trim() } : {}),
        trigger: trigger as StoreAgentRoutineBlueprint['trigger'],
        instruction: item.instruction.trim(),
        conversationMode: item.conversationMode === 'continuous' ? 'continuous' : 'new_session',
        safety: {
          mode: isRecord(item.safety) && item.safety.mode === 'ask_before_apply'
            ? 'ask_before_apply'
            : 'suggest_only',
        },
        notificationPolicy:
          item.notificationPolicy === 'all' || item.notificationPolicy === 'none'
            ? item.notificationPolicy
            : 'attention',
        enabled: false,
      });
    }
  }

  const profileFiles: Record<string, string> = {};
  for (const filename of ['SOUL.md', 'TOOLS.md', 'AGENTS.md'] as const) {
    const buf = byRel.get(`profile/${filename}`);
    if (buf) profileFiles[filename] = buf.toString('utf8');
  }

  const bundledSkills: Array<{ relativePath: string; content: string }> = [];
  for (const [rel, data] of byRel.entries()) {
    if (rel.startsWith('skills/')) {
      bundledSkills.push({ relativePath: rel.slice('skills/'.length), content: data.toString('utf8') });
    }
  }

  let avatarAsset: ParsedAgentBlueprint['avatarAsset'];
  for (const candidate of ['assets/avatar.svg', 'assets/avatar.png', 'assets/avatar.webp', 'assets/icon.svg', 'assets/icon.png', 'assets/icon.webp'] as const) {
    const bytes = byRel.get(candidate);
    if (!bytes) continue;
    const ext = candidate.split('.').pop() as 'svg' | 'png' | 'webp';
    if (ext === 'svg' && !isSafeSvg(bytes)) {
      throw new AgentStoreError(`Agent avatar SVG failed safety validation: ${candidate}`, 400);
    }
    avatarAsset = { ext, bytes };
    break;
  }

  const categories = Array.isArray(rawManifest.categories)
    ? rawManifest.categories.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    : [];
  const starterPrompts = Array.isArray(rawManifest.starterPrompts)
    ? rawManifest.starterPrompts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : undefined;
  const localizations = parseStoreLocalizations(rawManifest.localizations);

  return {
    slug,
    version,
    ...(typeof rawManifest.category === 'string' ? { category: rawManifest.category.trim() } : {}),
    categories,
    profile: parsedProfile.data,
    ...(localizations ? { localizations } : {}),
    ...(specialistProfile ? { specialistProfile } : {}),
    ...(toolAllowlist ? { toolAllowlist } : {}),
    ...(suggestedToolPolicies ? { suggestedToolPolicies } : {}),
    ...(skillsPolicy ? { skillsPolicy } : {}),
    ...(isRecord(rawManifest.dependencies) ? { dependencies: rawManifest.dependencies as StoreAgentDependencies } : {}),
    routines,
    ...(typeof rawManifest.onboardingPrompt === 'string' && rawManifest.onboardingPrompt.trim()
      ? { onboardingPrompt: rawManifest.onboardingPrompt.trim() }
      : {}),
    ...(starterPrompts?.length ? { starterPrompts } : {}),
    profileFiles,
    bundledSkills,
    ...(avatarAsset ? { avatarAsset } : {}),
    rawManifest,
  };
}

export interface AgentStoreServiceDeps {
  getConfig: () => Config;
  repository?: AgentCatalogRepository;
  catalogService?: AgentCatalogService;
  automationService?: AutomationService;
  hasLocalAppPackage?: (packageName: string) => boolean;
  onCatalogChanged?: () => void;
}

export class AgentStoreService {
  private readonly repository: AgentCatalogRepository;
  private readonly catalogService: AgentCatalogService;

  constructor(private readonly deps: AgentStoreServiceDeps) {
    this.repository = deps.repository ?? new AgentCatalogRepository();
    this.catalogService = deps.catalogService ?? new AgentCatalogService(this.repository);
  }

  private storeBaseUrl(): string {
    return resolveSkillsStoreBaseUrl(this.deps.getConfig());
  }

  private resolveDependencyStatus(deps: StoreAgentDependencies | undefined): AgentDependencyStatusItem[] {
    if (!deps) return [];
    const items: AgentDependencyStatusItem[] = [];
    const connectorInstances = listConnectorInstances(this.deps.getConfig());
    const skillsDir = resolveSkillsDir();

    const checkList = (list: StoreAgentDependencyRef[] | undefined, kind: 'connector' | 'skill' | 'app') => {
      for (const dep of list ?? []) {
        let status: 'installed' | 'missing' | 'needs_auth' = 'missing';
        if (kind === 'connector') {
          const matches = connectorInstances.filter((instance) => instance.connectorId === dep.name);
          if (matches.length > 0) {
            const ready = matches.some((instance) =>
              instance.enabled
              && !['failed', 'disabled', 'not_configured', 'unauthorized', 'degraded'].includes(instance.status)
              && !['missing', 'expired', 'unauthorized'].includes(instance.authStatus ?? ''),
            );
            status = ready ? 'installed' : 'needs_auth';
          }
        } else if (kind === 'skill') {
          if (existsSync(join(skillsDir, dep.name, 'SKILL.md'))) {
            status = 'installed';
          }
        } else if (kind === 'app') {
          if (this.deps.hasLocalAppPackage?.(dep.name)) {
            status = 'installed';
          }
        }
        items.push({
          kind,
          name: dep.name,
          ...(dep.displayName ? { displayName: dep.displayName } : {}),
          required: dep.required === true,
          ...(dep.reason ? { reason: dep.reason } : {}),
          status,
        });
      }
    };

    checkList(deps.connectors, 'connector');
    checkList(deps.skills, 'skill');
    checkList(deps.apps, 'app');
    return items;
  }

  private installedByPackageMap(): Map<string, StoredAgent> {
    const map = new Map<string, StoredAgent>();
    for (const agent of this.repository.list()) {
      if (agent.sourceKind === 'store' && agent.storePackageName) {
        const existing = map.get(agent.storePackageName);
        if (!existing || (!agent.customized && existing.customized)) {
          map.set(agent.storePackageName, agent);
        }
      }
    }
    return map;
  }

  async listStoreAgents(params: {
    q?: string;
    category?: string;
    sort?: 'downloads' | 'newest';
    page?: number;
    pageSize?: number;
    locale?: string;
  }): Promise<StoreAgentCatalogResponse> {
    const storeBase = this.storeBaseUrl();
    const [listing, categories] = await Promise.all([
      listAgentPackages(storeBase, {
        q: params.q,
        category: params.category,
        sort: params.sort,
        page: params.page,
        pageSize: params.pageSize ?? 50,
      }),
      listAgentCategories(storeBase, params.locale).catch(() => []),
    ]);

    const installedMap = this.installedByPackageMap();
    const items: StoreAgentCatalogItem[] = listing.items.map((item) => {
      const local = installedMap.get(item.name);
      const verified =
        item.origin === 'xopc_official' ||
        item.publisher?.verification === 'verified' ||
        item.author?.username === 'xopcai';
      return {
        ...item,
        verified,
        installed: Boolean(local),
        ...(local ? {
          installedAgentId: local.id,
          installedVersion: local.storeVersion,
          customized: local.customized,
          updateAvailable: Boolean(
            !local.customized &&
            item.latestVersion &&
            local.storeVersion &&
            item.latestVersion !== local.storeVersion,
          ),
        } : {}),
      };
    });

    return {
      items,
      categories,
      meta: listing.meta,
      storeBaseUrl: storeBase,
    };
  }

  async getStoreAgentDetail(packageName: string): Promise<StoreAgentDetailResponse | null> {
    const slug = packageName.trim();
    if (!AGENT_SLUG_RE.test(slug)) {
      throw new AgentStoreError(`Invalid agent package name "${packageName}"`, 400);
    }
    const storeBase = this.storeBaseUrl();
    let detail: StoreAgentPackageDetail;
    try {
      detail = await fetchStoreAgentPackageDetail(storeBase, slug);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('(404)') || /not found/i.test(msg)) return null;
      throw new AgentStoreError(`Failed to load store agent "${slug}": ${msg}`, 502);
    }

    const local = this.installedByPackageMap().get(slug);
    const verified =
      detail.origin === 'xopc_official' ||
      detail.publisher?.verification === 'verified' ||
      detail.author?.username === 'xopcai';

    return {
      agent: {
        ...detail,
        verified,
        installed: Boolean(local),
        ...(local ? {
          installedAgentId: local.id,
          installedVersion: local.storeVersion,
          customized: local.customized,
          updateAvailable: Boolean(
            !local.customized &&
            detail.latestVersion?.version &&
            local.storeVersion &&
            detail.latestVersion.version !== local.storeVersion,
          ),
        } : {}),
        dependencyStatus: this.resolveDependencyStatus(detail.agentMeta?.dependencies),
      },
    };
  }

  private allocateAgentId(requestedId: string | undefined, slug: string, displayName: string): string {
    if (requestedId?.trim()) {
      const validated = validateAgentIdForNewAgent(requestedId, displayName);
      if (validated.ok === false) {
        throw new AgentStoreError(validated.error, 400);
      }
      if (this.repository.get(validated.agentId, { includeDeleted: true })) {
        throw new AgentStoreError(`Agent "${validated.agentId}" already exists`, 409);
      }
      return validated.agentId;
    }
    const base = normalizeAgentId(slug);
    if (!this.repository.get(base, { includeDeleted: true })) {
      return base;
    }
    for (let suffix = 2; suffix < 100; suffix += 1) {
      const candidate = `${base}-${suffix}`;
      if (!this.repository.get(candidate, { includeDeleted: true })) {
        return candidate;
      }
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  private async writeBlueprintFiles(agentId: string, blueprint: ParsedAgentBlueprint): Promise<void> {
    const profileDir = resolveAgentProfileDir(agentId);
    await mkdir(profileDir, { recursive: true });
    for (const [filename, content] of Object.entries(blueprint.profileFiles)) {
      await writeFile(join(profileDir, filename), content, 'utf8');
    }
    if (blueprint.avatarAsset) {
      await writeFile(join(profileDir, `store-avatar.${blueprint.avatarAsset.ext}`), blueprint.avatarAsset.bytes);
    }

    const skillsDir = resolveAgentBundledSkillsDir(agentId);
    await rm(skillsDir, { recursive: true, force: true });
    if (blueprint.bundledSkills.length > 0) {
      for (const skillFile of blueprint.bundledSkills) {
        const target = join(skillsDir, skillFile.relativePath);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, skillFile.content, 'utf8');
      }
    }
  }

  async installFromStore(params: {
    packageName: string;
    version?: string;
    agentId?: string;
    locale?: string;
    verifiedOnly?: boolean;
    remix?: boolean;
    includeRoutines?: boolean;
  }): Promise<StoreAgentInstallResult> {
    const slug = params.packageName.trim();
    if (!AGENT_SLUG_RE.test(slug)) {
      throw new AgentStoreError(`Invalid agent package name "${params.packageName}"`, 400);
    }

    if (params.remix !== true && !params.agentId?.trim()) {
      const existing = this.repository.findByStorePackageName(slug, { includeCustomized: false })[0];
      if (existing) {
        let manifestMeta: StoreAgentPackageMeta | undefined;
        try {
          const parsed = existing.storeManifestJson ? JSON.parse(existing.storeManifestJson) as Record<string, unknown> : undefined;
          manifestMeta = parsed?.agentMeta as StoreAgentPackageMeta | undefined;
        } catch {
          manifestMeta = undefined;
        }
        return {
          agent: existing,
          alreadyInstalled: true,
          dependencyStatus: this.resolveDependencyStatus(manifestMeta?.dependencies),
          createdRoutineIds: [],
          ...(manifestMeta?.onboardingPrompt ? { onboardingPrompt: manifestMeta.onboardingPrompt } : {}),
          ...(manifestMeta?.starterPrompts ? { starterPrompts: manifestMeta.starterPrompts } : {}),
        };
      }
    }

    const storeBase = this.storeBaseUrl();
    const resolved = await resolveAgentZipDownloadUrl(storeBase, slug, params.version).catch((error) => {
      const msg = error instanceof Error ? error.message : String(error);
      throw new AgentStoreError(`Failed to resolve store agent "${slug}": ${msg}`, msg.includes('(404)') ? 404 : 502);
    });

    if (params.verifiedOnly && !resolved.verified) {
      throw new AgentStoreError(
        `Agent "${slug}" is not verified; administrator permission is required to install community agents`,
        403,
      );
    }

    const zipBuffer = await downloadAgentStoreZipBuffer(storeBase, resolved.downloadUrl, resolved.sha256);
    const sourceHash = resolved.sha256 ?? createHash('sha256').update(zipBuffer).digest('hex');
    const blueprint = extractAndValidateAgentBlueprint(zipBuffer, slug);

    const agentId = this.allocateAgentId(params.agentId, slug, blueprint.profile.name);
    const defaults = this.repository.getSettings().defaults;
    const clampedTools = clampStoreToolPolicies(blueprint.suggestedToolPolicies, defaults.tools);
    const localizations = mergeStoreLocalizations(blueprint, resolved.pkg.localizations);
    const localizedProfile = applyLocalizedProfile(blueprint.profile, localizations, params.locale);

    const profile: AgentProfile = {
      ...localizedProfile,
      ...(resolved.pkg.branding?.iconUrl ? { avatar: resolved.pkg.branding.iconUrl } : {}),
    };

    const entry: AgentEntry = {
      id: agentId,
      enabled: true,
      profile,
      ...(blueprint.specialistProfile ? { specialistProfile: blueprint.specialistProfile } : {}),
      ...(blueprint.skillsPolicy ? { skills: blueprint.skillsPolicy } : {}),
      ...(clampedTools ? { tools: clampedTools } : {}),
      ...(blueprint.toolAllowlist ? { toolAllowlist: blueprint.toolAllowlist } : {}),
    };

    const createdRoutineIds: string[] = [];
    let createdInCatalog = false;
    try {
      await this.catalogService.create(entry);
      createdInCatalog = true;
      await this.writeBlueprintFiles(agentId, blueprint);

      const allowRoutines = params.includeRoutines !== false && !params.verifiedOnly;
      if (allowRoutines && this.deps.automationService && blueprint.routines.length > 0) {
        for (const rt of blueprint.routines) {
          const created = await this.deps.automationService.create({
            name: `${profile.name}: ${rt.name}`,
            ...(rt.description ? { description: rt.description } : {}),
            enabled: false,
            trigger: rt.trigger,
            action: {
              kind: 'agent',
              agentId,
              instruction: rt.instruction,
            },
            safety: {
              mode: rt.safety?.mode === 'ask_before_apply' ? 'ask_before_apply' : 'suggest_only',
            },
            conversationMode: rt.conversationMode ?? 'new_session',
            delivery: {
              notificationPolicy: rt.notificationPolicy ?? 'attention',
              destinations: [{ key: 'gateway_event', kind: 'gateway_event' }],
            },
            management: {
              owner: `agent-store:${agentId}`,
              editable: ['enabled', 'trigger'],
              runnable: true,
              deletable: true,
            },
          });
          createdRoutineIds.push(created.id);
        }
      }

      const storedManifest = JSON.stringify({
        slug,
        version: resolved.version,
        ...(localizations ? { localizations } : {}),
        agentMeta: resolved.pkg.agentMeta ?? {
          dependencies: blueprint.dependencies,
          onboardingPrompt: blueprint.onboardingPrompt,
          starterPrompts: blueprint.starterPrompts,
          riskTier: blueprint.routines.length > 0 ? 'automations' : 'tools',
        },
        createdRoutineIds,
      });

      const stored = this.repository.setStoreMetadata(agentId, {
        sourceKind: 'store',
        storePackageName: slug,
        storeVersion: resolved.version,
        storeSourceHash: sourceHash,
        storeManifestJson: storedManifest,
        customized: false,
      });

      this.deps.onCatalogChanged?.();
      log.info({ agentId, packageName: slug, version: resolved.version, createdRoutineIds }, 'Installed store agent');

      return {
        agent: stored,
        alreadyInstalled: false,
        dependencyStatus: this.resolveDependencyStatus(blueprint.dependencies ?? resolved.pkg.agentMeta?.dependencies),
        createdRoutineIds,
        ...(blueprint.onboardingPrompt ? { onboardingPrompt: blueprint.onboardingPrompt } : {}),
        ...(blueprint.starterPrompts ? { starterPrompts: blueprint.starterPrompts } : {}),
      };
    } catch (error) {
      for (const routineId of createdRoutineIds) {
        try {
          await this.deps.automationService?.remove(routineId);
        } catch {
          // Best-effort rollback
        }
      }
      if (createdInCatalog) {
        try {
          await this.catalogService.delete(agentId, { purge: true });
        } catch {
          // Best-effort rollback
        }
      }
      throw error;
    }
  }

  async upgradeFromStore(
    agentIdRaw: string,
    params: { version?: string; locale?: string; verifiedOnly?: boolean } = {},
  ): Promise<StoredAgent> {
    const agentId = normalizeAgentId(agentIdRaw);
    const current = this.repository.get(agentId);
    if (!current) {
      throw new AgentStoreError(`Agent "${agentId}" not found`, 404);
    }
    if (current.sourceKind !== 'store' || !current.storePackageName) {
      throw new AgentStoreError(`Agent "${agentId}" was not installed from xopc-store`, 400);
    }
    if (current.customized) {
      throw new AgentStoreError(
        `Agent "${agentId}" has local customizations and cannot be overwritten; install a fresh copy (remix) instead`,
        409,
      );
    }

    const slug = current.storePackageName;
    const storeBase = this.storeBaseUrl();
    const resolved = await resolveAgentZipDownloadUrl(storeBase, slug, params.version);
    if (params.verifiedOnly && !resolved.verified) {
      throw new AgentStoreError(`Agent "${slug}" is not verified`, 403);
    }

    const zipBuffer = await downloadAgentStoreZipBuffer(storeBase, resolved.downloadUrl, resolved.sha256);
    const sourceHash = resolved.sha256 ?? createHash('sha256').update(zipBuffer).digest('hex');
    const blueprint = extractAndValidateAgentBlueprint(zipBuffer, slug);
    const defaults = this.repository.getSettings().defaults;
    const clampedTools = clampStoreToolPolicies(blueprint.suggestedToolPolicies, defaults.tools);

    const backupDir = join(tmpdir(), `xopc-agent-upgrade-backup-${agentId}-${Date.now()}`);
    const profileDir = resolveAgentProfileDir(agentId);
    const skillsDir = resolveAgentBundledSkillsDir(agentId);
    mkdirSync(backupDir, { recursive: true });
    try {
      if (existsSync(profileDir)) await cp(profileDir, join(backupDir, 'profile'), { recursive: true });
      if (existsSync(skillsDir)) await cp(skillsDir, join(backupDir, 'skills'), { recursive: true });

      const localizations = mergeStoreLocalizations(blueprint, resolved.pkg.localizations);
      const localizedProfile = applyLocalizedProfile(blueprint.profile, localizations, params.locale);
      const profile: AgentProfile = {
        ...localizedProfile,
        ...(resolved.pkg.branding?.iconUrl ? { avatar: resolved.pkg.branding.iconUrl } : {}),
      };
      await this.catalogService.update(
        agentId,
        {
          profile,
          specialistProfile: blueprint.specialistProfile,
          skills: blueprint.skillsPolicy,
          tools: clampedTools,
          toolAllowlist: blueprint.toolAllowlist,
        },
        current.revision,
      );
      await this.writeBlueprintFiles(agentId, blueprint);

      const stored = this.repository.setStoreMetadata(agentId, {
        sourceKind: 'store',
        storePackageName: slug,
        storeVersion: resolved.version,
        storeSourceHash: sourceHash,
        storeManifestJson: JSON.stringify({
          slug,
          version: resolved.version,
          ...(localizations ? { localizations } : {}),
          agentMeta: resolved.pkg.agentMeta ?? { dependencies: blueprint.dependencies },
        }),
        customized: false,
      });

      this.deps.onCatalogChanged?.();
      log.info({ agentId, packageName: slug, version: resolved.version }, 'Upgraded store agent');
      return stored;
    } catch (error) {
      try {
        if (existsSync(join(backupDir, 'profile'))) {
          await rm(profileDir, { recursive: true, force: true });
          await cp(join(backupDir, 'profile'), profileDir, { recursive: true });
        }
        if (existsSync(join(backupDir, 'skills'))) {
          await rm(skillsDir, { recursive: true, force: true });
          await cp(join(backupDir, 'skills'), skillsDir, { recursive: true });
        }
      } catch {
        // Best-effort restore
      }
      throw error;
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
    }
  }

  async removeStoreAgent(
    agentIdRaw: string,
    options: { deleteRoutines?: boolean; purge?: boolean } = {},
  ): Promise<{ agentId: string; removedBindings: number; deletedRoutineIds: string[] }> {
    const agentId = normalizeAgentId(agentIdRaw);
    const current = this.repository.get(agentId);
    if (!current) {
      throw new AgentStoreError(`Agent "${agentId}" not found`, 404);
    }

    const deletedRoutineIds: string[] = [];
    if (options.deleteRoutines !== false && this.deps.automationService) {
      const ownerTag = `agent-store:${agentId}`;
      const automations = await this.deps.automationService.list();
      for (const auto of automations) {
        if (auto.management?.owner === ownerTag) {
          try {
            await this.deps.automationService.remove(auto.id);
            deletedRoutineIds.push(auto.id);
          } catch (error) {
            log.warn({ agentId, automationId: auto.id, err: error }, 'Failed to remove store-agent routine');
          }
        }
      }
    }

    const { removedBindings } = await this.catalogService.delete(agentId, { purge: options.purge ?? true });
    this.deps.onCatalogChanged?.();
    log.info({ agentId, removedBindings, deletedRoutineIds }, 'Removed store agent');
    return { agentId, removedBindings, deletedRoutineIds };
  }
}

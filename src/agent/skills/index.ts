import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { basename, dirname, join, relative, sep } from 'path';
import { parseFrontmatter } from '../../markdown/frontmatter.js';
import { resolveStateDir } from '../../config/paths.js';
import { isLegacyRsiProjectSkillCopy, rsiSkillContentHash } from '../../rsi/skill-installations.js';
import { createLogger } from '../../utils/logger.js';
import { createSkillConfigManager, isSkillEnabled } from './config.js';
import { formatSkillsForPrompt } from './format-skills-prompt.js';
import { parseRequiredEnvVarNames } from './required-env-vars.js';
import { parseSkillLocalizations, parseSkillMetadata } from './parse-skill-metadata.js';
import { parseSkillToolConditions } from './skill-tool-gating.js';
import { resolveWorkspaceSkillsDir } from './workspace-skills-dir.js';
import {
  resolveSkillSources,
  resolveWorkspaceAgentsSkillsDir,
  type ResolveSkillSourcesOptions,
} from './skill-sources.js';
import { getCognitiveSkillStore } from './skill-store.js';
import type {
  Skill,
  SkillConfig,
  SkillDiagnostic,
  LoadSkillsResult,
  SkillSourceDescriptor,
  SkillsConfig,
} from './types.js';

const log = createLogger('SkillLoader');

const IGNORE_FILES = ['.gitignore', '.ignore', '.fdignore'];
const DEFAULT_MAX_SKILL_FILE_BYTES = 1024 * 1024;

function resolveMaxSkillFileBytes(skillsConfig: SkillsConfig): number {
  const configured = skillsConfig.limits?.maxSkillFileBytes;
  return typeof configured === 'number' && Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_MAX_SKILL_FILE_BYTES;
}

function toPosixPath(p: string): string {
  return p.split(sep).join('/');
}

function prefixIgnorePattern(line: string, prefix: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('#') && !trimmed.startsWith('\\#')) return null;

  let pattern = line;
  let negated = false;

  if (pattern.startsWith('!')) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith('\\!')) {
    pattern = pattern.slice(1);
  }

  if (pattern.startsWith('/')) {
    pattern = pattern.slice(1);
  }

  const prefixed = prefix ? `${prefix}${pattern}` : pattern;
  return negated ? `!${prefixed}` : prefixed;
}

function loadIgnoreRules(dir: string, rootDir: string): Set<string> {
  const ignoredPaths = new Set<string>();
  const relativeDir = relative(rootDir, dir);
  const prefix = relativeDir ? `${toPosixPath(relativeDir)}/` : '';

  for (const filename of IGNORE_FILES) {
    const ignorePath = join(dir, filename);
    if (!existsSync(ignorePath)) continue;

    try {
      const content = readFileSync(ignorePath, 'utf-8');
      for (const line of content.split(/\r?\n/)) {
        const pattern = prefixIgnorePattern(line, prefix);
        if (pattern) {
          const fullPattern = pattern.startsWith('!')
            ? `!${prefix}${pattern.slice(1)}`
            : `${prefix}${pattern}`;
          ignoredPaths.add(fullPattern);
        }
      }
    } catch {}
  }

  return ignoredPaths;
}

function shouldIgnore(path: string, ignoredPaths: Set<string>): boolean {
  for (const pattern of ignoredPaths) {
    if (pattern.startsWith('!')) {
      const positive = pattern.slice(1);
      if (path === positive || path.startsWith(`${positive}/`)) {
        return false;
      }
    } else {
      if (path === pattern || path.startsWith(`${pattern}/`)) {
        return true;
      }
    }
  }
  return false;
}

function discoverSkills(
  source: SkillSourceDescriptor,
  maxSkillFileBytes: number,
  maxSkillsLoadedPerSource?: number,
  maxCandidatesPerRoot?: number,
): { skills: Skill[]; diagnostics: SkillDiagnostic[] } {
  const dir = source.rootDir;
  const skills: Skill[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  if (!existsSync(dir)) return { skills, diagnostics };

  function scan(currentDir: string, currentIgnoredPaths: Set<string>) {
    if (maxSkillsLoadedPerSource !== undefined && skills.length >= maxSkillsLoadedPerSource) return;
    try {
      const allEntries = readdirSync(currentDir, { withFileTypes: true })
        .sort((left, right) => left.name.localeCompare(right.name));
      const directoryEntries = allEntries.filter(
        (entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules',
      );
      const allowedDirectories = maxCandidatesPerRoot === undefined
        ? directoryEntries
        : directoryEntries.slice(0, maxCandidatesPerRoot);
      const allowedDirectoryNames = new Set(allowedDirectories.map((entry) => entry.name));
      const entries = allEntries.filter((entry) => !entry.isDirectory() || allowedDirectoryNames.has(entry.name));

      for (const entry of entries) {
        if (maxSkillsLoadedPerSource !== undefined && skills.length >= maxSkillsLoadedPerSource) break;
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

        const fullPath = join(currentDir, entry.name);
        const relPath = toPosixPath(relative(dir, fullPath));

        if (shouldIgnore(relPath, currentIgnoredPaths)) continue;

        if (entry.isDirectory()) {
          const skillMdPath = join(fullPath, 'SKILL.md');
          const skillRelPath = `${relPath}/`;

          const subIgnoredPaths = new Set(currentIgnoredPaths);
          const subIgnoreFile = join(fullPath, '.gitignore');
          if (existsSync(subIgnoreFile)) {
            const subRules = loadIgnoreRules(fullPath, dir);
            for (const rule of subRules) {
              subIgnoredPaths.add(`${skillRelPath}${rule}`);
            }
          }

          if (existsSync(skillMdPath) && !shouldIgnore(skillRelPath, currentIgnoredPaths)) {
            const { skill, diagnostic } = loadSkillFromFile(
              skillMdPath,
              source,
              dir,
              maxSkillFileBytes,
            );
            if (diagnostic) diagnostics.push(diagnostic);
            if (skill) skills.push(skill);
          }

          scan(fullPath, subIgnoredPaths);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      diagnostics.push({
        type: 'error',
        message: `Failed to scan skills directory: ${message}`,
        path: currentDir,
      });
    }
  }

  scan(dir, loadIgnoreRules(dir, dir));
  return { skills, diagnostics };
}

export type WorkspaceSkillSourceState = 'active' | 'missing' | 'disabled' | 'untrusted' | 'invalid';

export interface WorkspaceSkillSourceStatus {
  origin: 'xopc-workspace' | 'agents-workspace';
  rootDir: string;
  managed: boolean;
  writable: boolean;
  state: WorkspaceSkillSourceState;
}

export interface WorkspaceSkillInventoryEntry {
  skill: Skill;
  effective: boolean;
  shadowedBy?: Skill['origin']['id'];
}

export interface WorkspaceSkillInventoryResult {
  entries: WorkspaceSkillInventoryEntry[];
  sources: WorkspaceSkillSourceStatus[];
  diagnostics: SkillDiagnostic[];
}

function discoverAndMergeSkills(
  sources: SkillSourceDescriptor[],
  maxSkillFileBytes: number,
  limits: Pick<NonNullable<SkillsConfig['limits']>, 'maxSkillsLoadedPerSource' | 'maxCandidatesPerRoot'> = {},
  initialDiagnostics: SkillDiagnostic[] = [],
): { skills: Skill[]; entries: WorkspaceSkillInventoryEntry[]; diagnostics: SkillDiagnostic[] } {
  const skillMap = new Map<string, Skill>();
  const discoveredSkills: Skill[] = [];
  const diagnostics = [...initialDiagnostics];

  for (const source of sources) {
    const discovered = source.skillFiles ? {
      skills: source.skillFiles.slice(0, limits.maxSkillsLoadedPerSource).flatMap(path => {
        const result = loadSkillFromFile(path, source, source.rootDir, maxSkillFileBytes);
        if (result.diagnostic) diagnostics.push(result.diagnostic);
        return result.skill ? [{ ...result.skill, name: source.skillAliases?.[path] ?? result.skill.name }] : [];
      }), diagnostics: [],
    } : discoverSkills(
      source,
      maxSkillFileBytes,
      limits.maxSkillsLoadedPerSource,
      limits.maxCandidatesPerRoot,
    );
    diagnostics.push(...discovered.diagnostics);
    for (const skill of discovered.skills) {
      discoveredSkills.push(skill);
      const previous = skillMap.get(skill.name);
      if (previous) {
        const winner = skill.origin.priority > previous.origin.priority ? skill : previous;
        const shadowed = winner === skill ? previous : skill;
        diagnostics.push({
          type: 'collision',
          skillName: skill.name,
          path: winner.filePath,
          message:
            `Skill "${skill.name}" from ${winner.origin.id} (${winner.filePath}) ` +
            `shadows ${shadowed.origin.id} (${shadowed.filePath})`,
        });
      }
      if (!previous || skill.origin.priority > previous.origin.priority) {
        skillMap.set(skill.name, skill);
      }
    }
  }

  return {
    skills: [...skillMap.values()],
    entries: discoveredSkills.map((skill) => {
      const winner = skillMap.get(skill.name)!;
      return winner === skill
        ? { skill, effective: true }
        : { skill, effective: false, shadowedBy: winner.origin.id };
    }),
    diagnostics,
  };
}

const MAX_EXTRACTED_HEADINGS = 12;

function extractSkillHeadings(content: string): string[] | undefined {
  const headings: string[] = [];
  let inFence = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = trimmed.match(/^#{1,3}\s+(.+?)\s*#*$/);
    if (!match) continue;
    const cleaned = match[1]
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim();
    if (cleaned) {
      headings.push(cleaned);
      if (headings.length >= MAX_EXTRACTED_HEADINGS) break;
    }
  }

  return headings.length > 0 ? headings : undefined;
}

function deriveDescriptionFromMarkdown(content: string): string | undefined {
  let fallbackHeading = '';

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      fallbackHeading ||= heading[1]?.trim() ?? '';
      continue;
    }

    return line
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~]/g, '')
      .trim() || undefined;
  }

  return fallbackHeading || undefined;
}

function parseSkillFromRawContent(
  rawContent: string,
  filePath: string,
  source: SkillSourceDescriptor,
  rootDir?: string,
  maxSkillFileBytes = DEFAULT_MAX_SKILL_FILE_BYTES,
): { skill: Skill | null; diagnostic?: SkillDiagnostic } {
  const byteLength = Buffer.byteLength(rawContent, 'utf8');
  if (byteLength > maxSkillFileBytes) {
    return {
      skill: null,
      diagnostic: {
        type: 'error',
        message: `Skill file exceeds size limit (${byteLength} > ${maxSkillFileBytes} bytes)`,
        path: filePath,
      },
    };
  }
  const { frontmatter, content } = parseFrontmatter(rawContent);
  const skillDir = dirname(filePath);
  const parentDirName = basename(skillDir);

  const name = (frontmatter.name as string | undefined) || parentDirName;
  const contentHash = rsiSkillContentHash(rawContent);
  if (source.id === 'xopc-workspace' && isLegacyRsiProjectSkillCopy(name, filePath, contentHash)) {
    return { skill: null };
  }
  const description =
    (frontmatter.description as string | undefined)?.trim() || deriveDescriptionFromMarkdown(content);
  if (!description?.trim()) {
    return {
      skill: null,
      diagnostic: {
        type: 'error',
        skillName: name,
        message: `Skill "${name}" is missing a description`,
        path: filePath,
      },
    };
  }

  // Derive category from plugin id (for plugin sources) or directory path:
  // .xopc/skills/creative/theme-factory → 'creative' (only when nested >= 2 levels below rootDir).
  let category: string | undefined;
  if (source.id.startsWith('plugin:')) {
    category = source.id.slice('plugin:'.length) || undefined;
  } else if (rootDir && source.id !== 'rsi-project') {
    const normalizedRoot = rootDir.replace(/\/+$/, '');
    const normalizedSkillDir = skillDir.replace(/\\/g, '/');
    const relDir = normalizedSkillDir.startsWith(`${normalizedRoot}/`)
      ? normalizedSkillDir.slice(normalizedRoot.length + 1)
      : toPosixPath(relative(rootDir, skillDir));
    const segments = relDir.split('/');
    if (segments.length > 1) {
      category = segments[0];
    }
  }

  const metadata = parseSkillMetadata(frontmatter);
  metadata.name ||= name;
  metadata.description ||= description.trim();
  const resolvedCategory = metadata.category ?? category;
  const headings = extractSkillHeadings(content);
  const localized = parseSkillLocalizations(frontmatter);
  const toolConditions = parseSkillToolConditions(frontmatter);
  const requiredEnvVarNames = parseRequiredEnvVarNames(frontmatter);

  return {
    skill: {
      name,
      description: description.trim(),
      ...(localized.localizations ? { localizations: localized.localizations } : {}),
      ...(resolvedCategory ? { category: resolvedCategory } : {}),
      ...(metadata.tags?.length ? { tags: metadata.tags } : {}),
      ...(headings ? { headings } : {}),
      filePath,
      baseDir: skillDir,
      source: source.scope,
      origin: source,
      disableModelInvocation: frontmatter['disable-model-invocation'] === true,
      metadata,
      toolConditions,
      requiredEnvVarNames: requiredEnvVarNames.length > 0 ? requiredEnvVarNames : undefined,
      content,
      contentHash,
    },
    ...(localized.warning ? {
      diagnostic: {
        type: 'warning' as const,
        skillName: name,
        message: localized.warning,
        path: filePath,
      },
    } : {}),
  };
}

function loadSkillFromFile(
  filePath: string,
  source: SkillSourceDescriptor,
  rootDir?: string,
  maxSkillFileBytes = DEFAULT_MAX_SKILL_FILE_BYTES,
): { skill: Skill | null; diagnostic?: SkillDiagnostic } {
  try {
    const fileSize = statSync(filePath).size;
    if (fileSize > maxSkillFileBytes) {
      return {
        skill: null,
        diagnostic: {
          type: 'error',
          message: `Skill file exceeds size limit (${fileSize} > ${maxSkillFileBytes} bytes)`,
          path: filePath,
        },
      };
    }
    const rawContent = readFileSync(filePath, 'utf-8');
    return parseSkillFromRawContent(rawContent, filePath, source, rootDir, maxSkillFileBytes);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      skill: null,
      diagnostic: {
        type: 'error',
        message: `Failed to load skill file: ${message}`,
        path: filePath,
      },
    };
  }
}

export function loadSkills(options: ResolveSkillSourcesOptions & {
  /** Dependency-injection override for the ~/.agents/skills compatibility root. */
  agentsDir?: string;
}): LoadSkillsResult {
  const virtualPayload = getCognitiveSkillStore().loadVirtualSkills(options);
  if (virtualPayload) {
    const skillsConfig = virtualPayload.skillsConfig ?? {};
    const maxSkillFileBytes = resolveMaxSkillFileBytes(skillsConfig);
    const skillMap = new Map<string, Skill>();
    const diagnostics: SkillDiagnostic[] = [...(virtualPayload.diagnostics ?? [])];
    const sortedDocs = [...virtualPayload.documents].sort((a, b) => a.source.priority - b.source.priority);
    for (const doc of sortedDocs) {
      const parsed = parseSkillFromRawContent(
        doc.rawContent,
        doc.filePath,
        doc.source,
        doc.rootDir ?? doc.source.rootDir,
        maxSkillFileBytes,
      );
      if (parsed.diagnostic) diagnostics.push(parsed.diagnostic);
      if (!parsed.skill) continue;
      const skill = doc.alias ? { ...parsed.skill, name: doc.alias } : parsed.skill;
      const previous = skillMap.get(skill.name);
      if (previous) {
        const winner = skill.origin.priority > previous.origin.priority ? skill : previous;
        const shadowed = winner === skill ? previous : skill;
        diagnostics.push({
          type: 'collision',
          skillName: skill.name,
          path: winner.filePath,
          message:
            `Skill "${skill.name}" from ${winner.origin.id} (${winner.filePath}) ` +
            `shadows ${shadowed.origin.id} (${shadowed.filePath})`,
        });
      }
      if (!previous || skill.origin.priority > previous.origin.priority) {
        skillMap.set(skill.name, skill);
      }
    }
    const skills = [...skillMap.values()];
    return {
      skills,
      prompt: formatSkillsForPrompt(skills, skillsConfig),
      diagnostics,
    };
  }

  const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
  const resolvedSources = resolveSkillSources(options, skillsConfig);
  const maxSkillFileBytes = resolveMaxSkillFileBytes(skillsConfig);
  const merged = discoverAndMergeSkills(
    resolvedSources.sources,
    maxSkillFileBytes,
    skillsConfig.limits,
    resolvedSources.diagnostics,
  );

  const bundledAllowlist = skillsConfig.allowBundled
    ? new Set(skillsConfig.allowBundled.map((name) => name.toLowerCase()))
    : undefined;
  const skills = bundledAllowlist
    ? merged.skills.filter(
        (skill) => skill.source !== 'builtin' || bundledAllowlist.has(skill.name.toLowerCase()),
      )
    : merged.skills;

  return {
    skills,
    prompt: formatSkillsForPrompt(skills, skillsConfig),
    diagnostics: merged.diagnostics,
  };
}

/** Discover project-owned XOPC and Agents skills with runtime-equivalent trust and precedence. */
export function loadWorkspaceSkillInventory(
  workspaceDir: string,
  options: { workspaceTrust: 'trusted' | 'untrusted'; projectId?: string },
): WorkspaceSkillInventoryResult {
  const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
  const resolved = resolveSkillSources({ workspaceDir, ...options }, skillsConfig);
  const maxSkillFileBytes = resolveMaxSkillFileBytes(skillsConfig);
  const workspaceSources = resolved.sources.filter(
    (source) => source.scope === 'workspace',
  );
  const discovered = discoverAndMergeSkills(
    workspaceSources,
    maxSkillFileBytes,
    skillsConfig.limits,
    resolved.diagnostics,
  );
  const agentsRoot = resolveWorkspaceAgentsSkillsDir(workspaceDir);
  const agentsDiagnostic = resolved.diagnostics.find(
    (diagnostic) => diagnostic.type === 'warning' && diagnostic.message.includes('agents-workspace'),
  );
  const agentsEnabled = skillsConfig.load?.sources?.agentsWorkspace?.enabled !== false;
  const agentsSource = workspaceSources.find((source) => source.id === 'agents-workspace');

  return {
    entries: discovered.entries,
    sources: [
      {
        origin: 'xopc-workspace',
        rootDir: resolveWorkspaceSkillsDir(workspaceDir),
        managed: true,
        writable: true,
        state: 'active',
      },
      {
        origin: 'agents-workspace',
        rootDir: agentsRoot,
        managed: false,
        writable: false,
        state: !agentsEnabled
          ? 'disabled'
          : !existsSync(agentsRoot)
            ? 'missing'
            : agentsSource
              ? 'active'
              : agentsDiagnostic?.type === 'warning'
                ? 'invalid'
                : 'untrusted',
      },
    ],
    diagnostics: discovered.diagnostics,
  };
}

export interface SkillLoader {
  init: (workspace: string, builtin: string | null) => LoadSkillsResult;
  load: () => LoadSkillsResult;
  reload: () => LoadSkillsResult;
  /** Recompute `<available_skills>` from disk-loaded skills and current ~/.xopc/skills.json (no filesystem rescan). */
  refreshPromptFromConfig: () => void;
  getSkills: () => Skill[];
  getPrompt: () => string;
  getDiagnostics: () => SkillDiagnostic[];
  getLastLoadTime: () => number;
  getSkillByName: (name: string) => Skill | undefined;
  getEnabledSkills: (config?: Record<string, SkillConfig>) => Skill[];
}

export interface SkillLoaderOptions {
  agentId?: string;
  projectId?: string;
  /** Re-evaluated on every load so trust changes take effect without recreating the runtime. */
  isWorkspaceTrusted?: (workspaceDir: string) => boolean;
}

export function createSkillLoader(options: SkillLoaderOptions = {}): SkillLoader {
  let cachedSkills: Skill[] = [];
  let cachedPrompt: string = '';
  let cachedDiagnostics: SkillDiagnostic[] = [];
  let lastLoadTime = 0;
  let workspaceDir: string | undefined;
  let builtinDir: string | undefined;

  function updateCache(result: LoadSkillsResult): LoadSkillsResult {
    cachedSkills = result.skills;
    cachedPrompt = result.prompt;
    cachedDiagnostics = result.diagnostics;
    lastLoadTime = Date.now();
    return result;
  }

  function loadCurrentSkills(): LoadSkillsResult {
    const workspaceTrust =
      workspaceDir && options.isWorkspaceTrusted?.(workspaceDir) === true
        ? 'trusted'
        : 'untrusted';
    return loadSkills({ workspaceDir, builtinDir, workspaceTrust, agentId: options.agentId, projectId: options.projectId });
  }

  return {
    init: (workspace: string, builtin: string | null) => {
      workspaceDir = workspace;
      builtinDir = builtin || undefined;
      return updateCache(loadCurrentSkills());
    },
    
    load: () => {
      return updateCache(loadCurrentSkills());
    },
    
    reload: () => {
      log.info('Reloading skills');
      return updateCache(loadCurrentSkills());
    },

    refreshPromptFromConfig: () => {
      const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
      cachedPrompt = formatSkillsForPrompt(cachedSkills, skillsConfig);
      lastLoadTime = Date.now();
    },

    getSkills: () => cachedSkills,
    getPrompt: () => cachedPrompt,
    getDiagnostics: () => cachedDiagnostics,
    getLastLoadTime: () => lastLoadTime,
    
    getSkillByName: (name: string) => {
      return cachedSkills.find(s => s.name === name);
    },
    
    getEnabledSkills: (entries?: Record<string, SkillConfig>) => {
      const skillsConfig: SkillsConfig =
        entries !== undefined ? { entries } : createSkillConfigManager(resolveStateDir()).load();
      return cachedSkills.filter(
        (skill) => !skill.disableModelInvocation && isSkillEnabled(skill, skillsConfig),
      );
    },
  };
}

// `SkillManager` + sibling types removed from this barrel — `skill-manager.ts`
// imports `createSkillLoader` from THIS file, so re-exporting it back here
// formed a circular cycle. External callers should import directly from
// `./skill-manager.js`.

// Re-export types for convenience
export type { 
  Skill, 
  SkillMetadata, 
  SkillConfig,
  SkillInstallSpec,
  SkillInstallResult,
  SkillInstallRequest,
  LoadSkillsResult,
  // Note: SkillDiagnostic is re-exported from skill-manager.ts above
  SkillSnapshot,
} from './types.js';

// Re-export installer
export { 
  installSkill, 
  findInstallSpec,
  hasBinary,
  type InstallContext,
} from './installer.js';

// Re-export scanner
export {
  scanSkillDirectory,
  formatScanSummary,
  collectSkillInstallWarnings,
  type ScanSummary,
  type SecurityFinding,
  type Severity,
} from './scanner.js';

// Re-export config manager
export {
  resolveSkillConfig,
  applySkillEnvOverrides,
  getSkillEnvironment,
  createSkillConfigManager,
  isSkillEnabled,
  validateSkillConfig,
  type SkillConfigFile,
} from './config.js';

// `watcher.ts` re-exports removed — it imports `SkillLoader` from THIS file, so
// re-exporting back here formed a circular cycle. External callers should
// import directly from `./watcher.js`.

export {
  FileSystemCognitiveSkillStore,
  InMemoryCognitiveSkillStore,
  getCognitiveSkillStore,
  resetDefaultCognitiveSkillStore,
  runWithCognitiveSkillStore,
  setDefaultCognitiveSkillStore,
  type CognitiveSkillStore,
  type InMemorySkillInput,
  type VirtualSkillDocument,
  type VirtualSkillsPayload,
} from './skill-store.js';

// Re-export test framework
export {
  SkillTestFramework,
  SkillTestRunner,
  formatTestResults,
  formatTestResultsJson,
  formatTestResultsTap,
  type TestResult,
  type TestStatus,
  type SkillTestReport,
  type TestOptions,
  type TestRunnerOptions,
} from './test-framework.js';

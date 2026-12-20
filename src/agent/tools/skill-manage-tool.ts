import { Type, type Static } from '@sinclair/typebox';
import { createHash } from 'node:crypto';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { existsSync, rmSync } from 'fs';
import { join } from 'path';
import { readFile, rm } from 'fs/promises';

import { resolveStateDir } from '../../config/paths.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { createSkillConfigManager, getSkillEnvironment, isSkillEnabled, resolveSkillConfig } from '../skills/config.js';
import { isSkillInstallTarget, type SkillInstallTarget } from '../skills/install-target.js';
import { hasBinary } from '../skills/installer.js';
import { removeSkillsLockEntry } from '../skills/hub-lock.js';
import { resolveWorkspaceSkillsDir, resolveWorkspaceSkillsLockPath } from '../skills/workspace-skills-dir.js';
import type { SkillManager } from '../skills/skill-manager.js';
import {
  applyPatchToContent,
  atomicWriteUtf8,
  effectiveAgentWritePolicy,
  ensureCategorySegment,
  maxSkillMdChars,
  maxSupportFileBytes,
  mutatableSkillOrNull,
  isPathInsideDir,
  resolveCreateSkillDir,
  scanSkillDirOrError,
  validateSkillMdContent,
  validateSkillNameSegment,
  validateSupportingRelativePath,
} from '../skills/skill-manage-ops.js';

export interface SkillInstallToolOptions {
  source: string;
  ref?: string;
  path?: string;
  skillId?: string;
  target?: SkillInstallTarget;
  conversationId?: string;
  workspace?: string;
  force?: boolean;
  strictScan?: boolean;
}

export interface SkillInstallToolResult {
  skillId: string;
  path: string;
  source: string;
  kind: 'git' | 'archive';
  contentHash: string;
  target?: SkillInstallTarget;
}

export interface MarketplaceSkillInstallToolOptions {
  provider: 'store' | 'skillhub' | 'clawhub';
  name: string;
  version?: string;
  target?: SkillInstallTarget;
  conversationId?: string;
  force?: boolean;
}

export interface MarketplaceSkillInstallToolResult {
  skillId: string;
  path: string;
  provider: 'store' | 'skillhub' | 'clawhub';
  name: string;
  version?: string;
  target?: SkillInstallTarget;
}

const SkillManageSchema = Type.Object({
  action: Type.Union([
    Type.Literal('status'),
    Type.Literal('enable'),
    Type.Literal('disable'),
    Type.Literal('install'),
    Type.Literal('create'),
    Type.Literal('edit'),
    Type.Literal('patch'),
    Type.Literal('delete'),
    Type.Literal('write_file'),
    Type.Literal('remove_file'),
  ]),
  name: Type.Optional(Type.String({ description: 'Skill name (directory id / frontmatter name, or marketplace package name for action="install")' })),
  content: Type.Optional(Type.String({ description: 'Full SKILL.md for create or edit' })),
  category: Type.Optional(Type.String({ description: 'Optional single-segment category folder under skills root' })),
  write_target: Type.Optional(
    Type.Union([Type.Literal('global'), Type.Literal('workspace')], {
      description:
        'Where to create the skill. Defaults to workspace. Use global only when the user explicitly asks for a global/personal skill. Respects skills.agentWritePolicy.',
    }),
  ),
  old_string: Type.Optional(Type.String()),
  new_string: Type.Optional(Type.String()),
  replace_all: Type.Optional(Type.Boolean({ default: false })),
  file_path: Type.Optional(
    Type.String({
      description: 'Relative path under skill dir (references/, templates/, scripts/, assets/)',
    }),
  ),
  file_content: Type.Optional(Type.String({ description: 'For write_file' })),
  idempotencyKey: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'For action="install": stable installation intent key.' })),
  source: Type.Optional(Type.String({ description: 'For action="install": Git URL, archive URL, file:// URL, or local path.' })),
  provider: Type.Optional(Type.Union([Type.Literal('store'), Type.Literal('skillhub'), Type.Literal('clawhub')], {
    description: 'For action="install": marketplace provider (use with name from skills_list source="marketplace").',
  })),
  version: Type.Optional(Type.String({ description: 'For action="install": optional marketplace package version.' })),
  ref: Type.Optional(Type.String({ description: 'For action="install": optional Git branch/tag/ref.' })),
  path: Type.Optional(Type.String({ description: 'For action="install": optional subdirectory containing SKILL.md.' })),
  skillId: Type.Optional(Type.String({ description: 'For action="install": optional target managed skill id.' })),
  target: Type.Optional(Type.Union([Type.Literal('workspace'), Type.Literal('global')], {
    description: 'For action="install": defaults to global (~/.xopc/skills).',
  })),
  force: Type.Optional(Type.Boolean({ description: 'For action="install": replace existing managed skill with same id.' })),
  strictScan: Type.Optional(Type.Boolean({ description: 'For action="install": fail on critical scan findings.' })),
});

export interface SkillManageToolDeps {
  getSkillManager: () => SkillManager | undefined;
  getWorkspace: () => string;
  onSkillsFilesystemMutate?: () => void;
  getSkillIndexingContext?: () => { registeredToolNames: string[]; skillAllowlist?: string[] } | undefined;
  installSkillFromSource?: (opts: SkillInstallToolOptions) => Promise<SkillInstallToolResult>;
  installSkillFromMarketplace?: (opts: MarketplaceSkillInstallToolOptions) => Promise<MarketplaceSkillInstallToolResult>;
  getConversationId?: () => string | undefined;
}

function cleanStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function jsonResult(obj: Record<string, unknown>): AgentToolResult<{}> {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], details: {} };
}

export function createSkillManageTool(deps: SkillManageToolDeps): AgentTool {
  return {
    name: 'skill_manage',
    label: '🛠️ Skill',
    description:
      'Inspect installed skills with status; enable or disable by name; install from a Store/SkillHub/ClawHub marketplace result or explicit source with action="install" (only when the user clearly asks to install or update—never treat search or a pasted URL as consent). ' +
      'Create, edit, patch, or delete/uninstall user skills under ~/.xopc/skills and/or workspace .xopc/skills/ (see skills.agentWritePolicy). ' +
      'Also write_file / remove_file under references/, templates/, scripts/, assets/. ' +
      'Bundled and extra-dir skills cannot be modified. Runs a security scan after writes.',
    parameters: SkillManageSchema,
    async execute(
      toolCallId: string,
      params: Static<typeof SkillManageSchema>,
    ): Promise<AgentToolResult<{}>> {
      if (params.action === 'install') {
        const runInstall = async (): Promise<AgentToolResult<{}>> => {
          const provider = cleanStr(params.provider);
          const name = cleanStr(params.name);
          const target = isSkillInstallTarget(params.target) ? params.target : 'global';
          const conversationId = deps.getConversationId?.();
          if (provider || name) {
            if (provider !== 'store' && provider !== 'skillhub' && provider !== 'clawhub') {
              return { content: [{ type: 'text', text: 'Marketplace installs require provider: store, skillhub, or clawhub.' }], details: { errorCode: 'missing_provider' } };
            }
            if (!name) {
              return { content: [{ type: 'text', text: 'Marketplace installs require name from the search result.' }], details: { errorCode: 'missing_name' } };
            }
            if (!deps.installSkillFromMarketplace) {
              return { content: [{ type: 'text', text: 'Marketplace skill installation is not available in this runtime context.' }], details: { errorCode: 'marketplace_install_unavailable' } };
            }
            try {
              const result = await deps.installSkillFromMarketplace({
                provider, name, version: cleanStr(params.version), target, conversationId, force: params.force === true,
              });
              return {
                content: [{ type: 'text', text: [
                  `Installed skill "${result.skillId}" from ${result.provider}.`,
                  `Package: ${result.name}${result.version ? `@${result.version}` : ''}`,
                  `Target: ${result.target ?? target}`,
                  `Path: ${result.path}`,
                ].join('\n') }],
                details: { result },
              };
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              return { content: [{ type: 'text', text: `Marketplace skill install failed: ${message}` }], details: { errorCode: 'install_failed', errorMessage: message } };
            }
          }
          if (!deps.installSkillFromSource) {
            return { content: [{ type: 'text', text: 'Skill installation is not available in this runtime context.' }], details: {} };
          }
          const source = cleanStr(params.source);
          if (!source) {
            return { content: [{ type: 'text', text: 'Missing source. Provide a Git URL, archive URL, file URL, or local path.' }], details: { errorCode: 'missing_source' } };
          }
          try {
            const result = await deps.installSkillFromSource({
              source, ref: cleanStr(params.ref), path: cleanStr(params.path), skillId: cleanStr(params.skillId),
              target, conversationId, force: params.force === true, strictScan: params.strictScan === true,
            });
            return {
              content: [{ type: 'text', text: [
                `Installed skill "${result.skillId}".`,
                `Target: ${result.target ?? target}`,
                `Source: ${result.source} (${result.kind})`,
                `Path: ${result.path}`,
                `Tree hash: ${result.contentHash.slice(0, 16)}`,
              ].join('\n') }],
              details: { result },
            };
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return { content: [{ type: 'text', text: `Skill install failed: ${message}` }], details: { errorCode: 'install_failed', errorMessage: message } };
          }
        };
        if (!isXopcDatabaseOpen() || !deps.getConversationId?.()) return runInstall();
        const key = cleanStr(params.idempotencyKey) ?? toolCallId;
        const input = {
          source: cleanStr(params.source), provider: cleanStr(params.provider), name: cleanStr(params.name),
          version: cleanStr(params.version), ref: cleanStr(params.ref), path: cleanStr(params.path), skillId: cleanStr(params.skillId),
          target: isSkillInstallTarget(params.target) ? params.target : 'global', force: params.force === true, strictScan: params.strictScan === true,
        };
        const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        const receipts = new DurableState<{ fingerprint: string; result?: AgentToolResult<any> }>('skills.install', deps.getConversationId()!);
        const previous = receipts.update(key, value => ({ value: value ?? { fingerprint }, result: value }));
        if (previous) {
          if (previous.fingerprint !== fingerprint) return { content: [{ type: 'text', text: 'Installation intent key was already used with different parameters.' }], details: { errorCode: 'intent_conflict' } };
          return previous.result ?? { content: [{ type: 'text', text: 'Installation result is not yet known. Inspect skill_manage status before taking further action; do not blindly reinstall or overwrite.' }], details: { errorCode: 'install_unknown' } };
        }
        const result = await runInstall();
        receipts.set(key, { fingerprint, result });
        return result;
      }

      const mgr = deps.getSkillManager();
      if (!mgr) {
        return jsonResult({ success: false, error: 'Skill manager not available in this context.' });
      }

      const workspace = deps.getWorkspace();
      const skillsCfg = createSkillConfigManager(resolveStateDir()).load();
      const policy = effectiveAgentWritePolicy(skillsCfg);
      const mdMax = maxSkillMdChars(skillsCfg);
      const supMax = maxSupportFileBytes(skillsCfg);

      const notify = () => deps.onSkillsFilesystemMutate?.();

      try {
        switch (params.action) {
          case 'status':
          case 'enable':
          case 'disable': {
            const requested = params.name?.trim();
            if (params.action !== 'status' && !requested) return jsonResult({ success: false, error: 'name is required.' });
            const skill = requested ? mgr.findSkill(requested) : undefined;
            if (requested && !skill) return jsonResult({ success: false, error: 'Skill is not installed.', errorCode: 'skill_not_found' });
            if (params.action !== 'status') {
              const enabled = params.action === 'enable';
              const manager = createSkillConfigManager(resolveStateDir());
              manager.setSkillEnabled(requested!, enabled);
              if (manager.load().entries?.[requested!]?.enabled !== enabled) {
                return jsonResult({ success: false, error: 'Skill enabled state could not be saved.' });
              }
              mgr.refreshPromptFromConfig();
              notify();
            }
            const config = createSkillConfigManager(resolveStateDir()).load();
            const indexing = deps.getSkillIndexingContext?.();
            const canLoad = !indexing || indexing.registeredToolNames.includes('skill_view');
            const visible = new Set(canLoad ? mgr.getEnabledSkillsForAgentSession(indexing).map(item => item.name) : []);
            return jsonResult({ success: true, skills: (skill ? [skill] : mgr.getSkills()).map(item => {
              const enabled = resolveSkillConfig(item, config).enabled !== false;
              const requires = item.metadata.xopc?.requires ?? item.metadata.requires;
              const environment = getSkillEnvironment(item, config);
              const missingEnv = requires?.env?.filter(name => !environment[name]) ?? [];
              const anyBinsMissing = Boolean(requires?.anyBins?.length && !requires.anyBins.some(hasBinary));
              const requirementsMet = !missingEnv.length && !anyBinsMissing && isSkillEnabled(item, { ...config, entries: { ...config.entries, [item.name]: { ...config.entries?.[item.name], enabled: true } } });
              return { name: item.name, description: item.description, source: item.source,
                managed: item.origin?.managed === true, writable: Boolean(mutatableSkillOrNull(item, workspace, policy)),
                enabled, requirementsMet, missingEnv, availableToCurrentAgent: requirementsMet && visible.has(item.name),
                state: !enabled ? 'disabled' : !requirementsMet ? 'requirements_unmet' : !visible.has(item.name) ? 'agent_unavailable' : 'ready',
                verified: false };
            }), managementPath: '/capabilities/skills?tab=installed',
            guidance: 'Ready means the current Agent can load the skill, not that a task has been tested. After installation, load skill_view and complete the requested task; explain relevant examples and any remaining requirements. Enabling is shared by skill name.' });
          }
          case 'create': {
            const nameErr = validateSkillNameSegment(params.name ?? '', 'name');
            if (nameErr) return jsonResult({ success: false, error: nameErr });
            const name = params.name!.trim();

            const catErr = ensureCategorySegment(params.category);
            if (catErr) return jsonResult({ success: false, error: catErr });

            const md = validateSkillMdContent(params.content ?? '', name, mdMax);
            if (md.ok === false) return jsonResult({ success: false, error: md.error });

            const target = params.write_target ?? 'workspace';
            const dirRes = resolveCreateSkillDir(name, params.category?.trim(), target, workspace, policy);
            if (dirRes.ok === false) return jsonResult({ success: false, error: dirRes.error });

            if (existsSync(dirRes.dir)) {
              return jsonResult({ success: false, error: `Directory already exists: ${dirRes.dir}` });
            }

            const skillMdPath = join(dirRes.dir, 'SKILL.md');
            try {
              await atomicWriteUtf8(skillMdPath, params.content!);
              const scanErr = await scanSkillDirOrError(dirRes.dir, name);
              if (scanErr) {
                rmSync(dirRes.dir, { recursive: true, force: true });
                return jsonResult({ success: false, error: scanErr });
              }
            } catch (e) {
              rmSync(dirRes.dir, { recursive: true, force: true });
              throw e;
            }

            notify();
            return jsonResult({
              success: true,
              message: `Skill "${name}" created.`,
              target,
              path: dirRes.dir,
            });
          }

          case 'edit': {
            const nameErr = validateSkillNameSegment(params.name ?? '', 'name');
            if (nameErr) return jsonResult({ success: false, error: nameErr });
            const name = params.name!.trim();

            const sk = mutatableSkillOrNull(mgr.findSkill(name), workspace, policy);
            if (!sk) {
              return jsonResult({
                success: false,
                error: `Skill "${name}" not found or not writable (bundled/extra or policy).`,
              });
            }

            const md = validateSkillMdContent(params.content ?? '', name, mdMax);
            if (md.ok === false) return jsonResult({ success: false, error: md.error });

            const skillMdPath = join(sk.baseDir, 'SKILL.md');
            let previous: string;
            try {
              previous = await readFile(skillMdPath, 'utf-8');
            } catch {
              return jsonResult({ success: false, error: 'SKILL.md could not be read.' });
            }

            try {
              await atomicWriteUtf8(skillMdPath, params.content!);
              const scanErr = await scanSkillDirOrError(sk.baseDir, name);
              if (scanErr) {
                await atomicWriteUtf8(skillMdPath, previous);
                return jsonResult({ success: false, error: scanErr });
              }
            } catch (e) {
              await atomicWriteUtf8(skillMdPath, previous).catch(() => {});
              throw e;
            }

            notify();
            return jsonResult({ success: true, message: `Skill "${name}" updated.`, path: sk.baseDir });
          }

          case 'patch': {
            const nameErr = validateSkillNameSegment(params.name ?? '', 'name');
            if (nameErr) return jsonResult({ success: false, error: nameErr });
            const name = params.name!.trim();

            const sk = mutatableSkillOrNull(mgr.findSkill(name), workspace, policy);
            if (!sk) {
              return jsonResult({
                success: false,
                error: `Skill "${name}" not found or not writable.`,
              });
            }

            let relPath: string | undefined;
            if (params.file_path?.trim()) {
              const pErr = validateSupportingRelativePath(params.file_path.trim());
              if (pErr) return jsonResult({ success: false, error: pErr });
              relPath = params.file_path.trim().replace(/\\/g, '/');
            }

            const targetPath = relPath ? join(sk.baseDir, relPath) : join(sk.baseDir, 'SKILL.md');
            if (!isPathInsideDir(sk.baseDir, targetPath)) {
              return jsonResult({ success: false, error: 'Resolved path escapes skill directory.' });
            }

            let previous: string;
            try {
              previous = await readFile(targetPath, 'utf-8');
            } catch {
              return jsonResult({ success: false, error: `File not found: ${relPath ?? 'SKILL.md'}` });
            }

            const patched = applyPatchToContent(
              previous,
              params.old_string ?? '',
              params.new_string ?? '',
              params.replace_all === true,
            );
            if (patched.ok === false) return jsonResult({ success: false, error: patched.error });

            if (!relPath) {
              const md = validateSkillMdContent(patched.next, name, mdMax);
              if (md.ok === false) return jsonResult({ success: false, error: `Patch rejected: ${md.error}` });
            } else if (Buffer.byteLength(patched.next, 'utf-8') > supMax) {
              return jsonResult({ success: false, error: `File exceeds size limit (${supMax} bytes).` });
            }

            try {
              await atomicWriteUtf8(targetPath, patched.next);
              const scanErr = await scanSkillDirOrError(sk.baseDir, name);
              if (scanErr) {
                await atomicWriteUtf8(targetPath, previous);
                return jsonResult({ success: false, error: scanErr });
              }
            } catch (e) {
              await atomicWriteUtf8(targetPath, previous).catch(() => {});
              throw e;
            }

            notify();
            return jsonResult({
              success: true,
              message: `Patched ${relPath ?? 'SKILL.md'} (${patched.replacements} replacement(s)).`,
            });
          }

          case 'delete': {
            const nameErr = validateSkillNameSegment(params.name ?? '', 'name');
            if (nameErr) return jsonResult({ success: false, error: nameErr });
            const name = params.name!.trim();

            const sk = mutatableSkillOrNull(mgr.findSkill(name), workspace, policy);
            if (!sk) {
              return jsonResult({
                success: false,
                error: `Skill "${name}" not found or not writable.`,
              });
            }

            rmSync(sk.baseDir, { recursive: true, force: true });
            removeSkillsLockEntry(name, isPathInsideDir(resolveWorkspaceSkillsDir(workspace), sk.baseDir)
              ? resolveWorkspaceSkillsLockPath(workspace) : undefined);
            notify();
            return jsonResult({ success: true, message: `Skill "${name}" removed.`, path: sk.baseDir });
          }

          case 'write_file': {
            const nameErr = validateSkillNameSegment(params.name ?? '', 'name');
            if (nameErr) return jsonResult({ success: false, error: nameErr });
            const name = params.name!.trim();

            const sk = mutatableSkillOrNull(mgr.findSkill(name), workspace, policy);
            if (!sk) {
              return jsonResult({
                success: false,
                error: `Skill "${name}" not found or not writable.`,
              });
            }

            const pErr = validateSupportingRelativePath(params.file_path ?? '');
            if (pErr) return jsonResult({ success: false, error: pErr });
            const rel = params.file_path!.trim().replace(/\\/g, '/');
            const targetPath = join(sk.baseDir, rel);
            if (!isPathInsideDir(sk.baseDir, targetPath)) {
              return jsonResult({ success: false, error: 'Resolved path escapes skill directory.' });
            }

            const body = params.file_content ?? '';
            if (Buffer.byteLength(body, 'utf-8') > supMax) {
              return jsonResult({ success: false, error: `File exceeds size limit (${supMax} bytes).` });
            }

            const existed = existsSync(targetPath);
            let previous: string | null = null;
            if (existed) {
              try {
                previous = await readFile(targetPath, 'utf-8');
              } catch {
                previous = null;
              }
            }

            try {
              await atomicWriteUtf8(targetPath, body);
              const scanErr = await scanSkillDirOrError(sk.baseDir, name);
              if (scanErr) {
                if (previous !== null) await atomicWriteUtf8(targetPath, previous);
                else await rm(targetPath, { force: true });
                return jsonResult({ success: false, error: scanErr });
              }
            } catch (e) {
              if (previous !== null) await atomicWriteUtf8(targetPath, previous).catch(() => {});
              else await rm(targetPath, { force: true }).catch(() => {});
              throw e;
            }

            notify();
            return jsonResult({
              success: true,
              message: `Wrote ${rel}.`,
            });
          }

          case 'remove_file': {
            const nameErr = validateSkillNameSegment(params.name ?? '', 'name');
            if (nameErr) return jsonResult({ success: false, error: nameErr });
            const name = params.name!.trim();

            const sk = mutatableSkillOrNull(mgr.findSkill(name), workspace, policy);
            if (!sk) {
              return jsonResult({
                success: false,
                error: `Skill "${name}" not found or not writable.`,
              });
            }

            const pErr = validateSupportingRelativePath(params.file_path ?? '');
            if (pErr) return jsonResult({ success: false, error: pErr });
            const rel = params.file_path!.trim().replace(/\\/g, '/');
            const targetPath = join(sk.baseDir, rel);
            if (!isPathInsideDir(sk.baseDir, targetPath)) {
              return jsonResult({ success: false, error: 'Resolved path escapes skill directory.' });
            }

            if (!existsSync(targetPath)) {
              return jsonResult({ success: false, error: `File not found: ${rel}` });
            }

            await rm(targetPath, { force: true });
            await scanSkillDirOrError(sk.baseDir, name);
            notify();
            return jsonResult({ success: true, message: `Removed ${rel}.` });
          }

          default:
            return jsonResult({ success: false, error: 'Unknown action.' });
        }
      } catch (e) {
        return jsonResult({
          success: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    },
  } as any;
}

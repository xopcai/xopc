import { readFileSync, statSync } from 'fs';
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import { resolveStateDir } from '../../config/paths.js';
import type { Config } from '../../config/schema.js';
import { createSkillConfigManager, isSkillEnabled, resolveSkillConfig } from '../skills/config.js';
import {
  searchSkillMarketplaces,
  type SkillsMarketplaceSearchSource,
} from '../skills/marketplace/search.js';
import { resolveSkillReadablePath } from '../skills/skill-view-path.js';
import type { SkillManager } from '../skills/skill-manager.js';
import { truncateHead, formatSize, DEFAULT_MAX_BYTES } from './truncate.js';

const DEFAULT_MAX_LINES = 500;
const DEFAULT_MAX_SKILL_FILE_BYTES = 1_048_576;
const DEFAULT_SKILLS_LIST_LIMIT = 20;
const MAX_SKILLS_LIST_LIMIT = 50;
const MAX_LIST_DESCRIPTION_CHARS = 200;

const SkillsListSchema = Type.Object({
  source: Type.Optional(
    Type.Union([Type.Literal('installed'), Type.Literal('marketplace')], {
      description: 'Search installed skills (default "installed") or remote skill marketplaces ("marketplace": XOPC Store, SkillHub, ClawHub, skills.sh; read-only).',
    }),
  ),
  query: Type.Optional(
    Type.String({
      description:
        'Optional search keywords or natural-language query across skill name, category, tags, descriptions (en/zh-CN), and headings (required, min 2 chars when source="marketplace")',
    }),
  ),
  marketplaceSources: Type.Optional(
    Type.Array(
      Type.Union([
        Type.Literal('store'),
        Type.Literal('skillhub'),
        Type.Literal('clawhub'),
        Type.Literal('skills-sh'),
      ]),
      { minItems: 1, maxItems: 4, uniqueItems: true, description: 'Optional marketplace provider filter when source="marketplace".' },
    ),
  ),
  category: Type.Optional(
    Type.String({
      description: 'Optional category filter for installed skills (e.g. "devops", "writing", or "uncategorized")',
    }),
  ),
  limit: Type.Optional(
    Type.Number({
      description: `Max skills to return (default ${DEFAULT_SKILLS_LIST_LIMIT}, max ${MAX_SKILLS_LIST_LIMIT})`,
    }),
  ),
  offset: Type.Optional(
    Type.Number({
      description: 'Pagination offset for installed skills (default 0)',
    }),
  ),
});

const SkillViewSchema = Type.Object({
  name: Type.String({ description: 'Skill name (as in <available_skills> / skills_list)' }),
  path: Type.Optional(
    Type.String({
      description:
        'Relative path inside the skill dir: omit for SKILL.md, or e.g. references/doc.md (only references/, templates/, scripts/, assets/)',
    }),
  ),
  limit: Type.Optional(
    Type.Number({ description: 'Max lines to return (default 500, like read_file)' }),
  ),
});

export interface SkillsToolsDeps {
  getSkillManager: () => SkillManager | undefined;
  getConfig?: () => Config | undefined;
  searchMarketplace?: (params: {
    config: Config;
    query: string;
    sources?: SkillsMarketplaceSearchSource[];
    limit?: number;
  }) => Promise<Awaited<ReturnType<typeof searchSkillMarketplaces>>>;
  getProjectId?: () => string | undefined;
  getSkillIndexingContext?: () =>
    | { registeredToolNames: string[]; skillAllowlist?: string[] }
    | undefined;
  /** Register declared env var names for command/tool passthrough (values never exposed). */
  registerSkillEnvPassthrough?: (names: string[]) => void;
}

function maxSkillBytes(): number {
  const lim = createSkillConfigManager(resolveStateDir()).load().limits?.maxSkillFileBytes;
  return typeof lim === 'number' && lim > 0 ? lim : DEFAULT_MAX_SKILL_FILE_BYTES;
}

function compactDescription(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_LIST_DESCRIPTION_CHARS) return normalized;
  return `${normalized.slice(0, MAX_LIST_DESCRIPTION_CHARS - 1).trimEnd()}…`;
}

export function createSkillsListTool(deps: SkillsToolsDeps): AgentTool {
  return {
    name: 'skills_list',
    label: '📚 Skills',
    description:
      'Search or browse installed skills (default source="installed") or search remote skill marketplaces (source="marketplace"; read-only). Use skill_view(name) to load SKILL.md.',
    parameters: SkillsListSchema,
    supportsParallel: true,
    idempotent: true,
    async execute(
      _toolCallId: string,
      params: any,
    ): Promise<AgentToolResult<{}>> {
      const input = (params ?? {}) as {
        source?: 'installed' | 'marketplace';
        query?: string;
        marketplaceSources?: SkillsMarketplaceSearchSource[];
        category?: string;
        limit?: number;
        offset?: number;
      };

      if (input.source === 'marketplace') {
        const config = deps.getConfig?.();
        if (!config) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'XOPC config is not available in this runtime context.' }, null, 2) }],
            details: {},
          };
        }
        const query = input.query?.trim() ?? '';
        if (query.length < 2) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'query must contain at least 2 characters.' }, null, 2) }],
            details: {},
          };
        }
        const search = deps.searchMarketplace ?? searchSkillMarketplaces;
        const response = await search({
          config,
          query,
          sources: input.marketplaceSources,
          limit: Math.min(20, Math.max(1, input.limit ?? 10)),
        });
        const manager = deps.getSkillManager();
        const results = response.results.map((result) => ({
          ...result,
          installed: Boolean(manager?.findSkill(result.name)),
        }));
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              success: true,
              query,
              scoreIsHeuristic: true,
              sources: response.sources,
              results,
              installationRequiresConfirmation: true,
            }, null, 2),
          }],
          details: {},
        };
      }

      const mgr = deps.getSkillManager();
      if (!mgr) {
        return {
          content: [{ type: 'text', text: 'Skills are not available in this runtime context.' }],
          details: {},
        };
      }

      const idx = deps.getSkillIndexingContext?.();
      let skills = mgr.getEnabledSkillsForAgentSession({
        skillAllowlist: idx?.skillAllowlist,
        registeredToolNames: idx?.registeredToolNames,
      });
      const projectId = deps.getProjectId?.();
      skills = skills.filter(skill => !skill.origin.projectId || skill.origin.projectId === projectId);

      const result = mgr.searchSkills(skills, {
        query: input.query,
        category: input.category,
        limit: input.limit ?? DEFAULT_SKILLS_LIST_LIMIT,
        offset: input.offset ?? 0,
      });

      const payload = {
        total: result.total,
        returned: result.returned,
        offset: result.offset,
        hasMore: result.hasMore,
        ...(result.categories.length > 0 && (!input.query?.trim() || result.hasMore)
          ? { categories: result.categories }
          : {}),
        skills: result.hits.map(({ skill, matchedOn }) => ({
          name: skill.name,
          ...(skill.category ? { category: skill.category } : {}),
          description: compactDescription(skill.description),
          source: skill.source,
          ...(matchedOn.length > 0 ? { matchedOn } : {}),
        })),
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        details: {},
      };
    },
  } as any;
}

export function createSkillViewTool(deps: SkillsToolsDeps): AgentTool {
  return {
    name: 'skill_view',
    label: '📖 Skill',
    description:
      'Load a skill\'s SKILL.md (default) or a supporting file under references/, templates/, scripts/, or assets/.',
    parameters: SkillViewSchema,
    supportsParallel: true,
    idempotent: true,
    async execute(
      _toolCallId: string,
      params: any,
    ): Promise<AgentToolResult<{}>> {
      const p = params as { name: string; path?: string; limit?: number };
      const mgr = deps.getSkillManager();
      if (!mgr) {
        return {
          content: [{ type: 'text', text: 'Skills are not available in this runtime context.' }],
          details: {},
        };
      }

      const skill = mgr.findSkill(p.name.trim());
      if (!skill || (skill.origin.projectId && skill.origin.projectId !== deps.getProjectId?.())) {
        return {
          content: [
            {
              type: 'text',
              text: `Skill "${p.name}" was not found. It may not be installed. Open the Skills library to install it, or use skills_list to see available names.`,
            },
          ],
          details: { errorCode: 'skill_not_found', skillName: p.name },
        };
      }

      const skillsConfig = createSkillConfigManager(resolveStateDir()).load();
      const skillConfig = resolveSkillConfig(skill, skillsConfig);
      if (skillConfig.enabled === false) {
        return {
          content: [
            {
              type: 'text',
              text: `Skill "${skill.name}" is installed but disabled. Enable it in Skills settings before using it.`,
            },
          ],
          details: { errorCode: 'skill_disabled', skillName: skill.name },
        };
      }
      if (skill.disableModelInvocation) {
        return {
          content: [{ type: 'text', text: `Skill "${skill.name}" is installed, but it is not available for model invocation.` }],
          details: { errorCode: 'skill_model_invocation_disabled', skillName: skill.name },
        };
      }
      if (!isSkillEnabled(skill, skillsConfig)) {
        return {
          content: [{ type: 'text', text: `Skill "${skill.name}" is installed, but its requirements are not met.` }],
          details: { errorCode: 'skill_requirements_unmet', skillName: skill.name },
        };
      }

      const idx = deps.getSkillIndexingContext?.();
      const visible = mgr.getEnabledSkillsForAgentSession({
        skillAllowlist: idx?.skillAllowlist,
        registeredToolNames: idx?.registeredToolNames,
      });
      if (!visible.some((s) => s.name === skill.name)) {
        return {
          content: [
            {
              type: 'text',
              text: `The current agent cannot use skill "${skill.name}". It is installed, but it is not in this agent's skill allowlist or is hidden by tool gating. Enable it in Agent settings → Skills before using it.`,
            },
          ],
          details: { errorCode: 'skill_agent_denied', skillName: skill.name },
        };
      }

      const resolved = resolveSkillReadablePath(skill, p.path);
      if (resolved.ok === false) {
        return { content: [{ type: 'text', text: resolved.error }], details: {} };
      }

      const maxBytes = maxSkillBytes();
      try {
        const st = statSync(resolved.absolutePath);
        if (st.size > maxBytes) {
          return {
            content: [
              {
                type: 'text',
                text: `File too large: ${formatSize(st.size)} (limit ${formatSize(maxBytes)})`,
              },
            ],
            details: {},
          };
        }

        const raw = readFileSync(resolved.absolutePath, 'utf-8');
        const truncation = truncateHead(raw, {
          maxLines: p.limit ?? DEFAULT_MAX_LINES,
          maxBytes: DEFAULT_MAX_BYTES,
        });

        let outputText = truncation.content;
        if (truncation.truncated) {
          if (truncation.firstLineExceedsLimit) {
            outputText = `(Line exceeds ${formatSize(DEFAULT_MAX_BYTES)})`;
          } else {
            outputText += `\n\n[${truncation.outputLines}/${truncation.totalLines} lines]`;
          }
        }

        const envNames = skill.requiredEnvVarNames;
        if (envNames?.length && deps.registerSkillEnvPassthrough) {
          deps.registerSkillEnvPassthrough(envNames);
          const setNow = envNames.filter((k) => process.env[k] !== undefined).length;
          outputText += `\n\n[skill env passthrough] Registered ${envNames.length} declared variable name(s) for this session; ${setNow} are currently defined in the process (values are never shown).`;
        }

        return { content: [{ type: 'text', text: outputText }], details: {} };
      } catch (e) {
        return {
          content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
          details: {},
        };
      }
    },
  } as any;
}

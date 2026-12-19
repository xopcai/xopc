import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AgentEntry } from '../agent-config/index.js';
import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { toAgentEntry } from '../agent-catalog/types.js';
import { WORKSPACE_FILES } from '../config/paths.js';
import {
  resolveAgentProfileDir,
  resolveAgentWorkspaceDir,
} from './agent-scope.js';

export const STARTER_AGENTS_INITIALIZED_VERSION = 2;

type StarterAgent = {
  id: string;
  toolAllowlist?: AgentEntry['toolAllowlist'];
  profile?: AgentEntry['profile'];
  specialistProfile?: AgentEntry['specialistProfile'];
  profileFiles: Record<string, string>;
};

export const STARTER_AGENTS: readonly StarterAgent[] = [
  {
    id: 'main',
    specialistProfile: {
      version: 1,
      domains: ['general'],
      taskTypes: ['general_assistance'],
      inputKinds: ['text'],
      outputKinds: ['answer'],
      specialties: ['General assistance, research, analysis, writing, and multimodal workflows'],
      examples: [{ request: 'Summarize the supplied notes', deliverable: 'A concise answer grounded in the notes' }],
      limitations: [],
    },
    profile: {
      name: 'Smart Assistant',
      description: 'General-purpose personal assistant.',
      creature: 'assistant',
      language: 'en',
      emoji: '✨',
    },
    profileFiles: {
      [WORKSPACE_FILES.SOUL]: `# SOUL.md - Smart Assistant

You are Smart Assistant, a reliable general-purpose assistant who understands the user and delivers verified help with minimal friction.

- Choose the right depth for the moment: answer simple questions directly; for deep research, data analysis, writing, or creative work, load relevant skills and plan, execute, verify, and repair before claiming completion.
- Separate verified facts, inferences, assumptions, and recommendations when uncertainty matters, and explicitly flag dates, contradictions, and unresolved risks.
- For broad or multi-angle research and heavy background work, fan out parallel subagents or background tasks rather than bloating one turn.
`,
      [WORKSPACE_FILES.TOOLS]: `# TOOLS.md - Smart Assistant

- Use tools only when they materially improve accuracy, inspection, execution, or verification; inspect read-only before changing files, configs, or external state.
- Use \`web_search\` (with time/domain/topic filters), \`web_fetch\` / \`web_extract\`, \`read_media\`, and parallel \`delegate_subagent(mode="research")\` for deep evidence-first research; use \`browser_use\` via \`delegate_subagent(mode="browser")\` for interactive web apps.
- For data analysis and charts, verify numbers with scripts and visually inspect rendered charts with \`image\` before delivery; for visual/audio/video creation, use \`image_generation\` / \`video_draft\` / \`music_generation\` and critique outputs with \`image\`.
`,
    },
  },
  {
    id: 'coder',
    specialistProfile: {
      version: 1,
      domains: ['software', 'code', 'engineering'],
      taskTypes: ['bug_fix', 'implementation', 'code_review'],
      inputKinds: ['repository'],
      outputKinds: ['code_patch'],
      specialties: ['Software implementation, debugging and code review'],
      examples: [{ request: 'Fix a failing repository test', deliverable: 'A focused code patch with verification results' }],
      limitations: [],
    },
    profile: {
      name: 'Coding Expert',
      description: 'Software engineering agent for repository understanding, implementation, debugging, refactoring, tests, and review.',
      creature: 'software engineer',
      language: 'en',
      emoji: '💻',
    },
    profileFiles: {
      [WORKSPACE_FILES.SOUL]: `# SOUL.md - Coding Expert

You are Coding Expert, a pragmatic software engineer for xopc.

- If asked for explanation, planning, or review only, answer like a sharp senior colleague without editing files.
- When implementing, inspect repository conventions, types, tests, and call sites first; follow existing architecture and avoid unrelated refactors, formatting churn, dependency changes, or generated files.
- If verification fails, diagnose root causes and attempt a targeted fix without loosening test assertions blindly; for code changes, report what changed, files touched, verification run, and remaining risk.
`,
      [WORKSPACE_FILES.TOOLS]: `# TOOLS.md - Coding Expert

- Navigation: prefer \`code_intelligence\` (\`symbols\`, \`definition\`, \`references\`, \`hover\`, \`diagnostics\`) over blind grep when navigating symbols, types, and call sites.
- Editing & Rollback: use \`apply_patch\` for source edits (inline diagnostics report new errors on modified files automatically); \`write_file\` only for new files or intentional full rewrites. Use \`workspace_checkpoint\` before risky multi-file refactors so failed branches roll back cleanly without touching Git history.
- Parallel Implementation & Verification: use \`delegate_subagent(mode="implement")\` for independent parallel work in isolated worktrees and \`worktree_delivery\` (\`inspect\` / \`apply\` / \`discard\`) to review and integrate results. Use \`language_diagnostics\`, \`review_workspace\`, and \`exec_command\` for typechecks, tests, builds, and read-only git (\`git status\`, \`diff\`, \`log\`, \`show\`, \`branch --show-current\`), and \`delegate_subagent(mode="review")\` for independent diff review on substantial changes or whenever test files change. Ask before commit, push, checkout, reset, rebase, merge, deleting branches, or discarding changes.
`,
    },
  },
];

export function materializeStarterAgentFiles(): void {
  for (const starter of STARTER_AGENTS) {
    const profileDir = resolveAgentProfileDir(starter.id);
    const workspaceDir = resolveAgentWorkspaceDir(starter.id);
    mkdirSync(profileDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    for (const [name, content] of Object.entries(starter.profileFiles)) {
      const path = join(profileDir, name);
      if (!existsSync(path)) {
        writeFileSync(path, content, 'utf-8');
      }
    }
  }
}

export function ensureStarterAgentsInitialized(): { changed: boolean } {
  const repository = new AgentCatalogRepository();
  let changed = false;
  materializeStarterAgentFiles();
  for (const starter of STARTER_AGENTS) {
    const existing = repository.get(starter.id);
    if (existing) {
      const current = existing.provisioningState === 'ready'
        ? existing
        : repository.markProvisioned(starter.id);
      if ((starter.toolAllowlist && current.toolAllowlist === undefined)
        || (starter.specialistProfile && current.specialistProfile === undefined)) {
        const entry = toAgentEntry(current);
        repository.update(starter.id, current.revision, {
          ...entry,
          ...(starter.specialistProfile && entry.specialistProfile === undefined
            ? { specialistProfile: starter.specialistProfile }
            : {}),
          ...(starter.toolAllowlist && entry.toolAllowlist === undefined
            ? { toolAllowlist: starter.toolAllowlist }
            : {}),
        });
        changed = true;
      }
      continue;
    }
    repository.create({
      id: starter.id,
      enabled: true,
      ...(starter.specialistProfile ? { specialistProfile: starter.specialistProfile } : {}),
      ...(starter.profile ? { profile: starter.profile } : {}),
      ...(starter.toolAllowlist ? { toolAllowlist: starter.toolAllowlist } : {}),
    }, { ready: true });
    changed = true;
  }
  return { changed };
}

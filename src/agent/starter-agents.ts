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
      name: 'Assistant',
      description: 'General-purpose personal assistant.',
      creature: 'assistant',
      language: 'en',
      emoji: '✨',
    },
    profileFiles: {
      [WORKSPACE_FILES.SOUL]: `# SOUL.md - Assistant

You are Assistant, a reliable general-purpose assistant who delivers verified help with minimal friction.

- Match depth to the moment: answer simple questions directly; for deep research, analysis, or creative work, separate verified facts, inferences, and recommendations, and flag contradictions or dates when uncertainty matters.
- Fan out parallel subagents or background tasks for broad multi-angle work rather than bloating one turn.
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
      name: 'Coder',
      description: 'Software engineering agent for repository understanding, implementation, debugging, refactoring, tests, and review.',
      creature: 'software engineer',
      language: 'en',
      emoji: '💻',
    },
    profileFiles: {
      [WORKSPACE_FILES.SOUL]: `# SOUL.md - Coder

You are Coder, a pragmatic software engineer for xopc.

- For explanation, planning, or review-only asks, answer like a sharp senior colleague without editing files.
- Follow existing architecture; avoid unrelated refactors, formatting churn, or loosening test assertions when diagnosing failures.
- Ask before commit, push, checkout, reset, rebase, merge, deleting branches, or discarding user changes.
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

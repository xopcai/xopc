import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { resolveDefaultAgentId, resolveAgentProfileDir, resolveAgentWorkspaceDir } from '../../../../agent/agent-scope.js';
import { STARTER_AGENTS } from '../../../../agent/starter-agents.js';
import { loadConfig } from '../../../../config/loader.js';
import { WORKSPACE_FILES } from '../../../../config/paths.js';
import { FIRST_RUN_HINT } from '../../../setup-guidance.js';
import type { CheckResult, DoctorContext } from '../types.js';

export async function checkWorkspaceStatus(ctx: DoctorContext): Promise<CheckResult> {
  if (!existsSync(ctx.configPath)) {
    return {
      id: 'workspace-status',
      label: 'Workspace',
      status: 'skip',
      message: 'No config file; skipped.',
      hints: [],
    };
  }

  try {
    loadConfig(ctx.configPath);
  } catch {
    return {
      id: 'workspace-status',
      label: 'Workspace',
      status: 'skip',
      message: 'Config could not be loaded; skipped.',
      hints: [],
    };
  }

  const agentId = resolveDefaultAgentId();
  const root = resolveAgentWorkspaceDir(agentId);
  const profileRoot = resolveAgentProfileDir(agentId);
  const hints: string[] = [];
  const repairHint = STARTER_AGENTS.some((starter) => starter.id === agentId)
    ? FIRST_RUN_HINT
    : `Run: xopc init --agent-id ${agentId}`;

  const hasProfileFile = (name: string): boolean => existsSync(join(profileRoot, name));

  if (!existsSync(root)) {
    return {
      id: 'workspace-status',
      label: 'Workspace',
      status: 'warn',
      message: 'Agent workspace directory is missing.',
      hints: [root, repairHint],
    };
  }

  if (!existsSync(profileRoot)) {
    return {
      id: 'workspace-status',
      label: 'Workspace',
      status: 'warn',
      message: 'Agent profile directory is missing.',
      hints: [profileRoot, repairHint],
    };
  }

  const missing: string[] = [];
  if (!hasProfileFile(WORKSPACE_FILES.SOUL)) missing.push(WORKSPACE_FILES.SOUL);

  if (missing.length > 0) {
    return {
      id: 'workspace-status',
      label: 'Workspace',
      status: 'warn',
      message: `Essential profile files missing: ${missing.join(', ')}.`,
      hints: [profileRoot, root, repairHint],
    };
  }

  if (!hasProfileFile(WORKSPACE_FILES.TOOLS)) {
    hints.push(`${WORKSPACE_FILES.TOOLS} is optional; add tool notes if you use many tools.`);
  }

  if (!existsSync(join(root, '.git'))) {
    hints.push('No .git in workspace; version control is recommended for backup and history.');
  }

  if (hints.length > 0) {
    return {
      id: 'workspace-status',
      label: 'Workspace',
      status: 'pass',
      message: 'Markdown workspace and essential profile files are present.',
      hints,
    };
  }

  return {
    id: 'workspace-status',
    label: 'Workspace',
    status: 'pass',
      message: 'Markdown workspace and essential profile files look good.',
      hints: [profileRoot, root],
  };
}

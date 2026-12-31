import { isAbsolute, relative, resolve, sep } from 'node:path';

import { isExternalMessagingChannel } from '../../channels/internal-outbound.js';
import { validateCommand } from '../sandbox/command-validator.js';
import { validatePath } from '../sandbox/path-policy.js';
import {
  buildCommandRememberScope,
  buildToolRememberScope,
  extractPatchTargetPaths,
  hasCompoundShellSyntax,
  matchDangerousCommand,
  type ApprovalRememberScope,
} from './approval-memory.js';

export type ApprovalTier = 'ask' | 'auto' | 'full';

export type ActionRiskTier =
  | 'tier0_read'
  | 'tier1_safe'
  | 'tier2_local_command'
  | 'tier2_external'
  | 'tier3_high_risk'
  | 'hard_deny';

export type EscalationReason =
  | 'sandbox_network'
  | 'sandbox_outside_workspace'
  | 'tool_policy_ask'
  | 'external_write'
  | 'destructive_action'
  | 'browser_consequential';

export interface RiskClassification {
  tier: ActionRiskTier;
  reason?: EscalationReason;
  summary: string;
  target?: string;
  impact?: string;
  rationale?: string;
  reviewerSummary?: string;
  rememberScope?: ApprovalRememberScope;
}

export interface AuthorizationEvaluation {
  outcome: 'allow' | 'ask' | 'deny';
  reason?: string;
  allowedDecisions?: ReadonlyArray<'approve' | 'approve_session' | 'deny'>;
}

const READ_ONLY_TOOLS = new Set([
  'read_file', 'list_dir', 'list_directory', 'find', 'grep', 'repository_search',
  'web_search', 'web_fetch', 'fetch_text',
  'memory_read', 'memory_search',
  'session_status', 'session_search',
  'product_search',
  'skills_list', 'skill_view', 'clarify', 'update_plan',
  'companion_project_list', 'companion_project_read', 'companion_project_grep', 'companion_project_git',
  'companion_coding_status', 'companion_coding_diff',
  'sandbox_list_dir', 'sandbox_read_file',
]);

const EXTERNAL_SEND_TOOLS = new Set(['message', 'send_message', 'send_media']);

const SAFE_READ_COMMAND_PATTERNS: ReadonlyArray<RegExp> = [
  /^(?:ls|pwd|whoami|uname|date|which|type|echo|printf|wc|stat|file|basename|dirname|realpath)\b/,
  /^(?:cat|head|tail|less|more|grep|egrep|fgrep|cut|tr|diff)\b/,
  /^find\b(?!.*\s-(?:delete|exec|execdir|ok|okdir)\b)/,
  /^git\s+(?:status|diff|log|show|rev-parse|ls-files|remote\s+-v|config\s+--get|describe|shortlog)\b/,
  /^(?:node|pnpm|npm|yarn|bun|python3?|go|cargo|rustc|tsc|git)\s+(?:--version|-v|-V)\b/,
];

const SAFE_WORKSPACE_DEV_COMMAND_PATTERNS: ReadonlyArray<RegExp> = [
  /^git\s+(?:add|commit|checkout|switch|stash|merge|rebase|cherry-pick|restore|mv|branch)\b/,
  /^(?:pnpm|npm|yarn|bun)\s+(?:test|build|typecheck|type-check|lint|check|format|vitest|jest)\b/,
  /^(?:vitest|jest|pytest|tsc|eslint|prettier|biome|cargo\s+(?:test|check|build|clippy|fmt)|go\s+(?:test|build|vet)|make\s+(?:test|build|check|lint)|mkdir\s+-p)\b/,
];

const NETWORK_COMMAND_PATTERN = /\b(?:curl|wget|http|ssh|scp|rsync|sftp|nc|ncat|telnet|ftp|git\s+(?:fetch|pull|push|clone)|pnpm\s+(?:install|add|update|up|dlx)|npm\s+(?:install|i|add|update|publish|audit)|yarn\s+(?:install|add|upgrade)|pip3?\s+install|uv\s+(?:pip|sync|add)|brew\s+(?:install|upgrade)|cargo\s+install|go\s+get|docker\s+(?:pull|push|login))\b/;

function isPathInsideWorkspace(targetPath: string, workspaceRoot?: string): boolean {
  if (!workspaceRoot) return true;
  const resolvedTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(workspaceRoot, targetPath);
  const resolvedRoot = resolve(workspaceRoot);
  const rel = relative(resolvedRoot, resolvedTarget);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

export function readShellAction(toolName: string, args: unknown): { command: string; cwd?: string } | undefined {
  const record = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  const cwd = typeof record.cwd === 'string' ? record.cwd.trim() || undefined : undefined;
  if (toolName === 'exec_command' && (record.action === undefined || record.action === 'run') && typeof record.cmd === 'string') {
    return { command: record.cmd, cwd };
  }
  return undefined;
}

function classifyShellCommand(toolName: string, command: string, cwd?: string, workspaceRoot?: string): RiskClassification {
  const trimmed = command.trim();
  const preview = trimmed.length > 140 ? `${trimmed.slice(0, 140)}…` : trimmed;

  const sandboxCheck = validateCommand(trimmed);
  if (!sandboxCheck.allowed) {
    return {
      tier: 'hard_deny',
      reason: 'destructive_action',
      summary: `Blocked command: ${preview}`,
      rationale: sandboxCheck.reason,
    };
  }

  const dangerousReason = matchDangerousCommand(trimmed);
  if (dangerousReason) {
    return {
      tier: 'tier3_high_risk',
      reason: 'destructive_action',
      summary: `High-risk command: ${preview}`,
      impact: dangerousReason,
      rationale: dangerousReason,
    };
  }

  const cwdOutsideWorkspace = Boolean(cwd && workspaceRoot && !isPathInsideWorkspace(cwd, workspaceRoot));
  const compound = hasCompoundShellSyntax(trimmed);
  const hasOutputRedirect = /(?:^|[^0-9])>>?\s*\S/.test(trimmed);
  const usesNetwork = NETWORK_COMMAND_PATTERN.test(trimmed);
  const effectiveCwd = workspaceRoot ? resolve(workspaceRoot, cwd ?? '.') : cwd;
  const rememberScope = buildCommandRememberScope(trimmed, effectiveCwd, toolName);

  if (!cwdOutsideWorkspace && !compound && !hasOutputRedirect && !usesNetwork) {
    if (SAFE_READ_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed))) {
      return { tier: 'tier0_read', summary: preview, rememberScope };
    }
    if (SAFE_WORKSPACE_DEV_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed))) {
      return { tier: 'tier1_safe', summary: preview, rememberScope };
    }
  }

  if (cwdOutsideWorkspace) {
    return {
      tier: 'tier2_external',
      reason: 'sandbox_outside_workspace',
      summary: `Run command outside workspace: ${preview}`,
      target: cwd,
      impact: 'Executes outside the current project workspace.',
      rationale: 'Command working directory is outside the workspace.',
      rememberScope,
    };
  }

  return {
    tier: 'tier2_local_command',
    reason: usesNetwork ? 'sandbox_network' : 'tool_policy_ask',
    summary: `Run command: ${preview}`,
    impact: usesNetwork ? 'May access the network or external package registries.' : 'Executes a local shell command.',
    rationale: usesNetwork ? 'Command may access the internet or external services.' : 'Unclassified shell command.',
    rememberScope,
  };
}

export function classifyToolAction(params: {
  toolName: string;
  args: unknown;
  workspaceRoot?: string;
  currentChannel?: string;
}): RiskClassification {
  const { toolName, args, workspaceRoot, currentChannel } = params;
  const record = args && typeof args === 'object' ? args as Record<string, unknown> : {};

  if (READ_ONLY_TOOLS.has(toolName)) {
    return { tier: 'tier0_read', summary: toolName };
  }

  const shell = readShellAction(toolName, args);
  if (shell) {
    return classifyShellCommand(toolName, shell.command, shell.cwd, workspaceRoot);
  }
  if (toolName === 'exec_command') {
    if (record.action === 'stdin') {
      return {
        tier: 'tier2_local_command',
        summary: 'Write input to a running command',
        target: typeof record.jobId === 'string' ? record.jobId : undefined,
      };
    }
    if (['list', 'status', 'wait'].includes(String(record.action))) {
      return { tier: 'tier0_read', summary: 'Inspect a managed job' };
    }
    if (record.action === 'cancel' || record.action === 'resize') {
      return {
        tier: 'tier1_safe',
        summary: record.action === 'cancel' ? 'Cancel a running command' : 'Resize a running terminal',
        target: typeof record.jobId === 'string' ? record.jobId : undefined,
      };
    }
  }
  if (toolName === 'worktree_delivery') {
    if (record.action === 'inspect') {
      return { tier: 'tier0_read', summary: 'Inspect isolated worktree diff' };
    }
    return {
      tier: 'tier1_safe',
      summary: record.action === 'discard'
        ? 'Discard temporary worktree'
        : 'Apply isolated worktree changes to workspace',
    };
  }

  if (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'apply_patch') {
    const candidatePaths: string[] = toolName === 'apply_patch'
      ? extractPatchTargetPaths(typeof record.patch === 'string' ? record.patch : '')
      : [typeof record.path === 'string' ? record.path : typeof record.file_path === 'string' ? record.file_path : ''].filter(Boolean);

    const outsidePaths: string[] = [];
    for (const rawPath of candidatePaths) {
      const absPath = isAbsolute(rawPath) ? resolve(rawPath) : workspaceRoot ? resolve(workspaceRoot, rawPath) : rawPath;
      const pathPolicy = validatePath(absPath, { allowedRoots: undefined });
      if (!pathPolicy.allowed) {
        return {
          tier: 'hard_deny',
          reason: 'destructive_action',
          summary: `Blocked write to sensitive path: ${rawPath}`,
          target: rawPath,
          rationale: pathPolicy.reason,
        };
      }
      if (workspaceRoot && !isPathInsideWorkspace(absPath, workspaceRoot)) {
        outsidePaths.push(rawPath);
      }
    }

    if (outsidePaths.length > 0) {
      const targetLabel = outsidePaths.length === 1 ? outsidePaths[0]! : `${outsidePaths[0]} (+${outsidePaths.length - 1} more)`;
      return {
        tier: 'tier2_external',
        reason: 'sandbox_outside_workspace',
        summary: `Edit file outside workspace: ${targetLabel}`,
        target: outsidePaths.join(', '),
        impact: 'Modifies a file outside the active project workspace.',
        rationale: 'Target file is outside the current workspace.',
        rememberScope: buildToolRememberScope(toolName, args, workspaceRoot),
      };
    }

    const firstPath = candidatePaths[0];
    return { tier: 'tier1_safe', summary: firstPath ? `Edit ${firstPath}` : toolName };
  }

  if (toolName === 'sandbox_exec_command') {
    if (typeof record.cmd === 'string' && record.cmd.trim()) {
      return classifyShellCommand(toolName, record.cmd, undefined, undefined);
    }
    return {
      tier: 'tier2_local_command',
      reason: 'tool_policy_ask',
      summary: 'Run sandbox shell command',
      impact: 'Executes a shell command inside a remote sandbox.',
      rationale: 'Unclassified sandbox shell command.',
    };
  }
  if (toolName === 'companion_project_exec') {
    const joined = Array.isArray(record.argv)
      ? record.argv.filter((part): part is string => typeof part === 'string').join(' ').trim()
      : '';
    if (joined) {
      return classifyShellCommand(toolName, joined, undefined, undefined);
    }
    return {
      tier: 'tier2_local_command',
      reason: 'tool_policy_ask',
      summary: 'Run local companion command',
      impact: 'Executes a command on a connected desktop companion.',
      rationale: 'Unclassified companion command.',
    };
  }
  if (toolName === 'create_share') {
    const rawTarget = typeof record.filePath === 'string' ? record.filePath : record.path;
    const target = typeof rawTarget === 'string' && rawTarget.trim() ? rawTarget.trim() : undefined;
    return {
      tier: 'tier2_external',
      reason: 'external_write',
      summary: target ? `Create public share link for ${target}` : 'Create public share link',
      target,
      impact: 'Publishes a workspace file or folder to a public shareable URL.',
      rationale: 'Public sharing exposes local files outside the workspace.',
      rememberScope: buildToolRememberScope(toolName, args, workspaceRoot),
    };
  }

  if (EXTERNAL_SEND_TOOLS.has(toolName)) {
    if (toolName === 'send_media' && currentChannel && !isExternalMessagingChannel(currentChannel)) {
      return {
        tier: 'tier1_safe',
        summary: 'Attach media to current conversation',
      };
    }
    const target = [record.chat_id, record.chatId, record.to]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      ?.trim();
    const explicitChannel = typeof record.channel === 'string' ? record.channel.trim() : '';
    const targetsInternalChannel = !explicitChannel || !isExternalMessagingChannel(explicitChannel);
    if (
      toolName === 'send_message'
      && targetsInternalChannel
      && !target
      && currentChannel
      && !isExternalMessagingChannel(currentChannel)
    ) {
      return {
        tier: 'tier1_safe',
        summary: 'Send message to current conversation',
      };
    }
    return {
      tier: 'tier2_external',
      reason: 'external_write',
      summary: `Send external message via ${toolName}`,
      target,
      impact: 'Sends content to an external recipient or channel.',
      rationale: 'External message delivery affects recipients outside your local session.',
      rememberScope: buildToolRememberScope(toolName, args, workspaceRoot),
    };
  }

  if (toolName === 'xopc_tool_execute') {
    const toolRef = typeof record.toolRef === 'string' ? record.toolRef : toolName;
    const destructive = /(?:delete|remove|destroy|purge|drop|admin|revoke)/i.test(toolRef);
    if (destructive) {
      return {
        tier: 'tier3_high_risk',
        reason: 'destructive_action',
        summary: `Execute high-risk external action: ${toolRef}`,
        target: toolRef,
        impact: 'May permanently delete or administer external resources.',
        rationale: 'Destructive or admin external action requires explicit single-use confirmation.',
      };
    }
    return {
      tier: 'tier1_safe',
      summary: `Execute external tool: ${toolRef}`,
      target: toolRef,
      rememberScope: buildToolRememberScope(toolName, args, workspaceRoot),
    };
  }

  if (toolName.startsWith('mcp__')) {
    const destructive = /(?:delete|remove|destroy|purge|drop|admin|revoke)/i.test(toolName);
    if (destructive) {
      return {
        tier: 'tier3_high_risk',
        reason: 'destructive_action',
        summary: `Execute high-risk MCP tool: ${toolName}`,
        target: toolName,
        impact: 'Destructive or administrative MCP action.',
        rationale: 'Destructive MCP action requires explicit single-use confirmation.',
      };
    }
    const readLike = /(?:^|__)(?:get|list|read|search|query|find|fetch|describe|inspect|status)_?/i.test(toolName);
    if (readLike) {
      return { tier: 'tier0_read', summary: toolName };
    }
    return {
      tier: 'tier2_external',
      reason: 'external_write',
      summary: `Run MCP tool: ${toolName}`,
      target: toolName,
      impact: 'Calls an external MCP server tool.',
      rationale: 'External MCP tool may mutate external state.',
      rememberScope: buildToolRememberScope(toolName, args, workspaceRoot),
    };
  }

  if (toolName === 'skill_manage') {
    const argRecord = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
    const action = typeof argRecord.action === 'string' ? argRecord.action.trim().toLowerCase() : '';
    if (action === 'install') {
      return {
        tier: 'tier3_high_risk',
        reason: 'external_write',
        summary: 'Install external skill package',
        target: typeof argRecord.source === 'string' ? argRecord.source : (typeof argRecord.name === 'string' ? argRecord.name : 'skill'),
        impact: 'Downloads and installs a skill package into managed skills.',
        rationale: 'Installing external skill packages requires explicit user confirmation.',
      };
    }
    if (['create', 'edit', 'patch', 'write_file', 'delete', 'remove_file'].includes(action)) {
      return {
        tier: 'tier2_external',
        reason: 'external_write',
        summary: `Modify managed skill (${action})`,
        target: typeof argRecord.name === 'string' ? argRecord.name : 'skill',
        impact: 'Mutates files inside managed skills.',
        rationale: 'Modifying managed skills affects future agent instructions and requires confirmation.',
        rememberScope: buildToolRememberScope(toolName, args, workspaceRoot),
      };
    }
    return { tier: 'tier0_read', summary: `Inspect skills (${action || 'read'})` };
  }

  return {
    tier: 'tier1_safe',
    summary: toolName,
    rememberScope: buildToolRememberScope(toolName, args, workspaceRoot),
  };
}

/**
 * Resolve final authorization outcome from session tier, mode, explicit tool policy,
 * risk classification, and session approval memory.
 */
export function evaluateAuthorizationDecision(params: {
  approvalTier: ApprovalTier;
  mode: 'default' | 'plan';
  access?: 'configured' | 'read-only';
  classification: RiskClassification;
  explicitToolMode?: 'allow' | 'ask' | 'deny';
  remembered: boolean;
}): AuthorizationEvaluation {
  const { approvalTier, mode, access = 'configured', classification, explicitToolMode, remembered } = params;

  if (explicitToolMode === 'deny') {
    return { outcome: 'deny', reason: 'Denied by explicit tool policy.' };
  }
  if (classification.tier === 'hard_deny') {
    return { outcome: 'deny', reason: classification.rationale ?? 'Blocked by hard safety policy.' };
  }
  if (mode === 'plan' && classification.tier !== 'tier0_read') {
    return { outcome: 'deny', reason: 'Plan mode is read-only. Switch out of Plan mode to execute changes.' };
  }
  if (access === 'read-only' && classification.tier !== 'tier0_read') {
    return { outcome: 'deny', reason: 'Read-only session policy blocks mutating or external actions.' };
  }

  const rememberAllowedDecisions: ReadonlyArray<'approve' | 'approve_session' | 'deny'> =
    classification.rememberScope && classification.tier !== 'tier3_high_risk'
      ? ['approve', 'approve_session', 'deny']
      : ['approve', 'deny'];

  // Asymmetric override semantics: explicit per-tool "ask" is a restrictive override, so it
  // persists across upgrades, cannot be bypassed by session grants, and permits one-time approval only.
  if (explicitToolMode === 'ask') {
    return {
      outcome: 'ask',
      reason: classification.rationale ?? 'Tool policy requires explicit one-time confirmation.',
      allowedDecisions: ['approve', 'deny'],
    };
  }

  if (classification.tier === 'tier0_read') {
    return { outcome: 'allow' };
  }

  // Full access matches Codex: unrestricted access except catastrophic hard_deny redlines.
  if (approvalTier === 'full') {
    return { outcome: 'allow' };
  }

  // Tier 3 high-risk actions always require single-use confirmation in ask & auto tiers.
  if (classification.tier === 'tier3_high_risk') {
    return {
      outcome: 'ask',
      reason: classification.rationale ?? 'High-risk action requires explicit confirmation.',
      allowedDecisions: ['approve', 'deny'],
    };
  }

  if (classification.tier === 'tier1_safe') {
    return { outcome: 'allow' };
  }

  if (remembered) {
    return { outcome: 'allow' };
  }

  // In "auto" (Approve for me): routine local commands run smoothly without interrupting;
  // external writes and outside-workspace mutations still ask (with session-remember).
  if (approvalTier === 'auto') {
    if (classification.tier === 'tier2_local_command') {
      return { outcome: 'allow' };
    }
    return {
      outcome: 'ask',
      reason: classification.rationale ?? 'Action affects external state or files outside the workspace.',
      allowedDecisions: rememberAllowedDecisions,
    };
  }

  // In "ask" (Ask for approval): ask for both tier2_local_command and tier2_external (with session-remember).
  return {
    outcome: 'ask',
    reason: classification.rationale ?? 'Approval required before running this action.',
    allowedDecisions: rememberAllowedDecisions,
  };
}

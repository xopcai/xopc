import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Config } from '../../config/schema.js';
import { resolveEffectiveAgentProfileForSession } from '../../config/agent-profile.js';
import { SessionEnvironmentService } from '../../execution-environments/session-environment-service.js';
import { readProcessStdoutSync } from '../../process/run-process.js';
import { resolveAgentProfileDir } from '../agent-scope.js';
import { listWorkspaceCheckpointsSync } from '../coding/workspace-checkpoint.js';
import { prepareSafeToolEnv } from '../sandbox/sanitize-env-vars.js';

const MAX_CONTEXT_CHARS = 1800;
const DEFAULT_POST_COMPACTION_SECTIONS = ['Session Startup', 'Red Lines'];

function normalizeHeading(value: string): string {
  return value.trim().toLowerCase();
}

export function extractSections(
  content: string,
  sectionNames: string[],
  foundNames?: string[],
): string[] {
  const results: string[] = [];
  const lines = content.split('\n');

  for (const name of sectionNames) {
    let sectionLines: string[] = [];
    let inSection = false;
    let sectionLevel = 0;
    let inCodeBlock = false;

    for (const line of lines) {
      if (line.trimStart().startsWith('```')) {
        inCodeBlock = !inCodeBlock;
        if (inSection) {
          sectionLines.push(line);
        }
        continue;
      }
      if (inCodeBlock) {
        if (inSection) {
          sectionLines.push(line);
        }
        continue;
      }

      const headingMatch = line.match(/^(#{2,3})\s+(.+?)\s*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const headingText = headingMatch[2];
        if (!inSection) {
          if (normalizeHeading(headingText) === normalizeHeading(name)) {
            inSection = true;
            sectionLevel = level;
            sectionLines = [line];
          }
          continue;
        }
        if (level <= sectionLevel) {
          break;
        }
        sectionLines.push(line);
        continue;
      }

      if (inSection) {
        sectionLines.push(line);
      }
    }

    if (sectionLines.length > 0) {
      results.push(sectionLines.join('\n').trim());
      foundNames?.push(name);
    }
  }

  return results;
}

export type PostCompactionContextOptions = {
  cfg?: Config;
  agentId?: string;
  nowMs?: number;
  userTimezone?: string;
  sectionNames?: string[];
  maxContextChars?: number;
};

export function readPostCompactionContextFromAgentsMd(
  agentsMdContent: string,
  options?: PostCompactionContextOptions,
): string | null {
  const sectionNames = options?.sectionNames ?? DEFAULT_POST_COMPACTION_SECTIONS;

  if (sectionNames.length === 0) {
    return null;
  }

  const foundSectionNames: string[] = [];
  const sections = extractSections(agentsMdContent, sectionNames, foundSectionNames);
  if (sections.length === 0) {
    return null;
  }

  const displayNames = foundSectionNames.length > 0 ? foundSectionNames : sectionNames;
  const timezone =
    options?.userTimezone?.trim() ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    'UTC';
  const nowMs = options?.nowMs ?? Date.now();
  const dateStamp = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(nowMs));
  const maxContextChars = Math.max(1, options?.maxContextChars ?? MAX_CONTEXT_CHARS);

  const combined = sections.join('\n\n').replaceAll('YYYY-MM-DD', dateStamp);
  const safeContent =
    combined.length > maxContextChars
      ? `${combined.slice(0, maxContextChars)}\n...[truncated]...`
      : combined;

  const isDefaultSections =
    sectionNames.length === DEFAULT_POST_COMPACTION_SECTIONS.length &&
      sectionNames.every(
        (name, index) =>
          normalizeHeading(name) === normalizeHeading(DEFAULT_POST_COMPACTION_SECTIONS[index] ?? ''),
      );

  const prose = isDefaultSections
    ? 'Session was just compacted. The conversation summary above is a hint, NOT a substitute for your startup sequence. ' +
      'Run your Session Startup sequence — required files are already in Project Context; follow Session Startup and Red Lines before responding.'
    : `Session was just compacted. Re-read the sections injected below (${displayNames.join(', ')}) and follow your configured startup procedure before responding.`;

  const sectionLabel = isDefaultSections
    ? 'Critical rules from AGENTS.md:'
    : `Injected sections from AGENTS.md (${displayNames.join(', ')}):`;

  return (
    `[Post-compaction context refresh]\n\n${prose}\n\n${sectionLabel}\n\n${safeContent}`
  );
}

export interface CodingPostCompactionSnapshotOptions {
  workspace: string;
  checkpointIds?: readonly string[];
  failedChecks?: readonly string[];
  testIntegrityWarnings?: readonly string[];
  maxModifiedFiles?: number;
}

/**
 * Build a compact, ground-truth workspace state anchor for coding sessions after context compaction.
 * Never throws; returns null when the workspace has no notable active coding state.
 */
export function buildCodingPostCompactionSnapshot(
  options: CodingPostCompactionSnapshotOptions,
): string | null {
  const maxFiles = Math.max(1, options.maxModifiedFiles ?? 25);
  let modifiedFiles: string[] = [];
  try {
    const out = readProcessStdoutSync({
      program: 'git',
      args: ['-c', 'core.fsmonitor=false', 'status', '--short', '--untracked-files=normal'],
      cwd: options.workspace,
      env: prepareSafeToolEnv(process.env),
      timeoutMs: 3_000,
    });
    modifiedFiles = out.split(/\r?\n/).map(l => l.trimEnd()).filter(Boolean);
  } catch {
    // Non-Git workspace or git unavailable.
  }

  const lines: string[] = [];
  if (modifiedFiles.length > 0) {
    const shown = modifiedFiles.slice(0, maxFiles);
    const more = modifiedFiles.length > shown.length ? ` (+${modifiedFiles.length - shown.length} more)` : '';
    lines.push(`Modified workspace files (${modifiedFiles.length})${more}:\n${shown.map(f => `  ${f}`).join('\n')}`);
  }
  if (options.checkpointIds?.length) {
    lines.push(`Active workspace checkpoints: ${options.checkpointIds.join(', ')}`);
  }
  if (options.failedChecks?.length) {
    lines.push(`Unresolved failing checks:\n${options.failedChecks.map(c => `  - ${c}`).join('\n')}`);
  }
  if (options.testIntegrityWarnings?.length) {
    lines.push(`Test integrity alerts:\n${options.testIntegrityWarnings.map(w => `  - ${w}`).join('\n')}`);
  }

  if (lines.length === 0) return null;
  return `[Coding workspace state anchor]\n${lines.join('\n')}`;
}

export function readPostCompactionContext(params: {
  cfg?: Config;
  conversationId?: string;
  agentId?: string;
  workspace?: string;
  nowMs?: number;
  userTimezone?: string;
  sectionNames?: string[];
  maxContextChars?: number;
  checkpointIds?: readonly string[];
  failedChecks?: readonly string[];
  testIntegrityWarnings?: readonly string[];
}): string | null {
  const cfg = params.cfg;
  if (!cfg) {
    return null;
  }
  let agentId = params.agentId;
  if (!agentId && params.conversationId) {
    try {
      agentId = resolveEffectiveAgentProfileForSession(params.conversationId).agentId;
    } catch {
      return null;
    }
  }
  if (!agentId) {
    return null;
  }
  const agentsPath = join(resolveAgentProfileDir(agentId), 'AGENTS.md');
  const resolved = resolve(agentsPath);
  let base: string | null = null;
  try {
    const content = readFileSync(resolved, 'utf-8');
    base = readPostCompactionContextFromAgentsMd(content, {
      cfg,
      agentId,
      nowMs: params.nowMs,
      userTimezone: params.userTimezone,
      sectionNames: params.sectionNames,
      maxContextChars: params.maxContextChars,
    });
  } catch {
    base = null;
  }

  let workspace = params.workspace;
  if (!workspace && params.conversationId && agentId === 'coder') {
    try {
      workspace = new SessionEnvironmentService().get(params.conversationId)?.rootPath;
    } catch {
      workspace = undefined;
    }
  }
  const checkpointIds = params.checkpointIds
    ?? (workspace ? listWorkspaceCheckpointsSync(workspace).map(cp => `${cp.id} (${cp.label})`) : undefined);

  const codingAnchor = workspace && agentId === 'coder'
    ? buildCodingPostCompactionSnapshot({
        workspace,
        checkpointIds,
        failedChecks: params.failedChecks,
        testIntegrityWarnings: params.testIntegrityWarnings,
      })
    : null;

  if (!base && !codingAnchor) return null;
  return [base, codingAnchor].filter(Boolean).join('\n\n');
}

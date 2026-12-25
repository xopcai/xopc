// Safety System - Unified safety check for file operations
import { homedir } from 'node:os';
import { posix, resolve } from 'node:path';

import { containsBlockedCredentialSegment, getBlockedPaths } from '../sandbox/path-policy.js';

const SHELL_RC_FILES = new Set(['.bashrc', '.profile', '.zshrc', '.zprofile']);

function expandLeadingTilde(rawPath: string): string {
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return resolve(homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function normalizeForComparison(rawPath: string): string {
  const slashPath = rawPath.replace(/\\/g, '/');
  return slashPath.startsWith('/')
    ? posix.normalize(slashPath)
    : resolve(rawPath).replace(/\\/g, '/');
}

/**
 * Quick safety check for file operations, backed by sandbox path-policy rules.
 */
export function checkFileSafety(
  operation: 'read' | 'write' | 'delete',
  path: string,
): { allowed: boolean; message?: string } {
  const expanded = expandLeadingTilde(path);
  const normalized = normalizeForComparison(expanded);

  const blockedCredential = containsBlockedCredentialSegment(normalized);
  if (blockedCredential) {
    return {
      allowed: false,
      message: `Cannot ${operation} sensitive path (${blockedCredential}): ${path}`,
    };
  }

  const ignoreCase = process.platform === 'win32' || process.platform === 'darwin';
  const compareTarget = ignoreCase ? normalized.toLowerCase() : normalized;

  for (const blocked of getBlockedPaths()) {
    const compareBlocked = ignoreCase ? blocked.toLowerCase() : blocked;
    const prefix = compareBlocked.endsWith('/') ? compareBlocked : `${compareBlocked}/`;
    if (compareTarget === compareBlocked || compareTarget.startsWith(prefix)) {
      return {
        allowed: false,
        message: `Cannot ${operation} sensitive path: ${path}`,
      };
    }
  }

  const home = normalizeForComparison(homedir());
  const compareHome = ignoreCase ? home.toLowerCase() : home;
  for (const rc of SHELL_RC_FILES) {
    if (compareTarget === `${compareHome}/${rc}`) {
      return {
        allowed: false,
        message: `Cannot ${operation} sensitive path: ${path}`,
      };
    }
  }

  return { allowed: true };
}

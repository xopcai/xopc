import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import {
  readApprovalRemovalTargets,
  type ApprovalCommand,
  type ApprovalCommandActionKind,
} from '@xopcai/gateway-contract';

import { redactSensitiveOutput } from '../../utils/logger/redact.js';
import type { RiskClassification } from './risk-classifier.js';

const MAX_COMMAND_TEXT = 8_000;
const MAX_ACCESSED_PATHS = 8;

const NETWORK_COMMAND_RE = /\b(?:curl|wget|http|ssh|scp|rsync|sftp|nc|ncat|telnet|ftp|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|Start-BitsTransfer|git\s+(?:fetch|pull|push|clone)|pnpm\s+(?:install|add|update|up|dlx)|npm\s+(?:install|i|add|update|publish|audit)|yarn\s+(?:install|add|upgrade)|pip3?\s+install|uv\s+(?:pip|sync|add)|brew\s+(?:install|upgrade)|cargo\s+install|go\s+get|docker\s+(?:pull|push|login))\b/i;

const DELETE_COMMAND_RE = /(?:^|[;&|]\s*)(?:(?:\/usr)?\/bin\/)?(?:rm|unlink|shred|rmdir|del|erase|Remove-Item)\b|\bgit\s+clean\b|\bfind\b[^\n;|&]*\s-delete\b/i;

const WRITE_COMMAND_RE = /(?:^|[^0-9])>>?\s*\S|\b(?:Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|New-Item|Rename-Item|Clear-Content|cp|mv|mkdir|touch|tee|chmod|chown|install|truncate)\b|\bsed\s+-[a-zA-Z]*i|\bgit\s+(?:add|commit|checkout|switch|stash|merge|rebase|cherry-pick|restore|reset|mv)\b/i;

const POWERSHELL_READ_RE = /\b(?:Get-ChildItem|gci|Get-Content|gc|Select-String|sls|Test-Path|Get-Item|gi|Get-ItemProperty|Measure-Object|Where-Object|ForEach-Object|Select-Object|Sort-Object|Format-Table|Format-List|Write-Output|Get-Date|Get-Location)\b/i;

const UNIX_READ_RE = /(?:^|[;&|]\s*)(?:ls|dir|pwd|whoami|uname|date|which|type|echo|printf|wc|stat|file|basename|dirname|realpath|cat|head|tail|less|more|grep|egrep|fgrep|rg|cut|tr|diff|sort|uniq|awk|find|git\s+(?:status|diff|log|show|rev-parse|ls-files|remote\s+-v|config\s+--get|describe|shortlog))\b/i;

const IGNORED_UNIX_PATH_PREFIXES = ['/bin/', '/usr/bin/', '/usr/local/bin/', '/sbin/', '/usr/sbin/', '/dev/null'];

function normalizeWinPath(raw: string): string {
  return raw.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function isWindowsStylePath(raw: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(raw);
}

function isPathInsideRoot(targetPath: string, workspaceRoot?: string): boolean {
  if (!workspaceRoot) return true;
  if (targetPath === '~' || targetPath.startsWith('~/')) {
    const expanded = resolve(homedir(), targetPath.slice(2));
    return isPathInsideRoot(expanded, workspaceRoot);
  }
  if (isWindowsStylePath(targetPath) || isWindowsStylePath(workspaceRoot)) {
    if (!isWindowsStylePath(targetPath) || !isWindowsStylePath(workspaceRoot)) {
      return false;
    }
    const normTarget = normalizeWinPath(targetPath);
    const normRoot = normalizeWinPath(workspaceRoot);
    return normTarget === normRoot || normTarget.startsWith(`${normRoot}\\`);
  }
  const resolvedTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(workspaceRoot, targetPath);
  const resolvedRoot = resolve(workspaceRoot);
  const rel = relative(resolvedRoot, resolvedTarget);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function cleanExtractedPath(raw: string): string {
  return raw.trim().replace(/[),;:'"`]+$/, '');
}

/**
 * Extract absolute filesystem paths (Windows and POSIX) referenced inside a shell command.
 * Ignores URLs and standard Unix binary paths so only meaningful user/system paths remain.
 */
export function extractCommandPaths(command: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const cleaned = cleanExtractedPath(candidate);
    if (!cleaned || cleaned.length > 500) return;
    if (IGNORED_UNIX_PATH_PREFIXES.some(prefix => cleaned === prefix.replace(/\/$/, '') || cleaned.startsWith(prefix))) {
      return;
    }
    const key = isWindowsStylePath(cleaned) ? normalizeWinPath(cleaned) : cleaned;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(cleaned);
  };

  // Windows quoted or unquoted paths (e.g. 'C:\Users\Administrator\Downloads' or C:\foo\bar)
  const winQuoted = /['"]([a-zA-Z]:\\[^'"\r\n]+)['"]/g;
  for (const match of command.matchAll(winQuoted)) {
    add(match[1]!);
  }
  const winBare = /(?:^|[\s=,(])([a-zA-Z]:\\[^\s'"`),;|\r\n]+)/g;
  for (const match of command.matchAll(winBare)) {
    add(match[1]!);
  }

  // POSIX home/absolute paths (avoid matching URLs like https://... or PowerShell switches)
  const posixQuoted = /['"]((?:~\/|\/[a-zA-Z0-9._-]+)[^'"\r\n]*)['"]/g;
  for (const match of command.matchAll(posixQuoted)) {
    const val = match[1]!;
    if (!val.includes('://')) add(val);
  }
  const posixBare = /(?:^|[\s=(])((?:~\/|\/[a-zA-Z0-9._-]+\/)[^\s'"`),;|\r\n]*)/g;
  for (const match of command.matchAll(posixBare)) {
    const val = match[1]!;
    if (!val.includes('://')) add(val);
  }

  return found.slice(0, MAX_ACCESSED_PATHS);
}

export function detectCommandShell(command: string): string {
  const trimmed = command.trim();
  if (/^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b/i.test(trimmed) || POWERSHELL_READ_RE.test(trimmed) || /\bRemove-Item\b/i.test(trimmed)) {
    return 'PowerShell';
  }
  if (/^cmd(?:\.exe)?\s+\/[ck]\b/i.test(trimmed)) {
    return 'cmd';
  }
  return 'Shell';
}

export function classifyCommandActionKind(command: string, removalTargets?: string[]): ApprovalCommandActionKind {
  const trimmed = command.trim();
  if (removalTargets !== undefined || DELETE_COMMAND_RE.test(trimmed)) {
    return 'delete';
  }
  if (NETWORK_COMMAND_RE.test(trimmed)) {
    return 'network';
  }
  if (WRITE_COMMAND_RE.test(trimmed)) {
    return 'write';
  }
  // Inline code interpreters (node -e, python -c, bash -c) are generic execution unless clearly read-only PowerShell.
  if (/\b(?:node|bun|deno)\s+(?:-e|--eval)\b|\b(?:python3?|perl|ruby|php)\s+-[a-zA-Z]*[ce]\b/i.test(trimmed)) {
    return 'exec';
  }
  if (POWERSHELL_READ_RE.test(trimmed) && !/\b(?:Start-Process|Invoke-Expression|iex|Stop-Process|Set-ExecutionPolicy|New-Service|reg\s+add)\b/i.test(trimmed)) {
    return 'read';
  }
  if (UNIX_READ_RE.test(trimmed) && !/\b(?:find\b[^\n;|&]*\s-(?:exec|execdir|ok|okdir)\b|xargs\b)/i.test(trimmed)) {
    return 'read';
  }
  return 'exec';
}

export function buildApprovalCommandPresentation(params: {
  command: string;
  cwd?: string;
  workspaceRoot?: string;
  classification?: RiskClassification;
  reviewerSummary?: string;
}): ApprovalCommand {
  const rawTrimmed = params.command.trim();
  const redactedText = redactSensitiveOutput(rawTrimmed);
  const removalTargets = readApprovalRemovalTargets(redactedText);
  const actionKind = classifyCommandActionKind(redactedText, removalTargets);
  const shell = detectCommandShell(redactedText);

  const effectiveDirectory = params.workspaceRoot
    ? (params.cwd && isWindowsStylePath(params.cwd)
        ? params.cwd
        : resolve(params.workspaceRoot, params.cwd ?? '.'))
    : params.cwd;
  const directory = effectiveDirectory ? redactSensitiveOutput(effectiveDirectory) : undefined;

  const extractedPaths = extractCommandPaths(redactedText);
  const outsidePaths = params.workspaceRoot
    ? extractedPaths.filter(path => !isPathInsideRoot(path, params.workspaceRoot))
    : [];
  const cwdOutside = Boolean(
    params.cwd && params.workspaceRoot && !isPathInsideRoot(params.cwd, params.workspaceRoot),
  );
  const outsideWorkspace =
    params.classification?.reason === 'sandbox_outside_workspace'
    || cwdOutside
    || outsidePaths.length > 0;
  const mayAccessNetwork =
    params.classification?.reason === 'sandbox_network'
    || actionKind === 'network'
    || NETWORK_COMMAND_RE.test(redactedText);

  const accessedPaths = (outsidePaths.length > 0 ? outsidePaths : extractedPaths)
    .map(path => redactSensitiveOutput(path))
    .slice(0, MAX_ACCESSED_PATHS);

  const summary = params.reviewerSummary?.trim()
    ? redactSensitiveOutput(params.reviewerSummary.trim()).slice(0, 500)
    : undefined;

  return {
    text: redactedText.slice(0, MAX_COMMAND_TEXT),
    ...(directory && directory.length <= 2_000 ? { workingDirectory: directory } : {}),
    ...(redactedText.length > MAX_COMMAND_TEXT ? { truncated: true } : {}),
    ...(removalTargets !== undefined ? { removalTargets } : {}),
    ...(mayAccessNetwork ? { mayAccessNetwork: true } : {}),
    ...(outsideWorkspace ? { outsideWorkspace: true } : {}),
    actionKind,
    shell,
    ...(summary ? { summary } : {}),
    ...(accessedPaths.length > 0 ? { accessedPaths } : {}),
  };
}

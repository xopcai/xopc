import { useEffect, useMemo, useState } from 'react';

import {
  fetchAgentRuntimeModelsCached,
  getCachedExternalRuntimeCommandsSync,
  subscribeExternalRuntimeModels,
} from '@/features/chat/api/registry-api';
import type { ExternalRuntimeCommand } from '@/features/settings/types/agent-gateway';

export interface ExternalWireToken {
  name: string;
  kind: 'skill' | 'command';
}

export const EMPTY_EXTERNAL_WIRE_TOKENS: readonly ExternalWireToken[] = [];

const HORIZONTAL_WS_ONLY_RE = /^[ \t\f\v\u00a0]*$/;

export function normalizeExternalWireTokens(
  tokens: ReadonlyArray<ExternalWireToken> | undefined,
): readonly ExternalWireToken[] {
  if (!tokens?.length) return EMPTY_EXTERNAL_WIRE_TOKENS;
  const seen = new Set<string>();
  const out: ExternalWireToken[] = [];
  for (const token of tokens) {
    const name = token.name.trim().replace(/^\/+/, '');
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, kind: token.kind });
  }
  if (out.length === 0) return EMPTY_EXTERNAL_WIRE_TOKENS;
  out.sort((a, b) => b.name.length - a.name.length);
  return out;
}

export function externalWireTokensFromCommands(
  commands: ReadonlyArray<ExternalRuntimeCommand> | undefined,
  forceKind?: 'skill' | 'command',
): readonly ExternalWireToken[] {
  if (!commands?.length) return EMPTY_EXTERNAL_WIRE_TOKENS;
  return normalizeExternalWireTokens(
    commands.map((cmd) => ({
      name: cmd.name,
      kind: forceKind ?? (cmd.source === 'skill' ? 'skill' : 'command'),
    })),
  );
}

function isLeadingPosition(wire: string, index: number, ignoreChar?: string): boolean {
  if (index === 0) return true;
  const prefix = ignoreChar ? wire.slice(0, index).replaceAll(ignoreChar, '') : wire.slice(0, index);
  return prefix.trim().length === 0;
}

function externalTokenBoundaryOk(rest: string, endExclusive: number, ignoreChar?: string): boolean {
  if (endExclusive >= rest.length) return true;
  const ch = rest[endExclusive];
  if (ignoreChar && ch === ignoreChar) return true;
  return !/[a-zA-Z0-9_.:/-]/.test(ch);
}

/**
 * Match a leading `/<name>` token advertised by an external agent runtime (Antigravity, Codex,
 * Claude Code). External runtimes only interpret slash skills/commands at the start of a prompt,
 * so mid-sentence occurrences are left as plain text.
 */
export function tryExternalWireTokenAt(
  wire: string,
  index: number,
  tokens: ReadonlyArray<ExternalWireToken> | undefined,
  options?: { allowSkill?: boolean; allowCommand?: boolean; ignoreChar?: string },
): { len: number; matchedName: string; kind: 'skill' | 'command' } | null {
  if (!tokens?.length || wire[index] !== '/') return null;
  if (!isLeadingPosition(wire, index, options?.ignoreChar)) return null;
  const rest = wire.slice(index);
  if (rest.startsWith('/skill:')) return null;

  const allowSkill = options?.allowSkill ?? true;
  const allowCommand = options?.allowCommand ?? true;
  const restLower = rest.toLowerCase();

  for (const token of tokens) {
    if (token.kind === 'skill' && !allowSkill) continue;
    if (token.kind === 'command' && !allowCommand) continue;
    const prefixed = `/${token.name}`;
    if (!restLower.startsWith(prefixed.toLowerCase())) continue;
    if (!externalTokenBoundaryOk(rest, prefixed.length, options?.ignoreChar)) continue;
    return {
      len: prefixed.length,
      matchedName: rest.slice(1, prefixed.length),
      kind: token.kind,
    };
  }
  return null;
}

export function findLeadingExternalWireTokenRange(
  wire: string,
  tokens: ReadonlyArray<ExternalWireToken> | undefined,
  options?: { allowSkill?: boolean; allowCommand?: boolean; ignoreChar?: string },
): { start: number; end: number; name: string; kind: 'skill' | 'command' } | null {
  if (!tokens?.length) return null;
  let start = 0;
  while (start < wire.length) {
    const ch = wire[start];
    if (ch === options?.ignoreChar || /\s/.test(ch)) {
      start += 1;
      continue;
    }
    break;
  }
  if (start >= wire.length || wire[start] !== '/') return null;
  const hit = tryExternalWireTokenAt(wire, start, tokens, options);
  if (!hit) return null;
  return {
    start,
    end: start + hit.len,
    name: hit.matchedName,
    kind: hit.kind,
  };
}

export function externalWireTokenPlainSuffixAtEnd(
  head: string,
  tokens: ReadonlyArray<ExternalWireToken> | undefined,
  options?: { allowSkill?: boolean; allowCommand?: boolean },
): { tokenStart: number } | null {
  const hit = findLeadingExternalWireTokenRange(head, tokens, options);
  if (!hit || hit.end !== head.length) return null;
  return { tokenStart: hit.start };
}

export function externalWireTokenEowSuffixAtEnd(
  head: string,
  tokens: ReadonlyArray<ExternalWireToken> | undefined,
  options?: { allowSkill?: boolean; allowCommand?: boolean },
): { tokenStart: number } | null {
  const hit = findLeadingExternalWireTokenRange(head, tokens, options);
  if (!hit) return null;
  if (!HORIZONTAL_WS_ONLY_RE.test(head.slice(hit.end))) return null;
  return { tokenStart: hit.start };
}

/**
 * Subscribe to the active external agent's cached runtime commands/skills so the composer and
 * user message bubbles can render leading `/<name>` tokens as pills without leaking them into
 * native agents' slash command index.
 */
export function useExternalWireTokens(
  externalAgentId?: string | null,
  options?: { forceKind?: 'skill' | 'command'; fetchIfMissing?: boolean },
): readonly ExternalWireToken[] {
  const normalizedId = externalAgentId?.trim() || undefined;
  const forceKind = options?.forceKind;
  const fetchIfMissing = options?.fetchIfMissing ?? true;
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!normalizedId) return;
    const unsubscribe = subscribeExternalRuntimeModels(normalizedId, () => {
      setVersion((v) => v + 1);
    });
    if (fetchIfMissing && !getCachedExternalRuntimeCommandsSync(normalizedId)) {
      void fetchAgentRuntimeModelsCached(normalizedId).catch(() => undefined);
    }
    return unsubscribe;
  }, [normalizedId, fetchIfMissing]);

  const commands = normalizedId ? getCachedExternalRuntimeCommandsSync(normalizedId) : undefined;
  return useMemo(
    () => {
      void version;
      return externalWireTokensFromCommands(commands, forceKind);
    },
    [commands, forceKind, version],
  );
}

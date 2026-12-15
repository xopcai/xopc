import { EXTERNAL_AGENT_KINDS, type ExternalAgentKind } from '../../agent-config/schema.js';

export const XOPC_RUNTIME_AVATAR_PREFIX = 'xopc:runtime:';

/** Default brand avatar reference for an external coding runtime agent. */
export function externalRuntimeDefaultAvatar(kind: ExternalAgentKind): string {
  return `${XOPC_RUNTIME_AVATAR_PREFIX}${kind}`;
}

/** Parse a `xopc:runtime:<kind>` avatar reference if it matches a known external runtime. */
export function parseExternalRuntimeAvatar(reference?: string | null): ExternalAgentKind | undefined {
  const trimmed = reference?.trim() ?? '';
  if (!trimmed.startsWith(XOPC_RUNTIME_AVATAR_PREFIX)) return undefined;
  const candidate = trimmed.slice(XOPC_RUNTIME_AVATAR_PREFIX.length);
  return (EXTERNAL_AGENT_KINDS as readonly string[]).includes(candidate)
    ? (candidate as ExternalAgentKind)
    : undefined;
}

export { renderExternalRuntimeAvatarAtlasSvg, renderExternalRuntimeAvatarSvg } from './avatar-artwork.js';

import { signedHttpRequest } from './requestProof';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { gatewaySession } from './gatewaySession';

const AVATAR_LIMIT: number = 512 * 1024;
const AVATAR_CACHE_MAX: number = 96;
const avatarCache: Map<string, string> = new Map<string, string>();
const verifiedTokens: Map<string, string> = new Map<string, string>();
const keyEpochs: Map<string, number> = new Map<string, number>();
const pendingAvatars: Map<string, Promise<string>> = new Map<string, Promise<string>>();
let clearEpoch: number = 0;

@ObservedV2
export class XopcAssistantAvatarStore {
  @Trace version: number = 0;

  bump(): void {
    this.version++;
  }
}

export const assistantAvatarStore: XopcAssistantAvatarStore = new XopcAssistantAvatarStore();

export function currentAssistantAvatarScope(): string {
  const gatewayId = gatewaySession.currentProfile()?.gatewayId ?? '';
  if (gatewayId) return gatewayId;
  try {
    return gatewaySession.activeOrigin();
  } catch (_) {
    return '';
  }
}

function avatarCacheKey(scope: string, agentId: string, reference: string | undefined): string {
  const mode = reference === undefined ? 'assistant' : 'configured:' + reference.trim();
  return scope + '|' + agentId + '|' + mode;
}

function avatarMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
    && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70
    && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return 'image/webp';
  return '';
}

export function cachedAssistantAvatar(agentId: string, reference: string | undefined = undefined): string {
  if (!agentId) return '';
  const scope = currentAssistantAvatarScope();
  if (!scope) return '';
  return avatarCache.get(avatarCacheKey(scope, agentId, reference)) ?? '';
}

export function isAssistantAvatarVerified(
  agentId: string,
  token: string,
  reference: string | undefined = undefined,
): boolean {
  if (!agentId || !token) return false;
  const scope = currentAssistantAvatarScope();
  if (!scope) return false;
  const key = avatarCacheKey(scope, agentId, reference);
  return avatarCache.has(key) && verifiedTokens.get(key) === token;
}

export function storeAssistantAvatarCache(agentId: string, dataUri: string, revision: number = 0): void {
  if (!agentId || !dataUri) return;
  const scope = currentAssistantAvatarScope();
  if (!scope) return;
  if (avatarCache.size >= AVATAR_CACHE_MAX) {
    avatarCache.clear();
    verifiedTokens.clear();
  }
  const assistantKey = avatarCacheKey(scope, agentId, undefined);
  keyEpochs.set(assistantKey, (keyEpochs.get(assistantKey) ?? 0) + 1);
  pendingAvatars.delete(assistantKey);
  avatarCache.set(assistantKey, dataUri);
  verifiedTokens.set(assistantKey, 'rev:' + String(revision));
  const configuredKey = avatarCacheKey(scope, agentId, 'xopc:custom');
  keyEpochs.set(configuredKey, (keyEpochs.get(configuredKey) ?? 0) + 1);
  pendingAvatars.delete(configuredKey);
  avatarCache.set(configuredKey, dataUri);
  verifiedTokens.set(configuredKey, 'ref:xopc:custom');
  assistantAvatarStore.bump();
}

export function clearAssistantAvatarCache(): void {
  clearEpoch++;
  avatarCache.clear();
  verifiedTokens.clear();
  keyEpochs.clear();
  pendingAvatars.clear();
  assistantAvatarStore.bump();
}

export function hasAssistantAvatarCache(): boolean {
  return avatarCache.size > 0;
}

export async function fetchAssistantAvatar(
  agentId: string,
  reference: string | undefined = undefined,
  verificationToken: string = '',
): Promise<string> {
  if (!agentId) return '';
  const revision = gatewaySession.connectionRevision();
  const auth = await gatewaySession.transferAuth();
  gatewaySession.assertConnection(revision);
  const scope = currentAssistantAvatarScope() || auth.origin;
  const cacheKey = avatarCacheKey(scope, agentId, reference);
  const inFlight = pendingAvatars.get(cacheKey);
  if (inFlight) return inFlight;

  const capturedClearEpoch = clearEpoch;
  const capturedKeyEpoch = keyEpochs.get(cacheKey) ?? 0;
  const task = (async (): Promise<string> => {
    const request = http.createHttp();
    const headers: Record<string, string> = {};
    if (!reference?.startsWith('https://')) headers['Authorization'] = 'Bearer ' + auth.token;
    try {
      const response = await signedHttpRequest(
        request,
        reference?.startsWith('https://')
          ? reference
          : auth.origin + '/api/agents/' + encodeURIComponent(agentId) + '/avatar' + (reference !== undefined ? '?resolve=1' : ''),
        {
          method: http.RequestMethod.GET,
          header: headers,
          expectDataType: http.HttpDataType.ARRAY_BUFFER,
          maxRedirects: 0,
          maxLimit: AVATAR_LIMIT,
          connectTimeout: 8000,
          readTimeout: 30000,
          usingCache: false
        },
      );
      gatewaySession.assertConnection(revision);
      if (clearEpoch !== capturedClearEpoch || (keyEpochs.get(cacheKey) ?? 0) !== capturedKeyEpoch) {
        return avatarCache.get(cacheKey) ?? '';
      }
      if (response.responseCode !== 200 || !(response.result instanceof ArrayBuffer)
        || response.result.byteLength === 0 || response.result.byteLength > AVATAR_LIMIT) return '';
      const bytes = new Uint8Array(response.result);
      const mime = avatarMime(bytes);
      const dataUri = mime ? 'data:' + mime + ';base64,' + new util.Base64Helper().encodeToStringSync(bytes) : '';
      if (dataUri) {
        if (avatarCache.size >= AVATAR_CACHE_MAX) {
          avatarCache.clear();
          verifiedTokens.clear();
        }
        avatarCache.set(cacheKey, dataUri);
        if (verificationToken) verifiedTokens.set(cacheKey, verificationToken);
        assistantAvatarStore.bump();
      }
      return dataUri;
    } finally { request.destroy(); }
  })();

  pendingAvatars.set(cacheKey, task);
  try {
    return await task;
  } finally {
    if (pendingAvatars.get(cacheKey) === task) pendingAvatars.delete(cacheKey);
  }
}

import { common } from '@kit.AbilityKit';
import { uniformTypeDescriptor as utd } from '@kit.ArkData';
import { systemShare } from '@kit.ShareKit';
import { UIContext } from '@kit.ArkUI';
import { xopcToast } from '../common/dialogActions';
import { XopcHistoryMedia } from '../model/chat';
import { gatewaySession } from './gatewaySession';
import { XopcShareResult } from '../model/share';

export type XopcShareReachability = 'public' | 'tailnet' | 'lan' | 'local-only';

export interface XopcShareSpaceVersion { itemId: string; versionId: string; }

export interface XopcShareRequest {
  spaceVersion?: XopcShareSpaceVersion;
  thumbnail?: boolean;
  fileId?: string;
  path?: string;
  conversationId?: string;
  audience: string;
  mode?: string;
}

export interface XopcSharePayload { share: XopcShareResult; }
interface XopcShareEnvelope { ok: boolean; payload?: XopcSharePayload; }

export function chatMediaShareRequest(file: XopcHistoryMedia, conversationId: string): XopcShareRequest | undefined {
  const explicitId = file.fileId?.trim() || '';
  let uriId = '';
  if (!explicitId && file.uri.startsWith('xopc-file:')) {
    try { uriId = decodeURIComponent(file.uri.slice(10)).trim(); } catch (_) { return undefined; }
  }
  const fileId = explicitId || uriId;
  if (fileId) return { fileId, conversationId: conversationId || undefined, audience: 'friend' };
  const path = file.workspaceRelativePath?.trim() || '';
  if (path && conversationId) return { path, conversationId, audience: 'friend' };
  return undefined;
}

export async function createManagedShare(request: XopcShareRequest): Promise<XopcSharePayload> {
  const result = JSON.parse(await gatewaySession.request('/api/shares/auto', 'POST', JSON.stringify(request))) as XopcShareEnvelope;
  const payload = result.payload;
  if (!result.ok || !payload?.share?.id || !/^https?:\/\//i.test(payload.share.shareUrl)
    || !['public', 'tailnet', 'lan', 'local-only'].includes(payload.share.reachability)) throw new Error('INVALID_SHARE_RESPONSE');
  return payload;
}

export async function createChatMediaShare(file: XopcHistoryMedia, conversationId: string): Promise<XopcSharePayload> {
  const request = chatMediaShareRequest(file, conversationId);
  if (!request) throw new Error('SHARE_SOURCE_UNAVAILABLE');
  return createManagedShare(request);
}

export function shareReachabilityText(share: XopcShareResult, chinese: boolean): string {
  const status = share.reachability === 'public' ? (chinese ? '公网可访问' : 'Publicly reachable')
    : share.reachability === 'tailnet' ? (chinese ? '仅 Tailscale 私有网络可访问' : 'Reachable on Tailscale private network')
      : share.reachability === 'lan' ? (chinese ? '仅同一局域网可访问' : 'Reachable on the same LAN')
        : (chinese ? '目前仅本机可访问' : 'Currently local to your computer');
  return status + (share.reachabilityHint ? '\n' + share.reachabilityHint : '');
}

export async function shareChatLink(context: common.UIAbilityContext, share: XopcShareResult): Promise<void> {
  const title = share.title.trim() || 'xopc';
  const content = title + '\n' + share.shareUrl;
  await sharePlainText(context, content, title);
}

export async function shareSelectedChatText(ui: UIContext, content: string): Promise<void> {
  const context = ui.getHostContext() as common.UIAbilityContext | undefined;
  if (!context || !content) return;
  try {
    await sharePlainText(context, content, 'xopc');
  } catch (_) {
    xopcToast(ui, $r('app.string.chat_share_failed'));
  }
}

async function sharePlainText(context: common.UIAbilityContext, content: string, title: string): Promise<void> {
  if (content.length * 3 > 190000) throw new Error('SHARE_TOO_LARGE');
  const data = new systemShare.SharedData({ utd: utd.UniformDataType.PLAIN_TEXT, content, title });
  await new systemShare.ShareController(data).show(context,
    { selectionMode: systemShare.SelectionMode.SINGLE, previewMode: systemShare.SharePreviewMode.DEFAULT });
}

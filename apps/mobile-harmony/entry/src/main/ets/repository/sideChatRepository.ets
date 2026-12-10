import { XopcMessage } from '../model/chat';
import { XopcClarificationCommand } from '../model/clarification';
import { XopcInputAttachment } from '../model/sessionCommand';
import {
  XopcSideChatConfigPatch,
  XopcSideChatInputResponse,
  XopcSideChatInputResult,
  XopcSideChatListResponse,
  XopcSideChatMessagesResponse,
  XopcSideChatPromoteResult,
  XopcSideChatSelection,
  XopcSideChatView,
  XopcSideChatViewResponse,
} from '../model/sideChat';
import { gatewaySession } from '../service/gatewaySession';
import { appSettings } from '../service/settings';

const CLIENT_HEADER: string = 'x-xopc-client-instance-id';

interface XopcSideChatCreatePayload {
  clientInstanceId: string;
  selections?: XopcSideChatSelection[];
  agentId?: string;
  modelRef?: string;
  thinkingLevel?: string;
  serviceTier?: string | null;
}

interface XopcSideChatInputPayload {
  clientInstanceId: string;
  content: string;
  attachments?: XopcInputAttachment[];
  delivery?: 'next' | 'steer';
  clientMessageId?: string;
}

interface XopcSideChatAbortPayload {
  clientInstanceId: string;
  runId?: string;
}

export class XopcSideChatRepository {
  clientInstanceId(): string {
    const gatewayId = gatewaySession.currentProfile()?.gatewayId || 'default';
    return appSettings.sideChatClientInstanceId(gatewayId);
  }

  private headers(): Record<string, string> {
    const result: Record<string, string> = {};
    result[CLIENT_HEADER] = this.clientInstanceId();
    return result;
  }

  async list(parentConversationId?: string): Promise<XopcSideChatListResponse> {
    const query = parentConversationId
      ? '?parentConversationId=' + encodeURIComponent(parentConversationId)
      : '';
    const raw = await gatewaySession.request('/api/side-chats' + query, 'GET', '', '', this.headers());
    return JSON.parse(raw) as XopcSideChatListResponse;
  }

  async create(
    parentConversationId: string,
    selections?: XopcSideChatSelection[],
    config?: XopcSideChatConfigPatch,
  ): Promise<XopcSideChatView> {
    const body: XopcSideChatCreatePayload = {
      clientInstanceId: this.clientInstanceId(),
      selections: selections && selections.length > 0 ? selections : undefined,
      agentId: config?.agentId,
      modelRef: config?.modelRef,
      thinkingLevel: config?.thinkingLevel,
      serviceTier: config?.serviceTier,
    };
    const path = '/api/sessions/' + encodeURIComponent(parentConversationId) + '/side-chats';
    const raw = await gatewaySession.request(path, 'POST', JSON.stringify(body), '', this.headers());
    return (JSON.parse(raw) as XopcSideChatViewResponse).sideChat;
  }

  async get(sideChatId: string): Promise<XopcSideChatView> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId);
    const raw = await gatewaySession.request(path, 'GET', '', '', this.headers());
    return (JSON.parse(raw) as XopcSideChatViewResponse).sideChat;
  }

  async getMessages(sideChatId: string): Promise<XopcMessage[]> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/messages';
    const raw = await gatewaySession.request(path, 'GET', '', '', this.headers());
    return (JSON.parse(raw) as XopcSideChatMessagesResponse).messages || [];
  }

  async patchConfig(sideChatId: string, patch: XopcSideChatConfigPatch): Promise<XopcSideChatView> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/config';
    const raw = await gatewaySession.request(path, 'PATCH', JSON.stringify(patch), '', this.headers());
    return (JSON.parse(raw) as XopcSideChatViewResponse).sideChat;
  }

  async heartbeat(sideChatId: string): Promise<XopcSideChatView> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/heartbeat';
    const raw = await gatewaySession.request(path, 'POST', '{}', '', this.headers());
    return (JSON.parse(raw) as XopcSideChatViewResponse).sideChat;
  }

  async extend(sideChatId: string): Promise<XopcSideChatView> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/extend';
    const raw = await gatewaySession.request(path, 'POST', '{}', '', this.headers());
    return (JSON.parse(raw) as XopcSideChatViewResponse).sideChat;
  }

  async sendInput(
    sideChatId: string,
    content: string,
    attachments?: XopcInputAttachment[],
    delivery?: 'next' | 'steer',
    clientMessageId?: string,
  ): Promise<XopcSideChatInputResult> {
    const body: XopcSideChatInputPayload = {
      clientInstanceId: this.clientInstanceId(),
      content,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
      delivery,
      clientMessageId,
    };
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/inputs';
    const raw = await gatewaySession.request(path, 'POST', JSON.stringify(body), '', this.headers());
    const parsed = JSON.parse(raw) as XopcSideChatInputResponse;
    return {
      runId: parsed.payload.runId,
      delivery: parsed.payload.delivery || 'next',
    };
  }

  async abort(sideChatId: string, runId?: string): Promise<void> {
    const body: XopcSideChatAbortPayload = {
      clientInstanceId: this.clientInstanceId(),
      runId,
    };
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/abort';
    await gatewaySession.request(path, 'POST', JSON.stringify(body), '', this.headers());
  }

  async answerClarification(sideChatId: string, requestId: string, submission: XopcClarificationCommand): Promise<void> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/clarify/' + encodeURIComponent(requestId);
    await gatewaySession.request(path, 'POST', JSON.stringify(submission), '', this.headers());
  }

  async promote(sideChatId: string): Promise<XopcSideChatPromoteResult> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId) + '/promote';
    const raw = await gatewaySession.request(path, 'POST', '{}', '', this.headers());
    return JSON.parse(raw) as XopcSideChatPromoteResult;
  }

  async dispose(sideChatId: string): Promise<void> {
    const path = '/api/side-chats/' + encodeURIComponent(sideChatId);
    await gatewaySession.request(path, 'DELETE', '', '', this.headers());
  }
}

export const sideChatRepository: XopcSideChatRepository = new XopcSideChatRepository();

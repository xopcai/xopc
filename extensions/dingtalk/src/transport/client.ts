import { extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  ChannelConnectionRejectedError,
  postJson,
  ProviderHttpError,
  record,
  string,
} from '@xopcai/xopc/channels/enterprise/socket.js';
import type { EnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';
import { formatDingTalkOutboundMessages } from '@xopcai/xopc/channels/enterprise/format.js';

export const DINGTALK_OAPI = 'https://oapi.dingtalk.com';
export const DINGTALK_API = 'https://api.dingtalk.com/v1.0';
export const DINGTALK_REGISTRATION_BASE = 'https://oapi.dingtalk.com/app/registration';
export const DINGTALK_BOT_TOPIC = '/v1.0/im/bot/messages/get';

const DINGTALK_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/bmp']);

class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(task);
    const tail = run.finally(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    this.tails.set(key, tail);
    return run;
  }
}

export const dingtalkSendQueue = new KeyedQueue();

export class DingTalkClient {
  private token?: { value: string; expiresAt: number };
  private tokenRequest?: Promise<string>;

  constructor(
    readonly clientId: string,
    readonly clientSecret: string,
  ) {}

  async getAccessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    this.tokenRequest ??= postJson(`${DINGTALK_API}/oauth2/accessToken`, {
      appKey: this.clientId,
      appSecret: this.clientSecret,
    })
      .then((data) => {
        const res = record(data);
        const value = string(res.accessToken);
        if (!value) throw new Error('DingTalk did not issue an access token');
        this.token = { value, expiresAt: Date.now() + (Number(res.expireIn) || 0) * 1000 };
        return value;
      })
      .finally(() => {
        this.tokenRequest = undefined;
      });
    return this.tokenRequest;
  }

  async openStreamEndpoint(signal?: AbortSignal): Promise<string> {
    const result = record(
      await postJson(
        `${DINGTALK_API}/gateway/connections/open`,
        {
          clientId: this.clientId,
          clientSecret: this.clientSecret,
          ua: 'xopc',
          subscriptions: [{ type: 'CALLBACK', topic: DINGTALK_BOT_TOPIC }],
        },
        signal,
      ).catch((error) => {
        if (error instanceof ProviderHttpError && error.status === 400) {
          throw new ChannelConnectionRejectedError(
            'connection_rejected',
            'DingTalk rejected the Stream connection request (HTTP 400)',
          );
        }
        throw error;
      }),
    );
    const endpoint = new URL(string(result.endpoint));
    const ticket = string(result.ticket);
    if (endpoint.protocol !== 'wss:' || !ticket) throw new Error('Invalid DingTalk Stream endpoint');
    endpoint.searchParams.set('ticket', ticket);
    return endpoint.href;
  }

  async apiPost(path: string, body: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt <= 2; attempt += 1) {
      const accessToken = await this.getAccessToken();
      try {
        return record(
          await postJson(`${DINGTALK_API}${path}`, body, signal, {
            'x-acs-dingtalk-access-token': accessToken,
          }),
        );
      } catch (err) {
        if (err instanceof ProviderHttpError && err.status === 429 && attempt < 2) {
          await delay(1000 * (attempt + 1), undefined, { signal });
          continue;
        }
        throw err;
      }
    }
    throw new Error(`DingTalk ${path} exhausted retries`);
  }

  async apiPut(path: string, body: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const accessToken = await this.getAccessToken();
    const response = await fetch(`${DINGTALK_API}${path}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        'x-acs-dingtalk-access-token': accessToken,
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new ProviderHttpError(response.status);
    }
    return record(await response.json());
  }

  async sendRobotMessage(target: string, group: boolean, msgKey: string, msgParam: object): Promise<string> {
    const route = group ? '/robot/groupMessages/send' : '/robot/oToMessages/batchSend';
    return dingtalkSendQueue.enqueue(`${group ? 'g' : 'u'}:${target}`, async () => {
      const response = await this.apiPost(route, {
        robotCode: this.clientId,
        ...(group ? { openConversationId: target } : { userIds: [target] }),
        msgKey,
        msgParam: JSON.stringify(msgParam),
      });
      const id = string(response.processQueryKey);
      if (!id) throw new Error('DingTalk did not confirm message delivery');
      return id;
    });
  }

  async sendMarkdownMessages(target: string, group: boolean, text: string, chunkLimit = 3800): Promise<string> {
    const payloads = formatDingTalkOutboundMessages(text, chunkLimit);
    if (payloads.length === 0) {
      return this.sendRobotMessage(target, group, 'sampleText', { content: text });
    }
    let messageId = '';
    for (const payload of payloads) {
      messageId = await this.sendRobotMessage(target, group, 'sampleMarkdown', payload);
    }
    return messageId;
  }

  async uploadMedia(media: EnterpriseMedia, uploadType: 'image' | 'file' | 'voice'): Promise<string> {
    const accessToken = await this.getAccessToken();
    const form = new FormData();
    form.append('type', uploadType);
    form.append('media', new Blob([new Uint8Array(media.buffer)], { type: media.mimeType }), media.filename);
    const response = await fetch(`${DINGTALK_OAPI}/media/upload?access_token=${encodeURIComponent(accessToken)}`, {
      method: 'POST',
      body: form,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`DingTalk media upload failed (${response.status})`);
    }
    const body = record(await response.json());
    const mediaId = string(body.media_id);
    if (body.errcode !== 0 || !mediaId) {
      throw new Error(`DingTalk media upload rejected (${string(body.errmsg) || String(body.errcode ?? 'unknown')})`);
    }
    return mediaId;
  }

  async sendMedia(target: string, group: boolean, media: EnterpriseMedia, caption?: string): Promise<string> {
    const asImage = media.kind === 'image' && DINGTALK_IMAGE_MIMES.has(media.mimeType.toLowerCase());
    const mediaId = await this.uploadMedia(media, asImage ? 'image' : 'file');
    const messageId = asImage
      ? await this.sendRobotMessage(target, group, 'sampleImageMsg', { photoURL: mediaId })
      : await this.sendRobotMessage(target, group, 'sampleFile', {
          mediaId,
          fileName: media.filename,
          fileType: extname(media.filename).slice(1).toLowerCase() || 'bin',
        });
    if (caption) {
      await this.sendMarkdownMessages(target, group, caption);
    }
    return messageId;
  }

  async downloadRobotFile(downloadCode: string, maxBytes: number): Promise<{ buffer: Buffer; mimeType: string }> {
    const res = await this.apiPost('/robot/messageFiles/download', {
      robotCode: this.clientId,
      downloadCode,
    });
    const downloadUrl = string(res.downloadUrl);
    if (!downloadUrl) throw new Error('DingTalk did not return a downloadUrl for downloadCode');
    const parsed = new URL(downloadUrl);
    if (parsed.protocol !== 'https:') throw new Error('Invalid DingTalk file download URL');
    const response = await fetch(parsed.href, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`DingTalk file download failed (HTTP ${response.status})`);
    }
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length === 0 || buf.length > maxBytes) {
      throw new Error(`DingTalk file size out of bounds (${buf.length} bytes)`);
    }
    const mimeType = (response.headers.get('content-type') || 'application/octet-stream').split(';')[0]!.trim();
    return { buffer: buf, mimeType };
  }

  async recallMessage(target: string, group: boolean, processQueryKey: string): Promise<void> {
    if (group) {
      await this.apiPost('/robot/groupMessages/recall', {
        robotCode: this.clientId,
        openConversationId: target,
        processQueryKeys: [processQueryKey],
      });
    } else {
      await this.apiPost('/robot/otoMessages/batchRecall', {
        robotCode: this.clientId,
        processQueryKeys: [processQueryKey],
      });
    }
  }

  async getUser(userId: string): Promise<Record<string, unknown>> {
    const accessToken = await this.getAccessToken();
    const res = record(
      await postJson(`${DINGTALK_OAPI}/topapi/v2/user/get?access_token=${encodeURIComponent(accessToken)}`, {
        userid: userId,
      }),
    );
    if (res.errcode !== 0) throw new Error(`DingTalk user lookup failed (${string(res.errmsg) || res.errcode})`);
    return record(res.result);
  }

  async listDepartments(deptId = 1): Promise<Array<Record<string, unknown>>> {
    const accessToken = await this.getAccessToken();
    const res = record(
      await postJson(`${DINGTALK_OAPI}/topapi/v2/department/listsub?access_token=${encodeURIComponent(accessToken)}`, {
        dept_id: deptId,
      }),
    );
    if (res.errcode !== 0) throw new Error(`DingTalk department list failed (${string(res.errmsg) || res.errcode})`);
    return Array.isArray(res.result) ? (res.result as Array<Record<string, unknown>>) : [];
  }
}

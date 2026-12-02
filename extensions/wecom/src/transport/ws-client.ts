import { createHash, randomUUID } from 'node:crypto';

import type WebSocket from 'ws';

import { formatWeComOutboundChunks } from '@xopcai/xopc/channels/enterprise/format.js';
import type { EnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';
import type { EnterpriseCredentials, EnterpriseRegistration } from '@xopcai/xopc/channels/enterprise/setup.js';
import {
  ChannelConnectionRejectedError,
  fetchJson,
  record,
  runChannelSocket,
  string,
  type OnSocketFailure,
  type SocketConnection,
} from '@xopcai/xopc/channels/enterprise/socket.js';

export const WECOM_QR_ORIGIN = 'https://work.weixin.qq.com/ai/qc';
export const WECOM_WS_ENDPOINT = 'wss://openws.work.weixin.qq.com';
const WECOM_UPLOAD_CHUNK_BYTES = 512 * 1024;
const WECOM_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif']);

export class WeComCommandError extends Error {
  constructor(readonly code: number) {
    super(`WeCom rejected the command (${code})`);
  }
}

export async function beginWeComRegistration(signal: AbortSignal): Promise<EnterpriseRegistration> {
  const response = record(await fetchJson(`${WECOM_QR_ORIGIN}/generate?source=xopc`, { signal }));
  const data = record(response.data);
  const code = string(data.scode);
  const qrPayload = string(data.auth_url);
  if (!code || new URL(qrPayload).protocol !== 'https:') {
    throw new Error('WeCom did not issue a setup QR');
  }
  return {
    qrPayload,
    expiresInSec: 300,
    intervalMs: 3000,
    async poll(pollSignal) {
      const result = record(
        await fetchJson(`${WECOM_QR_ORIGIN}/query_result?scode=${encodeURIComponent(code)}`, {
          signal: pollSignal,
        }),
      );
      const status = record(result.data);
      const phase = string(status.status).toLowerCase();
      if (phase === 'expired' || phase === 'fail') return 'expired';
      if (phase !== 'success') return;
      const bot = record(status.bot_info);
      const credentials = { id: string(bot.botid) || string(bot.bot_id), secret: string(bot.secret) };
      return credentials.id && credentials.secret ? credentials : 'expired';
    },
  };
}

export function selectWeComMediaType(media: EnterpriseMedia): 'image' | 'video' | 'voice' | 'file' {
  const mime = media.mimeType.toLowerCase();
  if (media.kind === 'image' && WECOM_IMAGE_MIMES.has(mime) && media.buffer.length <= 10 * 1024 * 1024) {
    return 'image';
  }
  if (media.kind === 'video' && mime === 'video/mp4' && media.buffer.length <= 10 * 1024 * 1024) {
    return 'video';
  }
  if (
    media.kind === 'audio' &&
    (mime === 'audio/amr' || media.filename.toLowerCase().endsWith('.amr')) &&
    media.buffer.length <= 2 * 1024 * 1024
  ) {
    return 'voice';
  }
  return 'file';
}

export interface WeComRawCallback {
  reqId: string;
  body: Record<string, unknown>;
}

export class WeComWsClient {
  private socket?: WebSocket;
  private authenticatedSocket?: WebSocket;
  private readonly pending = new Map<string, { finish: (code?: number, body?: Record<string, unknown>) => void }>();

  constructor(
    readonly botId: string,
    readonly secret: string,
  ) {}

  isConnected(): boolean {
    return Boolean(this.socket && this.authenticatedSocket === this.socket && this.socket.readyState === this.socket.OPEN);
  }

  private commandWithBody(
    socket: WebSocket,
    cmd: string,
    body?: object,
    requestId = `${cmd}-${randomUUID()}`,
    timeoutMs = 9000,
  ): Promise<{ requestId: string; body: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      if (this.pending.has(requestId) || socket.readyState !== socket.OPEN) {
        reject(new Error('WeCom connection is unavailable'));
        return;
      }
      const closed = () => finish();
      const timer = setTimeout(closed, timeoutMs);
      const finish = (code?: number, responseBody?: Record<string, unknown>) => {
        clearTimeout(timer);
        socket.off('close', closed);
        this.pending.delete(requestId);
        if (code === 0) resolve({ requestId, body: responseBody ?? {} });
        else if (code !== undefined) reject(new WeComCommandError(code));
        else reject(new Error('WeCom did not confirm the command'));
      };
      this.pending.set(requestId, { finish });
      socket.once('close', closed);
      socket.send(
        JSON.stringify({ cmd, headers: { req_id: requestId }, ...(body ? { body } : {}) }),
        (error) => {
          if (error) finish();
        },
      );
    });
  }

  private command(socket: WebSocket, cmd: string, body?: object, requestId?: string): Promise<string> {
    return this.commandWithBody(socket, cmd, body, requestId).then((res) => res.requestId);
  }

  createSocketConnection(
    onCallback?: (cb: WeComRawCallback) => Promise<void>,
    onDisconnectedEvent?: () => void,
  ): SocketConnection {
    return {
      endpoint: WECOM_WS_ENDPOINT,
      authenticate: async (socket: WebSocket) => {
        try {
          await this.command(socket, 'aibot_subscribe', { bot_id: this.botId, secret: this.secret });
        } catch (error) {
          if (error instanceof WeComCommandError && error.code === 40001) {
            throw new ChannelConnectionRejectedError('credentials_rejected', error.message);
          }
          throw error;
        }
        this.authenticatedSocket = socket;
        this.socket = socket;
        socket.once('close', () => {
          if (this.authenticatedSocket === socket) this.authenticatedSocket = undefined;
          if (this.socket === socket) this.socket = undefined;
        });
      },
      heartbeat: (socket: WebSocket) => this.command(socket, 'ping').then(() => undefined),
      receive: async (value: unknown, socket: WebSocket) => {
        const frame = record(value);
        const reqId = string(record(frame.headers).req_id);
        if (!reqId) return;
        if (typeof frame.errcode === 'number' && this.pending.has(reqId)) {
          this.pending.get(reqId)?.finish(frame.errcode, record(frame.body));
          return;
        }
        if (this.authenticatedSocket !== socket) return;
        if (
          frame.cmd === 'aibot_event_callback' &&
          record(record(frame.body).event).eventtype === 'disconnected_event'
        ) {
          onDisconnectedEvent?.();
          return;
        }
        if (frame.cmd !== 'aibot_msg_callback' || !onCallback) return;
        const body = record(frame.body);
        if (typeof body.aibotid === 'string' && body.aibotid !== this.botId) return;
        await onCallback({ reqId, body });
      },
    };
  }

  run(
    signal: AbortSignal,
    onCallback: (cb: WeComRawCallback) => Promise<void>,
    setOnline: (socket?: WebSocket) => void,
    onFailure?: OnSocketFailure,
  ): Promise<void> {
    const replaced = new AbortController();
    const protocol = this.createSocketConnection(onCallback, () => replaced.abort());
    return runChannelSocket(
      AbortSignal.any([signal, replaced.signal]),
      async () => protocol,
      (current) => {
        this.socket = current;
        setOnline(current);
      },
      onFailure,
    );
  }

  async sendStreamChunk(reqId: string, streamId: string, content: string, finish: boolean): Promise<string> {
    const socket = this.socket;
    if (!socket) throw new Error('WeCom is disconnected');
    return this.command(
      socket,
      'aibot_respond_msg',
      {
        msgtype: 'stream',
        stream: { id: streamId, finish, content },
      },
      reqId,
    );
  }

  async sendMarkdown(
    target: string,
    isGroup: boolean,
    text: string,
    replyId?: string,
    chunkLimit?: number,
  ): Promise<string> {
    const socket = this.socket;
    if (!socket) throw new Error('WeCom is disconnected');
    const formatted = formatWeComOutboundChunks(text, chunkLimit);
    const chunks = formatted.length > 0 ? formatted : [text];
    let lastId = '';
    for (const [index, content] of chunks.entries()) {
      const body = { msgtype: 'markdown', markdown: { content } };
      if (index === 0 && replyId) {
        try {
          lastId = await this.command(socket, 'aibot_respond_msg', body, replyId);
          continue;
        } catch (error) {
          // Only fall back after a definite rejection to avoid duplicate replies.
          if (isGroup || !(error instanceof WeComCommandError)) throw error;
        }
      }
      if (isGroup && index === 0) {
        throw new Error('WeCom group replies require an active mention');
      }
      lastId = await this.command(socket, 'aibot_send_msg', { chatid: target, ...body });
    }
    return lastId;
  }

  private async uploadMedia(socket: WebSocket, media: EnterpriseMedia) {
    const type = selectWeComMediaType(media);
    const totalChunks = Math.max(1, Math.ceil(media.buffer.length / WECOM_UPLOAD_CHUNK_BYTES));
    const md5 = createHash('md5').update(media.buffer).digest('hex');
    const init = await this.commandWithBody(
      socket,
      'aibot_upload_media_init',
      {
        type,
        filename: media.filename,
        total_size: media.buffer.length,
        total_chunks: totalChunks,
        md5,
      },
      undefined,
      15_000,
    );
    const uploadId = string(init.body.upload_id);
    if (!uploadId) throw new Error('WeCom did not issue an upload_id');
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const start = chunkIndex * WECOM_UPLOAD_CHUNK_BYTES;
      const chunk = media.buffer.subarray(start, Math.min(media.buffer.length, start + WECOM_UPLOAD_CHUNK_BYTES));
      await this.commandWithBody(
        socket,
        'aibot_upload_media_chunk',
        {
          upload_id: uploadId,
          chunk_index: chunkIndex,
          base64_data: chunk.toString('base64'),
        },
        undefined,
        15_000,
      );
    }
    const finished = await this.commandWithBody(
      socket,
      'aibot_upload_media_finish',
      { upload_id: uploadId },
      undefined,
      15_000,
    );
    const mediaId = string(finished.body.media_id);
    if (!mediaId) throw new Error('WeCom did not confirm uploaded media_id');
    return { type, mediaId };
  }

  async sendMedia(
    target: string,
    _isGroup: boolean,
    media: EnterpriseMedia,
    caption?: string,
    replyId?: string,
    chunkLimit?: number,
  ): Promise<string> {
    const socket = this.socket;
    if (!socket) throw new Error('WeCom is disconnected');
    const { type, mediaId } = await this.uploadMedia(socket, media);
    const body = { msgtype: type, [type]: { media_id: mediaId } };
    let messageId: string;
    let usedProactiveSend = false;
    try {
      messageId = await this.command(socket, 'aibot_send_msg', { chatid: target, ...body });
      usedProactiveSend = true;
    } catch (error) {
      if (!replyId || !(error instanceof WeComCommandError)) throw error;
      messageId = await this.command(socket, 'aibot_respond_msg', body, replyId);
    }
    if (caption && usedProactiveSend) {
      const captionChunks = formatWeComOutboundChunks(caption, chunkLimit);
      for (const content of captionChunks.length > 0 ? captionChunks : [caption]) {
        await this.command(socket, 'aibot_send_msg', {
          chatid: target,
          msgtype: 'markdown',
          markdown: { content },
        });
      }
    }
    return messageId;
  }
}

export async function verifyWeComCredentials(credentials: EnterpriseCredentials): Promise<void> {
  const controller = new AbortController();
  const client = new WeComWsClient(credentials.id, credentials.secret);
  const protocol = client.createSocketConnection();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(11_000)]);
  let authenticated = false;
  await runChannelSocket(
    signal,
    async () => ({
      ...protocol,
      authenticate: async (socket) => {
        try {
          await protocol.authenticate?.(socket);
          authenticated = true;
        } finally {
          controller.abort();
        }
      },
    }),
    () => undefined,
  );
  if (!authenticated) throw new Error('WeCom authentication failed');
}

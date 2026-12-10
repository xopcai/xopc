import { util } from '@kit.ArkTS';
import { gatewaySession } from './gatewaySession';
import { realtimeClient } from './realtimeClient';

export interface XopcLiveWebBridge {
  attachWebBridge(sender: (rawJson: string) => void): void;
  detachWebBridge(): void;
  handleWebMessage(rawJson: string): void;
}

interface XopcComputerTakeoverFrame {
  type: string;
  requestId: string;
  conversationId?: string;
  available?: boolean;
  signal?: Object;
  reason?: string;
  ice?: Object;
}

interface XopcComputerTakeoverControl {
  type: string;
  requestId?: string;
  ok?: boolean;
}

interface XopcComputerTakeoverInputPayload {
  type: string;
  text?: string;
  key?: string;
}

interface XopcComputerTakeoverWebFrame {
  type: string;
  signal?: Object;
  payload?: XopcComputerTakeoverControl;
  ice?: Object;
  dataChannel?: boolean;
  takeoverId?: string;
  input?: XopcComputerTakeoverInputPayload;
}

@ObservedV2
export class XopcComputerTakeover implements XopcLiveWebBridge {
  @Trace phase: string = 'hidden';
  @Trace reason: string = '';
  @Trace clickRefused: boolean = false;
  @Trace availableConversation: string = '';
  private observedConversation: string = '';
  private inspectId: string = '';
  private inspectTimer: number = -1;
  private removeInspectListener?: () => void;
  private requestId: string = '';
  private firstFrame: boolean = false;
  private channelOpen: boolean = false;
  private readySent: boolean = false;
  private expiresAt: number = 0;
  private lastHealth: number = 0;
  private timer: number = -1;
  private sender?: (rawJson: string) => void;
  private webReady: boolean = false;
  private removeListener?: () => void;
  private backlog: string[] = [];

  supported(): boolean { return realtimeClient.supportsComputerTakeover(); }

  isObserving(conversationId: string): boolean {
    return conversationId.length > 0 && this.observedConversation === conversationId;
  }

  observe(conversationId: string): void {
    if (this.observedConversation === conversationId) return;
    clearInterval(this.inspectTimer);
    this.removeInspectListener?.();
    this.removeInspectListener = undefined;
    this.observedConversation = conversationId;
    this.availableConversation = '';
    if (!conversationId) return;
    this.removeInspectListener = realtimeClient.addComputerTakeoverListener((raw: Object): void => {
      const frame = raw as XopcComputerTakeoverFrame;
      if (frame.type === 'availability' && frame.requestId === this.inspectId && frame.conversationId === this.observedConversation) {
        this.availableConversation = frame.available === true ? this.observedConversation : '';
      }
    });
    this.inspect();
    this.inspectTimer = setInterval((): void => { this.inspect(); }, 2000);
  }

  private inspect(): void {
    if (!this.supported() || !gatewaySession.isForeground()) { this.availableConversation = ''; return; }
    this.inspectId = util.generateRandomUUID();
    const frame: XopcComputerTakeoverFrame = { type: 'inspect', requestId: this.inspectId, conversationId: this.observedConversation };
    realtimeClient.sendComputerTakeover(frame);
  }

  open(conversationId: string): void {
    if (this.phase !== 'hidden' || this.availableConversation !== conversationId || !this.supported() || !gatewaySession.isForeground()) return;
    this.requestId = util.generateRandomUUID();
    this.phase = 'requesting';
    this.expiresAt = Date.now() + 65000;
    this.removeListener = realtimeClient.addComputerTakeoverListener((raw: Object): void => {
      this.receive(raw as XopcComputerTakeoverFrame);
    });
    const request: XopcComputerTakeoverFrame = { type: 'request', requestId: this.requestId, conversationId };
    if (!realtimeClient.sendComputerTakeover(request)) { this.fail('unavailable'); return; }
    this.timer = setInterval((): void => { this.tick(); }, 2000);
  }

  returnToAgent(): void {
    if (this.phase !== 'active') return;
    this.phase = 'returning';
    this.expiresAt = Date.now() + 12000;
    this.web({ type: 'disable_input' });
    if (!this.send('return')) this.fail('unavailable');
  }

  sendText(text: string): void {
    if (this.phase !== 'active' || !text.length) return;
    const payload: XopcComputerTakeoverInputPayload = { type: 'type', text: text.slice(0, 512) };
    this.web({ type: 'takeover_input', input: payload });
  }

  sendKey(key: string): void {
    if (this.phase !== 'active' || !key.length) return;
    const payload: XopcComputerTakeoverInputPayload = { type: 'key', key };
    this.web({ type: 'takeover_input', input: payload });
  }

  close(): void {
    if (this.phase !== 'hidden' && this.phase !== 'error') this.send('close');
    this.reset();
    this.phase = 'hidden';
  }

  attachWebBridge(sender: (rawJson: string) => void): void {
    this.sender = sender;
    this.webReady = false;
  }

  detachWebBridge(): void {
    this.sender = undefined;
    this.webReady = false;
    if (['requesting', 'connecting', 'active'].includes(this.phase)) this.fail('ended');
  }

  handleWebMessage(rawJson: string): void {
    let msg: XopcComputerTakeoverWebFrame;
    try {
      msg = JSON.parse(rawJson) as XopcComputerTakeoverWebFrame;
    } catch (_) {
      return;
    }
    if (msg.type === 'ready') {
      this.webReady = true;
      const queued = this.backlog;
      this.backlog = [];
      queued.forEach((raw: string): void => { this.sender?.(raw); });
      return;
    }
    if (this.phase !== 'connecting' && this.phase !== 'active') return;
    if (msg.type === 'signal' && msg.signal) {
      if (!this.send('signal', msg.signal)) { this.fail('ended'); return; }
    }
    if (msg.type === 'presented') this.firstFrame = true;
    if (msg.type === 'dc_open') this.channelOpen = true;
    if (msg.type === 'health') this.lastHealth = Date.now();
    if (msg.type === 'dc_close' || msg.type === 'failed') { this.fail('ended'); return; }
    if (msg.type === 'dc_message' && msg.payload?.type === 'active' && msg.payload.requestId === this.requestId && this.readySent) {
      this.phase = 'active';
      this.lastHealth = Date.now();
    } else if (msg.type === 'dc_message' && msg.payload?.type === 'ack') {
      this.clickRefused = msg.payload.ok !== true;
    }
    if (!this.readySent && this.firstFrame && this.channelOpen) {
      if (this.send('ready')) this.readySent = true;
      else this.fail('ended');
    }
  }

  private receive(frame: XopcComputerTakeoverFrame): void {
    if (frame.requestId !== this.requestId) return;
    if (frame.type === 'accepted' && this.phase === 'requesting') {
      if (!frame.ice) { this.fail('unavailable'); return; }
      this.phase = 'connecting';
      this.expiresAt = Date.now() + 45000;
      this.web({ type: 'accepted', ice: frame.ice, dataChannel: true, takeoverId: this.requestId });
    } else if (frame.type === 'signal' && frame.signal && (this.phase === 'connecting' || this.phase === 'active')) {
      this.web({ type: 'signal', signal: frame.signal });
    } else if (frame.type === 'closed') {
      this.fail(frame.reason ?? 'ended', false);
    } else if (frame.type === 'resumed' && this.phase === 'returning') {
      this.reset();
      this.phase = 'hidden';
    }
  }

  private send(type: string, signal?: Object): boolean {
    if (!this.requestId) return false;
    const frame: XopcComputerTakeoverFrame = { type, requestId: this.requestId, signal };
    return realtimeClient.sendComputerTakeover(frame);
  }

  private web(frame: XopcComputerTakeoverWebFrame): void {
    const raw = JSON.stringify(frame);
    if (this.sender && this.webReady) this.sender(raw);
    else if (this.backlog.length < 64) this.backlog.push(raw);
    else this.fail('ended');
  }

  private tick(): void {
    if (!gatewaySession.isForeground() || !this.supported()) { this.fail('ended'); return; }
    if (this.phase === 'active') {
      if (Date.now() - this.lastHealth > 5000 || !this.send('renew')) this.fail('ended');
    } else if (Date.now() >= this.expiresAt) this.fail('expired');
  }

  private fail(reason: string, notify: boolean = true): void {
    if (notify) this.send('close');
    this.reset();
    this.reason = reason;
    this.phase = 'error';
  }

  private reset(): void {
    clearInterval(this.timer);
    this.timer = -1;
    this.removeListener?.();
    this.removeListener = undefined;
    if (this.sender && this.webReady) this.sender('{"type":"stop"}');
    this.backlog = [];
    this.requestId = '';
    this.firstFrame = false;
    this.channelOpen = false;
    this.readySent = false;
    this.clickRefused = false;
    this.reason = '';
  }
}

export const computerTakeover = new XopcComputerTakeover();

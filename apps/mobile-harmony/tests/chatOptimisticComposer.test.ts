import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import ts from 'typescript';

const source = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
const methods = source.slice(source.indexOf('  private async send('), source.indexOf('  private addReference('));
const compiled = ts.transpileModule(`class Handler { ${methods} }`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const Handler = new Function(`${compiled}; return Handler;`)();

describe('optimistic composer handoff', () => {
  it('clears text and attachments on enqueue, without clearing the next draft on failure', async () => {
    let finish!: (sent: boolean) => void;
    const view = Object.assign(new Handler(), {
      restoringDraft: false, draft: 'first', attachments: [{ name: 'photo' }], refs: [{ sourceId: 'note' }],
      chat: { selectedId: 'one', connection: 'connected', send: vi.fn((_text, _files, _refs, enqueued) => {
        enqueued(); return new Promise(resolve => { finish = resolve; });
      }) },
      palette: { close: vi.fn() }, followAfterSend: vi.fn(), saveDraft: vi.fn(), setPanel: vi.fn(), visible: true,
      options: { loading: false, saving: false, modelId: 'provider/model', refreshPreparation: vi.fn() },
    });
    const sending = view.send();
    expect(view.draft).toBe(''); expect(view.attachments).toEqual([]); expect(view.refs).toEqual([]);
    expect(view.saveDraft).toHaveBeenCalledOnce();
    expect(view.followAfterSend).toHaveBeenCalledExactlyOnceWith();
    view.draft = 'next draft'; finish(false); await sending;
    expect(view.draft).toBe('next draft');
  });
  it('leaves the draft intact when the viewmodel refuses to enqueue', async () => {
    const view = Object.assign(new Handler(), {
      restoringDraft: false, draft: 'keep', attachments: [], refs: [],
      chat: { selectedId: 'one', connection: 'connected', send: vi.fn(async () => false) },
      options: { loading: false, saving: false, modelId: 'provider/model' },
    });
    await view.send(); expect(view.chat.send).toHaveBeenCalledOnce(); expect(view.draft).toBe('keep');
  });
  it('preserves text, attachments and references while reconnecting', async () => {
    const files = [{ name: 'photo' }];
    const refs = [{ sourceId: 'note' }];
    const view = Object.assign(new Handler(), {
      restoringDraft: false, draft: 'draft', attachments: files, refs,
      chat: { selectedId: 'one', connection: 'reconnecting', canQueue: () => false, send: vi.fn() },
      options: { loading: false, saving: false, modelId: 'provider/model' },
    });
    await view.send();
    expect(view.chat.send).not.toHaveBeenCalled();
    expect(view.draft).toBe('draft'); expect(view.attachments).toBe(files); expect(view.refs).toBe(refs);
  });
  it('steers successive messages while the same reply is active', async () => {
    const send = vi.fn((_text, _files, _refs, enqueued) => { enqueued(); return Promise.resolve(true); });
    const view = Object.assign(new Handler(), {
      assistantConversation: true, restoringDraft: false, draft: 'Keep it short', attachments: [], refs: [],
      chat: { selectedId: 'assistant', connection: 'connected', runId: 'active-run', send },
      palette: { close: vi.fn() }, followAfterSend: vi.fn(), saveDraft: vi.fn(), setPanel: vi.fn(), visible: true,
      options: { loading: false, saving: false, modelId: 'provider/model', refreshPreparation: vi.fn() },
    });

    await view.send();
    expect(view.draft).toBe('');
    const refs = [{ kind: 'note', sourceId: 'brief' }];
    view.draft = 'Use this brief';
    view.refs = refs;
    await view.send();

    expect(send).toHaveBeenNthCalledWith(1, 'Keep it short', [], [], expect.any(Function));
    expect(send).toHaveBeenNthCalledWith(2, 'Use this brief', [], refs, expect.any(Function));
    expect(view.chat.runId).toBe('active-run');
    expect(view.refs).toEqual([]);
  });
  it('keeps the first message intact until the local draft has a model', async () => {
    const view = Object.assign(new Handler(), {
      restoringDraft: false, draft: 'wait', attachments: [], refs: [],
      chat: { selectedId: 'one', connection: 'connected', send: vi.fn(), error: '' },
      options: { loading: true, saving: false, modelId: '', error: '' },
    });
    await view.send(); expect(view.chat.send).not.toHaveBeenCalled(); expect(view.draft).toBe('wait');
    view.options.loading = false; await view.send();
    expect(view.chat.send).not.toHaveBeenCalled(); expect(view.chat.error).toBe('MODEL_UNAVAILABLE');
  });
  it('places failed-send retry before the user bubble and keeps the composer editable', () => {
    expect(source.indexOf(".id('chat-message-retry-' + item.item.id)")).toBeLessThan(source.indexOf(".id('chat-user-bubble-' + item.item.id)"));
    expect(source).toContain('this.chat.retrySend(id)');
    expect(source).toContain('.enabled(!this.restoringDraft).backgroundColor(Color.Transparent)');
  });
});

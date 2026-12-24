// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePageHeaderStore } from '@/stores/page-header-store';

const mocks = vi.hoisted(() => ({
  note: {
    id: 'note',
    title: 'Meeting',
    markdown: 'Existing note',
    kind: 'thought',
    status: 'inbox',
    attachments: [],
    createdAt: 1,
    updatedAt: 1,
    remoteVersion: 1,
  },
  recordings: [] as Array<Record<string, unknown>>,
  open: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  mutate: vi.fn(),
  sent: vi.fn(),
  chatProps: null as null | { conversationId: string; welcomeIdeas?: ReadonlyArray<{ id: string; title: string; prompt: string }> },
}));

vi.mock('swr', () => ({
  default: (key: unknown) => ({
    data: Array.isArray(key) && key[0] === 'note-detail'
      ? { ...mocks.note, id: key[1] }
      : Array.isArray(key) && key[0] === 'note-recordings'
        ? mocks.recordings
        : [],
    isLoading: false,
    mutate: mocks.mutate,
  }),
}));
vi.mock('../notes-api', async (original) => ({
  ...(await original<object>()),
  getNote: mocks.get,
  openNoteChat: mocks.open,
  updateNote: mocks.update,
}));
vi.mock('@/features/automations/product-automation-feedback', () => ({
  ProductAutomationFeedback: () => null,
}));
vi.mock('@/components/block-editor', () => ({
  BlockEditor: ({
    initialContent,
    onChange,
    documentHeader,
  }: {
    initialContent: string;
    onChange: (value: string) => void;
    documentHeader?: React.ReactNode;
  }) => (
    <div>
      {documentHeader}
      <textarea
        aria-label="Editor"
        defaultValue={initialContent}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  ),
}));
vi.mock('@/features/chat/chat-page', () => ({
  ChatPage: ({
    conversationId,
    beforeSend,
    welcomeIdeas,
  }: {
    conversationId: string;
    beforeSend: () => Promise<boolean>;
    welcomeIdeas?: ReadonlyArray<{ id: string; title: string; prompt: string }>;
  }) => {
    mocks.chatProps = { conversationId, welcomeIdeas };
    return (
      <div data-conversation={conversationId}>
        <button onClick={async () => { if (await beforeSend()) mocks.sent(); }}>Send</button>
      </div>
    );
  },
}));

import { NoteDetailPanel } from '../note-detail-panel';

function HeaderProbe() {
  const end = usePageHeaderStore((s) => s.end);
  return <div data-header-end>{end}</div>;
}

function LocationProbe() {
  return <output>{useLocation().pathname}</output>;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const render = async (id = 'note') => {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/notes/note']}>
        <HeaderProbe />
        <NoteDetailPanel noteId={id} onBack={() => {}} />
        <LocationProbe />
      </MemoryRouter>,
    ),
  );
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.recordings = [];
  mocks.chatProps = null;
  mocks.open.mockResolvedValue({ conversationId: 'note-chat' });
  mocks.mutate.mockResolvedValue(mocks.note);
  mocks.update.mockResolvedValue(mocks.note);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it('opens unified AI chat drawer alongside the single note canvas without navigating away and reuses it', async () => {
  await render();
  const trigger = container.querySelector<HTMLButtonElement>('[data-note-assistant-trigger]')!;
  await act(async () => trigger.click());

  const aside = container.querySelector('aside')!;
  expect(aside.querySelector('[data-conversation]')?.getAttribute('data-conversation')).toBe('note-chat');
  expect(container.querySelector('output')?.textContent).toBe('/notes/note');

  // Close drawer then reopen — should reuse existing conversation
  await act(async () => trigger.click());
  expect(container.querySelector('aside')).toBeNull();
  await act(async () => trigger.click());
  expect(mocks.open).toHaveBeenCalledTimes(1);
});

it('does not attach a late conversation response after switching notes', async () => {
  let resolve!: (value: { conversationId: string }) => void;
  mocks.open.mockReturnValue(new Promise((done) => { resolve = done; }));
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-note-assistant-trigger]')!.click());
  await render('another-note');
  await act(async () => resolve({ conversationId: 'old-chat' }));
  expect(container.querySelector('[data-conversation]')).toBeNull();
});

it('flushes unsaved canvas text before sending a chat message', async () => {
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-note-assistant-trigger]')!.click());
  const editor = container.querySelector<HTMLTextAreaElement>('[aria-label="Editor"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Latest human edit');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const sendBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Send')!;
  await act(async () => sendBtn.click());
  expect(mocks.update).toHaveBeenCalledWith('note', { markdown: 'Latest human edit' }, 1);
  expect(mocks.sent).toHaveBeenCalledTimes(1);
});

it('passes recording prompts to ChatPage welcomeIdeas instead of rendering a top strip', async () => {
  mocks.recordings = [
    {
      id: 'rec-1',
      noteId: 'note',
      clipIndex: 1,
      status: 'ready',
      audioAttachmentId: 'att-1',
      durationMs: 12_000,
      transcriptText: 'Transcript content',
      source: 'web',
      recordedAt: 1000,
      createdAt: 1000,
      updatedAt: 1000,
      segments: [],
    },
  ];
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>('[data-note-assistant-trigger]')!.click());

  const aside = container.querySelector('aside')!;
  expect(aside.textContent).not.toContain('Organize into this note');
  expect(aside.textContent).not.toContain('整理成笔记并写入正文');
  expect(mocks.chatProps?.welcomeIdeas).toHaveLength(3);
  expect(mocks.chatProps?.welcomeIdeas?.map((item) => item.id)).toEqual([
    'note-recording:organize',
    'note-recording:takeaways',
    'note-recording:open-questions',
  ]);
});

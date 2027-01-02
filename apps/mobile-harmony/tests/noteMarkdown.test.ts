import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyHighlightToText,
  applyMarkdownLineShortcut,
  createEmptyNoteBlock,
  demoteOrMergeBlock,
  deriveNoteTitle,
  insertAttachmentMarkdownAtBlock,
  noteEditorMarkdown,
  noteEditorSpans,
  noteNativeRoundTrips,
  parseNoteDocument,
  parseNoteInlineRuns,
  serializeNoteDocument,
  toggleMarkdownTaskAtIndex,
} from '../entry/src/main/ets/common/noteMarkdown';
import { markdownBlocks, markdownSpans } from '../entry/src/main/ets/common/markdown';
import { reconcileNoteSave } from '../entry/src/main/ets/common/noteSync';

describe('Harmony native note Markdown bridge', () => {
  it('uses source editing when rendering could change an existing document', () => {
    expect(noteNativeRoundTrips('# Heading\nStrong **text** and _emphasis_')).toBe(true);
    expect(noteNativeRoundTrips('![diagram](xopc-attachment://notes/id/diagram)')).toBe(true);
    expect(noteNativeRoundTrips('#### Deep heading')).toBe(false);
    expect(noteNativeRoundTrips('Alternate *emphasis*')).toBe(false);
    expect(noteNativeRoundTrips('```text\n# Example\n```')).toBe(false);
  });

  it('creates native spans without leaking heading markers', () => {
    expect(noteEditorSpans('# Title\nBody with **bold** and _italic_').map((span) => ({
      text: span.text, bold: span.bold, italic: span.italic, heading: span.heading,
    }))).toEqual([
      { text: 'Title', bold: false, italic: false, heading: 1 },
      { text: '\n', bold: false, italic: false, heading: 0 },
      { text: 'Body with ', bold: false, italic: false, heading: 0 },
      { text: 'bold', bold: true, italic: false, heading: 0 },
      { text: ' and ', bold: false, italic: false, heading: 0 },
      { text: 'italic', bold: false, italic: true, heading: 0 },
    ]);
  });

  it('renders canonical note images while preserving attachment references in the editor', () => {
    const markdown = '![Photo](xopc-attachment://notes/note-1/att-1)';
    expect(noteEditorSpans(markdown)).toMatchObject([{ imageMarkdown: markdown }]);
    expect(noteEditorMarkdown([{ text: '', fontSize: 17, fontWeight: 400, italic: false, code: false,
      imageMarkdown: markdown }])).toBe(markdown);
    expect(markdownBlocks(markdown)).toMatchObject([{ kind: 'image', text: 'Photo', href: 'xopc-attachment://notes/note-1/att-1' }]);
  });

  it('keeps an inline image between editable paragraphs', () => {
    const markdown = 'Before\n![Train](xopc-attachment://notes/note-1/att-1)\nAfter';
    const spans = noteEditorSpans(markdown);
    expect(spans.filter((span) => span.imageMarkdown)).toHaveLength(1);
    expect(noteEditorMarkdown(spans.map((span) => ({
      text: span.text, fontSize: 17, fontWeight: 400, italic: false, code: false,
      imageMarkdown: span.imageMarkdown,
    })))).toBe(markdown);
  });

  it('serializes native heading and inline styles back to Markdown', () => {
    expect(noteEditorMarkdown([
      { text: 'Title', fontSize: 30, fontWeight: 700, italic: false, code: false },
      { text: '\n', fontSize: 30, fontWeight: 700, italic: false, code: false },
      { text: 'A ', fontSize: 17, fontWeight: 400, italic: false, code: false },
      { text: 'bold', fontSize: 17, fontWeight: 700, italic: false, code: false },
      { text: ' word', fontSize: 17, fontWeight: 400, italic: false, code: false },
    ])).toBe('# Title\nA **bold** word');
    expect(noteEditorMarkdown([
      { text: 'const value = 1', fontSize: 17, fontWeight: 400, italic: false, code: true },
    ])).toBe('`const value = 1`');
  });

  it('derives a fallback title from Markdown headings', () => {
    expect(deriveNoteTitle('', '\n# **Native Notes**\nBody')).toBe('Native Notes');
  });

  it('keeps newer local keystrokes when an older remote save completes', () => {
    const sent = {
      noteId: 'local:1', title: 'Sent', markdown: 'first', baseRevision: 0, localVersion: 2,
      updatedAt: 100, syncState: 'saving' as const, mutationId: 'm1',
    };
    const current = {
      noteId: 'local:1', title: 'Current', markdown: 'first plus more', baseRevision: 0, localVersion: 3,
      updatedAt: 120, syncState: 'dirty' as const, mutationId: 'm1',
    };
    const saved = {
      id: 'note-1', title: 'Sent', kind: 'thought' as const, status: 'inbox' as const, markdown: 'first',
      createdAt: 90, updatedAt: 110, capturedVia: { channel: 'harmony' }, remoteVersion: 4,
    };
    expect(reconcileNoteSave(sent, current, saved, 'm2')).toEqual({
      draft: {
        noteId: 'note-1', title: 'Current', markdown: 'first plus more', baseRevision: 4, localVersion: 3,
        updatedAt: 120, syncState: 'dirty', mutationId: 'm2',
      },
      needsSync: true,
    });
  });

  it('marks the acknowledged remote version clean when no newer edit exists', () => {
    const sent = {
      noteId: 'note-1', title: 'Title', markdown: 'body', baseRevision: 3, localVersion: 4,
      updatedAt: 100, syncState: 'saving' as const, mutationId: 'm1',
    };
    const saved = {
      id: 'note-1', title: 'Title', kind: 'thought' as const, status: 'inbox' as const, markdown: 'body',
      createdAt: 90, updatedAt: 120, capturedVia: { channel: 'harmony' }, remoteVersion: 4, localVersion: 4,
    };
    expect(reconcileNoteSave(sent, sent, saved, 'm2')).toMatchObject({
      draft: { noteId: 'note-1', baseRevision: 4, localVersion: 4, syncState: 'clean' }, needsSync: false,
    });
  });

  it('round-trips structured rich blocks including highlights, callouts, tables, code, tasks and inline attachments', () => {
    const source = [
      '# Roadmap',
      '',
      'Focus on ==amber== and =={mint}mint== highlights with **bold** and ~~strike~~.',
      '',
      '- [ ] First task',
      '  - [x] Nested done',
      '',
      '> [!TIP]',
      '> Keep the canvas calm.',
      '',
      '| Item | Owner |',
      '| --- | --- |',
      '| Editor | Mobile |',
      '',
      '```ts',
      'const ready = true;',
      '```',
      '',
      '---',
      '',
      '![Sketch|thumb](xopc-attachment://notes/n1/img1)',
      '',
      '[Spec.pdf](xopc-attachment://notes/n1/file1)',
    ].join('\n');

    const blocks = parseNoteDocument(source);
    expect(blocks.map((b) => b.kind)).toEqual([
      'heading', 'paragraph', 'todo', 'todo', 'callout', 'table', 'code', 'divider', 'image', 'attachment',
    ]);
    expect(blocks[8].compactImage).toBe(true);
    expect(serializeNoteDocument(blocks)).toBe(source);

    const inlineRuns = parseNoteInlineRuns('Check =={blue}focus== and `code`');
    expect(inlineRuns.find((r) => r.highlight === 'blue')?.text).toBe('focus');
    expect(markdownSpans('Read ==key== and =={coral}risk==').filter((s) => s.kind === 'highlight')).toEqual([
      expect.objectContaining({ text: 'key', highlightTone: 'amber' }),
      expect.objectContaining({ text: 'risk', highlightTone: 'coral' }),
    ]);
  });

  it('toggles checklists by index while skipping fenced code blocks and inserts attachments at cursor block', () => {
    const md = ['```md', '- [ ] fenced', '```', '', '- [ ] one', '- [x] two'].join('\n');
    const toggled = toggleMarkdownTaskAtIndex(md, 0, true);
    expect(toggled).toContain('- [ ] fenced');
    expect(toggled).toContain('- [x] one');
    expect(toggleMarkdownTaskAtIndex(toggled, 1, false)).toContain('- [ ] two');

    const doc = 'First paragraph\n\nSecond paragraph';
    const inserted = insertAttachmentMarkdownAtBlock(doc, '![Photo](xopc-attachment://notes/n1/a1)', 0);
    expect(inserted).toBe('First paragraph\n\n![Photo](xopc-attachment://notes/n1/a1)\n\nSecond paragraph');

    expect(applyHighlightToText('Hello world', 6, 11, 'purple')).toBe('Hello =={purple}world==');
    expect(applyHighlightToText('Hello =={purple}world==', 0, 23, '')).toBe('Hello world');
  });

  it('applies markdown line-start shortcuts and smart backspace demote/merge', () => {
    const p = () => createEmptyNoteBlock('paragraph', '');

    const h1 = applyMarkdownLineShortcut(p(), '# Title');
    expect(h1?.blocks).toHaveLength(1);
    expect(h1?.blocks[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Title' });

    expect(applyMarkdownLineShortcut(p(), '## Sub')?.blocks[0]).toMatchObject({ kind: 'heading', level: 2, text: 'Sub' });
    expect(applyMarkdownLineShortcut(p(), '### Minor')?.blocks[0]).toMatchObject({ kind: 'heading', level: 3, text: 'Minor' });
    expect(applyMarkdownLineShortcut(p(), '- Bullet')?.blocks[0]).toMatchObject({ kind: 'bullet', text: 'Bullet' });
    expect(applyMarkdownLineShortcut(p(), '* Star')?.blocks[0]).toMatchObject({ kind: 'bullet', text: 'Star' });
    expect(applyMarkdownLineShortcut(p(), '3. Third')?.blocks[0]).toMatchObject({ kind: 'numbered', order: 3, text: 'Third' });
    expect(applyMarkdownLineShortcut(p(), '[] Open')?.blocks[0]).toMatchObject({ kind: 'todo', checked: false, text: 'Open' });
    expect(applyMarkdownLineShortcut(p(), '[ ] Task')?.blocks[0]).toMatchObject({ kind: 'todo', checked: false, text: 'Task' });
    expect(applyMarkdownLineShortcut(p(), '[x] Done')?.blocks[0]).toMatchObject({ kind: 'todo', checked: true, text: 'Done' });
    expect(applyMarkdownLineShortcut(p(), '> Quote')?.blocks[0]).toMatchObject({ kind: 'quote', text: 'Quote' });

    const divider = applyMarkdownLineShortcut(p(), '---');
    expect(divider?.blocks.map((b) => b.kind)).toEqual(['divider', 'paragraph']);
    expect(divider?.focusOffset).toBe(1);

    // Non-paragraph blocks and ordinary text are ignored
    expect(applyMarkdownLineShortcut(createEmptyNoteBlock('heading', ''), '# Nested')).toBeUndefined();
    expect(applyMarkdownLineShortcut(p(), 'Normal text')).toBeUndefined();

    // Demote styled blocks back to plain paragraph
    const styled = parseNoteDocument('## Heading\n\n- Bullet\n\n- [x] Todo\n\n> Quote');
    for (let idx = 0; idx < styled.length; idx++) {
      const res = demoteOrMergeBlock(styled, idx);
      expect(res.changed).toBe(true);
      expect(res.focusIndex).toBe(idx);
      expect(res.caretOffset).toBe(0);
      expect(res.blocks[idx].kind).toBe('paragraph');
    }

    // Empty paragraph at index > 0 is removed and focuses previous block at its text end
    const withEmpty = [createEmptyNoteBlock('paragraph', 'First'), createEmptyNoteBlock('paragraph', '')];
    const removed = demoteOrMergeBlock(withEmpty, 1);
    expect(removed.changed).toBe(true);
    expect(removed.focusIndex).toBe(0);
    expect(removed.caretOffset).toBe(5);
    expect(removed.blocks).toHaveLength(1);
    expect(removed.blocks[0].text).toBe('First');

    // Non-empty paragraph at index > 0 merges into previous text block with caret at join offset
    const twoParas = [createEmptyNoteBlock('paragraph', 'Hello '), createEmptyNoteBlock('paragraph', 'world')];
    const merged = demoteOrMergeBlock(twoParas, 1);
    expect(merged.changed).toBe(true);
    expect(merged.focusIndex).toBe(0);
    expect(merged.caretOffset).toBe(6);
    expect(merged.blocks).toHaveLength(1);
    expect(merged.blocks[0].text).toBe('Hello world');

    // First plain paragraph cannot demote further
    expect(demoteOrMergeBlock(twoParas, 0).changed).toBe(false);
  });

  it('keeps unified paper-first layout with zero bottom edit button and multi-clip recording strip', () => {
    const notesView = readFileSync(new URL('../entry/src/main/ets/view/NotesView.ets', import.meta.url), 'utf8');
    const editorView = readFileSync(new URL('../entry/src/main/ets/view/NativeNoteEditor.ets', import.meta.url), 'utf8');
    const recordingView = readFileSync(new URL('../entry/src/main/ets/view/NoteRecordingViews.ets', import.meta.url), 'utf8');
    const markdownView = readFileSync(new URL('../entry/src/main/ets/view/MarkdownView.ets', import.meta.url), 'utf8');
    const notesTabView = readFileSync(new URL('../entry/src/main/ets/view/NotesTabView.ets', import.meta.url), 'utf8');
    expect(notesView).not.toContain('detailToolbar()');
    expect(notesView).not.toContain("app.string.edit_note");
    expect(notesView).not.toContain("id('note-add-attachment')");
    expect(notesView).not.toContain("app.string.note_tab_summary");
    expect(notesView).not.toContain("XopcDiscussionNoteView");
    expect(notesView).toContain('XopcNoteLiveRecordingBar');
    expect(notesView).toContain('XopcNoteRecordingsStrip');
    expect(notesView).toContain('XopcNoteTranscriptSheet');
    expect(notesView).toContain("id('note-reading-trailing-tap')");
    expect(notesView).toContain("id('note-status-pill')");
    expect(notesView).toContain("id('note-continue-chat')");
    expect(notesView).not.toContain("id('note-ai-trigger')");
    expect(editorView).toContain("id('note-keyboard-accessory')");
    expect(editorView).toContain("id('note-format-drawer')");
    expect(editorView).toContain("id('note-tool-photo')");
    expect(editorView).toContain('TextAreaController');
    expect(editorView).toContain('caretPosition(');
    expect(editorView).toContain('ScrollSource.DRAG');
    expect(editorView).not.toContain('.onScrollStart(');
    expect(editorView).toContain('lastBackspaceHandledAt');
    expect(editorView).toContain('pendingEmit');
    expect(markdownView).toContain('lastSpanHandledAt');
    expect(notesTabView).toContain('onItemsChanged()');
    expect(notesTabView).toContain("app.string.unarchive");
    expect(recordingView).toContain("id('note-recording-insert-timestamp')");
  });
});

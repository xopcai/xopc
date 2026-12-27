// @vitest-environment jsdom
import { beforeEach, describe, it, expect } from 'vitest';
import { contextRefWireToken } from '@xopcai/gateway-contract';
import type { CommandEntry } from '@/features/chat/palette/command-palette.types';
import {
  applyWireToEditor,
  createComposerSentinelBr,
  getWireCaretOffset,
  handleComposerBackspace,
  updateComposerSkillLabels,
  updateComposerContextRefLabels,
  listSkillNamesInWire,
  normalizeOrphanComposerDom,
  removeSkillTokenAtOrBeforeCaret,
  removeTrailingSkillTokenBeforeCaret,
  serializeEditorToWire,
  stripLoneBrowserEmptyBr,
} from '@/features/chat/composer/composer-editor-wire';
import { syncComposerPlaceholderClass } from '@/features/chat/composer/use-composer-editor';
import { PERSONAL_COMPOSER_CAPABILITIES } from '@/features/chat/composer/composer-capabilities';
import { externalWireTokensFromCommands } from '@/features/chat/palette/external-wire-tokens';
import { refreshSlashCommandWireIndex } from '@/features/chat/palette/slash-command-wire';

describe('removeSkillTokenAtOrBeforeCaret', () => {
  it('removes token when caret is at end of token', () => {
    const w = '/skill:a /skill:b';
    const endB = w.length;
    expect(removeSkillTokenAtOrBeforeCaret(w, endB)).toEqual({
      wire: '/skill:a ',
      caret: 9,
    });
  });

  it('removes first token when caret inside it', () => {
    expect(removeSkillTokenAtOrBeforeCaret('/skill:foo x', 8)).toEqual({
      wire: ' x',
      caret: 0,
    });
  });
});

describe('listSkillNamesInWire', () => {
  it('collects all skill tokens', () => {
    expect([...listSkillNamesInWire('/skill:a /skill:b x')].sort()).toEqual(['a', 'b']);
  });
});

describe('removeTrailingSkillTokenBeforeCaret', () => {
  it('removes last token when caret is immediately after token (suffix match)', () => {
    const w = '/skill:a /skill:b';
    // caret one past last char of /skill:b — same as len
    expect(removeTrailingSkillTokenBeforeCaret(w, w.length)).toEqual({
      wire: '/skill:a ',
      caret: 9,
    });
  });

  it('at EOW removes token plus trailing spaces after palette-style insert', () => {
    const w = '/skill:foo ';
    expect(removeTrailingSkillTokenBeforeCaret(w, w.length)).toEqual({
      wire: '',
      caret: 0,
    });
  });

  it('does not remove skill when caret is after a separator space before more text', () => {
    const w = '/skill:foo bar';
    // Caret immediately after the space between skill and "bar"
    expect(removeTrailingSkillTokenBeforeCaret(w, '/skill:foo '.length)).toBeNull();
  });
});

const slashCmdFixtures: CommandEntry[] = [
  {
    id: 'session.clear',
    name: 'clear',
    aliases: [],
    description: '',
    category: 'session',
    acceptsArgs: true,
    acceptsContext: false,
    examples: [],
  },
];

describe('slash command pills', () => {
  beforeEach(() => {
    refreshSlashCommandWireIndex(slashCmdFixtures);
  });

  it('round-trips /clear via pill DOM', () => {
    const root = document.createElement('div');
    applyWireToEditor(root, '/clear ');
    expect(root.querySelector('.chat-command-pill')).toBeTruthy();
    expect(serializeEditorToWire(root)).toBe('/clear ');
  });
});

describe('serializeEditorToWire', () => {
  it('round-trips an inline context reference and keeps following CJK text separate', () => {
    const root = document.createElement('div');
    updateComposerContextRefLabels(root, () => ({
      title: '您的重要创意.pptx', kind: 'file', fileKind: 'file',
    }));
    const token = contextRefWireToken('ref_1');
    applyWireToEditor(root, token);
    const afterPill = root.childNodes[root.childNodes.length - 1];
    expect(afterPill?.nodeType).toBe(Node.TEXT_NODE);
    afterPill.textContent = (afterPill.textContent ?? '') + '分析';
    expect(root.querySelector('.chat-context-ref-pill')?.textContent).toBe('@您的重要创意.pptx');
    expect(serializeEditorToWire(root)).toBe(`${token} 分析`);
  });

  it('keeps context identity out of the visible label', () => {
    const root = document.createElement('div');
    updateComposerContextRefLabels(root, () => ({ title: 'Meeting Notes.docx', kind: 'file' }));
    applyWireToEditor(root, contextRefWireToken('meeting_notes'));
    expect(root.textContent).toContain('@Meeting Notes.docx');
    expect(serializeEditorToWire(root)).toBe(contextRefWireToken('meeting_notes'));
  });

  it('wraps context ref pill text in a truncatable label span across render and label updates', () => {
    const root = document.createElement('div');
    const token = contextRefWireToken('note_1');
    applyWireToEditor(root, `更新下 ${token} 这个文档`);

    const pill = root.querySelector<HTMLElement>('.chat-context-ref-pill');
    expect(pill).not.toBeNull();
    expect(pill?.querySelector('.chat-context-ref-pill-label')?.textContent).toBe('@reference');

    updateComposerContextRefLabels(root, () => ({
      title: '一、实时公网交互榜（Live-Web Benchmark）',
      kind: 'note',
    }));

    const label = pill?.querySelector('.chat-context-ref-pill-label');
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe('@一、实时公网交互榜（Live-Web Benchmark）');
    expect(pill?.dataset.refKind).toBe('note');
    expect(pill?.title).toBe('一、实时公网交互榜（Live-Web Benchmark）');
    expect(serializeEditorToWire(root)).toBe(`更新下 ${token} 这个文档`);
  });
});

describe('normalizeOrphanComposerDom', () => {
  it('preserves space-only content (wire non-empty; placeholder class stays off)', () => {
    const root = document.createElement('div');
    root.appendChild(document.createTextNode(' '));
    expect(normalizeOrphanComposerDom(root)).toBe(' ');
    expect(serializeEditorToWire(root)).toBe(' ');
    expect(root.childNodes.length).toBe(1);
  });

  it('clears ZWSP-only DOM (wire strips ZWSP but nodes could remain)', () => {
    const root = document.createElement('div');
    root.appendChild(document.createTextNode('\u200b'));
    expect(normalizeOrphanComposerDom(root)).toBe('');
    expect(root.childNodes.length).toBe(0);
  });

  it('preserves a lone BR (wire is newline; not an orphan)', () => {
    const root = document.createElement('div');
    root.appendChild(document.createElement('br'));
    expect(normalizeOrphanComposerDom(root)).toBe('\n');
    expect(serializeEditorToWire(root)).toBe('\n');
  });

  it('ignores sentinel BR during serialization and Shift+Enter block transitions', () => {
    const root = document.createElement('div');
    root.appendChild(createComposerSentinelBr());
    expect(serializeEditorToWire(root)).toBe('');

    const block = document.createElement('div');
    block.appendChild(document.createElement('br'));
    root.appendChild(block);
    expect(serializeEditorToWire(root)).toBe('\n');
  });

  it('syncs sentinel BR for empty state, skips mutation while composing, and removes it on text', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      syncComposerPlaceholderClass(root, '');
      expect(root.classList.contains('composer-input-empty')).toBe(true);
      expect(root.childNodes).toHaveLength(1);
      expect(root.firstElementChild?.getAttribute('data-composer-sentinel')).toBe('true');

      root.replaceChildren(document.createTextNode(''));
      syncComposerPlaceholderClass(root, '', { composing: true });
      expect(root.classList.contains('composer-input-empty')).toBe(true);
      expect(root.querySelector('br[data-composer-sentinel]')).toBeNull();

      root.replaceChildren(createComposerSentinelBr(), document.createTextNode('hello'));
      syncComposerPlaceholderClass(root, 'hello');
      expect(root.classList.contains('composer-input-empty')).toBe(false);
      expect(root.querySelector('br[data-composer-sentinel]')).toBeNull();
      expect(serializeEditorToWire(root)).toBe('hello');

      // Preserves an existing lone sentinel BR in normalizeOrphanComposerDom without DOM churn.
      const sentinel = createComposerSentinelBr();
      root.replaceChildren(sentinel);
      expect(normalizeOrphanComposerDom(root)).toBe('');
      expect(root.firstChild).toBe(sentinel);

      // Promotes a sentinel BR before a block sibling rather than deleting line 1.
      const nextBlock = document.createElement('div');
      nextBlock.textContent = 'line2';
      root.replaceChildren(createComposerSentinelBr(), nextBlock);
      syncComposerPlaceholderClass(root, '\nline2');
      expect(root.firstElementChild?.tagName).toBe('BR');
      expect(root.firstElementChild?.hasAttribute('data-composer-sentinel')).toBe(false);

      root.innerHTML = '<br>';
      expect(stripLoneBrowserEmptyBr(root)).toBe(true);
      expect(root.childNodes).toHaveLength(0);
    } finally {
      root.remove();
    }
  });

  it('preserves newlines between sibling block divs (Chrome multi-line input)', () => {
    const root = document.createElement('div');
    const d1 = document.createElement('div');
    d1.textContent = 'line1';
    const d2 = document.createElement('div');
    d2.textContent = 'line2';
    root.appendChild(d1);
    root.appendChild(d2);
    expect(serializeEditorToWire(root)).toBe('line1\nline2');
  });

  it('preserves newlines when text is followed by a nested block div', () => {
    const root = document.createElement('div');
    root.appendChild(document.createTextNode('line1'));
    const inner = document.createElement('div');
    inner.appendChild(document.createTextNode('line2'));
    root.appendChild(inner);
    expect(serializeEditorToWire(root)).toBe('line1\nline2');
  });

  it('preserves newlines inside nested block divs', () => {
    const root = document.createElement('div');
    const outer = document.createElement('div');
    outer.appendChild(document.createTextNode('line1'));
    const inner = document.createElement('div');
    inner.appendChild(document.createTextNode('line2'));
    outer.appendChild(inner);
    root.appendChild(outer);
    expect(serializeEditorToWire(root)).toBe('line1\nline2');
  });

  it('preserves newlines from br inside a single div', () => {
    const root = document.createElement('div');
    root.appendChild(document.createTextNode('line1'));
    root.appendChild(document.createElement('br'));
    root.appendChild(document.createTextNode('line2'));
    expect(serializeEditorToWire(root)).toBe('line1\nline2');
  });

  it('preserves text with non-whitespace characters', () => {
    const root = document.createElement('div');
    root.appendChild(document.createTextNode(' hi '));
    expect(normalizeOrphanComposerDom(root)).toBe(' hi ');
    expect(root.childNodes.length).toBe(1);
  });
});


describe('composer selection and atomic deletion', () => {
  function editor(wire: string, caret = wire.length) {
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    applyWireToEditor(root, wire, caret);
    return root;
  }

  it.each(['/skill:summarize ', '/skill:summarize', '/skill:summarize\u00a0'])(
    'reads the caret without changing DOM or selection, then deletes %j once', (wire) => {
      const root = editor(wire);
      const html = root.innerHTML;
      const selection = window.getSelection()!;
      const node = selection.anchorNode;
      const offset = selection.anchorOffset;
      for (let i = 0; i < 3; i++) expect(getWireCaretOffset(root)).toBe(wire.length);
      expect(root.innerHTML).toBe(html);
      expect(selection.anchorNode).toBe(node);
      expect(selection.anchorOffset).toBe(offset);
      expect(selection.isCollapsed).toBe(true);
      expect(handleComposerBackspace(root)).toBe(true);
      expect(serializeEditorToWire(root)).toBe('');
    },
  );

  it('deletes consecutive pills one at a time', () => {
    const root = editor('/skill:one /skill:two ');
    expect(handleComposerBackspace(root)).toBe(true);
    expect(serializeEditorToWire(root)).toBe('/skill:one ');
    expect(handleComposerBackspace(root)).toBe(true);
    expect(serializeEditorToWire(root)).toBe('');
  });

  it('preserves following CJK text when deleting an adjacent pill', () => {
    const root = editor('/skill:one 中文', '/skill:one'.length);
    expect(getWireCaretOffset(root)).toBe('/skill:one'.length);
    expect(handleComposerBackspace(root)).toBe(true);
    expect(serializeEditorToWire(root)).toBe(' 中文');
  });

  it.each(['/skill:one 正文', '/skill:one\n', '/skill:one 文字\n下一行'])(
    'does not delete a pill across text or a newline: %j', (wire) => {
      const root = editor(wire);
      expect(handleComposerBackspace(root)).toBe(false);
      expect(serializeEditorToWire(root)).toBe(wire);
    },
  );

  it('preserves noncollapsed selections while reading their start', () => {
    const root = editor('hello');
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(root.firstChild!, 1);
    range.setEnd(root.firstChild!, 4);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(getWireCaretOffset(root)).toBe(1);
    expect(selection.toString()).toBe('ell');
    expect(handleComposerBackspace(root)).toBe(false);
  });

  it('updates labels without changing draft or caret and retains labels on reconstruction', () => {
    const root = editor('/skill:summarize 你好');
    const selection = window.getSelection()!;
    const node = selection.anchorNode;
    const offset = selection.anchorOffset;
    updateComposerSkillLabels(root, () => '内容摘要');
    expect(root.querySelector('[data-skill]')?.textContent).toBe('/内容摘要');
    expect(serializeEditorToWire(root)).toBe('/skill:summarize 你好');
    expect(selection.anchorNode).toBe(node);
    expect(selection.anchorOffset).toBe(offset);
    applyWireToEditor(root, '/skill:summarize ');
    expect(root.querySelector('[data-skill]')?.textContent).toBe('/内容摘要');
  });
});

describe('Personal AI composer wire input', () => {
  it('renders commands, Skills, and reference pills consistently with standard chat', () => {
    refreshSlashCommandWireIndex([{ name: 'new', aliases: [], acceptsArgs: false } as unknown as CommandEntry]);
    const root = document.createElement('div');
    document.body.append(root);
    const text = `/new /skill:weather ${contextRefWireToken('ref-1')}`;
    applyWireToEditor(root, text, undefined, PERSONAL_COMPOSER_CAPABILITIES);
    expect(root.querySelector('[data-slash-command]')).not.toBeNull();
    expect(root.querySelector('[data-skill]')).not.toBeNull();
    expect(root.querySelector('[data-context-ref-id]')).not.toBeNull();
    expect(serializeEditorToWire(root)).toBe(text);
    root.remove();
  });
});

describe('external agent skill and command pills', () => {
  beforeEach(() => {
    refreshSlashCommandWireIndex([
      {
        id: 'session.compact',
        name: 'compact',
        aliases: [],
        description: '',
        category: 'session',
        acceptsArgs: false,
        acceptsContext: false,
        examples: [],
      },
    ]);
  });

  it('renders Antigravity external command/workflow tokens as pills and round-trips leading /<name>', () => {
    const tokens = externalWireTokensFromCommands([
      { name: 'wt-start-worktree', description: 'Start worktree', source: 'command' },
      { name: 'stitch::generate-design', description: 'Generate design', source: 'command' },
    ]);
    const root = document.createElement('div');
    document.body.replaceChildren(root);

    applyWireToEditor(root, '/wt-start-worktree 修复这个问题', '/wt-start-worktree '.length, undefined, tokens);
    const pill = root.querySelector<HTMLElement>('.chat-command-pill');
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toBe('/wt-start-worktree');
    expect(serializeEditorToWire(root)).toBe('/wt-start-worktree 修复这个问题');

    applyWireToEditor(root, '/stitch::generate-design landing page', undefined, undefined, tokens);
    expect(root.querySelector('.chat-command-pill')?.textContent).toBe('/stitch::generate-design');
    expect(serializeEditorToWire(root)).toBe('/stitch::generate-design landing page');
  });

  it('renders Codex external source="skill" tokens as skill pills that serialize back to /<name> and shadow host commands', () => {
    const tokens = externalWireTokensFromCommands([
      { name: 'review-agent', description: 'Review diff', source: 'skill' },
      { name: 'compact', description: 'Codex compact skill', source: 'skill' },
    ]);
    const root = document.createElement('div');
    document.body.replaceChildren(root);

    applyWireToEditor(root, '/review-agent 检查改动', undefined, undefined, tokens);
    const pill = root.querySelector<HTMLElement>('[data-external-skill="review-agent"]');
    expect(pill).not.toBeNull();
    expect(pill?.className).toBe('chat-skill-pill');
    expect(pill?.textContent).toBe('/review-agent');
    expect(serializeEditorToWire(root)).toBe('/review-agent 检查改动');

    // External skill takes precedence over a same-named host command.
    applyWireToEditor(root, '/compact ', undefined, undefined, tokens);
    expect(root.querySelector('[data-external-skill="compact"]')).not.toBeNull();
    expect(root.querySelector('[data-slash-command="compact"]')).toBeNull();
    expect(serializeEditorToWire(root)).toBe('/compact ');
  });

  it('keeps CJK text separated when typed directly after an external pill', () => {
    const tokens = externalWireTokensFromCommands([
      { name: 'wt-start-worktree', source: 'command' },
    ]);
    const root = document.createElement('div');
    applyWireToEditor(root, '/wt-start-worktree', undefined, undefined, tokens);
    const afterPill = root.childNodes[root.childNodes.length - 1];
    expect(afterPill?.nodeType).toBe(Node.TEXT_NODE);
    afterPill.textContent = (afterPill.textContent ?? '') + '修复这个问题';
    expect(serializeEditorToWire(root)).toBe('/wt-start-worktree 修复这个问题');
  });

  it('deletes external pills atomically on Backspace without deleting across text or newlines', () => {
    const tokens = externalWireTokensFromCommands([
      { name: 'wt-start-worktree', source: 'command' },
      { name: 'review-agent', source: 'skill' },
    ]);
    const root = document.createElement('div');
    document.body.replaceChildren(root);

    applyWireToEditor(root, '/wt-start-worktree ', '/wt-start-worktree '.length, undefined, tokens);
    expect(handleComposerBackspace(root)).toBe(true);
    expect(serializeEditorToWire(root)).toBe('');

    applyWireToEditor(root, '/review-agent 修复', '/review-agent'.length, undefined, tokens);
    expect(handleComposerBackspace(root)).toBe(true);
    expect(serializeEditorToWire(root)).toBe(' 修复');

    applyWireToEditor(root, '/review-agent 修复', '/review-agent 修复'.length, undefined, tokens);
    expect(handleComposerBackspace(root)).toBe(false);
    expect(serializeEditorToWire(root)).toBe('/review-agent 修复');

    applyWireToEditor(root, '/review-agent\n', '/review-agent\n'.length, undefined, tokens);
    expect(handleComposerBackspace(root)).toBe(false);
  });

  it('only renders external tokens at the leading position and ignores paths or mid-sentence mentions', () => {
    const tokens = externalWireTokensFromCommands([
      { name: 'wt-start-worktree', source: 'command' },
      { name: 'review-agent', source: 'skill' },
    ]);
    const root = document.createElement('div');

    applyWireToEditor(root, '请看 /wt-start-worktree 文档', undefined, undefined, tokens);
    expect(root.querySelector('.chat-command-pill')).toBeNull();
    expect(root.querySelector('.chat-skill-pill')).toBeNull();

    applyWireToEditor(root, '/wt-start-worktree/scripts/run.sh', undefined, undefined, tokens);
    expect(root.querySelector('.chat-command-pill')).toBeNull();
  });
});

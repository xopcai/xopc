// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LongHistoryTail } from '../../messages/measuring-chat-tail';
import { HistoryMarkdown, splitHistory } from '../markdown/history-markdown';
import { ChatMarkdownRenderer } from '../markdown/chat-markdown-renderer';
import { graphemeCommitBoundary, splitRevealText } from '../markdown/text-segments';

function historySections(source: string, tailChars?: number) {
  return splitHistory(source, tailChars)?.parts;
}

describe('React chat Markdown', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div'); document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.useRealTimers();
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  });
  const render = (content: string, streaming = false) => act(() => root.render(
    <StrictMode><MemoryRouter><ChatMarkdownRenderer content={content} streaming={streaming} /></MemoryRouter></StrictMode>,
  ));

  it('preserves independent blocks and never splits fences or document-wide references', () => {
    const paragraph = 'A long paragraph. '.repeat(50);
    const fence = '```ts\n' + (paragraph + '\n\n## inner heading\n').repeat(5) + '\n```';
    const text = [paragraph, paragraph, fence, paragraph, paragraph, paragraph].join('\n\n');
    const parts = historySections(text)!;
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(text);
    expect(parts.some(part => part.includes(fence))).toBe(true);
    expect(historySections(text + '\n\n[ref]: https://example.org')).toBeUndefined();
    expect(historySections(text + '\n\n$$x$$')).toBeUndefined();
    expect(historySections(text.replace('```ts', '```chart'))).toBeUndefined();
    expect(historySections(text + '\n\n<div>HTML</div>')).toBeUndefined();
    expect(historySections(paragraph.repeat(6))).toBeUndefined();
  });

  it('counts vertical space in fenced code without splitting a code block', () => {
    const preamble = 'Independent paragraph. '.repeat(200);
    const fence = '```ts\n' + 'const value = 1;\n'.repeat(45) + '```';
    const text = [preamble, '## Example', fence, 'Last line'].join('\n\n');
    const parts = historySections(text, 2600)!;
    expect(parts.join('')).toBe(text);
    expect(parts.at(-1)).toBe(fence + '\n\nLast line');
  });

  it('treats code literals as local while keeping document-wide syntax in prose intact', () => {
    const paragraph = 'An independent section. '.repeat(30);
    const fence = '```ts\nif (i < n) console.log("$", "[ref](#section)", "id=x");\n```';
    const text = [paragraph, paragraph, fence, ...Array<string>(6).fill(paragraph)].join('\n\n');
    const parts = historySections(text, 2600)!;
    expect(parts.join('')).toBe(text);
    expect(parts.at(-1)!.length).toBeGreaterThanOrEqual(2600);
    expect(parts.some(part => part.includes(fence))).toBe(true);
    expect(historySections(text.replace('```ts', '```math'))).toBeUndefined();
    for (const suffix of ['[ref](#section)', 'note[^n]', 'a $b$', '[a][b]', 'a <b>word</b>']) {
      expect(historySections(text + '\n\n' + suffix)).toBeUndefined();
    }
  });

  it('renders the last section first and keeps the answer mounted while backfilling', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(fn => { frames.set(++id, fn); return id; });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(key => { frames.delete(key); });
    const next = async () => act(async () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(fn => fn(0));
    });
    const source = Array.from({ length: 24 }, (_, n) =>
      '## Section ' + n + '\n\n' + 'some more text '.repeat(24)).join('\n\n') + '\n\n**End**';
    act(() => root.render(<MemoryRouter><div data-chat-scroll-viewport>
      <LongHistoryTail value><ChatMarkdownRenderer content={source} /></LongHistoryTail>
    </div></MemoryRouter>));
    const end = container.querySelector('strong');
    expect(end?.textContent).toBe('End');
    expect(container.querySelectorAll('h2').length).toBeLessThan(24);
    await next();
    await next();
    expect(container.querySelectorAll('h2')).toHaveLength(24);
    expect(container.querySelector('strong')).toBe(end);
  });

  it.each([
    'Summary.\n\n1. First step.\n2. 第二项。\n3. Last step.',
    '1. First\n2. [See details](https://example.org)\n3. **Important**',
    '1. First\n   - Child\n2. Second',
    '1. First\n\n2. Second',
    '1. First\n2. www.example.com',
    '1. First\n2. <script>text</script>',
  ])('keeps static list semantics in the initial history window for %s', source => {
    render(source);
    const expected = container.querySelector('.markdown-body')!.innerHTML;
    act(() => root.render(<MemoryRouter><LongHistoryTail value>
      <ChatMarkdownRenderer content={source} />
    </LongHistoryTail></MemoryRouter>));
    expect(container.querySelector('.markdown-body')!.innerHTML).toBe(expected);
  });

  it('keeps plain headings, punctuation and fenced code exact in the initial window', () => {
    const code = 'const text = "<test>";\n\nif (a < b) log(text);';
    const tail = ['## Report', 'A short summary. '.repeat(4).trim(), '```ts\n' + code + '\n```', '## After', 'Final text. '.repeat(176).trim()];
    const text = ['Preamble. '.repeat(500), ...tail].join('\n\n');
    act(() => root.render(<MemoryRouter><div data-chat-scroll-viewport>
      <LongHistoryTail value><ChatMarkdownRenderer content={text} /></LongHistoryTail>
    </div></MemoryRouter>));
    expect(container.querySelector('pre code')?.textContent).toBe(code);
    expect(container.querySelector('h2')?.textContent).toBe('Report');
    expect(container.querySelector('test')).toBeNull();
    expect(container.textContent).not.toContain('Preamble');
  });

  it('anchors before overscan changes, then yields immediately to new scroll input', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(fn => frames.push(fn));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    act(() => root.render(<div data-chat-scroll-viewport><div data-virtuoso-scroller>
      <HistoryMarkdown className="body" sections={[<p key="old">Earlier</p>, <p key="end">End</p>]} />
    </div></div>));
    const viewport = container.firstElementChild as HTMLElement;
    const scroller = viewport.firstElementChild as HTMLElement;
    const end = scroller.querySelector('p')!;
    Object.defineProperty(viewport, 'scrollHeight', { value: 1200 });
    viewport.scrollTop = 1200;
    let offset = 800;
    vi.spyOn(end, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, offset - viewport.scrollTop, 500, 800));
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -160 }));
    viewport.scrollTop -= 160;
    offset += 5;
    await act(async () => { frames.shift()!(0); frames.shift()!(16); });
    expect(viewport.scrollTop).toBe(1040);
    offset += 8000;
    scroller.style.height = '9205px';
    await Promise.resolve();
    expect(viewport.scrollTop).toBe(9045);
    offset -= 5;
    frames.shift()!(32);
    expect(viewport.scrollTop).toBe(9040);
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    viewport.scrollTop -= 100;
    scroller.style.height = '9210px';
    await Promise.resolve();
    expect(viewport.scrollTop).toBe(8940);
  });

  it('preserves continuous upward wheel input before backfill measurement without dropping backfill compensation', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(fn => frames.push(fn));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    act(() => root.render(<div data-chat-scroll-viewport><div data-virtuoso-scroller>
      <HistoryMarkdown className="body" sections={[<p key="old">Earlier</p>, <p key="end">End</p>]} />
    </div></div>));
    const viewport = container.firstElementChild as HTMLElement;
    const scroller = viewport.firstElementChild as HTMLElement;
    const end = scroller.querySelector('p')!;
    Object.defineProperty(viewport, 'scrollHeight', { value: 12000 });
    viewport.scrollTop = 1200;
    let offset = 800;
    vi.spyOn(end, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, offset - viewport.scrollTop, 500, 800));
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -160 }));
    viewport.scrollTop -= 160;
    await act(async () => { frames.shift()!(0); frames.shift()!(16); });
    expect(viewport.scrollTop).toBe(1040);

    // Trackpad inertia fires another wheel event BEFORE Virtuoso commits scroller.style.height.
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -80 }));
    viewport.scrollTop -= 80;
    expect(viewport.scrollTop).toBe(960);

    // Backfill height (+8000px) commits; must compensate +8000px while preserving the -80px wheel delta.
    offset += 8000;
    scroller.style.height = '9200px';
    await Promise.resolve();
    expect(viewport.scrollTop).toBe(8960);
  });

  it('keeps long literal replies complete when markup arrives or a fence closes', () => {
    const text = '长文本。'.repeat(6000);
    render(text, true);
    expect(container.querySelector('p')?.textContent).toBe(text);
    render(text + ' **结论**', false);
    expect(container.querySelector('strong')?.textContent).toBe('结论');
    const fence = String.fromCharCode(96).repeat(3);
    const code = 'let x = 1;\n'.repeat(11000);
    render(fence + 'js\n' + code, true);
    expect(container.querySelector('pre code')?.textContent).toBe(code.trimEnd());
    render(fence + 'js\n' + code + fence, false);
    expect(container.querySelector('pre code')?.textContent).toBe(code.trimEnd());
  });

  it('previews a remote Markdown image without fetching it through the gateway', async () => {
    const src = 'https://mdn.alipayobjects.com/one_clip/afts/img/o3DCToU2f2UAAAAAQ_AAAAgAoEACAQFr/original';
    render(`![1—3月销售额折线图](${src})\n\n2 月销售额最高，为 **18 万元**。`);
    const image = container.querySelector<HTMLImageElement>('img')!;
    expect(image.getAttribute('role')).toBe('button');
    expect(image.tabIndex).toBe(0);
    await act(async () => image.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('img')?.getAttribute('src')).toBe(src);
    expect(dialog?.querySelector('img')?.alt).toBe('1—3月销售额折线图');
    expect(container.querySelector('strong')?.textContent).toBe('18 万元');
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each(['Enter', ' '])('opens linked images with %s without following their enclosing link', async key => {
    const open = vi.fn(async () => ({ ok: true }));
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { shell: { openExternalUrl: open } } });
    render('[![Chart](https://example.com/chart.png)](https://example.com/report)');
    const image = container.querySelector('img')!;
    await act(async () => image.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('https://example.com/chart.png');
    expect(open).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button')?.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => image.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('previews authenticated workspace images using their already loaded blob URL', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:workspace-chart');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const load = vi.fn(async () => new Blob(['image'], { type: 'image/png' }));
    let resolveImage!: (blob: Blob) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { resolveImage = resolve; }));
    await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer
      content="![Chart](file:///workspace/chart.png)" onWorkspaceImageLoad={load}
    /></MemoryRouter>));
    expect(container.querySelector('img')?.hasAttribute('tabindex')).toBe(false);
    await act(async () => resolveImage(new Blob(['image'], { type: 'image/png' })));
    await act(async () => container.querySelector<HTMLImageElement>('img')?.click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('blob:workspace-chart');
    expect(load).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    act(() => root.render(null));
    expect(revoke).toHaveBeenCalledWith('blob:workspace-chart');
  });

  it('merges only a standalone generic link beside the same image and preserves download links', async () => {
    await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer onWorkspaceFileOpen={vi.fn()} content={'[查看高清图片](xopc://workspace/file?path=cat.jpg)\n\n![橘猫](xopc://workspace/file?path=cat.jpg)\n\n[下载图片](xopc://workspace/file?path=cat.jpg)\n\n[查看大图](xopc://workspace/file?path=other.jpg)'} /></MemoryRouter>));
    const links = Array.from(container.querySelectorAll('a'));
    expect(links[0].closest('p')?.hidden).toBe(true);
    expect(links[1].closest('p')?.hidden).toBe(false);
    expect(links[2].closest('p')?.hidden).toBe(false);
  });

  it('updates a streamed link when the adjacent image arrives, changes, or is removed', async () => {
    const source = '[View full-size image](https://example.com/first.png)';
    const show = async (content: string) => {
      await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer content={content} streaming /></MemoryRouter>));
      return container.querySelector('a')?.closest('p')?.hidden;
    };
    expect(await show(source)).toBe(false);
    expect(await show(source + '\n\n![First](https://example.com/first.png)')).toBe(true);
    expect(await show(source + '\n\n![Other](https://example.com/other.png)')).toBe(false);
    expect(await show(source + '\n\n![First](https://example.com/first.png)')).toBe(true);
    expect(await show(source)).toBe(false);
    expect(await show(source.replace('View full-size image', 'Download image') + '\n\n![First](https://example.com/first.png)')).toBe(false);
  });

  it('retries an authenticated image after a load failure', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:retry-cat');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(new Blob(['cat']));
    await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer
      content="![Cat](xopc://workspace/file?path=cat.jpg)" onWorkspaceImageLoad={load}
    /></MemoryRouter>));
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[role="status"] button')?.click());
    expect(load).toHaveBeenCalledTimes(2);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:retry-cat');
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it('uses the same image viewer for a descriptive file link and resets zoom when reopening', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cat');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const openFile = vi.fn();
    await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer
      content="[猫咪照片](xopc://workspace/file?path=cat.jpg)\n\n![Cat](xopc://workspace/file?path=cat.jpg)\n\n[下载图片](xopc://workspace/file?path=cat.jpg)"
      onWorkspaceImageLoad={async () => new Blob(['cat'])} onWorkspaceFileOpen={openFile}
    /></MemoryRouter>));
    await act(async () => container.querySelector<HTMLAnchorElement>('a')?.click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe('blob:cat');
    expect(openFile).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="dialog"]')!;
    const buttons = dialog.querySelectorAll('button');
    await act(async () => buttons[2].click());
    expect(dialog.textContent).toContain('150%');
    await act(async () => buttons[0].click());
    await act(async () => container.querySelector<HTMLImageElement>('img')?.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('100%');
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button')?.click());
    await act(async () => container.querySelectorAll<HTMLAnchorElement>('a')[1].click());
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('marks only image paragraphs as media and keeps single small images at their natural size', async () => {
    render('![Cat](https://example.com/cat.jpg)\n\nDescription ![icon](https://example.com/icon.png)');
    expect(container.querySelectorAll('p[data-chat-media]')).toHaveLength(1);
    const image = container.querySelector<HTMLImageElement>('img')!;
    Object.defineProperties(image, { naturalWidth: { value: 64 }, naturalHeight: { value: 48 } });
    await act(async () => image.dispatchEvent(new Event('load')));
    expect(image.closest<HTMLElement>('.chat-image-thumbnail')?.style.width).toBe('64px');
  });

  it('groups consecutive Markdown images into a circular image stack and opens a gallery lightbox', async () => {
    render('![Cat](https://example.com/cat.jpg)\n\n![Dog](https://example.com/dog.jpg)\n\nDescription ![icon](https://example.com/icon.png)');
    const stack = container.querySelector<HTMLElement>('[data-image-stack]');
    expect(stack).not.toBeNull();
    expect(stack?.dataset.imageStackCount).toBe('2');
    expect(stack?.dataset.imageStackActive).toBe('0');
    expect(container.querySelectorAll('p[data-chat-media]')).toHaveLength(0);

    // Inline image mixed with text stays a regular thumbnail.
    const inlineImg = Array.from(container.querySelectorAll<HTMLImageElement>('img'))
      .find((img) => img.getAttribute('src') === 'https://example.com/icon.png');
    expect(inlineImg?.closest('.chat-image-thumbnail')).not.toBeNull();

    // Circular wrap-around navigation in the stack: 0 -> 1 -> 0, and 0 -> 1 backwards.
    const nextBtn = stack!.querySelector<HTMLButtonElement>('button[aria-label="Next image"]')!;
    const prevBtn = stack!.querySelector<HTMLButtonElement>('button[aria-label="Previous image"]')!;
    await act(async () => nextBtn.click());
    expect(stack?.dataset.imageStackActive).toBe('1');
    await act(async () => nextBtn.click());
    expect(stack?.dataset.imageStackActive).toBe('0');
    await act(async () => prevBtn.click());
    expect(stack?.dataset.imageStackActive).toBe('1');

    // Clicking the active card opens the lightbox at the active image with gallery navigation.
    const activeCardBtn = stack!.querySelector<HTMLButtonElement>('[data-image-stack-active-card="true"] button')!;
    await act(async () => activeCardBtn.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('https://example.com/dog.jpg');
    expect(dialog.textContent).toContain('2 / 2');
    const lightboxNext = dialog.querySelector<HTMLButtonElement>('button[aria-label="Next image"]')!;
    await act(async () => lightboxNext.click());
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('https://example.com/cat.jpg');
    expect(dialog.textContent).toContain('1 / 2');
  });

  it('keeps complete paragraphs and the renderer mounted through tail growth and completion', () => {
    render('Stable.\n\nGrowing', true);
    const renderer = container.querySelector('.xopc-chat-markdown');
    const paragraph = container.querySelector('p');
    render('Stable.\n\nGrowing tail', true);
    expect(container.querySelector('p')).toBe(paragraph);
    render('Stable.\n\nGrowing tail', false);
    expect(container.querySelector('.xopc-chat-markdown')).toBe(renderer);
    expect(container.querySelector('p')).toBe(paragraph);
  });

  it('resolves cross-block reference definitions without losing earlier text', () => {
    render('Read [docs][ref].\n\nAnother paragraph.\n\n[ref]: https://example.com', true);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(container.textContent).toContain('Another paragraph.');
  });

  it('keeps raw HTML literal and blocks executable URLs', () => {
    render('<img src=x onerror=alert(1)>\n\n[bad](javascript:alert(1))');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('renders Chinese punctuation-bound emphasis and escaped internal links', () => {
    render('而是**"你现在的孤独感，有没有别的地方可以安放？"**\n\n[打开]\\(xopc://open?kind=session&key=test\\)');
    expect(container.querySelector('strong')?.textContent).toBe('"你现在的孤独感，有没有别的地方可以安放？"');
    expect(container.querySelector('a')?.getAttribute('href')).toContain('#/chat/');
  });

  it('does not replay existing text when a Markdown ancestor changes', () => {
    const animate = vi.fn(() => ({ currentTime: 0, cancel: vi.fn(), onfinish: null }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    render('**你好', true);
    animate.mockClear();
    render('**你好**', true);
    expect(animate).not.toHaveBeenCalled();
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  });

  it('starts fades for newly appended Chinese text, and cancels them on unmount', () => {
    const cancel = vi.fn();
    const animate = vi.fn(() => ({ currentTime: 0, cancel, onfinish: null }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    render('已有文字。', true);
    expect(animate).not.toHaveBeenCalled();
    render('已有文字。新增内容。', true);
    expect(animate, container.innerHTML).toHaveBeenCalled();
    expect(animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], {
      duration: 700, easing: 'cubic-bezier(.37,.55,.86,.88)', fill: 'both',
    });
    act(() => root.render(null));
    expect(cancel).toHaveBeenCalled();
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  });

  it('lets active text fades finish after streaming ends', () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const animate = vi.fn(() => ({ currentTime: 0, cancel, onfinish: null }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    render('已有文字。', true);
    render('已有文字。新增内容。', true);
    const segment = container.querySelector('[data-xopc-segment]');
    expect(segment).not.toBeNull();
    cancel.mockClear();
    render('已有文字。新增内容。', false);
    expect(container.querySelector('[data-xopc-segment]')).toBe(segment);
    expect(cancel).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(800));
    expect(container.querySelector('[data-xopc-segment]')).toBeNull();
    expect(container.textContent).toBe('已有文字。新增内容。');
  });

  it('counts generated whitespace once so earlier words never acquire new reveal offsets', () => {
    const animate = vi.fn(() => ({ currentTime: 0, cancel: vi.fn(), onfinish: null }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    render('已有文字。', true);
    for (const text of ['已有文字。 Streaming words', '已有文字。 Streaming words should', '已有文字。 Streaming words should remain stable.']) {
      render(text, true);
      expect(Number(container.querySelector('[data-xopc-watermark]')?.getAttribute('data-xopc-watermark'))).toBe(text.length);
      expect(container.querySelector('[data-xopc-segment="6"]')?.textContent).toBe('Streaming');
    }
  });

  it('segments continuous Chinese and never cuts a family emoji or combining grapheme', () => {
    expect(splitRevealText('我们一起分析').length).toBeGreaterThan(1);
    const text = 'a👨‍👩‍👧‍👦e\u0301';
    expect(graphemeCommitBoundary(text, 2)).toBe(12);
    expect(graphemeCommitBoundary(text, 13)).toBe(text.length);
    expect(graphemeCommitBoundary(text, 1)).toBe(1);
  });

  it('fades added text inside a still-open strong span instead of treating synthetic closers as edits', () => {
    const animate = vi.fn(() => ({ currentTime: 0, cancel: vi.fn(), onfinish: null }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    render('**已有', true);
    expect(animate).not.toHaveBeenCalled();
    render('**已有新增', true);
    expect(animate).toHaveBeenCalled();
    expect(container.querySelector('strong')?.textContent).toBe('已有新增');
  });
  it('updates workspace link callbacks without remounting the document', () => {
    const first = vi.fn(); const next = vi.fn();
    const content = '[file](file:///workspace/example.ts)';
    const show = (callback: typeof first) => act(() => root.render(
      <MemoryRouter><ChatMarkdownRenderer content={content} onWorkspaceFileOpen={callback} /></MemoryRouter>,
    ));
    show(first);
    const link = container.querySelector('a');
    show(next);
    expect(container.querySelector('a')).toBe(link);
    act(() => link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(first).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ path: '/workspace/example.ts' }));
  });

  it('keeps large and unfinished code complete instead of truncating it', () => {
    const code = 'const ready = true;\n'.repeat(6000);
    render('```typescript\n' + code, true);
    expect(container.querySelector('pre code')?.textContent).toBe(code.trimEnd());
    render('```typescript\n' + code + '```', false);
    expect(container.querySelector('pre code')?.textContent).toBe(code.trimEnd());
  });

  it('bounds active reveal work even for a large burst of Chinese text', () => {
    const active = new Set<object>();
    let peak = 0;
    const animate = vi.fn(() => {
      const animation = { currentTime: 0, cancel: () => { active.delete(animation); }, onfinish: null };
      active.add(animation); peak = Math.max(peak, active.size);
      return animation;
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    render('开始。', true);
    render('开始。' + '我们一起分析这个问题。'.repeat(500), true);
    expect(animate.mock.calls.length).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(256);
    expect(container.textContent).toContain('我们一起分析这个问题。'.repeat(500));
  });

  it('discards a link failure when its source document has been replaced', async () => {
    let complete: ((result: {ok: false; error: string}) => void) | undefined;
    Object.defineProperty(window, 'electronAPI', {configurable: true, value: {shell: {
      openExternalUrl: () => new Promise(resolve => {complete = resolve;}),
    }}});
    render('[Old link](https://example.com/old)');
    act(() => container.querySelector('a')?.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true})));
    render('New document.');
    await act(async () => complete?.({ok: false, error: 'Outdated error'}));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps tables semantic inside a separate keyboard-scrollable viewport', () => {
    render([
      '| Name | Amount or explanation |',
      '| --- | ---: |',
      '| Item | **−1,234.50%** |',
      '| Version | v2.7.0 |',
      '| Reference | 123456789012345678901234567890 |',
      '| Note | 300 requests succeeded after retrying |',
    ].join('\n'));
    expect(container.querySelector('.markdown-table-scroll')?.getAttribute('tabindex')).toBe('0');
    expect(container.querySelector<HTMLTableElement>('.markdown-table-scroll > table')?.style.minWidth).toBe('');
    expect(Array.from(container.querySelectorAll('td[data-markdown-align="right"]'), cell => cell.textContent))
      .toEqual(['−1,234.50%', 'v2.7.0', '123456789012345678901234567890', '300 requests succeeded after retrying']);
    expect(Array.from(container.querySelectorAll('td[data-markdown-compact-number]'), cell => cell.textContent))
      .toEqual(['−1,234.50%', 'v2.7.0']);
  });

  it('keeps a referenced workspace image distinct from a same-shaped app route', async () => {
    const load = vi.fn(async () => new Blob(['image']));
    await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer
      content={'![Chart][asset]\n\n[asset]: /projects/report.png'} onWorkspaceImageLoad={load}
    /></MemoryRouter>));
    expect(load).toHaveBeenCalledWith({path: '/projects/report.png', kind: 'absolute', line: undefined});
  });

  it('loads authenticated media://, xopc-file:, and gateway /api image sources in Markdown without breaking', async () => {
    const urls = ['blob:media-1', 'blob:file-1', 'blob:note-1', 'blob:read-1'];
    let urlIdx = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => urls[urlIdx++] ?? 'blob:extra');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const loadWorkspace = vi.fn(async () => new Blob(['ws'], { type: 'image/png' }));
    const loadMedia = vi.fn(async () => new Blob(['img'], { type: 'image/png' }));
    const jobId = 'a'.repeat(64);
    const md = [
      `![Generated](media://outbound/image-${jobId}-0.png)`,
      '![Uploaded](xopc-file:doc-1)',
      '![NoteImage](/api/notes/note-1/media/att-1)',
      '![ReadApi](/api/media/read?uri=media://outbound/photo.png&conversationId=chat-1)',
    ].join('\n\n');

    await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer
      content={md}
      onWorkspaceImageLoad={loadWorkspace}
      onMediaImageLoad={loadMedia}
    /></MemoryRouter>));

    expect(loadWorkspace).not.toHaveBeenCalled();
    // Consecutive images render as a 3-layer visible stack; the 4th loads when flipped into view.
    expect(loadMedia).toHaveBeenCalledTimes(3);
    expect(loadMedia).toHaveBeenNthCalledWith(1, `media://outbound/image-${jobId}-0.png`);
    expect(loadMedia).toHaveBeenNthCalledWith(2, 'xopc-file:doc-1');
    expect(loadMedia).toHaveBeenNthCalledWith(3, '/api/notes/note-1/media/att-1');
    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next image"]')!;
    await act(async () => nextBtn.click());
    expect(loadMedia).toHaveBeenCalledTimes(4);
    expect(loadMedia).toHaveBeenNthCalledWith(4, '/api/media/read?uri=media://outbound/photo.png&conversationId=chat-1');
    const imgs = Array.from(container.querySelectorAll<HTMLImageElement>('img'));
    expect(imgs.map((img) => img.getAttribute('src'))).toEqual(urls);
  });

  it('shows error state instead of rendering a broken empty-src img for rejected media schemes', async () => {
    const loadMedia = vi.fn(async () => new Blob(['img'], { type: 'image/png' }));
    await act(async () => root.render(<MemoryRouter><ChatMarkdownRenderer
      content="![Bad](media://outbound/../escape.png)"
      onMediaImageLoad={loadMedia}
    /></MemoryRouter>));
    expect(loadMedia).not.toHaveBeenCalled();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });

  it('requires double tildes for strikethrough so single-tilde ranges and approximations stay literal', () => {
    const renderFresh = (key: string, content: string, streaming = false) => act(() => root.render(
      <StrictMode><MemoryRouter><ChatMarkdownRenderer key={key} content={content} streaming={streaming} /></MemoryRouter></StrictMode>,
    ));
    const cjkSample = '### 三、迁移执行步骤（预计 35~45 分钟，真正写入停服窗口仅 **~2~3 分钟**）\n\n对比 ~/.xopc/a 和 ~/.xopc/b，以及 ~~已废弃方案~~。';
    for (const streaming of [false, true]) {
      renderFresh(`cjk-${streaming}`, cjkSample, streaming);
      expect(container.querySelector('h3 strong')?.textContent).toBe('~2~3 分钟');
      expect(container.querySelector('h3 del')).toBeNull();
      expect(container.textContent).toContain('预计 35~45 分钟');
      expect(container.textContent).toContain('对比 ~/.xopc/a 和 ~/.xopc/b');
      expect(container.querySelector('del')?.textContent).toBe('已废弃方案');
    }

    const asciiSample = 'Estimated 35~45 min, write downtime **~2~3 min**, ~~deprecated~~.';
    renderFresh('ascii-static', asciiSample, false);
    expect(container.querySelector('strong')?.textContent).toBe('~2~3 min');
    expect(container.querySelectorAll('del')).toHaveLength(1);
    expect(container.querySelector('del')?.textContent).toBe('deprecated');

    // Mid-stream prefixes with single tildes must not flash strikethrough or escape bare URLs.
    renderFresh('mid-tilde', '真正写入停服窗口仅 **~2~', true);
    expect(container.querySelector('strong')?.textContent).toBe('~2~');
    expect(container.querySelector('del')).toBeNull();

    renderFresh('mid-url-del', '查看 https://example.com/a~b 与 ~~已废', true);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a~b');
    expect(container.querySelector('del')?.textContent).toBe('已废');
  });

  it('bypasses full Markdown for giant bare logs with expand and Markdown fallback controls', () => {
    const line = '[2026-12-31T10:00:00.123Z] ERROR src/agent/external/turn-runner.ts:412 TypeError: fn_a_b [as run] <unknown> $HOME\n';
    const bareLog = Array.from({ length: 360 }, (_, idx) => `L${idx + 1} ${line}`).join('') + 'FINAL_EXIT_CODE=1 **done**';
    render(bareLog, false);

    const logBlock = container.querySelector('[data-chat-log-block="true"]');
    expect(logBlock).not.toBeNull();
    expect(logBlock?.getAttribute('data-log-expanded')).toBe('false');
    // Head + tail preview keeps initial DOM small while surfacing both start and final exit line.
    expect(logBlock?.textContent).toContain('L1 [2026-12-31');
    expect(logBlock?.textContent).toContain('FINAL_EXIT_CODE=1');
    expect(logBlock?.textContent).not.toContain('L180 [2026-12-31');

    // Expanding shows the complete raw log text.
    const expandBtn = Array.from(logBlock!.querySelectorAll<HTMLButtonElement>('button'))
      .find(btn => /expand all|展开全部/i.test(btn.textContent ?? ''))!;
    act(() => expandBtn.click());
    expect(container.querySelector('[data-chat-log-block="true"]')?.getAttribute('data-log-expanded')).toBe('true');
    expect(container.querySelector('[data-chat-log-block="true"] pre code')?.textContent).toBe(bareLog);

    // Non-forced logs offer an explicit "Render as Markdown" escape hatch.
    const markdownBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find(btn => /render as markdown|按 markdown 渲染/i.test(btn.textContent ?? ''))!;
    act(() => markdownBtn.click());
    expect(container.querySelector('[data-chat-log-block="true"]')).toBeNull();
    expect(container.querySelector('strong')?.textContent).toBe('done');
  });

  it('handles 100KB minified single-line JSON and hard-circuits 140KB monolithic logs without fallback', () => {
    const singleLine = '{"ts":1735610400,"file":"src/agent/turn-runner.ts:42","err":"TypeError: x.y.z"},'.repeat(1300);
    render(singleLine, false);
    const singleBlock = container.querySelector('[data-chat-log-block="true"]');
    expect(singleBlock).not.toBeNull();
    expect(singleBlock?.querySelectorAll('pre').length).toBe(2);

    const monolithic = '[stderr] src/a_b_c.ts:10 [err] <T> $VAR=1 | fail\n'.repeat(3000);
    expect(monolithic.length).toBeGreaterThan(131_072);
    render(monolithic, false);
    const forcedBlock = container.querySelector('[data-chat-log-block="true"]');
    expect(forcedBlock).not.toBeNull();
    const fallbackBtn = Array.from(forcedBlock!.querySelectorAll<HTMLButtonElement>('button'))
      .find(btn => /render as markdown|按 markdown 渲染/i.test(btn.textContent ?? ''));
    expect(fallbackBtn).toBeUndefined();
  });

  it('keeps structured long Markdown reports intact and caps auto-linking inside giant mixed paragraphs', () => {
    const report = Array.from({ length: 120 }, (_, i) =>
      `## Section ${i + 1}\n\nParagraph ${i + 1} with [ref](https://example.com/${i}) and details about src/app.ts.\n`,
    ).join('\n');
    expect(report.length).toBeGreaterThan(10_000);
    render(report, false);
    expect(container.querySelector('[data-chat-log-block="true"]')).toBeNull();
    expect(container.querySelectorAll('h2').length).toBe(120);

    // Mixed doc: headings keep it in Markdown, while a 20KB bare-log paragraph skips auto-link explosion.
    const hugeParagraph = 'WARN src/agent/turn-runner.ts:42 api.example.com/v1/runs\n'.repeat(400);
    const mixed = `## Build Summary\n\nSee src/index.ts for entry.\n\n## Raw Output\n\n${hugeParagraph}`;
    act(() => root.render(
      <StrictMode><MemoryRouter>
        <ChatMarkdownRenderer content={mixed} breaks onWorkspaceFileOpen={() => {}} />
      </MemoryRouter></StrictMode>,
    ));
    expect(container.querySelector('[data-chat-log-block="true"]')).toBeNull();
    expect(container.querySelectorAll('h2').length).toBe(2);
    // Only the short paragraph's src/index.ts should become a workspace link, not 400+ log lines.
    expect(container.querySelectorAll('a').length).toBeLessThan(10);
    // `breaks: true` still preserves line breaks inside the giant paragraph.
    expect(container.querySelectorAll('br').length).toBeGreaterThan(300);
  });

  it('counts trailing-newline logs accurately, ignores ASCII dividers, and resets expand state on new logs', () => {
    const line = '[stderr] src/worker_a.ts:12 | status=failed | $ENV=prod\n';
    const dividerLog = '|----------------------------------------|\n' + line.repeat(699);
    render(dividerLog, false);

    const logBlock = container.querySelector('[data-chat-log-block="true"]')!;
    expect(logBlock).not.toBeNull();
    // 1 divider line + 699 log lines = 700 lines (trailing newline must not inflate to 701).
    expect(logBlock.textContent).toContain('700');

    const expandBtn = Array.from(logBlock.querySelectorAll<HTMLButtonElement>('button'))
      .find(btn => /expand all|展开全部/i.test(btn.textContent ?? ''))!;
    act(() => expandBtn.click());
    expect(container.querySelector('[data-chat-log-block="true"]')?.getAttribute('data-log-expanded')).toBe('true');

    // Streaming append to the same log preserves the user's expanded state.
    render(dividerLog + '[stderr] src/worker_a.ts:99 | appended\n', true);
    expect(container.querySelector('[data-chat-log-block="true"]')?.getAttribute('data-log-expanded')).toBe('true');

    // Switching to an unrelated log resets expanded back to collapsed.
    const otherLog = '[stdout] src/other_service.ts:88 ok=false err=E_CONN\n'.repeat(700);
    render(otherLog, false);
    expect(container.querySelector('[data-chat-log-block="true"]')?.getAttribute('data-log-expanded')).toBe('false');
  });

});

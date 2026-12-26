import { describe, expect, it } from 'vitest';
import { internalMessageLink } from '../entry/src/main/ets/common/messageLink';

it('routes public MCP addresses into an editable native form', () => {
  const prefix = 'xopc://capabilities/mcp?id=notion&url=';
  expect(internalMessageLink(prefix + encodeURIComponent('https://sample.example/mcp'))).toEqual({
    kind: 'route', page: 'capability-mcp-setup', itemId: 'notion', path: 'https://sample.example/mcp',
  });
  for (const url of ['http://sample.example/mcp', 'https://user@sample.example/mcp', 'https://sample.example/mcp?token=secret']) {
    expect(internalMessageLink(prefix + encodeURIComponent(url))).toBeUndefined();
  }
});
import { markdownSpans } from '../entry/src/main/ets/common/markdown';

describe('message link routing', () => {
  it('renders the screenshot link as a label and decodes its workspace path once', () => {
    const href = 'xopc://workspace/file?path=' + encodeURIComponent('工作区档案目录.html');
    expect(markdownSpans(`[打开工作区档案目录](${href})`)).toMatchObject([
      { kind: 'link', text: '打开工作区档案目录', href },
    ]);
    expect(internalMessageLink(href)).toMatchObject({ kind: 'file', path: '工作区档案目录.html' });
    expect(internalMessageLink('/xopc/workspace/file?path=My+Report.html')).toMatchObject({ path: 'My Report.html' });
    expect(internalMessageLink('xopc://workspace/file?path=100%2525.html')).toMatchObject({ path: '100%25.html' });
  });
  it.each([['session', 'chat'], ['note', 'notes'], ['task', 'tasks'], ['project', 'projects'],
    ['automation', 'automations'], ['file', 'files']])('routes %s', (kind, page) => {
    expect(internalMessageLink(`xopc://open?kind=${kind}&id=a%2Fb`)).toMatchObject({ kind: 'route', page, itemId: 'a/b' });
  });
  it('supports legacy session keys and web route links', () => {
    expect(internalMessageLink('xopc://open?kind=session&amp;key=chat-1')).toMatchObject({ page: 'chat', itemId: 'chat-1' });
    expect(internalMessageLink('#/notes/note-1')).toMatchObject({ page: 'notes', itemId: 'note-1' });
    expect(internalMessageLink('xopc://settings/appearance')).toMatchObject({ page: 'settings', itemId: 'appearance' });
    expect(internalMessageLink('#/settings')).toMatchObject({ page: 'settings', itemId: '' });
    expect(internalMessageLink('xopc://open?kind=settings&id=notifications')).toMatchObject({ page: 'settings', itemId: 'notifications' });
    expect(internalMessageLink('#/automations?run=run-1')).toMatchObject({ page: 'automation-run', itemId: 'run-1' });
    expect(internalMessageLink('/automations?automation=auto-1')).toMatchObject({ page: 'automations', itemId: 'auto-1' });
    expect(internalMessageLink('xopc-file:file-1')).toMatchObject({ page: 'files', itemId: 'file-1' });
  });
  it('renders local file:// report links as clickable labels and resolves their host paths', () => {
    const href = 'file:///Users/joyce/develop/today/today-cloud/docs/research/2026-12-10-browser-engine-comparison-codeact.html';
    expect(markdownSpans(`[2026-12-10-browser-engine-comparison-codeact.html](${href})`)).toMatchObject([
      { kind: 'link', text: '2026-12-10-browser-engine-comparison-codeact.html', href },
    ]);
    expect(internalMessageLink(href)).toEqual({
      kind: 'file',
      page: '',
      itemId: '',
      path: '/Users/joyce/develop/today/today-cloud/docs/research/2026-12-10-browser-engine-comparison-codeact.html',
    });
    expect(internalMessageLink('file://localhost/Users/me/My%20Report.xlsx')).toMatchObject({
      kind: 'file',
      path: '/Users/me/My Report.xlsx',
    });
    expect(internalMessageLink('file:///C:/Users/me/My%20Report.xlsx')).toMatchObject({
      kind: 'file',
      path: 'C:/Users/me/My Report.xlsx',
    });
    expect(internalMessageLink('file:///Users/me/app.ts#L42')).toMatchObject({
      kind: 'file',
      path: '/Users/me/app.ts',
    });
    expect(internalMessageLink('file:///Users/me/app.ts:42')).toMatchObject({
      kind: 'file',
      path: '/Users/me/app.ts',
    });
    expect(markdownSpans('[报告](<file:///Users/me/My Report.html>)')).toMatchObject([
      { kind: 'link', text: '报告', href: 'file:///Users/me/My Report.html' },
    ]);
  });
  it('resolves bare absolute local file paths and keeps app routes taking precedence', () => {
    const imagePath = '/Users/micjoyce/.gemini/antigravity-cli/brain/conv-1/kitten_3_meadow_butterfly.jpg';
    expect(internalMessageLink(imagePath)).toEqual({
      kind: 'file',
      page: '',
      itemId: '',
      path: imagePath,
    });
    expect(internalMessageLink('/Users/me/My Report.png')).toMatchObject({ kind: 'file', path: '/Users/me/My Report.png' });
    expect(internalMessageLink('</Users/me/My Report.png>')).toMatchObject({ kind: 'file', path: '/Users/me/My Report.png' });
    expect(internalMessageLink('/Users/me/My%20Report.png')).toMatchObject({ kind: 'file', path: '/Users/me/My Report.png' });
    expect(internalMessageLink('C:/Users/me/My Report.webp')).toMatchObject({ kind: 'file', path: 'C:/Users/me/My Report.webp' });
    expect(internalMessageLink('~/Pictures/cat.avif')).toMatchObject({ kind: 'file', path: '~/Pictures/cat.avif' });
    expect(internalMessageLink('/Users/me/app.ts#L42')).toMatchObject({ kind: 'file', path: '/Users/me/app.ts' });
    expect(internalMessageLink('/Users/me/app.ts:42')).toMatchObject({ kind: 'file', path: '/Users/me/app.ts' });
    expect(internalMessageLink('/notes/report.md')).toMatchObject({ kind: 'route', page: 'notes', itemId: 'report.md' });
    expect(markdownSpans(`![花丛扑蝶的三花小猫](${imagePath})`)).toMatchObject([
      { kind: 'image', text: '花丛扑蝶的三花小猫', href: imagePath },
    ]);
  });
  it.each(['xopc://open?kind=note', 'xopc://open?kind=constructor&id=x', 'xopc://open?kind=note&id=../../secret',
    'xopc://open?kind=settings&id=unknown', 'xopc://settings/unknown', 'xopc://user@settings/language',
    'xopc://workspace/file?path=../secret', 'xopc://workspace/file?path=/etc/passwd', 'xopc://workspace/file?path=docs/./a.md',
    'xopc://workspace/file?path=%00x', 'xopc://workspace/file?path=%ZZ', '/notes/.', '/notes/', '/notes/a/b',
    'xopc-file:..', 'xopc-file:a?b=1', 'javascript:alert(1)', '//evil.test', '/api/private',
    'file:///etc/passwd', 'file:///private', 'file:///Users/me/../secret.html', 'file:///Users/me/./a.html',
    'file:///Users/me//a.html', 'file:///api/files/a.html', 'file:///xopc/workspace/a.html',
    'file://evil.test/Users/me/a.html', 'file://user@localhost/Users/me/a.html', 'file://localhost:8080/Users/me/a.html',
    'file:///Users/me/a.html?token=1', 'file:///Users/me/a.html#section', 'file:///Users/me/%ZZ.html',
    'file:///Users/me/a.html/', '/etc/passwd', '/private', '/Users/me/../secret.jpg', '/Users/me/./a.jpg',
    '/Users/me//a.jpg', '/api/files/a.jpg', '/xopc/workspace/a.jpg', '/Users/me/a.jpg?token=1',
    '/Users/me/a.jpg#section', '/Users/me/%ZZ.jpg', '/Users/me/a.jpg/', '#/Users/me/a.jpg',
    '//evil.test/a.jpg', '~/../secret.jpg'])('rejects %s', href => {
    expect(internalMessageLink(href)).toBeUndefined();
    expect(markdownSpans(`[invalid](${href})`).some(span => span.href)).toBe(false);
  });
  it('preserves external links and inline code', () => {
    expect(markdownSpans('[网页](https://example.com/a_(b))')[0]).toMatchObject({ kind: 'link', text: '网页' });
    expect(markdownSpans('`[笔记](xopc://open?kind=note&id=a)`')[0].kind).toBe('code');
  });
});

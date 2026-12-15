import { expect, it } from 'vitest';

import { BrowserProgress } from '../tool/browser-progress.js';

function read(text: string, revision: number, offset = 0) {
  return { details: { ok: true, receipt: { extracted: { url: 'https://example.org', revision, text, offset } } } };
}

it('steers a stalled read once, then asks for a handoff if the cycle persists', () => {
  const monitor = new BrowserProgress();
  expect(['a', 'b', 'a', 'b', 'a', 'b'].map((t, i) => monitor.record(read(t, i))))
    .toEqual([undefined, undefined, undefined, 'recover', undefined, 'handoff']);
  expect(monitor.record(read('c', 7))).toBeUndefined();
});

it('allows new ranges, changed results, images, and verification after writes', () => {
  const monitor = new BrowserProgress();
  for (let i = 0; i < 10; i++) expect(monitor.record(read('same', i, i))).toBeUndefined();
  for (let i = 0; i < 10; i++) {
    expect(monitor.record(read(String(i), i))).toBeUndefined();
    expect(monitor.record({ ...read('same', i), content: [{ type: 'image' }] })).toBeUndefined();
  }
  const repeat = () => monitor.record(read('same', 1));
  repeat();
  repeat();
  expect(repeat()).toBe('recover');
  monitor.record({ details: { ok: true, receipt: { writeEvidence: 'unconfirmed' } } });
  expect(repeat()).toBeUndefined();
});

it('reviews prolonged mixed reads once without stopping distinct evidence or empty script results', () => {
  const monitor = new BrowserProgress();
  const dom = { details: { ok: true, receipt: { domQuery: { items: [{ text: 'new' }] } } } };
  expect(monitor.record(read('a', 1), 0.1)).toBeUndefined();
  expect(monitor.record(dom, 0.15)).toBeUndefined();
  expect(monitor.record(read('b', 3), 0.21)).toBe('review');
  for (let i = 0; i < 8; i++) expect(monitor.record(read(String(i), i), 0.3)).toBeUndefined();
  const script = { risk: 'read', scriptResult: { logs: [], stateKeys: ['cursor'] } };
  for (let i = 0; i < 8; i++) expect(monitor.record({ details: { ok: true, receipt: script } })).toBeUndefined();
});

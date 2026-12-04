import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { foldOlderBrowserObservations } from '../observation/fold-history.js';

function makeBrowserResult(rev: number, url: string, withImage = false): AgentMessage {
  const text = [
    `Session: sess-1`,
    `Tab: tab-1`,
    `Revision: ${rev}`,
    '<untrusted_page_observation>',
    `URL: ${url}`,
    `Title: Page ${rev}`,
    'Interactive elements:',
    `- xopc-e1 button "Item ${rev}"`,
    '</untrusted_page_observation>',
  ].join('\n');
  return {
    role: 'toolResult',
    toolCallId: `call-${rev}`,
    toolName: 'browser_use',
    isError: false,
    timestamp: Date.now(),
    content: withImage
      ? [{ type: 'text', text }, { type: 'image', mimeType: 'image/jpeg', data: 'BASE64_IMG' }]
      : [{ type: 'text', text }],
  } as AgentMessage;
}

describe('foldOlderBrowserObservations', () => {
  it('folds observations older than keepFull window and strips stale screenshots', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: 'browse', timestamp: 1 } as AgentMessage,
      makeBrowserResult(1, 'https://a.example', true),
      makeBrowserResult(2, 'https://b.example', true),
      makeBrowserResult(3, 'https://c.example', true),
      makeBrowserResult(4, 'https://d.example', true),
    ];

    const folded = foldOlderBrowserObservations(messages, 2);

    // Rev 1 & 2 folded to compact breadcrumb, images dropped.
    const r1 = folded[1] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r1.content).toHaveLength(1);
    expect(r1.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('[Earlier browser observation folded') });
    expect(r1.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('https://a.example') });

    const r2 = folded[2] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r2.content).toHaveLength(1);
    expect(r2.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('https://b.example') });

    // Rev 3 within keepFull window: keeps full DOM text, drops stale image.
    const r3 = folded[3] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r3.content).toHaveLength(1);
    expect(r3.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('xopc-e1 button "Item 3"') });

    // Rev 4 (latest): keeps full DOM text AND screenshot image.
    const r4 = folded[4] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r4.content).toHaveLength(2);
    expect(r4.content[1]).toMatchObject({ type: 'image', data: 'BASE64_IMG' });
  });
});

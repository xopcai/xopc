import { join } from 'node:path';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';

import { loadSkills } from '../../agent/skills/index.js';
import { compactBrowserScriptResult } from '../engine/browser-engine.js';
import { buildBrowserFactLedgerFromMessages } from '../host-facts.js';
import { foldOlderBrowserObservations } from '../observation/fold-history.js';

describe('P0 browser improvements (skill, stride masking, fact ledger, 3-tier compaction)', () => {
  it('loads the bundled generic browser-use skill cleanly without industry-specific additions', () => {
    const skillsRoot = join(process.cwd(), 'skills');
    const loaded = loadSkills({ builtinDir: skillsRoot });
    const browserSkill = loaded.skills.find((s) => s.name === 'browser-use');
    expect(browserSkill).toBeDefined();
    expect(browserSkill?.description).toContain('browser({ code })');
  });

  it('applies KV-cache-safe hysteresis stride masking for browser images (K_max=4 -> K_min=2) and large text (M_max=5 -> M_min=3)', () => {
    const makeImgMsg = (i: number): AgentMessage => ({
      role: 'toolResult',
      toolName: 'browser',
      toolCallId: `img-${i}`,
      isError: false,
      timestamp: i,
      details: {},
      content: [
        { type: 'text', text: `[Browser | Tabs: 1 | URL: https://shop.example/p/${i}]` },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      ],
    });

    // N = 4 -> 0 masked
    const four = Array.from({ length: 4 }, (_, i) => makeImgMsg(i));
    expect(foldOlderBrowserObservations(four)).toBe(four);

    // N = 5, 6, 7 -> oldest 3 masked (prefix identical across turns 5, 6, 7!)
    const five = Array.from({ length: 5 }, (_, i) => makeImgMsg(i));
    const six = Array.from({ length: 6 }, (_, i) => makeImgMsg(i));
    const seven = Array.from({ length: 7 }, (_, i) => makeImgMsg(i));
    const res5 = foldOlderBrowserObservations(five);
    const res6 = foldOlderBrowserObservations(six);
    const res7 = foldOlderBrowserObservations(seven);

    expect(res5.slice(0, 5)).toEqual(res6.slice(0, 5));
    expect(res6.slice(0, 6)).toEqual(res7.slice(0, 6));
    expect(res5[2]?.role === 'toolResult' && res5[2].content.some((p) => p.type === 'image')).toBe(false);
    expect(res5[3]?.role === 'toolResult' && res5[3].content.some((p) => p.type === 'image')).toBe(true);

    // Large text (>6 KiB) keeps 1200 head + 600 tail when folded at N=6 (stride masks 3)
    const bigBody = `HEAD_MARKER_${'a'.repeat(7000)}_FOOTER_TOTAL_999`;
    const makeBigTextMsg = (i: number): AgentMessage => ({
      role: 'toolResult',
      toolName: 'browser',
      toolCallId: `txt-${i}`,
      isError: false,
      timestamp: i,
      details: {},
      content: [{ type: 'text', text: `[Browser | Tabs: 1 | URL: https://shop.example/${i}]\n${bigBody}` }],
    });
    const sixTexts = Array.from({ length: 6 }, (_, i) => makeBigTextMsg(i));
    const foldedTexts = foldOlderBrowserObservations(sixTexts);
    const firstText = foldedTexts[0]?.role === 'toolResult' && foldedTexts[0].content[0]?.type === 'text'
      ? foldedTexts[0].content[0].text
      : '';
    expect(firstText).toContain('HEAD_MARKER_');
    expect(firstText).toContain('_FOOTER_TOTAL_999');
    expect(firstText).toContain('[archived browser observation: call_id=txt-0');
    // Indices 3, 4, 5 stay intact
    expect(foldedTexts[3]).toBe(sixTexts[3]);
  });

  it('reconstructs compaction-proof <browser_fact_ledger> including notes and pending takeovers', () => {
    const ledger = buildBrowserFactLedgerFromMessages([
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'c1',
            name: 'browser',
            arguments: { code: 'return 1', note: 'Lowest fare ¥420 verified' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolName: 'browser',
        toolCallId: 'c1',
        isError: false,
        content: [{ type: 'text', text: '[Browser | Tabs: 1 | URL: https://tickets.example/list | Title: Trains]' }],
      },
      {
        role: 'toolResult',
        toolName: 'browser',
        toolCallId: 'c2',
        isError: false,
        details: {
          kind: 'browser_assistance_required',
          browserSessionId: 'sess-42',
          url: 'https://tickets.example/pay',
          reason: 'Confirm payment',
        },
        content: [{ type: 'text', text: 'User takeover required' }],
      },
    ]);

    expect(ledger).toContain('<browser_fact_ledger>');
    expect(ledger).toContain('https://tickets.example/list');
    expect(ledger).toContain('Lowest fare ¥420 verified');
    expect(ledger).toContain('status="awaiting_human_takeover"');
    expect(ledger).toContain('sess-42');
    expect(ledger).toContain('</browser_fact_ledger>');
  });

  it('preserves Tier 1 downloads and error ahead of verbose fields in 3-tier script result compaction', () => {
    const compacted = compactBrowserScriptResult(
      '[Browser | Tabs: 1 | URL: https://files.example]',
      {
        ok: true,
        downloads: [{ filename: 'invoice.pdf', path: '/ws/invoice.pdf' }],
        hugeBlob: 'x'.repeat(50_000),
      },
      'verbose log '.repeat(500),
      1_200,
    );
    expect(compacted.length).toBeLessThanOrEqual(1_200);
    expect(compacted).toContain('invoice.pdf');
    expect(compacted).toContain('"truncated":true');
  });
});

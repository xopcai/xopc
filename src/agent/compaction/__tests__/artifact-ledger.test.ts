import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';

import {
  buildCompactedArtifactIndex,
  parseCompactedArtifactIndex,
  stripCompactedArtifactIndex,
} from '../artifact-ledger.js';

describe('artifact-ledger', () => {
  it('extracts file paths, workspace URIs, and tool details in most-recently-used order', () => {
    const messages: AgentMessage[] = [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'c1',
            name: 'write_file',
            arguments: { path: 'src/agent/compaction/artifact-ledger.ts', content: 'export {}' },
          },
        ],
        timestamp: 1,
      } as unknown as AgentMessage,
      {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'write_file',
        content: [{ type: 'text', text: 'Wrote /workspace/reports/q4-review.pdf and ignored node_modules/pkg/index.js' }],
        details: { outputPath: 'artifacts/summary.md' },
        isError: false,
        timestamp: 2,
      } as unknown as AgentMessage,
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'Published [Q4 Report](xopc://workspace/file?path=reports%2Fq4-review.pdf) and updated src/agent/compaction/artifact-ledger.ts.',
          },
        ],
        timestamp: 3,
      } as unknown as AgentMessage,
    ];

    const index = buildCompactedArtifactIndex(messages);
    const parsed = parseCompactedArtifactIndex(index);
    expect(parsed).toEqual([
      '/workspace/reports/q4-review.pdf',
      'artifacts/summary.md',
      'xopc://workspace/file?path=reports%2Fq4-review.pdf',
      'src/agent/compaction/artifact-ledger.ts',
    ]);
  });

  it('inherits prior compacted index entries, strips parroted blocks, and evicts oldest without mid-path truncation', () => {
    const prior = '<compacted_artifact_index>\n- /workspace/older/first.txt\n- /workspace/older/second.txt\n</compacted_artifact_index>';
    const messages: AgentMessage[] = Array.from({ length: 20 }, (_, i) => ({
      role: 'assistant',
      content: [{ type: 'text', text: `Created /workspace/batch/report-item-${String(i).padStart(2, '0')}.json` }],
      timestamp: i + 1,
    })) as unknown as AgentMessage[];

    const index = buildCompactedArtifactIndex(messages, prior);
    const entries = parseCompactedArtifactIndex(index);
    expect(entries.length).toBeLessThanOrEqual(16);
    expect(index.length).toBeLessThanOrEqual(1_200);
    // Oldest inherited items should be evicted cleanly; newest items remain intact.
    expect(entries).not.toContain('/workspace/older/first.txt');
    expect(entries.at(-1)).toBe('/workspace/batch/report-item-19.json');
    for (const entry of entries) {
      expect(entry.endsWith('.json')).toBe(true);
    }

    const parroted = `## Summary\nDone.\n\n${prior}\n\nMore notes.`;
    expect(stripCompactedArtifactIndex(parroted)).toBe('## Summary\nDone.\n\nMore notes.');
  });

  it('strips sensitive URI query params, supports Windows paths, and ignores prose slashes', () => {
    const messages: AgentMessage[] = [
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'Check docs/API and read/write behavior. Saved C:\\Users\\dev\\report.pdf and storage://bucket/file.pdf?token=secret123&sig=abc and xopc://workspace/file?path=out.pdf&token=leak.',
          },
        ],
        timestamp: 1,
      } as unknown as AgentMessage,
    ];
    const parsed = parseCompactedArtifactIndex(buildCompactedArtifactIndex(messages));
    expect(parsed).toContain('C:\\Users\\dev\\report.pdf');
    expect(parsed).toContain('storage://bucket/file.pdf');
    expect(parsed).toContain('xopc://workspace/file?path=out.pdf');
    expect(parsed.join('\n')).not.toContain('secret123');
    expect(parsed.join('\n')).not.toContain('token=leak');
    expect(parsed).not.toContain('docs/API');
    expect(parsed).not.toContain('read/write');
  });

  it('returns empty string when no artifact paths or URIs exist', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: 'How is the weather?', timestamp: 1 } as AgentMessage,
      { role: 'assistant', content: [{ type: 'text', text: 'Sunny and clear.' }], timestamp: 2 } as unknown as AgentMessage,
    ];
    expect(buildCompactedArtifactIndex(messages)).toBe('');
  });
});

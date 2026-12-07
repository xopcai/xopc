import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { buildEvaluationPreviewSrcDoc } from '../conversational-ui-evaluation/preview-probe.js';
import { parseVisualJudgeResponse } from '../conversational-ui-evaluation/preview-visual-judge.js';
import {
  buildFixtureArtifacts,
  extractPreviewArtifactsFromDir,
} from '../evaluate-chat-preview-visual.mts';

describe('Stage 3 chat_preview visual & runtime evaluation helpers', () => {
  it('builds a CSP-sandboxed srcdoc matching xopc runtime and escaping closing tags', () => {
    const doc = buildEvaluationPreviewSrcDoc(
      {
        markup: '<main><button>Go</button></main>',
        styles: 'body { color: #111; } /* </style> */',
        script: 'console.log("</script>");',
      },
      'eval-test',
    );
    expect(doc).toContain("Content-Security-Policy");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain('securitypolicyviolation');
    expect(doc).toContain('<\\/style>');
    expect(doc).toContain('<\\/script>');
  });

  it('extracts final delivered chat_preview revisions from both Stage 1 and Stage 2 eval directories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-visual-extract-'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ modelRef: 'test/model-a' }));
    writeFileSync(
      join(dir, 'D18-r1-candidate.json'),
      JSON.stringify({
        caseId: 'D18',
        title: 'Mortgage Calculator',
        calls: [
          {
            name: 'xopc_use',
            ok: true,
            args: {
              mode: 'chat_preview',
              command: 'create',
              args: { title: 'Mortgage v1', preferredHeight: 480, markup: '<div>v1</div>', styles: '', script: '' },
            },
          },
          {
            name: 'xopc_use',
            ok: true,
            args: {
              mode: 'chat_preview',
              command: 'revise',
              args: { title: 'Mortgage v2', preferredHeight: 520, markup: '<div>v2</div>', styles: 'div{}', script: 'const x=1;' },
            },
          },
        ],
      }),
    );
    writeFileSync(
      join(dir, 'MT04.json'),
      JSON.stringify({
        episodeId: 'MT04',
        modelRef: 'test/model-b',
        turns: [
          {
            turnIndex: 1,
            calls: [
              {
                name: 'xopc_use',
                ok: true,
                args: { mode: 'chat_preview', command: 'create', args: { title: 'Tip v1', markup: '<input>', styles: '', script: '' } },
              },
            ],
          },
          {
            turnIndex: 3,
            calls: [
              {
                name: 'xopc_use',
                ok: true,
                args: { mode: 'chat_preview', command: 'revise', args: { title: 'Tip v3', markup: '<button>copy</button>', styles: 'b{}', script: 'const y=2;' } },
              },
            ],
          },
        ],
      }),
    );

    const extracted = extractPreviewArtifactsFromDir(dir);
    expect(extracted).toHaveLength(2);
    const d18 = extracted.find((a) => a.id.endsWith('__D18'))!;
    const mt04 = extracted.find((a) => a.id.endsWith('__MT04'))!;
    expect(d18.title).toBe('Mortgage v2');
    expect(d18.markup).toBe('<div>v2</div>');
    expect(d18.modelRef).toBe('test/model-a');
    expect(mt04.title).toBe('Tip v3');
    expect(mt04.modelRef).toBe('test/model-b');
  });

  it('parses multimodal visual judge JSON and computes 0-100 composite score', () => {
    const parsed = parseVisualJudgeResponse(`\`\`\`json
{
  "V1_visualHierarchyAndAesthetics": 5,
  "V2_requirementFidelity": 4.5,
  "V3_interactiveStateTransition": 5,
  "V4_layoutIntegrityAndResponsiveness": 4,
  "V5_delightAndUsability": 4.5,
  "checklistResults": [
    { "item": "Slider updates payment", "passed": true },
    { "item": "Zero overflow", "passed": true }
  ],
  "critique": "Clean layout with responsive real-time updates across all three stages."
}
\`\`\``);
    expect(parsed.overallScore100).toBe(90);
    expect(parsed.checklistResults).toHaveLength(2);
    expect(parsed.critique).toContain('Clean layout');
  });

  it('includes both passing golden and expected-fail broken fixtures', () => {
    const fixtures = buildFixtureArtifacts();
    expect(fixtures.some((f) => f.expectPass === true)).toBe(true);
    expect(fixtures.filter((f) => f.expectPass === false).length).toBeGreaterThanOrEqual(2);
  });
});

import { Type } from '@sinclair/typebox';
import { describe, expect, it } from 'vitest';

import {
  checkToolArgumentMarkupLeak,
  extractDeclaredToolProperties,
} from '../tool-argument-guard.js';

describe('tool-argument-guard', () => {
  const writeFileProps = extractDeclaredToolProperties(
    Type.Object({
      path: Type.String(),
      content: Type.String(),
      encoding: Type.Optional(Type.String()),
    }),
  );

  it('allows normal clean arguments and balanced HTML/XML content', () => {
    const confirmed = new Set<string>();
    const res = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args: {
        path: 'index.html',
        content: '<content><div>hello</div></content><path>/docs/guide</path>',
      },
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(res.block).toBe(false);

    // Union/intersection schemas (anyOf/allOf) expose declared properties too
    const unionProps = extractDeclaredToolProperties(
      Type.Union([
        Type.Object({ path: Type.String(), content: Type.String() }),
        Type.Object({ target: Type.String(), patch: Type.String() }),
      ]),
    );
    expect(unionProps.has('path')).toBe(true);
    expect(unionProps.has('patch')).toBe(true);
  });

  it('ignores markup inside fenced code blocks, inline code, and CDATA', () => {
    const confirmed = new Set<string>();
    const res = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args: {
        path: 'notes.md',
        content: [
          'Example:',
          '```xml',
          '</content><path>foo.txt</path>',
          '<｜DSML｜parameter name="path">x</｜DSML｜parameter>',
          '```',
          'Inline `</content>` and <![CDATA[</content><path>y</path>]]>.',
        ].join('\n'),
      },
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(res.block).toBe(false);
  });

  it('hard-blocks leaked DSML or protocol parameter markup even on repeat', () => {
    const confirmed = new Set<string>();
    const args = {
      path: 'a.ts',
      content: 'hello\n<｜DSML｜parameter name="encoding">utf8</｜DSML｜parameter>',
    };
    const first = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args,
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(first.block).toBe(true);
    expect(first.kind).toBe('swallowed_parameter');
    expect(first.field).toBe('content');

    const second = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args,
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(second.block).toBe(true);
    expect(second.kind).toBe('swallowed_parameter');
  });

  it('hard-blocks closing field tag swallowing a declared sibling parameter', () => {
    const confirmed = new Set<string>();
    const res = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args: {
        content: 'body text</content>\n<path>src/out.ts</path>',
        path: 'src/in.ts',
      },
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(res.block).toBe(true);
    expect(res.kind).toBe('swallowed_parameter');
    expect(res.swallowedField).toBe('path');
    expect(res.reason).toContain('swallow sibling parameter "path"');
  });

  it('hard-blocks <parameter name="sibling"> targeting another declared property', () => {
    const confirmed = new Set<string>();
    const res = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args: {
        content: 'body\n<parameter name="encoding">utf-8</parameter>',
        path: 'a.txt',
      },
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(res.block).toBe(true);
    expect(res.kind).toBe('swallowed_parameter');
    expect(res.swallowedField).toBe('encoding');
  });

  it('pauses orphan closing tag once for confirmation and allows exact repeat', () => {
    const confirmed = new Set<string>();
    const args = {
      path: 'snippet.txt',
      content: 'trailing literal tag </content>',
    };

    const first = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args,
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(first.block).toBe(true);
    expect(first.kind).toBe('orphan_closing_tag');
    expect(first.reason).toContain('repeat the exact same tool call once to confirm');

    const second = checkToolArgumentMarkupLeak({
      toolName: 'write_file',
      args,
      declaredProperties: writeFileProps,
      confirmedSignatures: confirmed,
    });
    expect(second.block).toBe(false);
  });
});

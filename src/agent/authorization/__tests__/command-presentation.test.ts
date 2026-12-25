import { describe, expect, it } from 'vitest';

import {
  buildApprovalCommandPresentation,
  classifyCommandActionKind,
  detectCommandShell,
  extractCommandPaths,
} from '../command-presentation.js';

describe('command presentation analyzer', () => {
  it('classifies PowerShell multi-directory file search as read-only and flags outside-workspace paths', () => {
    const cmd = `powershell -NoProfile -Command "$dirs=@('C:\\Users\\Administrator\\Downloads','C:\\Users\\Administrator\\Desktop','C:\\Users\\Administrator\\Documents','C:\\Users\\Public\\Downloads','C:\\Users\\Public\\Desktop'); foreach($d in $dirs){ if(Test-Path $d){ Get-ChildItem -Path $d -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.csv','.xlsx','.xls','.txt' -and $_.LastWriteTime -gt (Get-Date).AddHours(-3) } | ForEach-Object { $_.FullName + ' | ' + $_.Length + ' | ' + $_.LastWriteTime } } }"`;

    const presentation = buildApprovalCommandPresentation({
      command: cmd,
      workspaceRoot: 'C:\\Users\\Administrator\\.xopc\\workspace\\main',
    });

    expect(presentation.actionKind).toBe('read');
    expect(presentation.shell).toBe('PowerShell');
    expect(presentation.outsideWorkspace).toBe(true);
    expect(presentation.mayAccessNetwork).toBeUndefined();
    expect(presentation.removalTargets).toBeUndefined();
    expect(presentation.accessedPaths).toEqual([
      'C:\\Users\\Administrator\\Downloads',
      'C:\\Users\\Administrator\\Desktop',
      'C:\\Users\\Administrator\\Documents',
      'C:\\Users\\Public\\Downloads',
      'C:\\Users\\Public\\Desktop',
    ]);
  });

  it('extracts PowerShell Remove-Item targets and classifies as delete', () => {
    const cmd = `powershell -NoProfile -Command "Remove-Item -LiteralPath 'C:\\Users\\Admin\\Downloads\\logs','C:\\Users\\Admin\\Desktop\\cache' -Recurse -Force"`;
    const presentation = buildApprovalCommandPresentation({
      command: cmd,
      workspaceRoot: 'C:\\Users\\Admin\\.xopc\\workspace\\main',
    });

    expect(presentation.actionKind).toBe('delete');
    expect(presentation.shell).toBe('PowerShell');
    expect(presentation.outsideWorkspace).toBe(true);
    expect(presentation.removalTargets).toEqual([
      'C:\\Users\\Admin\\Downloads\\logs',
      'C:\\Users\\Admin\\Desktop\\cache',
    ]);
  });

  it('classifies network, write, and generic exec commands accurately', () => {
    expect(classifyCommandActionKind('curl https://api.example.com/data')).toBe('network');
    expect(classifyCommandActionKind('pnpm install lodash')).toBe('network');
    expect(classifyCommandActionKind('echo hello > output.txt')).toBe('write');
    expect(classifyCommandActionKind('node -e "console.log(1)"')).toBe('exec');
    expect(detectCommandShell('ls -la /tmp')).toBe('Shell');
    expect(detectCommandShell('cmd /c dir')).toBe('cmd');
  });

  it('ignores URLs and system binary paths when extracting accessed paths', () => {
    const paths = extractCommandPaths('/usr/bin/env curl https://example.com/a/b -o /tmp/out.json');
    expect(paths).toEqual(['/tmp/out.json']);
  });

  it('carries reviewer summary when provided', () => {
    const presentation = buildApprovalCommandPresentation({
      command: 'find ~/Desktop -name "*.xlsx"',
      workspaceRoot: '/Users/alice/.xopc/workspace/main',
      reviewerSummary: 'Search Excel files on Desktop',
    });
    expect(presentation.summary).toBe('Search Excel files on Desktop');
    expect(presentation.actionKind).toBe('read');
    expect(presentation.outsideWorkspace).toBe(true);
    expect(presentation.accessedPaths).toEqual(['~/Desktop']);
  });
});

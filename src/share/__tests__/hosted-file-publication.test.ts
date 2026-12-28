import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  HOSTED_FILE_MAX_BYTES,
  HOSTED_MEDIA_MAX_BYTES,
  HostedFileArtifactBuilder,
  HostedFileArtifactError,
  isHostedFileArtifactEligible,
} from '../hosted-file-publication.js';

describe('HostedFileArtifactBuilder', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'xopc-hosted-file-pub-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('builds a valid hosted file_artifact manifest for allowed files', async () => {
    const pdfPath = join(root, 'report.pdf');
    writeFileSync(pdfPath, '%PDF-1.7\nhello world\n');

    const snapshot = await new HostedFileArtifactBuilder().build({
      workspaceRoot: root,
      absolutePath: pdfPath,
      sourceHint: 'workspace',
      generatedByAi: true,
    });

    expect(snapshot.kind).toBe('file_artifact');
    expect(snapshot.manifest.file.fileName).toBe('report.pdf');
    expect(snapshot.manifest.file.mimeType).toBe('application/pdf');
    expect(snapshot.manifest.preview.mode).toBe('inline_pdf');
    expect(snapshot.manifest.aigc).toEqual({ generatedByAi: true, producer: 'xopc' });
    expect(snapshot.assets).toHaveLength(1);
    expect(snapshot.assets[0]!.id).toBe('primary');
  });

  it('rejects unsupported MIME types (e.g., SVG, executables, archives) and symlinks', async () => {
    const svgPath = join(root, 'icon.svg');
    writeFileSync(svgPath, '<svg></svg>');
    await expect(
      new HostedFileArtifactBuilder().build({ workspaceRoot: root, absolutePath: svgPath }),
    ).rejects.toThrow(HostedFileArtifactError);

    const realPdf = join(root, 'real.pdf');
    const linkPdf = join(root, 'link.pdf');
    writeFileSync(realPdf, '%PDF-1.7');
    symlinkSync(realPdf, linkPdf);
    await expect(
      new HostedFileArtifactBuilder().build({ workspaceRoot: root, absolutePath: linkPdf }),
    ).rejects.toThrow(/Symbolic links/);
  });

  it('enforces 50 MB cap for documents and 100 MB cap for audio/video', () => {
    expect(isHostedFileArtifactEligible('application/pdf', HOSTED_FILE_MAX_BYTES).eligible).toBe(true);
    expect(isHostedFileArtifactEligible('application/pdf', HOSTED_FILE_MAX_BYTES + 1)).toMatchObject({
      eligible: false,
      reason: 'file_too_large_for_hosted',
    });
    expect(isHostedFileArtifactEligible('video/mp4', HOSTED_MEDIA_MAX_BYTES).eligible).toBe(true);
    expect(isHostedFileArtifactEligible('video/mp4', HOSTED_MEDIA_MAX_BYTES + 1)).toMatchObject({
      eligible: false,
      reason: 'file_too_large_for_hosted',
    });
    expect(isHostedFileArtifactEligible('application/zip', 1024)).toMatchObject({
      eligible: false,
      reason: 'unsupported_hosted_mime',
    });
  });
});

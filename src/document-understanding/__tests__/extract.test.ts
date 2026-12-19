import AdmZip from 'adm-zip';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';

import { extractDocumentText } from '../extract.js';

describe('document text extraction', () => {
  it('extracts paragraphs and Markdown tables from DOCX documents', async () => {
    const zip = new AdmZip();
    zip.addFile('word/document.xml', Buffer.from(
      '<w:document><w:body>'
      + '<w:p><w:r><w:t>Launch plan</w:t></w:r></w:p>'
      + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:p><w:r><w:t>Latency</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>120ms</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '<w:p><w:r><w:t>Review onboarding.</w:t></w:r></w:p>'
      + '</w:body></w:document>',
    ));

    const result = await extractDocumentText({ buffer: zip.toBuffer(), fileName: 'plan.docx' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('office');
    expect(result.text).toContain('Launch plan');
    expect(result.text).toContain('| Metric | Target |');
    expect(result.text).toContain('| Latency | 120ms |');
    expect(result.text).toContain('Review onboarding.');
  });

  it('extracts sheets as structured Markdown tables from XLSX workbooks', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Region', 'Revenue'],
      ['APAC', 1200],
      ['EMEA', 950],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Q4');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const result = await extractDocumentText({ buffer, fileName: 'sales.xlsx' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('office');
    expect(result.text).toContain('## Sheet: Q4 (3 rows × 2 cols)');
    expect(result.text).toContain('| Region | Revenue |');
    expect(result.text).toContain('| APAC | 1200 |');
  });

  it('extracts numerically ordered slides from PPTX decks', async () => {
    const zip = new AdmZip();
    zip.addFile('ppt/slides/slide2.xml', Buffer.from('<p:sld><a:p><a:t>Second slide</a:t></a:p></p:sld>'));
    zip.addFile('ppt/slides/slide1.xml', Buffer.from('<p:sld><a:p><a:t>First slide</a:t></a:p></p:sld>'));
    const result = await extractDocumentText({ buffer: zip.toBuffer(), fileName: 'deck.pptx' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe('## Slide 1\nFirst slide\n\n## Slide 2\nSecond slide');
  });

  it('extracts known plain-text extensions without requiring a MIME type', async () => {
    const result = await extractDocumentText({ buffer: Buffer.from('# Current work'), fileName: 'work.md' });
    expect(result).toEqual({
      ok: true,
      kind: 'plain',
      text: '# Current work',
      totalChars: 14,
      truncated: false,
    });
  });
});

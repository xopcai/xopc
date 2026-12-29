import { createRequire } from 'node:module';
import { extname } from 'node:path';

export type DocumentExtractionResult =
  | { ok: true; text: string; kind: 'plain' | 'pdf' | 'office'; totalChars: number; truncated: boolean }
  | { ok: false; reason: string };

const DEFAULT_MAX_EXTRACTED_CHARS = 120_000;
const MAX_OFFICE_XML_BYTES = 16 * 1024 * 1024;
const MAX_OFFICE_TOTAL_XML_BYTES = 32 * 1024 * 1024;
const MAX_PDF_PAGES = 200;
const MAX_XLSX_ROWS_PER_SHEET = 500;

const require = createRequire(import.meta.url);

function finalizeText(
  rawText: string,
  kind: 'plain' | 'pdf' | 'office',
  maxChars: number,
): DocumentExtractionResult {
  const totalChars = rawText.length;
  const truncated = totalChars > maxChars;
  const text = truncated
    ? `${rawText.slice(0, maxChars)}\n\n[document extraction truncated ${totalChars - maxChars} chars]`
    : rawText;
  return { ok: true, kind, text, totalChars, truncated };
}

async function extractPdfText(buffer: Buffer, maxChars: number): Promise<DocumentExtractionResult> {
  try {
    const { getDocument } = require('pdfjs-dist/legacy/build/pdf.mjs') as typeof import('pdfjs-dist');
    const task = getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, stopAtErrors: false });
    const pdf = await task.promise;
    try {
      const pages: string[] = [];
      const limit = Math.min(pdf.numPages, MAX_PDF_PAGES);
      let accChars = 0;
      for (let page = 1; page <= limit; page++) {
        const content = await (await pdf.getPage(page)).getTextContent();
        const pageText = content.items
          .map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ' '}` : ''))
          .join('')
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (pageText) {
          const block = `## Page ${page}\n${pageText}`;
          pages.push(block);
          accChars += block.length;
          if (accChars > maxChars + 8_000) break;
        }
      }
      if (pdf.numPages > limit) {
        pages.push(`[PDF truncated at page ${limit} of ${pdf.numPages}]`);
      }
      const joined = pages.join('\n\n').trim();
      if (!joined) {
        return {
          ok: false,
          reason: 'PDF text extraction found no selectable text; scanned or image-only PDFs require OCR or visual inspection.',
        };
      }
      return finalizeText(joined, 'pdf', maxChars);
    } finally {
      await task.destroy();
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: `PDF parsing failed: ${detail}`,
    };
  }
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

async function extractDocxText(buffer: Buffer, maxChars: number): Promise<DocumentExtractionResult> {
  const [{ default: AdmZip }, { DOMParser }] = await Promise.all([
    import('adm-zip'),
    import('linkedom'),
  ]);
  let zip: InstanceType<typeof AdmZip>;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, reason: 'Office document archive is invalid.' };
  }
  const entry = zip.getEntries().find((e) => !e.isDirectory && e.entryName === 'word/document.xml');
  if (!entry || entry.header.size > MAX_OFFICE_XML_BYTES) {
    return { ok: false, reason: 'DOCX document XML is missing or exceeds size limits.' };
  }
  const doc = new DOMParser().parseFromString(entry.getData().toString('utf8'), 'text/xml');
  const body = doc.getElementsByTagName('w:body')[0] ?? doc;
  const blocks: string[] = [];

  type XmlElementLike = {
    tagName?: string;
    textContent?: string | null;
    getElementsByTagName: (name: string) => Iterable<XmlElementLike>;
  };

  const textOfNode = (node: XmlElementLike): string =>
    [...node.getElementsByTagName('w:t')].map((t) => t.textContent ?? '').join('').trim();

  for (const child of [...body.childNodes]) {
    const el = child as unknown as XmlElementLike;
    if (!el.tagName) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'w:p') {
      const line = textOfNode(el);
      if (line) blocks.push(line);
    } else if (tag === 'w:tbl') {
      const rows = [...el.getElementsByTagName('w:tr')].map((tr) =>
        [...tr.getElementsByTagName('w:tc')].map((tc) => escapeMarkdownCell(textOfNode(tc))),
      ).filter((cells) => cells.some(Boolean));
      if (rows.length > 0) {
        const colCount = Math.max(...rows.map((r) => r.length));
        const padRow = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] ?? '');
        const header = padRow(rows[0]!);
        const lines = [
          `| ${header.join(' | ')} |`,
          `| ${header.map(() => '---').join(' | ')} |`,
          ...rows.slice(1).map((r) => `| ${padRow(r).join(' | ')} |`),
        ];
        blocks.push(lines.join('\n'));
      }
    }
  }

  const text = blocks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text
    ? finalizeText(text, 'office', maxChars)
    : { ok: false, reason: 'DOCX extraction found no readable text.' };
}

async function extractPptxText(buffer: Buffer, maxChars: number): Promise<DocumentExtractionResult> {
  const [{ default: AdmZip }, { DOMParser }] = await Promise.all([
    import('adm-zip'),
    import('linkedom'),
  ]);
  let zip: InstanceType<typeof AdmZip>;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return { ok: false, reason: 'Office presentation archive is invalid.' };
  }
  const entries = zip.getEntries()
    .filter((entry) => !entry.isDirectory
      && entry.header.size <= MAX_OFFICE_XML_BYTES
      && /^ppt\/slides\/slide\d+\.xml$/.test(entry.entryName))
    .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }));

  const slides: string[] = [];
  let extractedBytes = 0;
  for (const [index, entry] of entries.entries()) {
    if (extractedBytes + entry.header.size > MAX_OFFICE_TOTAL_XML_BYTES) break;
    extractedBytes += entry.header.size;
    const doc = new DOMParser().parseFromString(entry.getData().toString('utf8'), 'text/xml');
    const lines = [...doc.getElementsByTagName('a:p')]
      .map((p) => [...p.getElementsByTagName('a:t')].map((t) => t.textContent ?? '').join('').trim())
      .filter(Boolean);
    if (lines.length > 0) {
      slides.push(`## Slide ${index + 1}\n${lines.join('\n')}`);
    }
  }
  const text = slides.join('\n\n').trim();
  return text
    ? finalizeText(text, 'office', maxChars)
    : { ok: false, reason: 'PPTX extraction found no readable text.' };
}

async function extractSpreadsheetText(buffer: Buffer, maxChars: number): Promise<DocumentExtractionResult> {
  try {
    const XLSX = await import('xlsx');
    const workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: true, cellText: true });
    const sections: string[] = [];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue;
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' });
      const nonEmpty = rows.filter((row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== ''));
      if (nonEmpty.length === 0) continue;
      const limited = nonEmpty.slice(0, MAX_XLSX_ROWS_PER_SHEET);
      const colCount = Math.max(...limited.map((row) => row.length));
      const padRow = (row: unknown[]) =>
        Array.from({ length: colCount }, (_, idx) => escapeMarkdownCell(String(row[idx] ?? '')));
      const header = padRow(limited[0]!);
      const table = [
        `## Sheet: ${sheetName} (${nonEmpty.length} rows × ${colCount} cols)`,
        `| ${header.join(' | ')} |`,
        `| ${header.map(() => '---').join(' | ')} |`,
        ...limited.slice(1).map((row) => `| ${padRow(row).join(' | ')} |`),
        ...(nonEmpty.length > MAX_XLSX_ROWS_PER_SHEET
          ? [`[sheet truncated at ${MAX_XLSX_ROWS_PER_SHEET} of ${nonEmpty.length} rows]`]
          : []),
      ];
      sections.push(table.join('\n'));
    }
    const text = sections.join('\n\n').trim();
    return text
      ? finalizeText(text, 'office', maxChars)
      : { ok: false, reason: 'Spreadsheet extraction found no non-empty cells.' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `Spreadsheet parsing failed: ${detail}` };
  }
}

export function isSupportedDocumentFormat(fileName: string, mimeType?: string): boolean {
  const ext = extname(fileName).toLowerCase();
  const mime = mimeType?.toLowerCase() ?? '';
  return mime === 'application/pdf'
    || ext === '.pdf'
    || ['.docx', '.pptx', '.xlsx', '.xls'].includes(ext)
    || mime.includes('officedocument')
    || mime === 'application/vnd.ms-excel'
    || mime.startsWith('text/')
    || ['.csv', '.html', '.htm', '.json', '.jsonl', '.md', '.rtf', '.tsv', '.txt', '.xml', '.yaml', '.yml'].includes(ext);
}

export async function extractDocumentText(params: {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
  maxChars?: number;
}): Promise<DocumentExtractionResult> {
  const ext = extname(params.fileName).toLowerCase();
  const mime = params.mimeType?.toLowerCase() ?? '';
  const maxChars = Math.max(1_000, params.maxChars ?? DEFAULT_MAX_EXTRACTED_CHARS);

  if (mime === 'application/pdf' || ext === '.pdf') {
    return extractPdfText(params.buffer, maxChars);
  }
  if (ext === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return extractDocxText(params.buffer, maxChars);
  }
  if (ext === '.pptx' || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
    return extractPptxText(params.buffer, maxChars);
  }
  if (ext === '.xlsx' || ext === '.xls' || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' || mime === 'application/vnd.ms-excel') {
    return extractSpreadsheetText(params.buffer, maxChars);
  }
  if (mime.startsWith('text/') || ['.csv', '.html', '.htm', '.json', '.jsonl', '.md', '.rtf', '.tsv', '.txt', '.xml', '.yaml', '.yml'].includes(ext)) {
    return finalizeText(params.buffer.toString('utf8'), 'plain', maxChars);
  }
  return { ok: false, reason: `No document extractor registered for ${params.mimeType || ext || 'unknown type'}.` };
}

import type { DatabaseSync } from 'node:sqlite';

export interface ResultSectionRecord {
  id: string;
  title: string;
  offset: number;
  length: number;
  locator: Record<string, unknown>;
}

export function ownsResultDocumentLease(
  db: DatabaseSync,
  documentId: string,
  lease: string,
): boolean {
  return Boolean(
    db.prepare(
      'SELECT 1 FROM personal_result_documents WHERE document_id = ? AND lease_token = ?',
    ).get(documentId, lease),
  );
}

export function markResultDocumentUnsupported(
  db: DatabaseSync,
  documentId: string,
  lease: string,
  reason: string,
): void {
  db.prepare(
    "UPDATE personal_result_documents SET status = 'unsupported', error = ?, lease_until = 0 WHERE document_id = ? AND lease_token = ?",
  ).run(reason, documentId, lease);
}

export function persistExtractedResultDocument(
  db: DatabaseSync,
  input: {
    documentId: string;
    lease: string;
    revision: string;
    text: string;
    sections: readonly ResultSectionRecord[];
    limitations: readonly string[];
    fingerprint?: string;
    charLength: (text: string) => number;
  },
): void {
  const owns = () => ownsResultDocumentLease(db, input.documentId, input.lease);
  db.prepare('DELETE FROM personal_result_search WHERE document_id = ?').run(input.documentId);
  db.prepare('DELETE FROM personal_result_sections WHERE document_id = ?').run(input.documentId);
  const addSection = db.prepare('INSERT INTO personal_result_sections VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const [ordinal, section] of input.sections.entries()) {
    if (!owns()) return;
    addSection.run(
      input.documentId,
      section.id,
      ordinal,
      section.title,
      section.offset,
      section.length,
      JSON.stringify(section.locator),
    );
  }
  const insert = db.prepare(
    'INSERT INTO personal_result_search(document_id, start_offset, text) VALUES (?, ?, ?)',
  );
  let characterOffset = 0;
  for (let offset = 0; offset < input.text.length;) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!owns()) {
        db.exec('ROLLBACK');
        return;
      }
      const end = Math.min(input.text.length, offset + 24_000);
      for (; offset < end;) {
        let next = Math.min(input.text.length, offset + 3000);
        if (next < input.text.length && /[\uD800-\uDBFF]/.test(input.text[next - 1]!)) next++;
        insert.run(input.documentId, characterOffset, input.text.slice(offset, next + 512));
        characterOffset += input.charLength(input.text.slice(offset, next));
        offset = next;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  db.prepare(
    `UPDATE personal_result_documents SET status = 'ready', content_revision = ?, content = ?,
       sections_json = ?, limitations_json = ?, fingerprint = ?, error = NULL, lease_until = 0 WHERE document_id = ? AND lease_token = ?`,
  ).run(
    input.revision,
    input.text,
    '[]',
    JSON.stringify(input.limitations),
    input.fingerprint ?? null,
    input.documentId,
    input.lease,
  );
}

export function markResultDocumentFailed(
  db: DatabaseSync,
  documentId: string,
  lease: string,
  errorMessage: string,
): void {
  db.prepare(
    "UPDATE personal_result_documents SET status = 'failed', error = ?, lease_until = 0 WHERE document_id = ? AND lease_token = ?",
  ).run(errorMessage, documentId, lease);
}

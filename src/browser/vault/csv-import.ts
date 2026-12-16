import { parseTotpSecret } from './totp.js';
import { normalizeVaultOrigin } from './browser-vault.js';

export interface ParsedCsvVaultRow {
  origin: string;
  label?: string;
  username: string;
  password: string;
  notes?: string;
  totpSecret?: string;
}

export interface CsvVaultParseResult {
  rows: ParsedCsvVaultRow[];
  skipped: {
    invalidUrl: number;
    missingCredentials: number;
    duplicateInFile: number;
  };
}

const MAX_CSV_DATA_ROWS = 2000;

function sanitizeCsvField(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
}

/**
 * Parse Chrome, Edge, Bitwarden, or 1Password password export CSV files.
 * Zero external dependencies, RFC 4180 quote handling, never logs raw secrets.
 */
export function parsePasswordManagerCsv(rawCsv: string): CsvVaultParseResult {
  const text = rawCsv.replace(/^\uFEFF/, '');
  const matrix = parseCsvMatrix(text, MAX_CSV_DATA_ROWS + 1);
  if (matrix.length < 2) {
    throw new Error('CSV must include column names and at least one login.');
  }

  const headers = matrix[0]!.map((h) => h.trim().toLowerCase());
  const urlCol = findHeader(headers, ['url', 'login_uri', 'website', 'origin', 'hostname']);
  const userCol = findHeader(headers, ['username', 'login_username', 'user', 'email', 'account']);
  const passCol = findHeader(headers, ['password', 'login_password', 'pass']);
  const nameCol = findHeader(headers, ['name', 'title', 'label']);
  const noteCol = findHeader(headers, ['note', 'notes', 'extra', 'comment']);
  const totpCol = findHeader(headers, ['totp', 'login_totp', 'otp', 'one-time password']);

  if (urlCol === -1 || userCol === -1 || passCol === -1) {
    throw new Error('CSV must include url, username, and password columns (Chrome / Edge / Bitwarden format).');
  }

  const rows: ParsedCsvVaultRow[] = [];
  const seenKeys = new Set<string>();
  const skipped = { invalidUrl: 0, missingCredentials: 0, duplicateInFile: 0 };

  for (let i = 1; i < matrix.length; i += 1) {
    const record = matrix[i]!;
    if (record.every((cell) => !cell.trim())) continue;
    const rawUrl = sanitizeCsvField(record[urlCol] ?? '');
    const username = sanitizeCsvField(record[userCol] ?? '');
    const password = record[passCol] ?? '';

    if (username.length > 512 || password.length > 4096) throw new Error('CSV contains an oversized username or password.');
    if (!username || !password) {
      skipped.missingCredentials += 1;
      continue;
    }

    let origin: string;
    try {
      origin = normalizeVaultOrigin(rawUrl);
    } catch {
      skipped.invalidUrl += 1;
      continue;
    }

    const dedupeKey = `${origin}\0${username}`;
    if (seenKeys.has(dedupeKey)) {
      skipped.duplicateInFile += 1;
      continue;
    }
    seenKeys.add(dedupeKey);

    const label = nameCol !== -1 ? sanitizeCsvField(record[nameCol] ?? '') || undefined : undefined;
    const notes = noteCol !== -1 ? sanitizeCsvField(record[noteCol] ?? '') || undefined : undefined;
    let totpSecret: string | undefined;
    if (totpCol !== -1) {
      const candidateTotp = (record[totpCol] ?? '').trim();
      if (candidateTotp) {
        try {
          parseTotpSecret(candidateTotp);
          totpSecret = candidateTotp;
        } catch {
          // Ignore invalid optional TOTP field while importing username/password cleanly.
        }
      }
    }

    rows.push({
      origin,
      ...(label ? { label: label.slice(0, 120) } : {}),
      username,
      password,
      ...(notes ? { notes: notes.slice(0, 500) } : {}),
      ...(totpSecret ? { totpSecret } : {}),
    });
  }

  return { rows, skipped };
}

function findHeader(headers: string[], candidates: readonly string[]): number {
  for (const candidate of candidates) {
    const index = headers.indexOf(candidate);
    if (index !== -1) return index;
  }
  return -1;
}

function parseCsvMatrix(input: string, maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    if (rows.length >= maxRows) throw new Error('Too many rows in CSV.');
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (inQuotes) throw new Error('Unclosed quoted CSV field.');
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

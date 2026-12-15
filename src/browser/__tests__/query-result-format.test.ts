import { describe, expect, it } from 'vitest';

import { formatBrowserDomQuery } from '../observation/format.js';

const origin = 'https://catalog.example:7443';

function present(items: Record<string, string>[]) {
  const result = formatBrowserDomQuery({
    sessionId: 's', tabId: 't', revision: 2, url: origin + '/list', title: 'Items',
    selector: '[data-record]', totalMatched: items.length, returnedCount: items.length, items,
  });
  return result.split('\nTitle: Items\n')[1]!.split('\n</untrusted_page_observation>')[0]!;
}

describe('structured query presentation', () => {
  it('retains order, duplicate rows, empty cells and missing fields without mutating script input', () => {
    const rows: Record<string, string>[] = Array.from({ length: 40 }, (_, i) => ({
      name: 'α  中\n"test"', link: origin + '/part/' + i + '?lang=en#price',
      ...(i === 1 ? {} : { ref: i ? 'e' + i : '' }),
    }));
    rows.push(rows[0]!);
    const raw = JSON.stringify(rows);
    const text = present(rows);
    expect(text.length).toBeLessThan(raw.length);
    expect(JSON.stringify(rows)).toBe(raw);
    const table = JSON.parse(text);
    expect(table.columns).toEqual(['name', 'link', 'ref']);
    expect(table.relativeTo).toBe(origin);
    expect(table.pathColumns).toEqual(['link']);
    expect(table.rows).toEqual(rows.map(row => [row.name, row.link!.slice(origin.length), row.ref ?? null]));
  });

  it.each(['https://catalog.example:7444/test', origin + '//other.example', origin + '/\\other.example', '/literal', 'https://external.example/'])(
    'keeps ambiguous and mixed destination columns literal for %s', href => {
      const rows = Array.from({ length: 30 }, (_, i) => ({
        destination: i === 1 ? href : origin + '/one', label: String(i),
      }));
      const table = JSON.parse(present(rows));
      expect(table.relativeTo).toBeUndefined();
      expect(table.rows).toEqual(rows.map(row => [row.destination, row.label]));
    },
  );

  it('clips on row boundaries and reports the actual number of complete records', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ description: 'text'.repeat(100), index: String(i) }));
    const [json, note] = present(rows).split('\n');
    const table = JSON.parse(json!);
    expect(json!.length).toBeLessThanOrEqual(10_000);
    expect(table.rows.length).toBeGreaterThan(0);
    expect(table.rows.length).toBeLessThan(rows.length);
    expect(table.rows).toEqual(rows.slice(0, table.rows.length).map(row => [row.description, row.index]));
    expect(note).toContain(`showing ${table.rows.length} of 100`);
  });

  it('keeps complete fields with a notice when even one record exceeds the display limit', () => {
    const record = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i), 'x'.repeat(1024)]));
    const [json, note] = present([record]).split('\n');
    expect(JSON.parse(json!)).toMatchObject({ 0: record[0] });
    expect(json!.length).toBeLessThanOrEqual(10_000);
    expect(note).toContain('partial first row');
  });

  it('avoids expanding sparse records into a larger table', () => {
    const records = Array.from({ length: 40 }, (_, i) => ({ ['optional' + i]: 'only' }));
    expect(present(records)).toEqual(JSON.stringify(records));
  });

  it('keeps small objects readable and unchanged', () => {
    const rows = [{ name: 'one', url: origin + '/read' }];
    expect(present(rows)).toBe(JSON.stringify(rows, null, 2));
  });
});

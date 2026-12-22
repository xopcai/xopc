import type { WorkSheet } from 'xlsx';

/** SheetJS utils assume `!ref` exists; some workbooks list sheet names without a matching `Sheets` entry or range. */
export function isRenderableWorksheet(ws: WorkSheet | undefined): ws is WorkSheet {
  return Boolean(ws && typeof ws['!ref'] === 'string' && ws['!ref'].length > 0);
}

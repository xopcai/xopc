import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
export type {
  DetectedImportSource,
  ImportAlreadyAvailableSummary,
  ImportInventory,
  ImportSelection,
  ImportSource,
  InventoryItem,
  ProductImportResult,
} from '../../../../src/imports/types';
export async function importRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await fetchJson<{ data: T }>(apiUrl(`/api/imports${path}`), { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), signal })).data;
}

import { gmailSearchMetadata } from './gmail-search.js';

type Row = Record<string, unknown>;
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};

function pick(value: unknown, keys: string[]): Row {
  const source = record(value);
  return Object.fromEntries(keys.filter(key => ['string', 'number', 'boolean'].includes(typeof source[key]))
    .map(key => [key, source[key]]));
}

const drive = new Set(['GOOGLEDRIVE_FIND_FILE', 'GOOGLEDRIVE_LIST_FILES', 'GOOGLEDRIVE_FIND_FOLDER']);
const calendar = new Set(['GOOGLECALENDAR_EVENTS_LIST', 'GOOGLECALENDAR_LIST_EVENTS', 'GOOGLECALENDAR_FIND_EVENT', 'GOOGLECALENDAR_SYNC_EVENTS']);
const slack = new Set(['SLACK_SEARCH_MESSAGES', 'SLACK_SEARCH_ALL', 'SLACK_SEARCH_FILES']);

export function isMetadataSearch(action: string): boolean {
  return action === 'GMAIL_FETCH_EMAILS' || drive.has(action) || calendar.has(action) || slack.has(action);
}

function event(value: unknown) {
  const item = record(value);
  const time = ['date', 'dateTime', 'timeZone'];
  return {
    ...pick(item, ['id', 'summary', 'status', 'eventType', 'recurringEventId', 'created', 'updated']),
    start: pick(item.start, time), end: pick(item.end, time),
  };
}

function file(value: unknown) {
  return pick(value, ['id', 'name', 'mimeType', 'size', 'createdTime', 'modifiedTime', 'trashed', 'driveId', 'timestamp']);
}

function slackMatch(value: unknown) {
  const item = record(value);
  return { ...pick(item, ['ts', 'thread_ts', 'type', 'iid', 'channel_id']), channel: pick(item.channel, ['id']) };
}

// Project list results before serialization. Detail tools have independent contracts.
export function searchMetadata(action: string, value: unknown): unknown {
  if (action === 'GMAIL_FETCH_EMAILS') return gmailSearchMetadata(value);
  if (!isMetadataSearch(action)) return value;
  const envelope = record(value);
  const data = record(envelope.data ?? envelope);
  const invalid = { successful: false, error: 'Connected app search did not return a usable list.' };
  if (envelope.error || envelope.successful === false || data.ok === false) return invalid;
  const projected: Row = pick(data, ['nextPageToken', 'next_page_token', 'total', 'incompleteSearch']);
  let found = false;
  if (slack.has(action)) {
    for (const key of ['messages', 'files']) {
      const group = record(data[key]);
      const matches = Array.isArray(data[key]) ? data[key] : group.matches;
      if (!Array.isArray(matches)) continue;
      found = true;
      const rows = matches.map(key === 'messages' ? slackMatch : file);
      projected[key] = Array.isArray(data[key]) ? rows : {
        ...pick(group, ['total']), matches: rows,
        paging: pick(group.paging, ['count', 'page', 'pages', 'total']),
        pagination: pick(group.pagination, ['page', 'page_count', 'per_page', 'total_count', 'next_cursor']),
      };
    }
    projected.response_metadata = pick(data.response_metadata, ['next_cursor']);
  } else {
    for (const key of drive.has(action) ? ['files', 'folders', 'items'] : ['items', 'events']) {
      const items = data[key];
      if (!Array.isArray(items)) continue;
      found = true;
      projected[key] = items.map(drive.has(action) ? file : event);
    }
  }
  return found ? { ...pick(envelope, ['successful']), data: projected } : invalid;
}

type HistoricalObservation = { after: string };
type Field = { name: string; text: string };

function splitObservation(text: string): { fields: Field[]; tail: string } {
  const fields: Field[] = [];
  let start = 1;
  let depth = 1;
  let quoted = false;
  if (!text.startsWith('{')) return { fields, tail: text };
  for (let i = 1; i < text.length; i++) {
    const char = text[i];
    if (quoted && char === '\\') { i++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (depth === 1 && (char === ',' || char === '}')) {
      const field = text.slice(start, i).trim();
      if (field) {
        const name = /^"([a-zA-Z][\w]*)"\s*:/.exec(field)?.[1];
        if (!name) return { fields, tail: text.slice(start) };
        fields.push({ name, text: field });
      }
      start = i + 1;
      if (char === '}') break;
    }
    if (char === '{' || char === '[') depth++;
    if (char === '}' || char === ']') depth--;
  }
  return { fields, tail: text.slice(start).trim() };
}

/** Reference identical complete AX fields without discarding distinct earlier observations. */
export function compactOsworldHistory<Entry extends HistoricalObservation>(
  history: readonly Entry[], current: string,
): Entry[] {
  const currentFields = new Set(splitObservation(current).fields.map(field => field.text));
  const priorFields = new Map<string, number>();
  const priorObservations = new Map<string, string>();
  return history.map((entry, index) => {
    const { after } = entry;
    // The shared adapter already references an identical current excerpt.
    if (current.startsWith(after)) return entry;
    const existing = priorObservations.get(after);
    if (existing !== undefined) return { ...entry, after: existing };

    const { fields, tail } = splitObservation(after);
    const references = new Map<string | number, string[]>();
    const distinct: Field[] = [];
    for (const field of fields) {
      const source = currentFields.has(field.text) ? 'current window context' : priorFields.get(field.text);
      if (source === undefined) {
        distinct.push(field);
        continue;
      }
      const names = references.get(source) ?? [];
      names.push(field.name);
      references.set(source, names);
    }
    const shared = [...references.entries()].map(([source, names]) =>
      `Same fields as ${typeof source === 'number' ? `history entry ${source}` : source}: ${names.join(', ')}.`);
    const rest = [...distinct.map(field => field.text), ...(tail ? [tail] : [])].join(', ');
    const compact = [...shared, ...(rest ? [`Other fields: ${rest}`] : [])].join(' ');
    const useCompact = references.size > 0 && compact.length < after.length;
    for (const field of useCompact ? distinct : fields) {
      if (!priorFields.has(field.text)) priorFields.set(field.text, index + 1);
    }
    priorObservations.set(after, useCompact ? compact : after);
    return useCompact ? { ...entry, after: compact } : entry;
  });
}

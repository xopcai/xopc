import {
  findLeadingExternalWireTokenRange,
  type ExternalWireToken,
} from '@/features/chat/palette/external-wire-tokens';
import { collectSlashCommandWireRanges } from '@/features/chat/palette/slash-command-wire';
import { skillWireTokenRe } from '@/features/chat/palette/skill-wire-pattern';

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'skill'; name: string; external?: boolean }
  | { kind: 'command'; name: string };

export type SkillWireSegment = { kind: 'text'; text: string } | { kind: 'skill'; name: string; external?: boolean };

/** Parse skill and command tokens. Source references use structured user-turn documents. */
export function parseMessageSegments(
  text: string,
  externalTokens?: ReadonlyArray<ExternalWireToken>,
): MessageSegment[] {
  type Hit = { start: number; end: number; priority: number; seg: MessageSegment };
  const hits: Hit[] = [];
  const add = (re: RegExp, map: (m: RegExpExecArray) => MessageSegment) => {
    const r = new RegExp(re.source, re.flags);
    let m: RegExpExecArray | null;
    while ((m = r.exec(text)) !== null) {
      hits.push({ start: m.index, end: m.index + m[0].length, priority: 3, seg: map(m) });
    }
  };
  add(skillWireTokenRe(), (m) => ({ kind: 'skill', name: m[1] ?? '' }));
  const externalHit = findLeadingExternalWireTokenRange(text, externalTokens);
  if (externalHit) {
    hits.push({
      start: externalHit.start,
      end: externalHit.end,
      priority: 2,
      seg: externalHit.kind === 'skill'
        ? { kind: 'skill', name: externalHit.name, external: true }
        : { kind: 'command', name: externalHit.name },
    });
  }
  for (const r of collectSlashCommandWireRanges(text)) {
    hits.push({
      start: r.start,
      end: r.end,
      priority: 1,
      seg: { kind: 'command', name: text.slice(r.start + 1, r.end) },
    });
  }

  hits.sort((a, b) => (
    a.start !== b.start
      ? a.start - b.start
      : b.end !== a.end
        ? b.end - a.end
        : b.priority - a.priority
  ));
  const out: MessageSegment[] = [];
  let last = 0;
  for (const h of hits) {
    if (h.start < last) continue;
    if (h.start > last) {
      out.push({ kind: 'text', text: text.slice(last, h.start) });
    }
    out.push(h.seg);
    last = h.end;
  }
  if (last < text.length) {
    out.push({ kind: 'text', text: text.slice(last) });
  }
  if (out.length === 0) {
    out.push({ kind: 'text', text });
  }
  return out;
}

/** Maps non-skill segments to plain text for plain-text consumers. */
export function parseSkillWireSegments(text: string): SkillWireSegment[] {
  const merged: SkillWireSegment[] = [];
  for (const p of parseMessageSegments(text)) {
    if (p.kind === 'skill') {
      merged.push(p);
    } else if (p.kind === 'text') {
      const prev = merged[merged.length - 1];
      if (prev?.kind === 'text') prev.text += p.text;
      else merged.push(p);
    } else if (p.kind === 'command') {
      const chunk = `/${p.name}`;
      const prev = merged[merged.length - 1];
      if (prev?.kind === 'text') prev.text += chunk;
      else merged.push({ kind: 'text', text: chunk });
    }
  }
  return merged.length > 0 ? merged : [{ kind: 'text', text }];
}

import type { AgentProfile } from '../../../agent-config/index.js';

/** Identity comes from the Agent catalog, never from workspace Markdown. */
export function buildAgentIdentitySection(profile: AgentProfile | undefined): string | undefined {
  if (!profile) return undefined;
  const lines = [`You are ${JSON.stringify(profile.name)}.`];
  if (profile.description) lines.push(`Your current role is ${JSON.stringify(profile.description)}.`);
  if (profile.creature) lines.push(`Your type: ${JSON.stringify(profile.creature)}.`);
  if (profile.style) lines.push(`Your communication style: ${JSON.stringify(profile.style)}.`);
  if (profile.language) {
    lines.push(`Your primary language: ${JSON.stringify(profile.language)}.`);
  }
  return [
    '## Current Agent profile',
    'Use this profile for identity, replacing stale settings in conversation, summaries, memory, and profile Markdown. Profile style is a default: a current-turn user style override applies once; an ongoing conversation preference remains until changed or revoked across unrelated profile updates and compaction.',
    ...lines,
  ].join('\n');
}

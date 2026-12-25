import { NO_REPLY } from '../../messaging/no-reply.js';

const LOCAL_ONLY_CHANNELS = new Set(['webchat', 'cli']);

export function buildMessagingSection(params: {
  channels: string[];
  isMinimal: boolean;
  hasSendMessage: boolean;
}): string {
  if (params.isMinimal || params.channels.length === 0) {
    return '';
  }
  const hasExternalChannel = params.channels.some(
    (channel) => !LOCAL_ONLY_CHANNELS.has(channel.trim().toLowerCase()),
  );
  // Skip routing boilerplate on local-only sessions with no outbound messaging tool.
  if (!params.hasSendMessage && !hasExternalChannel) {
    return '';
  }
  const channelList = params.channels.join(', ');
  const messageToolLine = params.hasSendMessage
    ? `- Use \`send_message\` for proactive/cross-channel sends (\`channel\`, plus \`chat_id\` unless single default). After replying here via \`send_message\`, output only ${NO_REPLY}; confirm cross-channel sends here.`
    : '- Outbound messaging tools are unavailable in this session.';

  return [
    '## Messaging',
    `- Replies route to the source channel (${channelList}).`,
    messageToolLine,
  ].join('\n');
}

export function buildSilentRepliesSection(params: {
  isMinimal: boolean;
  silentReplyPromptMode?: 'generic' | 'none';
  hasSendMessage?: boolean;
}): string {
  if (params.isMinimal || params.silentReplyPromptMode === 'none') {
    return '';
  }
  return [
    '## Silent Replies',
    `Reply with only ${NO_REPLY} (exact token) solely for no-op background/system events${params.hasSendMessage ? ' or after delivering via `send_message`' : ''}. Always answer direct messages from a person, even if brief, unclear, repeated, or a test.`,
  ].join('\n');
}

export function buildOutputDirectivesSection(isMinimal: boolean, toolNames: string[] = []): string {
  const tools = new Set(toolNames.map(name => name.trim().toLowerCase()));
  const hasVoice = tools.has('text_to_speech') || tools.has('send_media');
  if (isMinimal || !hasVoice) {
    return '';
  }
  return [
    '## Output Directives',
    '`[[audio_as_voice]]` requests voice-note delivery for attached audio when supported.',
  ].join('\n');
}

export function buildTimeSection(timezone?: string, toolNames: string[] = []): string {
  const status = toolNames.find(name => name.trim().toLowerCase() === 'session_status')?.trim();
  if (!timezone) {
    return '';
  }
  return [
    '## Current Date & Time',
    `Time zone: ${timezone}.`,
    status
      ? `Read current/upcoming dates from \`<turn_context>\`, inbound timestamps, or \`${status}\`.`
      : 'Read current/upcoming dates from `<turn_context>` or inbound timestamps rather than guessing.',
  ].join('\n');
}

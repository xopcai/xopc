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
    ? `- Use \`send_message\` for proactive/cross-channel sends (\`channel\`, plus \`chat_id\` unless using the channel's single default recipient). After replying to the current conversation via \`send_message\`, output only ${NO_REPLY}; for cross-channel sends, confirm the outcome here.`
    : '- Outbound messaging tools are not available in this session.';

  return [
    '## Messaging',
    `- Replies in this session route to the source channel (${channelList}).`,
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
    `Reply with only ${NO_REPLY} (exact token, no Markdown/extra text) solely for background/system events needing no update${params.hasSendMessage ? ', or after already delivering the reply via `send_message`' : ''}. Always answer direct messages from a person, even if brief, unclear, repeated, or a test.`,
  ].join('\n');
}

export function buildOutputDirectivesSection(isMinimal: boolean, toolNames: string[] = []): string {
  const tools = new Set(toolNames.map(name => name.trim().toLowerCase()));
  const hasFiles = ['publish_artifacts', 'send_media', 'send_message'].some(name => tools.has(name));
  const hasVoice = tools.has('text_to_speech') || tools.has('send_media');
  if (isMinimal || (!hasFiles && !hasVoice)) {
    return '';
  }
  return [
    '## Assistant Output Directives',
    hasFiles ? 'Deliver attachments only via available artifact/messaging tools with confirmed references.' : '',
    hasVoice ? '`[[audio_as_voice]]` requests voice-note delivery for attached audio when supported.' : '',
  ].filter(Boolean).join('\n');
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

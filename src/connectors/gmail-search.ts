// Gmail list responses can include full text and previews even with both payload flags disabled.
// Project the provider envelope before it reaches tool history, including unrecognized response shapes.
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function scalars(source: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.flatMap(key => {
    const value = source[key];
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? [[key, value]] : [];
  }));
}

function metadata(value: unknown) {
  const message = record(value);
  return {
    ...scalars(message, [
      'id', 'messageId', 'threadId', 'messageTimestamp', 'internalDate', 'date', 'subject',
      'sender', 'to', 'from', 'hasAttachments', 'sizeEstimate', 'display_url', 'attachmentCount',
    ]),
    ...(Array.isArray(message.labelIds) ? { labelIds: message.labelIds.filter(label => typeof label === 'string') } : {}),
    ...(Array.isArray(message.attachmentList) && message.attachmentList.length > 0 ? { attachmentCount: message.attachmentList.length } : {}),
  };
}

export function gmailSearchMetadata(value: unknown) {
  const envelope = record(value);
  const data = record(envelope.data ?? envelope);
  if (envelope.successful === false || envelope.error || !Array.isArray(data.messages)) {
    return { successful: false, error: 'Gmail search did not return a usable message list.' };
  }
  return {
    ...scalars(envelope, ['successful']),
    data: {
      ...scalars(data, ['nextPageToken', 'resultSizeEstimate']),
      messages: data.messages.map(metadata),
    },
  };
}

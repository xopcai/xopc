/** Local-only processing requires a loopback endpoint, regardless of provider name. */
export function isLoopbackModel(baseUrl: string): boolean {
  try { return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(baseUrl).hostname); }
  catch { return false; }
}

export function isLocalCompletionsProvider(baseUrl: string, api: string | undefined): boolean {
  return (!api || api === 'openai-completions') && isLoopbackModel(baseUrl);
}

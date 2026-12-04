export const SENSITIVE_URL_PARAM_PATTERN = /^(?:access_?token|id_?token|refresh_?token|auth(?:_?token)?|token|code|state|session(?:_?id)?|sid|api_?key|key|secret|password|passwd|pwd|jwt|sig|signature|credential|csrf|xsrf|nonce|otp|ticket)$/i;

/**
 * Redacts credentials, sensitive query parameters, and sensitive hash fragments
 * from URLs before they are returned in observations, diagnostics, or host facts.
 */
export function redactBrowserUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) return rawUrl.slice(0, 2048);
    parsed.username = '';
    parsed.password = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_URL_PARAM_PATTERN.test(key)) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    if (parsed.hash && parsed.hash.length > 1) {
      const fragment = parsed.hash.slice(1);
      if (fragment.includes('=')) {
        const fragParams = new URLSearchParams(fragment);
        let mutated = false;
        for (const key of [...fragParams.keys()]) {
          if (SENSITIVE_URL_PARAM_PATTERN.test(key)) {
            fragParams.set(key, '[REDACTED]');
            mutated = true;
          }
        }
        if (mutated) parsed.hash = '#' + fragParams.toString();
      } else if (fragment.length >= 24 && /^[A-Za-z0-9._-]+$/.test(fragment)) {
        parsed.hash = '#[REDACTED]';
      }
    }
    return parsed.toString().slice(0, 4096);
  } catch {
    return rawUrl.slice(0, 2048);
  }
}

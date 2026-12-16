export function readBrowserEnvironment() {
  return { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: navigator.language };
}

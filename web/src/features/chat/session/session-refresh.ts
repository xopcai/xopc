/** Refresh immediately on isolated changes and retain the last change of a burst. */
export function createSessionRefresh(refresh: () => void, intervalMs = 500) {
  let last = -Infinity;
  let timer: number | undefined;
  const cancel = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  const run = () => {
    cancel();
    last = performance.now();
    refresh();
  };
  const schedule = () => {
    const remaining = intervalMs - (performance.now() - last);
    if (remaining <= 0) run();
    else timer ??= window.setTimeout(run, remaining);
  };
  return { schedule, cancel };
}

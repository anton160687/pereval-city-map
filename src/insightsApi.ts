export function fetchInsights(path = '', signal?: AbortSignal) {
  return fetch(`api/insights${path}`, {
    headers: { 'X-Jarvis-Local': '1' },
    cache: 'no-store',
    signal,
  });
}

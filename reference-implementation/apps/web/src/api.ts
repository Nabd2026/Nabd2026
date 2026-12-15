/** Same-origin fetch. The custom header is the CSRF guard the API requires for every state-changing call. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(path, {
    method: init.method ?? 'GET', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'nabd' },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

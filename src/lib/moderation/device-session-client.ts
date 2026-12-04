/** Enrollment is session-bound, not user-bound. Never call auth.getSession here:
 * this fetch may run while auth-js owns its session lock. */
const successful = new Set<string>();
function sessionKey(token: string): string {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).session_id || token; }
  catch { return token; }
}
const pending = new Map<string, Promise<Response>>();
export async function enrollDeviceSession(token: string): Promise<Response> {
  if (process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER !== 'true') return new Response(null, { status: 204 });
  const key = sessionKey(token);
  if (successful.has(key)) return new Response(null, { status: 204 });
  const existing = pending.get(key);
  if (existing) return (await existing).clone();
  const request = fetch('/api/auth/device-session', {
    method: 'POST', credentials: 'same-origin',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  pending.set(key, request);
  try {
    const response = await request;
    if (response.ok && response.status !== 204) {
      if (successful.size >= 16) successful.clear();
      successful.add(key);
    }
    return response.clone();
  }
  finally { if (pending.get(key) === request) pending.delete(key); }
}

export function withDeviceEnrollment(upstream: typeof fetch, supabaseUrl: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (url.origin === new URL(supabaseUrl).origin && /^\/rest\/v1\/(posts|comments|reports|profiles|chat_messages)$/.test(url.pathname) && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
      const token = headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
      if (token) {
        try {
          const enrollment = await enrollDeviceSession(token);
          if (enrollment.status === 403 || enrollment.status === 409) return enrollment;
        } catch { /* Transport failure is not a sanction; DB remains authoritative. */ }
      }
    }
    return upstream(input, init);
  };
}

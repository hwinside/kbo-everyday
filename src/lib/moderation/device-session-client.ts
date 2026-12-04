/** Enrollment is session-bound, not user-bound. Never call auth.getSession here:
 * this fetch may run while auth-js owns its session lock. */
const pending = new Map<string, Promise<Response>>();
export async function enrollDeviceSession(token: string): Promise<Response> {
  const existing = pending.get(token);
  if (existing) return (await existing).clone();
  const request = fetch('/api/auth/device-session', {
    method: 'POST', credentials: 'same-origin',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  pending.set(token, request);
  try { return (await request).clone(); }
  finally { if (pending.get(token) === request) pending.delete(token); }
}

export function withDeviceEnrollment(upstream: typeof fetch, supabaseUrl: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (url.origin === new URL(supabaseUrl).origin && url.pathname.startsWith('/rest/v1/') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
      const token = headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
      if (token) {
        const enrollment = await enrollDeviceSession(token);
        if (!enrollment.ok) return enrollment;
      }
    }
    return upstream(input, init);
  };
}

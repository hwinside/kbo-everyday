/** Enrollment is session-bound, not user-bound. Never call auth.getSession here:
 * this fetch may run while auth-js owns its session lock. */
const successful = new Set<string>();
function sessionKey(token: string): string {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).session_id || token; }
  catch { return token; }
}
const pending = new Map<string, Promise<Response>>();
export async function enrollDeviceSession(token: string, force = false): Promise<Response> {
  if (process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER !== 'true') return new Response(null, { status: 204 });
  const key = sessionKey(token);
  if (force) successful.delete(key);
  if (successful.has(key)) return new Response(null, { status: 204 });
  const existing = pending.get(key);
  if (existing) return (await existing).clone();
  const request = fetch('/api/auth/device-session', {
    method: 'POST', credentials: 'same-origin',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(10000),
  });
  pending.set(key, request);
  try {
    const response = await request;
    if (token && response.ok && response.status !== 204) {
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
    let writeToken: string | undefined;
    if (url.origin === new URL(supabaseUrl).origin && /^\/rest\/v1\/(posts|comments|reports|profiles|chat_messages)$/.test(url.pathname) && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
      const token = headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
      writeToken = token;
      if (token) {
        try {
          const enrollment = await enrollDeviceSession(token);
          if (enrollment.status === 403 || enrollment.status === 409) return enrollment;
        } catch { /* Transport failure is not a sanction; DB remains authoritative. */ }
      }
    }
    if (!writeToken || process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER !== 'true') return upstream(input, init);
    const replay = input instanceof Request ? input.clone() : input;
    const response = await upstream(input, init);
    if (!(await needsEnrollment(response, true))) return response;
    return recoverEnrollment(response, writeToken, () => upstream(replay, init));
  };
}

/** Only a pre-write enrollment denial is replayable. Never replay arbitrary
 * conflicts, sanctions or ambiguous transport failures. Clone before sending
 * so Request bodies survive the one permitted retry. No auth session lock. */
async function needsEnrollment(response: Response, database = false): Promise<boolean> {
  if (response.status !== (database ? 403 : 409)) return false;
  try {
    const body = await response.clone().json();
    return database
      ? body.code === '42501' && body.message === 'device_enrollment_required'
      : body.code === 'device_enrollment_required';
  } catch { return false; }
}

async function recoverEnrollment(response: Response, token: string, retry: () => Promise<Response>): Promise<Response> {
  try {
    const enrolled = await enrollDeviceSession(token, true);
    if (enrolled.status === 403 || enrolled.status === 401) return enrolled;
    if (!enrolled.ok || enrolled.status === 204) return response;
  } catch { return response; }
  // Kept outside catch: do not swallow an ambiguous failure of the replay.
  return retry();
}

/** Scoped first-party API fetch; unrelated endpoints and reads are untouched. */
export const deviceAwareFetch: typeof fetch = async (input, init) => {
  const raw = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  const origin = typeof location === 'undefined' ? 'https://local.invalid' : location.origin;
  const url = new URL(raw, origin);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const scoped = url.origin === origin && (
    (method === 'POST' && ['/api/report', '/api/setup', '/api/polls'].includes(url.pathname)) ||
    (method === 'PATCH' && /^\/api\/polls\/[^/]+$/.test(url.pathname))
  );
  if (!scoped || process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER !== 'true') return fetch(input, init);
  const replay = input instanceof Request ? input.clone() : input;
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
  const token = headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1] ?? '';
  const response = await fetch(input, init);
  if (!(await needsEnrollment(response))) return response;
  return recoverEnrollment(response, token, () => fetch(replay, init));
};

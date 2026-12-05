import { getSupabaseAdmin } from '@/lib/supabase/admin';

/** Only call after cryptographic verification. The DB also ties session_id to
 * auth.sessions.user_id; parsing the JWT alone is never authentication. */
export function sessionIdFromVerifiedToken(token: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof claims.session_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claims.session_id) ? claims.session_id : null;
  } catch { return null; }
}
/** Disabled and unavailable configuration preserve legacy behavior. Activation
 * requires BOTH the deployment switch and the database switch. */
export async function deviceFilterEnabled(): Promise<boolean> {
  if (process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER !== 'true') return false;
  try {
    const { data, error } = await getSupabaseAdmin().from('moderation_device_config')
      .select('enabled').eq('singleton', true).maybeSingle();
    return !error && data?.enabled === true;
  } catch { return false; }
}

/** Authorization is separate from authentication: never turn a device error
 * into a null principal / 401. Only explicitly scoped community routes use it. */
export async function deviceWriteGuard(userId: string, token: string): Promise<Response | null> {
  if (!(await deviceFilterEnabled())) return null;
  const sessionId = sessionIdFromVerifiedToken(token);
  if (!sessionId) return deviceError('device_enrollment_required', 409);
  try {
    const { data, error } = await getSupabaseAdmin().rpc('moderation_session_allowed', {
      p_user: userId, p_session: sessionId,
    });
    // API availability policy: unknown is not a proven device denial.
    // DB triggers still enforce current bans and bindings on protected writes.
    if (error) return null;
    if (data === null) return deviceError('device_enrollment_required', 409);
    return data === false ? deviceError('device_access_denied', 403) : null;
  } catch { return null; }
}
export function deviceError(code: string, status: number): Response {
  return Response.json({ code, error: code === 'device_enrollment_required'
    ? '기기 등록이 필요합니다. 화면을 새로고침한 뒤 다시 시도해 주세요.'
    : '이 기기에서는 작성할 수 없습니다. 운영팀 쪽지나 건의로 문의해 주세요.' },
    { status, headers: { 'Cache-Control': 'private, no-store' } });
}

import { getSupabaseAdmin } from '@/lib/supabase/admin';

/** Only call after cryptographic verification. The DB also ties session_id to
 * auth.sessions.user_id; parsing the JWT alone is never authentication. */
export function sessionIdFromVerifiedToken(token: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof claims.session_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claims.session_id) ? claims.session_id : null;
  } catch { return null; }
}
export async function deviceSessionAllowed(userId: string, token: string): Promise<boolean> {
  const sessionId = sessionIdFromVerifiedToken(token);
  if (!sessionId) return false;
  const { data, error } = await getSupabaseAdmin().rpc('moderation_session_allowed', {
    p_user: userId, p_session: sessionId,
  });
  return !error && data === true;
}

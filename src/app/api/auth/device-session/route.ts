import { createHmac, createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { verifyAccessToken, extractAccessTokenFromCookies } from '@/lib/auth/verified-user';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { sessionIdFromVerifiedToken, deviceFilterEnabled } from '@/lib/moderation/device-session-server';

const COOKIE = '__Host-kbo-device';
export async function POST(request: NextRequest) {
  if (!(await deviceFilterEnabled())) return new NextResponse(null, { status: 204 });
  let token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1] ?? '';
  let user = token ? await verifyAccessToken(token) : null;
  // Cookie-only setup clients must not call auth.getSession inside its lock.
  // Cookie extraction is not authentication: verify it by the same token guard.
  if (!user) {
    token = extractAccessTokenFromCookies(request.cookies.getAll()) ?? '';
    user = token ? await verifyAccessToken(token) : null;
  }
  const session = sessionIdFromVerifiedToken(token);
  const reply = (status: number) => NextResponse.json(
    status === 200 ? { ok: true } : { code: 'device_access_denied', message: '이 기기에서는 이용할 수 없습니다. 운영팀에 문의해 주세요.' },
    { status, headers: { 'Cache-Control': 'private, no-store' } },
  );
  if (!user || !session) return reply(401);
  const stored = request.cookies.get(COOKIE)?.value;
  if (stored !== undefined && !/^[a-f0-9]{64}$/.test(stored)) return reply(403);
  const issuanceKey = process.env.MODERATION_DEVICE_ISSUANCE_KEY;
  if (!issuanceKey) return reply(503);
  // Stable first issuance for concurrent requests for the SAME auth session.
  // Domain separation keeps this credential distinct from all other uses.
  const secret = stored ?? createHmac('sha256', issuanceKey)
    .update(`kbo-device-v1:${session}`).digest('hex');
  const hash = createHash('sha256').update(secret).digest('hex');
  const { data, error } = await getSupabaseAdmin().rpc('moderation_bind_device', {
    p_user: user.id, p_session: session, p_device: hash, p_create: stored === undefined,
  });
  const response = reply(error ? 503 : data === true ? 200 : 403);
  // Persist even on denial: logging in as a banned user must not discard the
  // device credential and silently create an unrelated device next time.
  if (!error && stored === undefined) response.cookies.set(COOKIE, secret, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 365,
  });
  return response;
}

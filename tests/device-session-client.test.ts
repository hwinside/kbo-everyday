import assert from 'node:assert/strict';
import { enrollDeviceSession, withDeviceEnrollment, deviceAwareFetch } from '../src/lib/moderation/device-session-client';
const original = globalThis.fetch;
const previous = process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER;
const token = (session: string, version = 1) => `e30.${Buffer.from(JSON.stringify({ session_id: session, version })).toString('base64url')}.sig`;
let calls = 0;
let status = 200;
let throws = false;
globalThis.fetch = (async () => {
  calls++;
  if (throws) throw new Error('network unavailable');
  return new Response(null, { status });
}) as typeof fetch;
let writes = 0;
const wrapped = withDeviceEnrollment((async () => { writes++; return new Response(null, { status: 201 }); }) as typeof fetch, 'https://db.invalid');
const write = (session: string, table = 'posts') => wrapped(`https://db.invalid/rest/v1/${table}`, { method: 'POST', headers: { authorization: `Bearer ${token(session)}` } });
async function main() {
 try {
  delete process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER;
  await write('disabled');
  assert.equal(calls, 0, 'disabled must not enroll');
  assert.equal(writes, 1);
  process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER = 'true';
  await Promise.all([enrollDeviceSession(token('one')), enrollDeviceSession(token('one'))]);
  assert.equal(calls, 1, 'concurrent enrollment coalesces');
  await enrollDeviceSession(token('one', 2));
  await write('one');
  assert.equal(calls, 1, 'success cached across refresh and writes');
  status = 503;
  assert.equal((await write('outage')).status, 201);
  throws = true;
  assert.equal((await write('timeout')).status, 201);
  throws = false;
  status = 403;
  assert.equal((await write('blocked')).status, 403);
  const before = calls;
  assert.equal((await write('blocked', 'dm_messages')).status, 201);
  assert.equal(calls, before, 'appeal DM bypasses enrollment gate');
  status = 204;
  await enrollDeviceSession(token('inactive-db'));
  await enrollDeviceSession(token('inactive-db'));
  assert.equal(calls, before + 2, 'disabled DB response must not cache enrollment');
  // API replay is opt-in by exact pre-write code, once only, with same body.
  let apiCalls = 0, enrollCalls = 0;
  let apiStatus = 409, code = 'device_enrollment_required', enrollmentStatus = 200;
  globalThis.fetch = (async (input, init) => {
    if (String(input) === '/api/auth/device-session') {
      enrollCalls++;
      return new Response(null, { status: enrollmentStatus });
    }
    apiCalls++;
    if (input instanceof Request) assert.equal(await input.text(), '{"value":1}');
    else assert.equal(init?.body, '{"value":1}');
    return Response.json({ code }, { status: apiStatus });
  }) as typeof fetch;
  const options = { method: 'POST', headers: { authorization: `Bearer ${token('one')}` }, body: '{"value":1}' };
  await deviceAwareFetch('/api/report', options);
  assert.equal(apiCalls, 2, 'repeated enrollment denial must not loop');
  assert.equal(enrollCalls, 1, '409 invalidates old cached success');
  apiCalls = 0; enrollCalls = 0;
  await deviceAwareFetch(new Request('https://local.invalid/api/report', options));
  assert.equal(apiCalls, 2, 'Request body is replayable');
  assert.equal(enrollCalls, 1);
  for (const [http, error] of [[403, 'device_enrollment_required'], [409, 'conflict'], [500, 'device_enrollment_required']] as const) {
    apiStatus = http; code = error; apiCalls = 0; enrollCalls = 0;
    await deviceAwareFetch('/api/report', options);
    assert.equal(apiCalls, 1); assert.equal(enrollCalls, 0, 'non-enrollment error must not retry');
  }
  apiStatus = 409; code = 'device_enrollment_required';
  for (const endpoint of ['/api/dm/send', 'https://foreign.invalid/api/report']) {
    apiCalls = 0; enrollCalls = 0;
    await deviceAwareFetch(endpoint, options);
    assert.equal(apiCalls, 1); assert.equal(enrollCalls, 0, 'unrelated URLs cannot enroll');
  }
  for (const denied of [401, 403, 503, 204]) {
    enrollmentStatus = denied; apiCalls = 0; enrollCalls = 0;
    await deviceAwareFetch('/api/setup', { ...options, headers: {} });
    assert.equal(apiCalls, 1, 'cookie-only enrollment failure cannot replay');
    assert.equal(enrollCalls, 1);
  }
  enrollmentStatus = 200; apiCalls = 0; enrollCalls = 0;
  await deviceAwareFetch('/api/setup', { ...options, headers: {} });
  assert.equal(apiCalls, 2, 'cookie-only setup can recover without getSession');
  let dbWrites = 0;
  const stale = withDeviceEnrollment((async () => {
    dbWrites++;
    return Response.json({ code: '42501', message: 'device_enrollment_required' }, { status: 403 });
  }) as typeof fetch, 'https://db.invalid');
  await stale('https://db.invalid/rest/v1/posts', options);
  assert.equal(dbWrites, 2, 'exact pre-write DB enrollment failure retries once');
  const deniedDb = withDeviceEnrollment((async () => {
    dbWrites++;
    return Response.json({ code: '42501', message: 'community_access_denied' }, { status: 403 });
  }) as typeof fetch, 'https://db.invalid');
  dbWrites = 0;
  await deniedDb('https://db.invalid/rest/v1/posts', options);
  assert.equal(dbWrites, 1, 'DB sanction is never retried');
  console.log('PASS device enrollment: disabled/cache/concurrency/outage, scoped API replay, cookie-only setup, stale DB binding and denial controls');
 } finally {
  globalThis.fetch = original;
  if (previous === undefined) delete process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER;
  else process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER = previous;
 }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

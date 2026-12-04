import assert from 'node:assert/strict';
import { enrollDeviceSession, withDeviceEnrollment } from '../src/lib/moderation/device-session-client';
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
  console.log('PASS device enrollment: disabled, cache, concurrency, outages, denial and appeals');
 } finally {
  globalThis.fetch = original;
  if (previous === undefined) delete process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER;
  else process.env.NEXT_PUBLIC_SANCTION_DEVICE_FILTER = previous;
 }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

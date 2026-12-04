import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// Execute the real handler with isolated external dependencies. Token verification
// is an explicit boundary, not a parser stub accidentally accepting all tokens.
const state = globalThis.__deviceRouteTest = { calls: [], verified: [] };
const compiled = await build({
  entryPoints: ['src/app/api/auth/device-session/route.ts'], bundle: true,
  platform: 'node', format: 'cjs', write: false, packages: 'external',
  plugins: [{ name: 'route-boundaries', setup(b) {
    b.onResolve({ filter: /^@\/lib\/(auth\/verified-user|supabase\/admin|moderation\/device-session-server)$/ }, a => ({ path: a.path, namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ contents:
      a.path.endsWith('verified-user') ? `
        export function extractAccessTokenFromCookies(c) { return c.find(x=>x.name==='auth')?.value ?? null; }
        export async function verifyAccessToken(t) { globalThis.__deviceRouteTest.verified.push(t); return t==='valid' ? {id:'user'} : null; }
      ` : a.path.endsWith('admin') ? `
        export function getSupabaseAdmin() { return {rpc: async (...args) => { globalThis.__deviceRouteTest.calls.push(args); return {data:true,error:null}; }}; }
      ` : `
        export async function deviceFilterEnabled() { return true; }
        export function sessionIdFromVerifiedToken(t) { return t==='valid' ? 'session' : null; }
      `,
    }));
  }}],
});
const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, mod, mod.exports);
const { NextRequest } = require('next/server');
const previous = process.env.MODERATION_DEVICE_ISSUANCE_KEY;
process.env.MODERATION_DEVICE_ISSUANCE_KEY = 'test-only-not-a-real-credential';
try {
  for (const [bearer, cookie, expected] of [
    ['', '', 401], ['', 'invalid', 401], ['invalid', 'invalid', 401],
    ['', 'valid', 200], ['invalid', 'valid', 200], ['valid', '', 200],
  ]) {
    state.calls.length = 0; state.verified.length = 0;
    const headers = {};
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    if (cookie) headers.cookie = `auth=${cookie}`;
    const response = await mod.exports.POST(new NextRequest('https://test.invalid/api/auth/device-session', { method:'POST', headers }));
    assert.equal(response.status, expected);
    assert.equal(state.calls.length, expected === 200 ? 1 : 0, 'invalid credentials must not bind');
    if (expected === 200) assert.ok(state.verified.includes('valid'));
  }
  state.calls.length = 0;
  const badCookie = await mod.exports.POST(new NextRequest('https://test.invalid/api/auth/device-session', {
    method:'POST', headers:{authorization:'Bearer valid', cookie:'__Host-kbo-device=malformed'},
  }));
  assert.equal(badCookie.status, 403);
  assert.equal(state.calls.length, 0);
  console.log('PASS enrollment route: cookie/bearer verification and malformed device denial');
} finally {
  if (previous === undefined) delete process.env.MODERATION_DEVICE_ISSUANCE_KEY;
  else process.env.MODERATION_DEVICE_ISSUANCE_KEY = previous;
  delete globalThis.__deviceRouteTest;
}

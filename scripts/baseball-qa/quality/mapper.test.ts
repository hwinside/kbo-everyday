import { test } from 'node:test';
import assert from 'node:assert/strict';

// Isolated test process: dummy credentials only, all HTTP is intercepted.
process.env.GEMINI_API_KEY = 'qa-dummy';
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://qa.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'qa-dummy';

test('mapper consumes supplied snapshot including empty entries without live data reads', async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  const payloads: Array<{ candidates: Array<{ aliases: string[]; answer: string }> }> = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    requests.push(url.hostname);
    assert.equal(url.hostname, 'generativelanguage.googleapis.com');
    const body = JSON.parse(String(init?.body));
    payloads.push(JSON.parse(body.contents[0].parts[0].text));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"term":null}' }] } }] }), { status: 200 });
  };
  try {
    const { mapGlossaryDefinition } = await import('../../../src/lib/baseball-qa/server');
    await mapGlossaryDefinition('리드오프 홈런', ['리드오프'], [{ term: '리드오프', aliases: ['선두타자'], answer: 'frozen definition' }]);
    await mapGlossaryDefinition('리드오프 홈런', ['리드오프'], []);
    assert.deepEqual(requests, ['generativelanguage.googleapis.com', 'generativelanguage.googleapis.com']);
    assert.deepEqual(payloads[0].candidates, [{ term: '리드오프', aliases: ['선두타자'], answer: 'frozen definition' }]);
    assert.deepEqual(payloads[1].candidates, [{ term: '리드오프', aliases: [], answer: '' }]);
  } finally { globalThis.fetch = original; }
});

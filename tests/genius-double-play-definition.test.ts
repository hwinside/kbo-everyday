import assert from 'node:assert/strict';
import test from 'node:test';
import { answerQuestion, type QaDeps } from '../src/lib/baseball-qa/pipeline';
import { validateRagResponse } from '../src/lib/baseball-qa/rag/retrieve';

function harness() {
  const calls: string[] = [];
  const model = async () => { calls.push('model'); return {text: '', inputTokens: 0, outputTokens: 0}; };
  const deps: QaDeps = { reserveDaily: async () => ({allowed: true, remaining: 5}), log: async () => {},
    loadGlossary: async () => [], loadPlayers: async () => [], getCache: async () => null, setCache: async () => {},
    searchOfficialRag: async () => { calls.push('search'); return []; }, callLlm: model, callOfficialRagLlm: model };
  return { calls, ask: (q: string) => answerQuestion('fixture', q, deps) };
}

test('standalone notation resolves in fielding order without search or generation', async () => {
  const h = harness();
  for (const [q, order] of [
    ['6-4-3이 뭐야?', '유격수 → 2루수 → 1루수'], ['야구에서 6-4-3 병살타가 뭐야?', '유격수 → 2루수 → 1루수'],
    ['6-4-3 병살타가 뭔데?', '유격수 → 2루수 → 1루수'], ['6-4-3 병살타 알려줘', '유격수 → 2루수 → 1루수'],
    ['4 - 6 - 3 은 무슨 뜻이야?', '2루수 → 유격수 → 1루수'], ['5-4-3 병살 뜻', '3루수 → 2루수 → 1루수'],
    ['3-6-3이란?', '1루수 → 유격수 → 1루수'], ['1-6-3 뜻 알려 줘', '투수 → 유격수 → 1루수'],
    ...['6–4–3', '6-4-3 대체 어떻게 읽어요?', '6-4-3 수비 번호를 풀어서 얘기해 주세요', '더블플레이 6—4—3은 어떤 의미인가요?', '병살 6-4-3 설명 좀 부탁드립니다', '6-4-3 야구에서 뭔 소리임?', '병살타 6-4-3 해석해 주세요'].map(q => [q, '유격수 → 2루수 → 1루수']),
    ['7-2-9는 뭐야?', '좌익수 → 포수 → 우익수'], ['8-5-2 뜻', '중견수 → 3루수 → 포수'],
  ]) {
    const first = await h.ask(q);
    assert.ok(first.answer.includes(order), `expected ${order}`);
    if (/병살|더블플레이/.test(q)) assert.match(first.answer, /두.*아웃|아웃.*두/);
    else assert.doesNotMatch(first.answer, /병살/);
    assert.equal((await h.ask(q)).answer, first.answer);
  }
  assert.deepEqual(h.calls, []);
});

test('why a play is called by its numbers explains the scoring convention, not its history', async () => {
  const h = harness();
  for (const [q, order] of [['왜 5-4-3이라고 부르나요?', '3루수 → 2루수 → 1루수'], ['야구에서 왜 4–6–3이라 불러?', '2루수 → 유격수 → 1루수']]) {
    const result = await h.ask(q);
    assert.equal(result.source, 'dictionary');
    assert.ok(result.answer.includes(order));
    assert.match(result.answer, /수비.*번호/);
    assert.doesNotMatch(result.answer, /최초|유래|병살/);
  }
  assert.deepEqual(h.calls, []);
  for (const q of ['왜 5-4-3이라고 부르기 시작했나요?', '왜 5-4-3이라고 불러야 해?', '왜 5-4-3이라고 부르나요? 누가 정했어?', '왜 5-4-3으로 던져?', '왜 5-5-3이라고 불러?', '선수를 왜 5-4-3이라고 불러?']) {
    assert.notEqual((await h.ask(q)).source, 'dictionary', q);
  }
});

test('notation reason accepts naming and writing predicates in either question order', async () => {
  const h = harness();
  for (const q of [
    ...['해', '하는 거야', '하나요', '함', '부르는 건가요', '부르는데', '부를까', '부릅니까', '불리나요', '적어', '표기하나요', '쓰나요'].map(v => `왜 5-4-3이라고 ${v}?`),
    '5-4-3은 왜 그렇게 불러', '5-4-3이라고 왜 불러', '5-4-3이라고 부르는 이유가 뭐야',
    '5-4-3이라고 하는 이유', '근데 왜 5-4-3이라고 불러', '왜 5-4-3 병살이라고 불러',
    '병살을 왜 5-4-3이라고 불러', '왜 더블 플레이를 5-4-3이라고 불러',
    '더블플레이를 왜 5-4-3이라고 하냐고', '왜 병살타를 5-4-3 병살타라고 부르냐고',
    '5-4-3은 왜 5-4-3이야', '5-4-3은 왜 숫자야', '왜 5-4-3처럼 숫자로 써',
    '왜 숫자로 5-4-3이라고 표기해', '5-4-3 왜 이렇게 써',
  ]) {
    const result = await h.ask(q);
    assert.equal(result.source, 'dictionary', q);
    assert.match(result.answer, /수비 위치마다.*번호.*처리한 순서.*3루수 → 2루수 → 1루수/, q);
  }
  assert.deepEqual(h.calls, []);
});

test('notation reason rejects intervening subjects immediately after the number', async () => {
  for (const q of ['왜 5-4-3 스코어라고 불러', '왜 5-4-3스코어라고 불러', '왜 5-4-30이라고 불러', '5-4-3은 왜 6-4-3이야']) {
    assert.notEqual((await harness().ask(q)).source, 'dictionary', q);
  }
});

for (const v of ['불러줘', '불러서', '부르냐고', '불러 말아', '적어서', '표기해줘']) {
  test(`naming verb must consume its complete ending: ${v}`, async () => {
    assert.notEqual((await harness().ask(`왜 5-4-3이라고 ${v}`)).source, 'dictionary', v);
  });
}

test('a generic action without a quoted name does not imply notation', async () => {
  for (const q of ['5-4-3은 왜 그렇게 해?', '5-4-3은 왜 이렇게 하나요?', '왜 5-4-3이야?', '5-4-3 병살인데 왜 5-4-3 더블플레이야?']) {
    assert.notEqual((await harness().ask(q)).source, 'dictionary', q);
  }
});

test('scores, stats, dates, quantities, malformed, negative and compound questions do not shortcut', async () => {
  const h = harness();
  for (const q of ['6-4-3 주식 뜻', '6-4-3 이번 뜻', '6-6-3 뜻', '6-4-4', '6–4–3 어제 나왔나요?', '더블플레이 6-4-3 누가 했죠?', '전술 6-4-3 설명', '6-4-3 말고 4-6-3', '6-4-3 뜻과 확률', '6-4-3 스코어 뭐야?', '2026-4-3 뜻', '김선수 6-4-3 기록 알려줘', '6-4-3 몇 번?', '6-4-3 뜻 말고', '6-4-3이 뭐야? 최다는?', '6-4 뜻', '0-4-3 뜻', '6--4-3 뜻', '6-4-3-2 뜻', '6-4-3 병살이 아니야?', '6-4-3 뜻 2개 알려줘']) {
    assert.notEqual((await h.ask(q)).source, 'dictionary', q);
  }
});

test('colloquial definition and reading requests do not capture adjacent topics', async () => {
  const h = harness();
  for (const q of ['야구 용어 8-4-2 뜻', '8-4-2 읽는 법 알려줘', '8-4-2이라는 게 뭐야', '8-4-2가 뭘까요?', '8-4-2는 어떤 플레이야?']) {
    const result = await h.ask(q);
    assert.equal(result.source, 'dictionary', q);
    assert.match(result.answer, /중견수 → 2루수 → 포수/);
  }
  assert.deepEqual(h.calls, []);
  for (const q of ['8-4-2 읽는 법 말고 횟수', '8-4-2는 어떤 플레이였어 어제?', '야구 용어 말고 8-4-2 주가', '8-4-2라는 게 올해 몇 번?', '8-4-2가 뭘까 말고 선수 알려줘']) {
    assert.notEqual((await h.ask(q)).source, 'dictionary', q);
  }
});

test('a definition stem inside an unrelated word does not answer for the user', async () => {
  for (const tail of ['어떤선수야', '무슨팀이야', '뭐해', '뜻밖이야', '무슨요일이야']) {
    const result = await harness().ask(`5-4-3 ${tail}?`);
    assert.notEqual(result.source, 'dictionary', tail);
  }
});

for (const tail of ['이 뭐죠', '이 뭐니', ' 뜻이 뭐야', ' 무슨 의미야', ' 좀 알려줄래', ' 뜻이 뭔가요', ' 의미가 뭐야', '은 무엇입니까', ' 무슨 뜻일까', ' 설명해줄래', ' 알려줄래?', ' 뜻풀이']) {
  test(`review regression: definition request ${tail}`, async () => {
    const h = harness();
    const result = await h.ask(`6-4-3${tail}`);
    assert.deepEqual([result.source, result.answer, h.calls], [
      'dictionary', '유격수 → 2루수 → 1루수 순서로 공이 이어졌다는 수비 기록 표기입니다. 숫자는 각 수비수의 포지션을 나타냅니다.', [],
    ]);
  });
}

test('request verbs must end at a word boundary', async () => {
  for (const tail of ['알려진선수', '읽어봤어', '풀어헤쳐', '뭐해', '뜻 해주머니', '뜻 부탁해결']) {
    assert.notEqual((await harness().ask(`6-4-3 ${tail}`)).source, 'dictionary', tail);
  }
});

test('definition inflections preserve dictionary answers', async () => {
  const h = harness();
  for (const tail of ['알려주실래요', '알려주시겠어요', '설명해주시겠어요', '설명해봐', '알려줘봐', '읽어봐', '뜻이요', '뜻입니까', '뜻임', '무슨 뜻이니', '뭐일까요', '뭐지요', '무엇인가', '무엇일까요', '무엇이죠']) {
    const result = await h.ask(`6-4-3 ${tail}`);
    assert.equal(result.source, 'dictionary', tail);
    assert.match(result.answer, /유격수 → 2루수 → 1루수/);
  }
  assert.deepEqual(h.calls, []);
});

test('composed auxiliaries retain intent across notation subjects', async () => {
  for (const subject of ['6-4-3', '6-4-3이', '6-4-3은', '6-4-3 병살']) {
    const h = harness();
    for (const tail of ['가르쳐봐줘요', '풀이해주시죠', '읽어줘봐요', '해석해실래요']) {
      const { source } = await h.ask(`${subject} ${tail}`);
      if (tail === '해석해실래요') assert.notEqual(source, 'dictionary');
      else assert.equal(source, 'dictionary', tail);
    }
  }
});

test('model numbers still fail closed even on a notation question', () => {
  for (const answer of ['유격수가 2루로 송구합니다.', '2루로 던져 12개를 기록했습니다.']) {
    assert.equal(validateRagResponse(JSON.stringify({status:'GENERAL', answer}), {generalFallback:{question:'6-4-3이 뭐야?'}}).kind, 'insufficient');
  }
});

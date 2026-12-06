import assert from 'node:assert/strict';
import test from 'node:test';
import { numericTokensSubsetOf, validateRagResponse } from '../src/lib/baseball-qa/rag/retrieve';

const question = '6-4-3이 뭐야?';
const candidate = '유격수가 2루로 송구하고 이어 1루로 송구하는 병살입니다.';
const check = (answer: string, q = question) => validateRagResponse(JSON.stringify({status:'GENERAL', answer}), {generalFallback:{question:q}});

test('a rejected base destination can yield a reviewed definition, never the discarded text', () => {
  assert.equal(numericTokensSubsetOf(candidate, question), false);
  const value = check(candidate);
  assert.equal(value.kind, 'general');
  if (value.kind === 'general') {
    assert.match(value.answer, /유격수.*이루수.*일루수/);
    assert.doesNotMatch(value.answer, /\d/);
    assert.notEqual(value.answer, candidate);
  }
});

test('unrelated numbers and non-definition questions remain blocked', () => {
  for (const extra of [' 홈런 12개입니다.', ' 승률은 0.512입니다.', ' 2026년 기록입니다.', ' 2회입니다.', ' 12루로 갔습니다.', ' -2루로 갔습니다.']) {
    assert.equal(check(candidate + extra).kind, 'insufficient');
  }
  for (const q of ['어제 6-4-3 몇 번 나왔어?', '6-4-3이 뭐야? 최다 기록은?', '병살이 뭐야?']) {
    assert.equal(check(candidate,q).kind, 'insufficient');
  }
});

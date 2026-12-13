import test from 'node:test';
import {blockState} from '../src/lib/community/topics.ts';
test('direct route never paints another account’s result or blocked content', () => {
  const ids = new Set(['author']);
  assert.equal(blockState('a','b',ids,'author'),'waiting');
  assert.equal(blockState('a','a',ids,'author'),'hidden');
  assert.equal(blockState('a','a',ids,'other'),'visible');
  assert.equal(blockState(undefined,'a',ids,'author'),'visible');
});
import {topicText, inTopic, preference} from '../src/lib/community/topics.ts';
test('category, photo-only, old clients, home choice', () => {
  const text = topicText('오늘도 반가워요', 'daily');
  assert.equal(text,'#자유이야기 오늘도 반가워요');
  assert.equal(topicText(text,'daily'),text);
  const repeated = '#자유이야기 #자유이야기\n#자유이야기 안녕';
  assert.equal(topicText(repeated,'baseball'),'안녕');
  assert.equal(topicText(repeated,'daily'),'#자유이야기 안녕');
  assert.equal(topicText('#자유이야기 #자유이야기','baseball'),'');
  assert.equal(topicText('#자유이야기꾼','baseball'),'#자유이야기꾼');
  assert.equal(topicText(text,'baseball'),'오늘도 반가워요');
  assert.equal(inTopic(text,'baseball'),false);
  assert.equal(inTopic(text,'all'),true);
  assert.equal(inTopic(topicText('', 'daily'),'daily'),true);
  assert.equal(inTopic('잘했어요 #자유이야기','daily'),false);
  assert.equal(inTopic(null,'baseball'),true);
  assert.equal(preference('invalid'),'all');
  assert.equal(preference('daily'),'daily');
});
import assert from 'node:assert/strict';
import {checkObjectionableContent} from '../src/lib/moderation/content-filter.ts';
test('direct insults vs ordinary criticism', () => {
  for (const content of ['ㅈ장애인들' + 'ㅋ'.repeat(120), 'ㅋ'.repeat(100), '무뇌 련들', '저능아시 키들', '잼민놈들아', '말귀를 못알아 쳐먹네']) {
    assert.equal(checkObjectionableContent({content}).allowed, false, content);
  }
  for (const content of ['아침 인사는 한 글에 모아주세요', '선수 기용은 아쉬워요', '동점 홈런!', '장애인 관람석이 어디인가요?', '재미있다ㅋㅋㅋㅋ']) {
    assert.equal(checkObjectionableContent({content}).allowed, true);
  }
});

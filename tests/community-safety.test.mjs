import test from 'node:test';
import {blockState} from '../src/lib/community/topics.ts';
test('direct route never paints another account’s result or blocked content', () => {
  const ids = new Set(['author']);
  assert.equal(blockState('a','b',ids,'author'),'waiting');
  assert.equal(blockState('a','a',ids,'author'),'hidden');
  assert.equal(blockState('a','a',ids,'other'),'visible');
  assert.equal(blockState(undefined,'a',ids,'author'),'visible');
});
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('comment guidance in detail and sheet: only public errors',async()=>{
  const {commentFailure} = await import('../src/lib/community/topics.ts');
  assert.equal(typeof commentFailure,'function');
  for(const [code,message] of [['PT429','가입 첫날에는 5초 간격으로 작성해 주세요.'],['PT422','가입 첫날에는 외부 채팅 초대 링크를 올릴 수 없어요.']]) {
    assert.equal(commentFailure({code,message}),message);
    assert.equal(commentFailure(Object.assign(new Error(message),{code})),message);
  }
  for(const e of [null,{},new Error('internal'),{code:'23514',message:'db internal'},{code:'PT429',message:'  '}])
    assert.equal(commentFailure(e),'댓글 저장에 실패했어요');
  for(const name of ['PostDetail','CommentSheet']) {
    const file=readFileSync(`src/components/community/${name}.tsx`,'utf8');
    assert.ok(file.includes('alert(commentFailure(err))'));
  }
});
import {checkObjectionableContent} from '../src/lib/moderation/content-filter.ts';
test('direct insults vs ordinary criticism', () => {
  for (const content of ['ㅈ장애인들' + 'ㅋ'.repeat(120), 'ㅋ'.repeat(100), '무뇌 련들', '저능아시 키들', '잼민놈들아', '말귀를 못알아 쳐먹네']) {
    assert.equal(checkObjectionableContent({content}).allowed, false, content);
  }
  for (const content of ['아침 인사는 한 글에 모아주세요', '선수 기용은 아쉬워요', '동점 홈런!', '장애인 관람석이 어디인가요?', '재미있다ㅋㅋㅋㅋ']) {
    assert.equal(checkObjectionableContent({content}).allowed, true);
  }
});

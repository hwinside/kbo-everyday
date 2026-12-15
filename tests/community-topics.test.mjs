import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

test('기존 숨김 선택 유지, 기본 동등 노출, 계정 전환과 해제', async () => {
  const {window}=new JSDOM('<main></main>',{url:'https://example.test/'});
  Object.assign(globalThis,{window,document:window.document,IS_REACT_ACT_ENVIRONMENT:true});
  const bundle=buildSync({entryPoints:['src/components/community/HomeDailyPreference.tsx'],bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',external:['react','react/jsx-runtime']});
  const mod={exports:{}};
  runInNewContext(bundle.outputFiles[0].text,{module:mod,require:createRequire(import.meta.url),window,Event:window.Event,localStorage:window.localStorage});
  const {HomeDailyPreference,useHomeDailyPreference}=mod.exports;
  function Watch({id}){return h('output',{},String(useHomeDailyPreference(id).hidden));}
  const root=createRoot(document.querySelector('main'));
  const render=id=>act(()=>root.render(h('div',{},h(HomeDailyPreference,{userId:id}),h(Watch,{id}))));
  const box=()=>document.querySelector('input');
  window.localStorage.setItem('community:v1:a:home','hide');
  await render('a');assert.equal(box().checked,true);
  await render('b');assert.equal(box().checked,false);
  assert.match(document.body.textContent,/이 기기에만 적용됩니다/);
  await act(()=>box().click());assert.equal(document.querySelector('output').textContent,'true');
  await render('a');await act(()=>box().click());assert.equal(document.querySelector('output').textContent,'false');
  await render('b');assert.equal(box().checked,true);
  await act(()=>root.unmount());window.close();
});

test('게시판을 고르기 전부터 두 팀 태그 규칙이 보인다', async () => {
  const dom = new JSDOM('<main></main>', {url:'https://example.test/'});
  const {window} = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const result = buildSync({entryPoints:['src/components/community/Topics.tsx'], bundle:true,
    write:false, platform:'node', format:'cjs', jsx:'automatic', external:['react','react/jsx-runtime']});
  const mod = {exports:{}};
  runInNewContext(result.outputFiles[0].text, {module:mod, require:createRequire(import.meta.url), window,
    Event:window.Event, localStorage:window.localStorage});
  const {BoardPicker} = mod.exports;
  assert.equal(typeof BoardPicker, 'function');
  const root = createRoot(document.querySelector('main'));
  let daily = false;
  const render = () => act(() => root.render(h(BoardPicker, {daily,onChange:v=>{daily=v;}})));
  try {
    await render();
    const buttons = document.querySelectorAll('button');
    assert.match(buttons[0].textContent,/야구 게시판.*팀 태그 필수/s);
    assert.match(buttons[1].textContent,/비야구 게시판.*팀 태그 없음/s);
    assert.equal(buttons[0].getAttribute('aria-pressed'),'true');
    await act(() => document.querySelectorAll('button')[1].click());
    assert.equal(daily,true);
    await render();
    assert.equal(buttons[1].getAttribute('aria-pressed'),'true');
  } finally { await act(() => root.unmount()); window.close(); }
});
import { build } from 'esbuild';
test('only explicit free board polls can omit the team', async () => {
  const mocks = {
    '@/lib/auth/verified-user':'export const getVerifiedUserFromRequest = async()=>({user:{id:"test"}})',
    '@/lib/moderation/device-session-server':'export const deviceWriteGuard = async()=>null',
    '@/lib/supabase/admin':'export const getSupabaseAdmin = ()=>({rpc:async(name,args)=>{globalThis.rpcName=name;globalThis.sent=args;return {data:1}}})',
  };
  const result = await build({entryPoints:['src/app/api/polls/route.ts'],bundle:true,write:false,platform:'node',format:'cjs',external:['next/server'],
    plugins:[{name:'fixtures',setup(b){
      b.onResolve({filter:/.*/},a=>mocks[a.path]?{path:a.path,namespace:'test'}:undefined);
      b.onLoad({filter:/.*/,namespace:'test'},a=>({contents:mocks[a.path]}));
    }}]});
  const ctx={module:{exports:{}},require:createRequire(import.meta.url),process:{env:{}},console};
  runInNewContext(result.outputFiles[0].text,ctx);
  const send=daily=>ctx.module.exports.POST({json:async()=>({daily,title:'점심',content:'선택',closesAt:new Date(Date.now()+86400000).toISOString(),options:[{kind:'etc',label:'치킨'},{kind:'etc',label:'피자'}]})});
  assert.equal((await send(false)).status,400);
  assert.equal((await send(true)).status,201);
  assert.equal(ctx.sent.p_content,'선택');
  assert.equal(ctx.rpcName,'create_daily_poll');
  assert.equal(ctx.sent.p_team_tags,undefined);
});

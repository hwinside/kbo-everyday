import { createHmac, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

function load(path,context={}) {
  const loaded={exports:{}};
  const code=buildSync({entryPoints:[path],bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',external:['react','next/*','@/*']}).outputFiles[0].text;
  runInNewContext(code,{module:loaded,require:createRequire(import.meta.url),URL,...context});
  return loaded.exports;
}
test('opening previews only; one explicit click restores once',async()=>{
  const dom=new JSDOM('<main></main>',{url:'https://keubo.fan/admin/allteam-restore?event=44#'+ 'a'.repeat(64)});
  const {window}=dom;
  Object.assign(globalThis,{window,document:window.document,IS_REACT_ACT_ENVIRONMENT:true});
  const methods=[];
  const Page=load('src/app/admin/allteam-restore/page.tsx',{window,fetch:async(url,init)=>{
    assert.equal(init.headers['x-review-signature'],'a'.repeat(64));
    assert.equal(url,'/api/admin/allteam-restore?event=44');
    const method=init.method;methods.push(method);
    return Response.json(method==='GET'?{id:7,content:'sample',reason:'인사글',at:'2026-12-13T10:00:00Z'}:{restored:true,id:7});
  }}).default;
  const root=createRoot(document.querySelector('main'));
  await act(async()=>root.render(h(Page)));
  assert.deepEqual(methods,['GET']);assert.match(document.body.textContent,/sample/);
  const button=document.querySelector('button');
  await act(async()=>{button.click();button.click()});
  assert.deepEqual(methods,['GET','POST']);assert.match(document.body.textContent,/복구했습니다/);
  await act(async()=>root.unmount());window.close();
});
test('admin review: GET never restores; require explicit POST and event',async()=>{
  const key=randomBytes(32).toString('hex');
  const sig=createHmac('sha256',key).update('allteam:v1:44').digest('hex');
  let auth=false; const calls=[];
  const {GET,POST}=load('src/app/api/admin/allteam-restore/route.ts',{process:{env:{ALLTEAM_RESTORE_SIGNING_KEY:key}},Buffer,require:id=>{
    if(id==='@/lib/admin/pin')return {isAdminAuthedRequest:async()=>auth};
    if(id==='@/lib/supabase/admin')return {getSupabaseAdmin:()=>({rpc:async(name,args)=>{calls.push([name,args.p_event,args.p_restore]);return {data:{id:7,restored:args.p_restore}}}})};
    return createRequire(import.meta.url)(id);
  }});
  const req=(id,method='GET')=>new Request('https://keubo.fan/api/admin/allteam-restore?event='+id,{method,headers:{origin:'https://keubo.fan','x-restore-action':'restore','x-review-signature':sig}});
  assert.equal((await GET(req(44))).status,401);assert.equal((await POST(req(44,'POST'))).status,401);
  auth=true;assert.equal((await GET(req('0'))).status,400);
  assert.equal((await POST(new Request(req(44).url,{method:'POST'}))).status,403);
  const otherOrigin = req(44, 'POST');
  otherOrigin.headers.set('origin', 'https://other.invalid');
  assert.equal((await POST(otherOrigin)).status, 403);
  const missingOrigin = req(44, 'POST');
  missingOrigin.headers.delete('origin');
  assert.equal((await POST(missingOrigin)).status, 403);
  assert.equal((await GET(req(45))).status,403);
  assert.equal((await POST(req(45,'POST'))).status,403);
  assert.equal((await GET(req(44))).status,200);assert.equal((await POST(req(44,'POST'))).status,200);
  assert.deepEqual(calls,[['review_allteam_hide',44,false],['review_allteam_hide',44,true]]);
});

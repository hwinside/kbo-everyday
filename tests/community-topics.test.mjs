import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

test('feed and home synchronize for the active user only', async () => {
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
  const {TopicControls, useTopics, TopicPicker} = mod.exports;
  function Controls({id}) { return h(TopicControls,{settings:useTopics(id)}); }
  function Home({id}) { return h('output',{}, String(useTopics(id).hideDaily)); }
  const root = createRoot(document.querySelector('main'));
  const render = id => act(() => root.render(h('div',{},h(Controls,{id}),h(Home,{id}))));
  const selected = () => document.querySelector('[aria-pressed=true]').textContent;
  try {
    await render('a');
    assert.equal(selected(), '전체');
    await act(() => document.querySelectorAll('button')[2].click());
    await act(() => document.querySelector('input').click());
    assert.equal(document.querySelector('output').textContent,'true');
    await render('b');
    assert.equal(selected(),'전체');
    assert.equal(document.querySelector('output').textContent,'false');
    await render('a');
    assert.equal(selected(),'자유 이야기');
    let selectedTopic;
    await act(() => root.render(h(TopicPicker,{value:'baseball', change:v => {selectedTopic=v;}})));
    const select = document.querySelector('select');
    select.value='daily';
    await act(() => { select.dispatchEvent(new window.Event('change',{bubbles:true})); });
    assert.equal(selectedTopic,'daily');
  } finally {
    await act(() => root.unmount());
    window.close();
  }
});

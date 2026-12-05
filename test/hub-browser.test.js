import test from 'node:test';
import assert from 'node:assert/strict';
import {card, search} from '../hub-browser.js';

const repo = 'example/model-GGUF', revision = 'a'.repeat(40);
const meta = {id:repo,sha:revision,private:false,gated:false,disabled:false};
function stub(t, respond) {
  return t.mock.method(globalThis,'fetch',async(url,options)=>{
    const u = new URL(url);
    assert.equal(u.origin,'https://huggingface.co');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.ok(options.signal instanceof AbortSignal);
    return respond(u);
  });
}

test('trending uses upstream score before limiting; output exposes only clean summary fields',async t=>{
  const updatedAt='2026-02-05T08:39:15.000Z';
  stub(t,u=>{
    assert.equal(u.searchParams.get('sort'),'trendingScore');
    assert.equal(u.searchParams.get('direction'),'-1');
    assert.equal(u.searchParams.get('search'),'x&direction=1');
    assert.ok(u.searchParams.getAll('expand').includes('lastModified'));
    return Response.json([{id:repo, downloads:10, likes:0,lastModified:updatedAt,pipeline_tag:'image-text-to-text',secret:'ignore'},
      {id:'x/m',likes:-2,lastModified:'not a date',pipeline_tag:'<script>'}, {...meta,gated:'manual'}]);
  });
  assert.deepEqual(await search('x&direction=1','trending'),[{id:repo,downloads:10,likes:0,updatedAt,task:'image-text-to-text'},{id:'x/m',downloads:0}]);
});
test('exact URL remains a model selector and never a fetch destination',async t=>{
  const spy=stub(t,u=>{assert.equal(u.pathname,`/api/models/${repo}`);return Response.json({...meta,tags:['gguf'],likes:9});});
  assert.deepEqual(await search(`https://huggingface.co/${repo}/`),[{id:repo,downloads:0,likes:9}]);
  for (const url of [`https://huggingface.co/${repo}?x=y`, `https://elsewhere.test/${repo}`]) await assert.rejects(search(url),/model page/);
  assert.equal(spy.mock.callCount(),1);
});
test('card prevents network access for untrusted selectors and never reads content without verified access',async t=>{
  let result = meta;
  const spy=stub(t,u=>{assert.equal(u.pathname,`/api/models/${repo}/revision/${revision}`);return Response.json(result);});
  for (const args of [['https://evil.test/x',revision],[repo,'main'],[repo,revision+'/../../file']]) await assert.rejects(card(...args));
  assert.equal(spy.mock.callCount(),0);
  for(const overrides of [{id:'else/model'},{sha:'b'.repeat(40)},{gated:'manual'},{private:true},{disabled:true},{gated:undefined}]) {
    result={...meta,...overrides}; await assert.rejects(card(repo,revision),/Unexpected|ungated/);
  }
  assert.equal(spy.mock.callCount(),6);
});
test('card reads only pinned raw text, truncates safely at code point boundaries and handles missing README',async t=>{
  const limit=64*1024;
  const content='x'.repeat(limit-1)+'🌲'.repeat(5);
  let contentResponse=()=>new Response(content);
  stub(t,u=>{if(u.pathname.startsWith('/api/')) return Response.json(meta);assert.equal(u.pathname,`/${repo}/raw/${revision}/README.md`);return contentResponse();});
  assert.deepEqual(await card(repo,revision),{repo,revision,url:`https://huggingface.co/${repo}/blob/${revision}/README.md`,markdown:'x'.repeat(limit-1),truncated:true});
  contentResponse=()=>new Response('not found',{status:404});
  assert.deepEqual((await card(repo,revision)).markdown,'');
  contentResponse=()=>new Response('wait',{status:429}); await assert.rejects(card(repo,revision),/rate limited/);
  contentResponse=()=>new Response(Uint8Array.of(0xff));await assert.rejects(card(repo,revision),/encoded|encoding/i);
});

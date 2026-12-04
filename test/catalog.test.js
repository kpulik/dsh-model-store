import {test} from 'node:test';
import assert from 'node:assert/strict';
import {search,details,hardware,estimate} from '../catalog.js';

const repo = 'example/model-GGUF', revision = 'a'.repeat(40), sha256 = '1'.repeat(64);
const sibling = (rfilename, size = 234) => ({rfilename,size,lfs:{size,sha256}});
const config = {model_type:'llama',num_hidden_layers:16,num_attention_heads:32,num_key_value_heads:8,hidden_size:2048};
const machine = {totalBytes:16*2**30,unified:true};
function mock(t, fn) { t.mock.method(globalThis,'fetch',async (url,o) => { assert.equal(o.redirect,'error'); assert.equal(new URL(url).origin,'https://huggingface.co'); return fn(new URL(url)); }); }

test('search encodes query, skips invalid and gated IDs',async t => {
  mock(t,u => { assert.equal(u.searchParams.get('filter'),'gguf'); assert.equal(u.searchParams.get('search'),'x&sort=likes'); return Response.json([{id:repo,downloads:32},{id:'evil/../b'},{id:repo,gated:'auto'},null]); });
  assert.deepEqual(await search('x&sort=likes'),[{id:repo,downloads:32}]);
  await assert.rejects(search('\n'),/Invalid model search/);
});
test('chosen order is sent to the Hub before limiting results', async t => {
  mock(t, u => { assert.equal(u.searchParams.get('sort'),'lastModified'); return Response.json([]); });
  await search('qwen','lastModified');
  await assert.rejects(search('qwen','invalid'), /search order/);
});

test('model page URLs search the Hub without following caller-provided URLs', async t => {
  mock(t,u => { assert.equal(u.pathname,'/api/models/'+repo); return Response.json({id:repo,tags:['gguf']}); });
  assert.equal((await search('https://huggingface.co/'+repo+'/'))[0].id,repo);
  for (const url of ['https://example.com/'+repo, 'https://huggingface.co/'+repo+'/tree/main','https://huggingface.co/'+repo+'?revision=other']) await assert.rejects(search(url),/model page URL/);
});

test('details pins files, rejects helpers, shards, unsafe names and inconsistent hashes/sizes',async t => {
  mock(t,u => { assert.equal(u.pathname,'/api/models/'+repo); assert.equal(u.searchParams.get('blobs'),'true'); return Response.json({id:repo,sha:revision,config,siblings:[...['m-q4.gguf','../m.gguf','m-00001-of-00002.gguf','mmproj-F16.gguf','adapter.gguf','m-MTP-f16.gguf','vocab.gguf','m.imatrix.gguf','nul.gguf','test.bin','sub/m.gguf'].map(x => sibling(x)),{...sibling('bad.gguf'),size:999},{...sibling('bad2.gguf'),lfs:{size:234,sha256:'abc'}}]}); });
  assert.deepEqual(await details(repo),{repo,revision,files:[{name:'m-q4.gguf',size:234,sha256}],config});
});
test('base config is restricted to a validated Hub repo, allowlists fields',async t => {
  mock(t,u => u.pathname.startsWith('/api/') ? Response.json({id:repo,sha:revision,siblings:[sibling('main.gguf')],cardData:{base_model:['ex/base']}}) : (assert.equal(u.pathname,'/ex/base/raw/main/config.json'),Response.json({text_config:{...config,foo:'untrusted'}})));
  assert.deepEqual((await details(repo)).config,config);
});
test('API errors and invalid revisions fail closed',async t => {
  mock(t,u => u.pathname.includes('/api/models/') ? Response.json({id:repo,sha:'main',siblings:[]}) : new Response('',{status:429}));
  await assert.rejects(details('bad/../repo'),/owner\/model/); await assert.rejects(details(repo),/revision/); await assert.rejects(search('x'),/429/);
});
test('bounded metadata rejects oversized decoded body',async t => { mock(t,() => new Response(' '.repeat(4*1024*1024+1))); await assert.rejects(search(),/too large/); });
test('context delta equals FP16 key and value cache; reserve affects fit',() => {
  const file = {size:2**30}, small = estimate(file,config,machine,4096), large = estimate(file,config,machine,8192);
  assert.equal(large.bytes-small.bytes,4096*4*16*8*64); assert.equal(small.label,'Likely fits');
  assert.equal(estimate({size:11*2**30},config,machine).label,'Tight fit'); assert.equal(estimate({size:15*2**30},config,machine).label,'Exceeds budget');
  assert.equal(estimate(file,{...config,model_type:'unknown'},machine).label,'Uncertain'); assert.match(estimate(file,{},machine).note,/cache excluded/); assert.throws(() => estimate(file,config,machine,Infinity));
});
test('hardware reports host capacity in bytes',() => {const h=hardware(); assert.ok(h.totalBytes > 0 && h.freeBytes <= h.totalBytes); assert.equal(typeof h.unified,'boolean');});

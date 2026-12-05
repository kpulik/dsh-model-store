import {test} from 'node:test';
import assert from 'node:assert/strict';
import {details,hardware,estimate} from '../catalog.js';

const repo = 'example/model-GGUF', revision = 'a'.repeat(40), sha256 = '1'.repeat(64);
const sibling = (rfilename, size = 234) => ({rfilename,size,lfs:{size,sha256}});
const config = {model_type:'llama',num_hidden_layers:16,num_attention_heads:32,num_key_value_heads:8,hidden_size:2048};
const machine = {totalBytes:16*2**30,unified:true};
function mock(t, fn) { t.mock.method(globalThis,'fetch',async (url,o) => { assert.equal(o.redirect,'error'); assert.equal(new URL(url).origin,'https://huggingface.co'); return fn(new URL(url)); }); }

test('details pins files, rejects helpers, shards, unsafe names and inconsistent hashes/sizes',async t => {
  mock(t,u => { assert.equal(u.pathname,'/api/models/'+repo); assert.equal(u.searchParams.get('blobs'),'true'); return Response.json({id:repo,sha:revision,config,siblings:[...['m-q4.gguf','../m.gguf','m-00001-of-00002.gguf','mmproj-F16.gguf','adapter.gguf','m-MTP-f16.gguf','vocab.gguf','m.imatrix.gguf','nul.gguf','test.bin','sub/m.gguf','sub/DSpark-loop-taps.gguf','gguf/../s.gguf','DSpark/foo.gguf','gguf//s.gguf','gguf/%2f.gguf','nul/a.gguf'].map(x => sibling(x)),{...sibling('bad.gguf'),size:999},{...sibling('bad2.gguf'),lfs:{size:234,sha256:'abc'}}]}); });
  assert.deepEqual(await details(repo),{repo,revision,files:[{name:'m-q4.gguf',size:234,sha256},{name:'sub/m.gguf',size:234,sha256}],sharded:[],config,formats:['gguf'],capabilities:[],snapshots:[]});
});
test('complete contiguous shard sets only are read-only, safely summed by folder and prefix', async t => {
  const part = (p,i,total=2,size=10) => sibling(`${p}-${String(i).padStart(5,'0')}-of-${String(total).padStart(5,'0')}.gguf`,size);
  const siblings=[part('Q4/mod-Q4',2,2,17),part('Q4/mod-Q4',1),part('Q5/mod-Q5',1),part('X/mod-Q5',2),part('Q6/mod-Q6',1),part('Q6/mod-Q6',2),part('Q6/mod-Q6',2),part('other',1,3),part('other',2),part('MTP/model',1),part('MTP/model',2),part('../bad',1),part('../bad',2),part('huge',1,2,Number.MAX_SAFE_INTEGER),part('huge',2),part('bad-lfs',1),{...part('bad-lfs',2),lfs:{}}];
  mock(t,()=>Response.json({id:repo,sha:revision,siblings}));
  const d=await details(repo); assert.deepEqual(d.files,[]); assert.deepEqual(d.sharded,[{name:'mod-Q4.gguf',size:27,parts:2}]);
});
test('base config is restricted to a validated Hub repo, allowlists fields',async t => {
  mock(t,u => u.pathname.startsWith('/api/') ? Response.json({id:repo,sha:revision,siblings:[sibling('main.gguf')],cardData:{base_model:['ex/base']}}) : (assert.equal(u.pathname,'/ex/base/raw/main/config.json'),Response.json({text_config:{...config,foo:'untrusted'}})));
  assert.deepEqual((await details(repo)).config,config);
});
test('incomplete local config can use matching base dimensions, never mismatched architecture', async t => {
  let type = 'llama'; mock(t,u => u.pathname.startsWith('/api/') ? Response.json({id:repo,sha:revision,siblings:[sibling('main.gguf'),{rfilename:'config.json'}],cardData:{base_model:'ex/base'}}) : u.pathname.includes('/raw/main/') ? Response.json({...config,model_type:type}) : Response.json({model_type:'llama',num_hidden_layers:16}));
  assert.equal((await details(repo)).config.num_key_value_heads,8);
  type='qwen3'; assert.equal((await details(repo)).config.num_key_value_heads,undefined);
});
test('API errors and invalid revisions fail closed',async t => {
  mock(t,u => u.pathname.includes('/api/models/') ? Response.json({id:repo,sha:'main',siblings:[]}) : new Response('',{status:429}));
  await assert.rejects(details('bad/../repo'),/owner\/model/); await assert.rejects(details(repo),/revision/);
});
test('bounded metadata rejects oversized decoded body',async t => { mock(t,() => new Response(' '.repeat(4*1024*1024+1))); await assert.rejects(details(repo),/too large/); });
test('context delta equals FP16 key and value cache; reserve affects fit',() => {
  const file = {size:2**30}, small = estimate(file,config,machine,4096), large = estimate(file,config,machine,8192);
  assert.equal(large.bytes-small.bytes,4096*4*16*8*64); assert.equal(small.label,'Likely fits');
  assert.equal(estimate({size:11*2**30},config,machine).label,'Tight fit'); assert.equal(estimate({size:15*2**30},config,machine).label,'Exceeds budget');
  assert.equal(small.basis,'architecture'); assert.equal(small.provisional,false); assert.throws(() => estimate(file,config,machine,Infinity));
});
test('GGUF summary contributes only safe architecture/context hints; use selected quant size',async t => {
  mock(t,() => Response.json({id:repo,sha:revision,siblings:[sibling('small.gguf')],gguf:{architecture:'llama',context_length:2048,totalFileSize:1e12,chat_template:'ignored'}}));
  const entry = await details(repo);
  assert.deepEqual(entry.config,{model_type:'llama',max_position_embeddings:2048});
  assert.equal(entry.files[0].size,234);
  assert.match(estimate(entry.files[0],entry.config,machine,4096).note,/exceeds the reported 2048-token/);
});
test('unknown layouts cannot turn weight size into cache bytes or a positive fit', () => {
  const file = {size:2**30}, m = {...machine, unified:false};
  const small = estimate(file,{},m,4096), long = estimate(file,{},m,8192);
  assert.equal(small.label,'Uncertain'); assert.equal(small.basis,'unknown'); assert.equal(small.provisional,true);
  assert.match(small.note,/Unknown cache/); assert.match(small.note,/not GPU VRAM/); assert.equal(long.bytes,null); assert.equal(small.breakdown.contextAllowance,null);
  assert.equal(estimate(file,{},m,65536).label,'Uncertain');
  assert.equal(estimate({size:8*2**30},{},m).label,'Uncertain'); assert.equal(estimate({size:16*2**30},{},m).label,'Exceeds budget');
  assert.equal(estimate(file,{},{}).label,'Uncertain');
});
test('hardware reports host capacity in bytes',() => {const h=hardware(); assert.ok(h.totalBytes > 0 && h.freeBytes <= h.totalBytes); assert.equal(typeof h.unified,'boolean');});

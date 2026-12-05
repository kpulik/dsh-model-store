import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {search} from '../hub-browser.js';
import {validateFilters} from '../format-catalog.js';
const sha='d'.repeat(40), base={sha,private:false,gated:false,disabled:false,tags:['gguf']};
const weight=(name,size)=>({rfilename:name,size,lfs:{size,sha256:'c'.repeat(64)}});
function prefix(){const uint=(v,n)=>{const b=Buffer.alloc(n);b.writeUIntLE(v,0,Math.min(n,6));return b;},str=s=>[uint(s.length,8),Buffer.from(s)],fields={'llama.block_count':16,'llama.context_length':8192,'llama.embedding_length':2048,'llama.attention.head_count':32,'llama.attention.head_count_kv':8};return Buffer.concat([Buffer.from('GGUF'),uint(3,4),uint(200,8),uint(6,8),...str('general.architecture'),uint(8,4),...str('llama'),...Object.entries(fields).flatMap(([k,v])=>[...str(k),uint(4,4),uint(v,4)]),Buffer.alloc(32768)]).subarray(0,32768);}
test('likely fits uses a pinned downloadable variant, not repo totals, projectors or unchecked metadata',async t=>{
  t.mock.method(os,'totalmem',()=>16*2**30);let probes=0;
  const fixtures={mixed:[weight('small.gguf',2**30),weight('huge.gguf',24*2**30)],huge:[weight('huge.gguf',20*2**30),weight('mmproj.gguf',4096)],unknown:[]};
  t.mock.method(globalThis,'fetch',async url=>{const u=new URL(url);if(u.pathname.includes('/resolve/'))return u.pathname.endsWith('/small.gguf')?new Response(prefix(),{status:206,headers:{'content-range':`bytes 0-32767/${2**30}`}}):new Response(null,{status:404});if(u.pathname==='/api/models')return Response.json(Object.keys(fixtures).map(k=>({...base,id:`fits/${k}`})));const m=/^\/api\/models\/fits\/(\w+)\/revision\/([a-f0-9]+)$/.exec(u.pathname);assert.equal(m?.[2],sha);probes++;return Response.json({...base,id:'fits/'+m[1],config:{model_type:'llama',num_hidden_layers:16,num_attention_heads:32,num_key_value_heads:8,hidden_size:2048},siblings:fixtures[m[1]]});});
  assert.throws(()=>validateFilters({likelyFits:'true'}));
  assert.equal((await search('fits','downloads',{format:'gguf'})).length,3);assert.equal(probes,0);
  for(let i=0;i<2;i++)assert.deepEqual((await search('fits','downloads',{format:'gguf',likelyFits:true})).map(r=>r.id),['fits/mixed']);assert.equal(probes,3);
});
test('an unavailable header cannot suppress a fit for the entire Host session',async t=>{
  t.mock.method(os,'totalmem',()=>16*2**30);let now=1000,available=false;t.mock.method(Date,'now',()=>now);
  const row={...base,id:'retry/model'};
  t.mock.method(globalThis,'fetch',async url=>{const u=new URL(url);if(u.pathname==='/api/models')return Response.json([row]);if(u.pathname.includes('/resolve/'))return available?new Response(prefix(),{status:206,headers:{'content-range':`bytes 0-32767/${2**30}`}}):new Response(null,{status:503});return Response.json({...row,siblings:[weight('m.gguf',2**30)]});});
  const run=()=>search('retry','downloads',{format:'gguf',likelyFits:true});assert.equal((await run()).length,0);available=true;now+=61000;assert.equal((await run())[0].id,row.id);
});
test('ranked oversized models cannot starve a fitting nested conversion in the GGUF page; probe work stays capped',async t=>{
  t.mock.method(os,'totalmem',()=>16*2**30);const big=Array.from({length:96},(_,i)=>({...base,id:`starve/large-${i}`})),little={...base,id:'starve/small',gguf:{architecture:'llama'}};let pages=0,details=0,headers=0;
  t.mock.method(globalThis,'fetch',async url=>{const u=new URL(url);if(u.pathname==='/api/models'){pages++;assert.equal(u.searchParams.get('limit'),'96');return Response.json(u.searchParams.get('filter')==='gguf'?[little]:big);}
    if(u.pathname.includes('/resolve/')){headers++;return new Response(prefix(),{status:206,headers:{'content-range':`bytes 0-32767/${2**30}`}});}
    const id=u.pathname.split('/').slice(3,5).join('/');details++;return Response.json({...base,id,siblings:id===little.id?[weight('gguf/small.gguf',2**30)]:[]});});
  const got=await search('','trending',{likelyFits:true});assert.equal(got.length,1);assert.equal(got[0].id,little.id);assert.equal(got[0].fitProof.estimate.basis,'architecture');const {estimate:reported,...proof}=got[0].fitProof;assert.equal(reported.bytes,proof.bytes);assert.deepEqual(proof,{format:'gguf',name:'gguf/small.gguf',size:2**30,context:4096,revision:sha,bytes:Math.ceil(2**30*1.08+0.5*2**30)+4096*16*8*64*4});assert.equal(pages,2);assert.ok(details<=40);assert.equal(headers,1);
});

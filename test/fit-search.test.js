import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {search} from '../hub-browser.js';
import {validateFilters} from '../format-catalog.js';
const sha='d'.repeat(40), base={sha,private:false,gated:false,disabled:false,tags:['gguf']};
const weight=(name,size)=>({rfilename:name,size,lfs:{size,sha256:'c'.repeat(64)}});
test('likely fits uses a pinned downloadable variant, not repo totals, projectors or unchecked metadata',async t=>{
  t.mock.method(os,'totalmem',()=>16*2**30);let probes=0;
  const fixtures={mixed:[weight('small.gguf',2**30),weight('huge.gguf',24*2**30)],huge:[weight('huge.gguf',20*2**30),weight('mmproj.gguf',4096)],unknown:[]};
  t.mock.method(globalThis,'fetch',async url=>{const u=new URL(url);if(u.pathname.includes('/resolve/'))return new Response(null,{status:404});if(u.pathname==='/api/models')return Response.json(Object.keys(fixtures).map(k=>({...base,id:`fits/${k}`})));const m=/^\/api\/models\/fits\/(\w+)\/revision\/([a-f0-9]+)$/.exec(u.pathname);assert.equal(m?.[2],sha);probes++;return Response.json({...base,id:'fits/'+m[1],config:{model_type:'llama',num_hidden_layers:16,num_attention_heads:32,num_key_value_heads:8,hidden_size:2048},siblings:fixtures[m[1]]});});
  assert.throws(()=>validateFilters({likelyFits:'true'}));
  assert.equal((await search('fits','downloads',{format:'gguf'})).length,3);assert.equal(probes,0);
  for(let i=0;i<2;i++)assert.deepEqual((await search('fits','downloads',{format:'gguf',likelyFits:true})).map(r=>r.id),['fits/mixed']);assert.equal(probes,3);
});

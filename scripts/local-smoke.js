// Real local inference on one pinned tiny GGUF. Never open the user's library.
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Downloads} from '../downloads.js';
import {LocalRuntime} from '../local-runtime.js';
const file={repo:'ggml-org/test-model-stories260K',revision:'479896ec924af6d40fd419ab8f4d1eb2101de00d',name:'stories260K-f32.gguf',size:1185376,sha256:'270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d'};
const base=await realpath(tmpdir()),root=await mkdtemp(join(base,'dsh-local-smoke-'));
const states=[];
const store=new Downloads(root),runtime=new LocalRuntime({onChange:state=>states.push(state)});
try {
  const {id}=await store.start(file);const deadline=Date.now()+90000;let j;
  do{j=(await store.list()).find(j=>j.id===id);if(['completed','error','paused'].includes(j?.status))break;await delay(100);}while(Date.now()<deadline);
  assert.equal(j?.status,'completed',j?.error||'Timed out fetching fixture');
  const c=await runtime.start(await store.verifiedArtifact(id));assert.deepEqual(runtime.connection(id),c);
  const post=(payload,token=c.apiKey)=>fetch(c.baseURL+'/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify(payload),signal:AbortSignal.timeout(30000),redirect:'error'});
  const payload={model:id,messages:[{role:'user',content:'Once upon a time,'}],max_tokens:32,temperature:0};
  assert.equal((await post(payload,'invalid')).status,401);
  assert.equal((await post({...payload,messages:[{role:'user',content:[{type:'image_url',image_url:{url:'https://example.invalid/image'}}]}]})).status,400);
  const result=await post(payload);assert.equal(result.status,200);const json=await result.json();
  assert.ok(json.choices[0].message.content.trim().length>0);assert.ok(json.usage.completion_tokens>0);
  await runtime.stop();assert.deepEqual(runtime.status(),{status:'stopped'});assert.throws(()=>runtime.connection(id));
  await assert.rejects(()=>post(payload));
  assert.deepEqual(states.map(s=>s.status),['starting','running','stopping','stopped']);
  assert.ok(!JSON.stringify(states).includes(c.apiKey));
  console.log(JSON.stringify({repo:file.repo,revision:file.revision,bytes:file.size,completionTokens:json.usage.completion_tokens,generatedText:json.choices[0].message.content,unauthenticatedRejected:true,multimodalRejected:true,stopped:true}));
}finally{
  await runtime.close();await store.close();const target=await realpath(root);assert.ok(target===root&&dirname(target)===base&&basename(target).startsWith('dsh-local-smoke-'));await rm(target,{recursive:true});
}

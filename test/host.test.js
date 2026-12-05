import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { apply, registerRuntimeMaintenance } from '../index.js';
import { Downloads } from '../downloads.js';
import { ModelLibrary } from '../model-library.js';
import { LocalRuntime } from '../local-runtime.js';

function harness(mode='read-only', approval, services={}) {
  const box = {}, exec = {agent:{session:{}},callId:'call',signal:new AbortController().signal};
  const ctx = {llm:{registerAdapter:()=>{}},emit:()=>{},provide:(key,value)=>box[key]=value, typert:{register:d=>box.d=d}, tools:{register:t=>box.tool=t},effect:f=>{const previous=box.close,dispose=f();box.close=async()=>{try{await dispose?.();}finally{await previous?.();}};},sandboxPolicy:{resolve:()=>({mode})},get:()=>approval,...services};
  apply(ctx); return {...box,exec};
}
const revision = 'a'.repeat(40), id = '1'.repeat(64);
test('publishes matching methods; RPC rejects nonowners and missing scope', async () => {
  const {modelStore:s,d,close} = harness();
  assert.equal(s.typertRemote.service,s);
  assert.deepEqual(d.invocations.map(d=>d.method),['search','details','card','state','start','cancel','pause','resume','remove','fileEstimate','localEstimate','transfers','updateStatus','applyStoreUpdate','runtimeUpdates','checkRuntimeUpdates','setRuntimeAuto','setDownloadLocation','setMemoryProtection','openLocal','stopLocal','saveSettings','resetSettings','checkBackends','localLoadStatus','openTemporary','temporaryTurn','endTemporary','readPage','embedLocal','transcribeLocal']);
  for(const desc of d.invocations) {
    assert.equal(typeof s[desc.method],'function');
    for (const principal of [undefined,{kind:'guest'}]) {
      assert.throws(()=>s[desc.method].call({ctx:{invocation:{peer:{principal}}}}),/owner/);
    }
  }
  await assert.rejects(s.details.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},'a/b',0),/context/);
  await close();
});
test('openLocal routes only the new session; the agent tool cannot start or stop inference',async t=>{
  t.mock.method(ModelLibrary.prototype,'list',async()=>[{id,format:'gguf',status:'completed'}]);
  const selected={provider:'dsh-model-store-local',model:id}, calls=[];
  t.mock.method(LocalRuntime.prototype,'status',()=>({status:'running',id,name:'test.gguf'}));
  t.mock.method(LocalRuntime.prototype,'connection',job=>assert.equal(job,id));
  const {modelStore,tool,exec,close}=harness('danger-full-access',undefined,{
    llm:{registerAdapter(){},resolveCallConfig:async r=>assert.deepEqual(r,selected)},
    sessionController:{create:async r=>{assert.deepEqual(r,{agentPreset:'dsh-model-store-chat'});return {sessionId:'fresh'};},
      resolveAgent:async sid=>{assert.equal(sid,'fresh');return {agent:{model:{select:r=>calls.push(r)}}};}},
  });
  assert.deepEqual(await modelStore.openLocal.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},id),{sessionId:'fresh',...selected});
  assert.deepEqual(calls,[selected]);
  for (const action of ['runtimeUpdates','checkRuntimeUpdates','setRuntimeAuto','openLocal','stopLocal','saveSettings','resetSettings','checkBackends','localLoadStatus','openTemporary','temporaryTurn','endTemporary','readPage','embedLocal','transcribeLocal']) await assert.rejects(tool.execute({action,id},exec),/Invalid/);
  await close();
});
test('all library changes fail closed before execution', async () => {
  for(const mode of ['read-only','workspace-write']) {
    for(const decision of [undefined,'rejected','cancelled','unavailable','unexpected']) {
      const requests = [];
      const {tool,exec,close} = harness(mode, decision && {request:r=>{requests.push(r);return decision}});
      for(const args of [{action:'start',repo:'a/b',revision,name:'m.gguf'},{action:'pause',id},{action:'resume',id},{action:'cancel',id},{action:'remove',id,kind:'model'}]) await assert.rejects(tool.execute(args,exec),/approv/);
      assert.equal(requests.length,decision ? 5 : 0);
      assert.ok(requests.every(r=>r.agent===exec.agent && r.callId===exec.callId));
      await close();
    }
  }
});
test('approval grants exactly one operation, cancellation still wins', async () => {
  const ctrl = new AbortController(); let n=0;
  const {tool,exec,close}=harness('read-only',{request:()=>{n++;return n===1?'allowed-once':'rejected'}});
  await assert.rejects(tool.execute({action:'pause',id:'invalid'},exec),/Invalid download ID/);
  await assert.rejects(tool.execute({action:'pause',id:'invalid'},exec),/not approved/);
  ctrl.abort(); await assert.rejects(tool.execute({action:'search',query:''},{...exec,signal:ctrl.signal}),{name:'AbortError'});
  await close();
});
test('remove validates the exact ID and never accepts filesystem paths', async t => {
  const calls = [];
  const fake = async (id,kind) => { calls.push([id,kind]); return {removed:id}; };
  // Stand in for the manager method; no actual library access or deletion.
  t.mock.method(ModelLibrary.prototype,'list',async()=>[{id}]);t.mock.method(Downloads.prototype,'remove',fake);
  const {tool,exec,modelStore,close} = harness('danger-full-access');
  const owner = {ctx:{invocation:{peer:{principal:{kind:'owner'}}}}};
  await assert.rejects(tool.execute({action:'remove',id:'../other',kind:'transfer'},exec),/Invalid download ID/);
  await assert.rejects(tool.execute({action:'remove',id,path:'/tmp/other',kind:'model'},exec),/Invalid model_store/);
  await assert.rejects(tool.execute({action:'remove',id},exec),/kind/);
  await assert.rejects(tool.execute({action:'remove',id,kind:'any'},exec),/kind/);
  await assert.rejects(modelStore.remove.call(owner,id),/kind/);
  await assert.rejects(modelStore.remove.call(owner,id,'any'),/kind/);
  assert.deepEqual(JSON.parse(await tool.execute({action:'remove',id,kind:'transfer'},exec)),{removed:id});
  assert.deepEqual(await modelStore.remove.call(owner,id,'model'),{removed:id});
  assert.deepEqual(calls,[[id,'transfer'],[id,'model']]); await close();
});
test('search accepts old arguments and validates new sort keys on both surfaces',async t=>{
  const observed=[];
  t.mock.method(globalThis,'fetch',async url=>{observed.push(new URL(url).searchParams.get('sort'));return Response.json([]);});
  const {tool,exec,modelStore,close}=harness();
  const owner={ctx:{invocation:{peer:{principal:{kind:'owner'}}}}};
  assert.deepEqual(JSON.parse(await tool.execute({action:'search'},exec)),[]);
  assert.deepEqual(await modelStore.search.call(owner,'gguf'),[]);
  for(const sort of ['likes','lastModified','trending']) await tool.execute({action:'search',sort},exec);
  assert.throws(()=>modelStore.search.call(owner,'gguf','bogus'),/Invalid search sort/);
  await assert.rejects(tool.execute({action:'search',sort:'bogus'},exec),/Invalid search sort/);
  assert.deepEqual(observed,['downloads','downloads','likes','lastModified','trendingScore']);
  await close();
});
test('model card is a pinned read, requires no mutation approval',async t=>{
  const {tool,exec,close} = harness('read-only');
  t.mock.method(globalThis,'fetch',async u=>new URL(u).pathname.endsWith('/README.md') ? new Response('# Publisher card') : Response.json({id:'a/b',sha:revision,private:false,gated:false,disabled:false}));
  const result=JSON.parse(await tool.execute({action:'card',repo:'a/b',revision},exec));
  assert.equal(result.markdown,'# Publisher card'); assert.equal(result.revision,revision);
  await assert.rejects(tool.execute({action:'card',repo:'a/b',revision:'main'},exec),/revision/);
  await close();
});
test('multi-part listings use aggregate estimates and are never download targets',async t=>{
  const {tool,exec,close}=harness('danger-full-access');
  t.mock.method(globalThis,'fetch',async()=>Response.json({id:'a/b',sha:revision,siblings:[1,2].map(i=>({rfilename:`Q4_K_M/m-Q4_K_M-0000${i}-of-00002.gguf`,size:2**30,lfs:{size:2**30,sha256:id}}))}));
  const result=JSON.parse(await tool.execute({action:'details',repo:'a/b'},exec));
  assert.equal(result.files.length,0);assert.equal(result.sharded.length,1);assert.equal(result.sharded[0].size,2**31);assert.equal(result.sharded[0].estimate.breakdown.weights,2**31);assert.equal(result.sharded[0].estimate.bytes,null);
  await assert.rejects(tool.execute({action:'start',repo:'a/b',revision,name:result.sharded[0].name},exec),/not a downloadable/);
  await close();
});
test('capacity falls back to nearest existing parent, and remains nullable on inspection failure',async t=>{
  const home = path.join(os.tmpdir(),'model-store-host-fixture');
  t.mock.method(os,'homedir',()=>home);
  t.mock.method(Downloads.prototype,'list',async()=>[]);
  const paths = [];
  const probe = t.mock.method(fs,'statfs',async dir=>{
    paths.push(dir);
    if (dir!==home) throw Object.assign(Error('missing'),{code:'ENOENT'});
    return {bavail:3n,bsize:4096n};
  });
  const {tool,exec,close}=harness();
  assert.equal(JSON.parse(await tool.execute({action:'state'},exec)).diskFreeBytes,12288);
  assert.deepEqual(paths,[path.join(home,'.dsh-model-store','models'),path.join(home,'.dsh-model-store'),home]);
  probe.mock.mockImplementation(async()=>{throw Object.assign(Error('denied'),{code:'EACCES'});});
  assert.equal(JSON.parse(await tool.execute({action:'state'},exec)).diskFreeBytes,null);
  await close();
});
test('catalog output is pinned and untrusted caller metadata cannot override it',async t=>{
  const {tool,exec,close} = harness('danger-full-access');
  t.mock.method(globalThis,'fetch',async ()=>Response.json({id:'a/b',sha:revision,siblings:[{rfilename:'m.gguf',size:16,lfs:{size:16,sha256:id}}]}));
  const d=JSON.parse(await tool.execute({action:'details',repo:'a/b',context:4096},exec));
  assert.equal(d.files[0].name,'m.gguf');assert.equal(d.revision,revision);assert.equal(d.files[0].estimate.bytes,null);
  const args={action:'start',repo:'a/b',revision,name:'m.gguf'};
  await assert.rejects(tool.execute({...args,sha256:id},exec),/Invalid/);
  await assert.rejects(tool.execute({...args,revision:'b'.repeat(40)},exec),/changed/);
  await assert.rejects(tool.execute({...args,name:'else.gguf'},exec),/not a downloadable/);
  await assert.rejects(tool.execute(args,{...exec,agent:undefined}),/calling session/);
  await close();
});
test('pinned start forwards the validated transport; omission remains auto on both surfaces',async t=>{
 const {tool,exec,modelStore,close}=harness('danger-full-access');t.after(close);
 const payload={id:'a/b',sha:revision,siblings:[{rfilename:'q.gguf',size:16,lfs:{size:16,sha256:id}}]};
 t.mock.method(globalThis,'fetch',async()=>Response.json(payload));
 const selected=[];t.mock.method(ModelLibrary.prototype,'start',async file=>{selected.push(file);return {};});
 const args={action:'start',repo:'a/b',revision,name:'q.gguf'},owner={ctx:{invocation:{peer:{principal:{kind:'owner'}}}}};
 for(const transport of [undefined,'https','xet']){
   await tool.execute(transport?{...args,transport}:args,exec);await modelStore.start.call(owner,args.repo,revision,args.name,transport);
 }
 await assert.rejects(tool.execute({...args,transport:'ftp'},exec),/transport/);await assert.rejects(modelStore.start.call(owner,args.repo,revision,args.name,null),/transport/);
 assert.deepEqual(selected.map(x=>x.transport),['auto','auto','https','https','xet','xet']);assert.ok(selected.every(x=>x.sha256===id&&x.repo===args.repo&&x.revision===revision));
});
test('cancel validates ID, requires permission, and cannot accept a deletion kind or path',async t=>{
 const {tool,exec,modelStore,close}=harness('read-only',{request:()=> 'allowed-once'});t.after(close);
 t.mock.method(ModelLibrary.prototype,'list',async()=>[{id}]);const calls=[];t.mock.method(ModelLibrary.prototype,'cancel',async x=>{calls.push(x);return {id:x,removed:true};});const owner={ctx:{invocation:{peer:{principal:{kind:'owner'}}}}};
 await assert.rejects(modelStore.cancel.call(owner,'../model.gguf'),/Invalid download ID/);await assert.rejects(tool.execute({action:'cancel',id,kind:'model'},exec),/Invalid/);
 assert.deepEqual(JSON.parse(await tool.execute({action:'cancel',id},exec)),{id,removed:true});assert.deepEqual(await modelStore.cancel.call(owner,id),{id,removed:true});assert.deepEqual(calls,[id,id]);
});
test('transfers is a small owner RPC that excludes completed files and internal metadata',async t=>{
 const result={id,name:'fixture',repo:'a/b',received:16,size:40,status:'downloading',error:null,activeTransport:'xet'};
 t.mock.method(ModelLibrary.prototype,'list',async()=>[{...result,path:'/private',removePath:'/partial',revision,sha256:id},{...result,status:'completed'}]);
 const {tool,exec,modelStore,close}=harness();t.after(close);const owner={ctx:{invocation:{peer:{principal:{kind:'owner'}}}}};assert.deepEqual(await modelStore.transfers.call(owner),[result]);await assert.rejects(tool.execute({action:'transfers'},exec),/Invalid/);
});
test('owner local estimate and settings use the selected completed model, never caller metadata',async t=>{
 const tmp=await fs.realpath(os.tmpdir()),home=await fs.mkdtemp(path.join(tmp,'dsh-bounds-rpc-'));t.after(async()=>{assert.equal(path.dirname(home),tmp);assert.ok(path.basename(home).startsWith('dsh-bounds-rpc-'));await fs.rm(home,{recursive:true});});t.mock.method(os,'homedir',()=>home);const j={id,repo:'Qwen/Qwen3-4B',format:'gguf',size:2**30,status:'completed',runConfig:{max_position_embeddings:16384,num_hidden_layers:12},cacheConfig:{model_type:'qwen3',num_hidden_layers:12,hidden_size:1024,num_attention_heads:8,num_key_value_heads:4}};t.mock.method(ModelLibrary.prototype,'list',async()=>[j]);const {modelStore:s,close}=harness();t.after(close);const owner={ctx:{invocation:{peer:{principal:{kind:'owner'}}}}};
 const call=(name,...args)=>s[name].call(owner,...args);assert.equal((await call('state')).settingsFieldsById[id][0].max,16384);const low=(await call('localEstimate',id,{contextLength:4096})).admission,high=(await call('localEstimate',id,{contextLength:8192})).admission;assert.equal(high.contextBytes,2*low.contextBytes);await assert.rejects(call('localEstimate',id,{contextLength:16385}),/context/i);await assert.rejects(call('saveSettings',id,{gpuLayers:13}),/GPU/);await call('saveSettings',id,{reasoningMode:'think',contextLength:16384});assert.equal((await call('state')).settingsById[id].reasoningMode,'think');await assert.rejects(call('openTemporary',id,{contextLength:17000}),/context/i);
});
test('runtime maintenance waits for transfers and lease operations and disposes both timers on shutdown',async t=>{
 const timers=[],cleared=[];for(const name of ['setTimeout','setInterval'])t.mock.method(globalThis,name,(fn,ms)=>{const timer={fn,ms,unref(){this.unreferenced=true;}};timers.push(timer);return timer;});for(const name of ['clearTimeout','clearInterval'])t.mock.method(globalThis,name,timer=>cleared.push(timer));
 let busy,dispose,release,status='stopped',jobs=[],ticks=0,closed=false;const ops={embedLocal:()=>new Promise(r=>release=r)};
 registerRuntimeMaintenance({effect:f=>dispose=f()},ops,'/test', {state:()=>({status})},{list:async()=>jobs},o=>{assert.equal(o.directory,'/test');busy=o.busy;return {status:async()=>'status',check:async()=>'check',setAuto:async(id,v)=>[id,v],tick:async()=>{ticks++;},close:async()=>{closed=true;}};});
 assert.equal(await ops.runtimeUpdates(),'status');assert.equal(await ops.checkRuntimeUpdates(),'check');assert.deepEqual(await ops.setRuntimeAuto('mlx',false),['mlx',false]);assert.deepEqual(timers.map(t=>[t.ms,t.unreferenced]),[[30000,true],[300000,true]]);
 assert.equal(await busy(),false);for(status of ['starting','processing','running','verifying','stopping'])assert.equal(await busy(),true);status='stopped';for(const s of ['queued','downloading','verifying']){jobs=[{status:s}];assert.equal(await busy(),true);}jobs=[{status:'paused'},{status:'completed'}];const lease=ops.embedLocal();assert.equal(await busy(),true);release();await lease;assert.equal(await busy(),false);
 timers.forEach(t=>t.fn());assert.equal(ticks,2);await dispose();assert.deepEqual(cleared,timers);assert.ok(closed);assert.equal(await busy(),true);timers.forEach(t=>t.fn());assert.equal(ticks,2);
});
test('picker inventory and lightweight progress never start inference; library and settings mutations refresh it',async t=>{
 const tmp=await fs.realpath(os.tmpdir()),home=await fs.mkdtemp(path.join(tmp,'dsh-picker-'));t.after(async()=>{assert.equal(path.dirname(home),tmp);assert.ok(path.basename(home).startsWith('dsh-picker-'));await fs.rm(home,{recursive:true});});t.mock.method(os,'homedir',()=>home);
 const row={id,status:'completed',format:'gguf',repo:'local/test',name:'model.gguf',operations:['chat']};let reads=0,adapter,events=[];let rows=[row,...[['completed',['embed']],['completed',[]],['downloading',['chat']],['completed',undefined]].map(([status,operations],i)=>({...row,id:String(i+2).repeat(64),status,operations}))];t.mock.method(ModelLibrary.prototype,'list',async()=>{reads++;return rows;});t.mock.method(ModelLibrary.prototype,'remove',async()=>{rows=rows.filter(r=>r.id!==id);return {};});t.mock.method(LocalRuntime.prototype,'start',()=>assert.fail('Catalog lookup started model'));const {modelStore:s,close}=harness('read-only',undefined,{llm:{registerAdapter:(p,a)=>adapter=a},emit:(e,p)=>events.push([e,p])});t.after(close);const owner={ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},call=(k,...v)=>s[k].call(owner,...v);assert.deepEqual(await call('localLoadStatus'),{status:'stopped'});assert.equal(reads,0);assert.deepEqual((await adapter.listModels()).map(r=>r.id),[id]);await call('saveSettings',id,{contextLength:1024});assert.equal((await adapter.resolveModel('dsh-model-store-local',id)).context.contextWindow,1024);await call('setDownloadLocation','');await call('remove',id,'model');assert.deepEqual(await adapter.listModels(),[]);assert.deepEqual(events,Array(3).fill(['llm/models-updated','dsh-model-store-local']));
});
test('owner memory policy persists across service instances, invalid and tool requests cannot relax it',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-guard-rpc-'));
 t.after(async()=>{assert.equal(path.dirname(dir),os.tmpdir());assert.ok(path.basename(dir).startsWith('dsh-guard-rpc-'));await fs.rm(dir,{recursive:true});});
 t.mock.method(os,'homedir',()=>dir);
 const owner={ctx:{invocation:{peer:{principal:{kind:'owner'}}}}};
 const a=harness(),get=s=>s.state.call(owner).then(x=>x.memoryProtection);const policy=level=>({enabled:true,monitor:true,level});
 assert.deepEqual(await get(a.modelStore),policy('balanced'));
 assert.deepEqual(await a.modelStore.setMemoryProtection.call(owner,'advisory'),policy('advisory'));
 await assert.rejects(a.tool.execute({action:'setMemoryProtection',level:'advisory'},a.exec),/Invalid/);await a.close();
 const b=harness();try{assert.deepEqual(await get(b.modelStore),policy('advisory'));await assert.rejects(b.modelStore.setMemoryProtection.call(owner,'off'),/Invalid/);assert.deepEqual(await get(b.modelStore),policy('advisory'));}finally{await b.close();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { Downloads } from '../downloads.js';

function harness(mode='read-only', approval) {
  const box = {}, exec = {agent:{session:{}},callId:'call',signal:new AbortController().signal};
  const ctx = {provide:(key,value)=>box[key]=value, typert:{register:d=>box.d=d}, tools:{register:t=>box.tool=t},effect:f=>box.close=f(),sandboxPolicy:{resolve:()=>({mode})},get:()=>approval};
  apply(ctx); return {...box,exec};
}
const revision = 'a'.repeat(40), id = '1'.repeat(64);
test('publishes matching methods; RPC rejects nonowners and missing scope', async () => {
  const {modelStore:s,d,close} = harness();
  assert.equal(s.typertRemote.service,s);
  assert.deepEqual(d.invocations.map(d=>d.method),['search','details','card','state','start','pause','resume','remove']);
  for(const desc of d.invocations) {
    assert.equal(typeof s[desc.method],'function');
    for (const principal of [undefined,{kind:'guest'}]) {
      assert.throws(()=>s[desc.method].call({ctx:{invocation:{peer:{principal}}}}),/owner/);
    }
  }
  await assert.rejects(s.details.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},'a/b',0),/context/);
  await close();
});
test('all library changes fail closed before execution', async () => {
  for(const mode of ['read-only','workspace-write']) {
    for(const decision of [undefined,'rejected','cancelled','unavailable','unexpected']) {
      const requests = [];
      const {tool,exec,close} = harness(mode, decision && {request:r=>{requests.push(r);return decision}});
      for(const args of [{action:'start',repo:'a/b',revision,name:'m.gguf'},{action:'pause',id},{action:'resume',id},{action:'remove',id,kind:'model'}]) await assert.rejects(tool.execute(args,exec),/approv/);
      assert.equal(requests.length,decision ? 4 : 0);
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
  t.mock.method(Downloads.prototype,'remove',fake);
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
  assert.equal(result.files.length,0);assert.equal(result.sharded.length,1);assert.equal(result.sharded[0].size,2**31);assert.ok(result.sharded[0].estimate.bytes>2**31);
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
  assert.equal(d.files[0].name,'m.gguf');assert.equal(d.revision,revision);assert.ok(d.files[0].estimate.bytes>16);
  const args={action:'start',repo:'a/b',revision,name:'m.gguf'};
  await assert.rejects(tool.execute({...args,sha256:id},exec),/Invalid/);
  await assert.rejects(tool.execute({...args,revision:'b'.repeat(40)},exec),/changed/);
  await assert.rejects(tool.execute({...args,name:'else.gguf'},exec),/not a downloadable/);
  await assert.rejects(tool.execute(args,{...exec,agent:undefined}),/calling session/);
  await close();
});

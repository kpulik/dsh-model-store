import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';

function harness(mode='read-only', approval) {
  const box = {}, exec = {agent:{session:{}},callId:'call',signal:new AbortController().signal};
  const ctx = {provide:(key,value)=>box[key]=value, typert:{register:d=>box.d=d}, tools:{register:t=>box.tool=t},effect:f=>box.close=f(),sandboxPolicy:{resolve:()=>({mode})},get:()=>approval};
  apply(ctx); return {...box,exec};
}
const revision = 'a'.repeat(40), id = '1'.repeat(64);
test('publishes six matching methods; RPC rejects nonowners and missing scope', async () => {
  const {modelStore:s,d,close} = harness();
  assert.equal(s.typertRemote.service,s);
  assert.deepEqual(d.invocations.map(d=>d.method),['search','details','state','start','pause','resume']);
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
      for(const args of [{action:'start',repo:'a/b',revision,name:'m.gguf'},{action:'pause',id},{action:'resume',id}]) await assert.rejects(tool.execute(args,exec),/approv/);
      assert.equal(requests.length,decision ? 3 : 0);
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

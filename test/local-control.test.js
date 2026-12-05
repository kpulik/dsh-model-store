import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalControl } from '../local-control.js';

function fixture() {
  let status = {status:'stopped'}, starts = 0, sessions = 0;
  const downloads = {list:async()=>[{id:'one',status:'completed',size:100}],verifiedArtifact:async id=>({id}),remove:async id=>id};
  const runtime = {status:()=>status,start:async a=>{starts++;status={id:a.id,status:'running'};},stop:async()=>{status={status:'stopped'};},close:async()=>{}};
  const control = new LocalControl(downloads,runtime,async model=>({model,sessionId:++sessions}),{preflight:async()=>{},monitor:()=>()=>{}});
  return {downloads,control,starts:()=>starts};
}
test('repeat open creates distinct routed chats without reloading; switching and deletion require Stop',async()=>{
  const {control,starts}=fixture();
  assert.deepEqual(await control.open('one'),{model:'one',sessionId:1});
  assert.deepEqual(await control.open('one'),{model:'one',sessionId:2});
  assert.equal(starts(),1);
  await assert.rejects(control.open('two'),/Stop/);
  await assert.rejects(control.remove('one','model'),/Stop/);
  await assert.rejects(control.stop('two'),/active/);
  await control.stop('one'); assert.equal(await control.remove('one','model'),'one');
});
test('lazy turn reserves through send, reuses the same load and switches only an idle model',async()=>{
  const {control,downloads,starts}=fixture(),rows=['one','two'].map(id=>({id,name:id,status:'completed',operations:['chat']}));downloads.list=async()=>rows;
  const first=await control.acquireTurn('one',async()=>({}));assert.equal(starts(),1);
  for(const id of ['one','two'])await assert.rejects(control.acquireTurn(id,async()=>({})),/busy/);
  await assert.rejects(control.acquireTurn('one',null),/busy/);first();
  const reuse=await control.acquireTurn('one',()=>assert.fail('must reuse active settings'));first();await assert.rejects(control.acquireTurn('two',async()=>({})),/busy/);reuse();
  await assert.rejects(control.acquireTurn('unknown',async()=>({})),/available/);assert.equal(control.state().id,'one');
  await assert.rejects(control.acquireTurn('two',null),/longer loaded/);assert.equal(control.state().id,'one');
  const swapped=await control.acquireTurn('two',async()=>({}));assert.equal(control.state().id,'two');assert.equal(starts(),2);swapped();
});
test('aborted cold send releases verification reservation and closes any late artifact',async()=>{
  const {control,downloads,starts}=fixture();let begun,finish,closed=0;const verify=new Promise(r=>begun=r);
  downloads.verifiedArtifact=()=>{begun();return new Promise(r=>finish=r);};
  const c=new AbortController(),p=control.acquireTurn('one',async()=>({}),c.signal);await verify;c.abort();finish({close:async()=>closed++});await assert.rejects(p,{name:'AbortError'});assert.equal(closed,1);assert.equal(starts(),0);assert.equal(control.state().status,'stopped');
});
test('cancelling verification aborts the read before launch and releases its reservation',async()=>{
  const {downloads,control,starts}=fixture();
  downloads.verifiedArtifact=(id,s)=>{s.throwIfAborted();return new Promise((_,reject)=>s.addEventListener('abort',()=>reject(s.reason)));};
  const p=control.open('one'); assert.deepEqual(control.state(),{id:'one',status:'verifying'});
  await assert.rejects(control.remove('one','model'),/Stop/);
  await control.stop('one'); await assert.rejects(p,{name:'AbortError'});
  assert.equal(starts(),0); assert.equal(control.state().status,'stopped');
});

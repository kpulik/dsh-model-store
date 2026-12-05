import test from 'node:test';
import assert from 'node:assert/strict';
import {LocalRuntime} from '../local-runtime.js';
const a='a'.repeat(64), b='b'.repeat(64);
// No test model path, network download, or inference executable is needed.
function lease(id=a,fd=5) {let n=0;return {id,fd,repo:'test/fixture',name:'fixture.gguf',async close(){assert.equal(++n,1);},get releases(){return n;}};}

test('runtime exposes no connection or credential while idle, and no unverified path starts',async()=>{
  const r=new LocalRuntime();assert.deepEqual(r.status(),{status:'stopped'});assert.throws(()=>r.connection(a),/not loaded/);
  await assert.rejects(r.start({path:'/ignored.gguf'}),/verified/);
  const bad=lease(a,-1);await assert.rejects(r.start(bad),/verified/);assert.equal(bad.releases,1);
  const invalid=lease('bad');await assert.rejects(r.start(invalid),/verified/);assert.equal(invalid.releases,1);
});
test('simultaneous starts and stops release every descriptor without replacing the selected model',async()=>{
  const r=new LocalRuntime();const owner=lease(),same=lease(),other=lease(b);
  const started=r.start(owner);const one=assert.rejects(started);
  assert.deepEqual(r.status(),{status:'starting',id:a,repo:'test/fixture',name:'fixture.gguf'});
  assert.throws(()=>r.connection(a),/not loaded/);
  const two=assert.rejects(r.start(same));await assert.rejects(r.start(other),/Stop the current/);
  await Promise.all([r.stop(),r.stop(),r.close(),one,two]);
  assert.deepEqual(r.status(),{status:'stopped'});assert.deepEqual([owner,same,other].map(x=>x.releases),[1,1,1]);
  const late=lease();await assert.rejects(r.start(late),/closed/);assert.equal(late.releases,1);
});

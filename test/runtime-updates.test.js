import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRuntimeUpdates} from '../runtime-updates.js';

const row=(id,owner='external',status='update')=>({id,owner,python:'/trusted/bin/python',packages:[{name:'hf-xet',current:'1.0',latest:'2.0',status}]});
async function tmp(t){const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'runtime-policy-test-'));t.after(async()=>{assert.equal(await fs.realpath(dir),dir);await fs.rm(dir,{recursive:true});});return dir;}
test('automatic discovery coalesces checks, never installs without opt-in, never adopts a missing or native backend',async t=>{
  const directory=await tmp(t);let checks=0,steps=0,time=10;
  const m=createRuntimeUpdates({directory,busy:async()=>false,now:()=>time,inspect:async()=>{checks++;return [row('gguf'),row('xet','missing'),row('mlx')];},stage:()=>{steps++;}});
  await Promise.all([m.tick(),m.tick(),m.tick()]);await m.tick();assert.equal(checks,1);assert.equal(steps,0);
  const s=await m.status();assert.deepEqual(s.rows.map(r=>r.canManage),[false,false,true]);assert.ok(!JSON.stringify(s).includes('/trusted/'));assert.deepEqual(await fs.readdir(directory),[]);
  await assert.rejects(m.setAuto('gguf',true));await assert.rejects(m.setAuto('xet',true));await assert.rejects(m.setAuto('mlx','false'));time+=86400000;await m.tick();assert.equal(checks,2);await m.close();
});
test('persisted opt-in waits for idle and only stages known versions; ahead packages are never downgraded',async t=>{
  const directory=await tmp(t);let busy=true,managed=false,steps=0;
  const config={directory,busy:async()=>busy,inspect:async()=>[{...row('xet',managed?'managed':'external',managed?'current':'update'),packages:[{name:'hf-xet',current:managed?'2.0':'1.0',latest:'2.0',status:managed?'current':'update'},{name:'dep',current:'3.0',latest:'2.0',status:'current'}]}],stage:async(id,o)=>{assert.equal(id,'xet');assert.equal(o.python,'/trusted/bin/python');assert.deepEqual(o.targets,{'hf-xet':'2.0',dep:'3.0'});assert.ok(await o.canActivate());steps++;managed=true;}};
  let m=createRuntimeUpdates(config);await m.check();await m.setAuto('xet',true);await m.tick();assert.equal(steps,0);assert.equal((await m.status()).rows[0].note,'waiting-idle');await m.close();
  busy=false;m=createRuntimeUpdates(config);await m.tick();assert.equal(steps,1);assert.equal((await m.status()).rows[0].owner,'managed');await m.tick();assert.equal(steps,1);await m.setAuto('xet',false);await m.close();
});
test('a failed update cools down, manual Check does not install, and disable cancels an in-flight promotion',async t=>{
  const directory=await tmp(t);let attempts=0,unknown=true,start;const started=new Promise(r=>start=r);
  const m=createRuntimeUpdates({directory,busy:async()=>false,inspect:async()=>[row('xet','external',unknown?'unknown':'update')],stage:async(id,{canActivate,signal})=>{attempts++;if(attempts===1)throw Error('bad wheel');start();await new Promise(done=>signal.addEventListener('abort',done,{once:true}));assert.equal(await canActivate(),false);throw signal.reason;}});
  await m.check();await m.setAuto('xet',true);await m.tick();assert.equal((await m.status()).rows[0].note,'waiting-versions');unknown=false;await m.check();assert.equal(attempts,0);await m.tick();await m.tick();assert.equal(attempts,1);assert.equal((await m.status()).rows[0].note,'update-failed');await m.check();assert.equal(attempts,1);const p=m.tick();await started;await m.setAuto('xet',false);await p;assert.equal((await m.status()).updating,null);await m.close();
});
test('foreground activity preempts staging, and an opt-out from a second Host prevents a retry',async t=>{
  const directory=await tmp(t);let attempts=0,begin;const started=new Promise(r=>begin=r);
  const config={directory,busy:async()=>false,inspect:async()=>[row('xet')],stage:async(_,o)=>{attempts++;begin();await new Promise(done=>o.signal.addEventListener('abort',done,{once:true}));assert.equal(await o.canActivate(),false);throw o.signal.reason;}};
  const a=createRuntimeUpdates(config),b=createRuntimeUpdates(config);await a.check();await a.setAuto('xet',true);await started;a.foreground();await a.tick();assert.equal((await a.status()).rows[0].note,'waiting-idle');await b.setAuto('xet',false);await a.tick();assert.equal(attempts,1);await a.close();await b.close();
});
test('unsafe opt-in records cannot trigger a stage',async t=>{const directory=await tmp(t);await fs.writeFile(path.join(directory,'untrusted.json'),'["xet"]');await fs.symlink('untrusted.json',path.join(directory,'runtime-auto.json'));const m=createRuntimeUpdates({directory,busy:()=>false,inspect:()=>assert.fail(),stage:()=>assert.fail()});await assert.rejects(m.tick());await m.close();});

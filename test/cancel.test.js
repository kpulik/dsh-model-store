import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ModelLibrary} from '../model-library.js';

const model=Buffer.from('GGUF-cancellation-test'), base={repo:'fixtures/cancel',revision:'c'.repeat(40)};
function file(name,b){return {name,size:b.length,sha256:createHash('sha256').update(b).digest('hex')};}
const gguf={...base,...file('model.gguf',model)},snapshot={...base,name:'fixture',format:'safetensors',files:[file('config.json',Buffer.from('{}')),file('tokenizer.json',Buffer.from('{}')),file('model.safetensors',model)]};
for(const [format,src] of [['gguf',gguf],['snapshot',snapshot]])test(`${format}: cancel waits for active writer, excludes resume, retains bystanders and completed models`,{timeout:5000},async t=>{
  const temp=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(temp,'dsh-cancel-fixture-')),root=path.join(dir,'gguf'),lib=new ModelLibrary(root);
  t.after(async()=>{await lib.close();const p=await fs.realpath(dir);assert.equal(path.dirname(p),temp);assert.ok(path.basename(p).startsWith('dsh-cancel-fixture-'));await fs.rm(p,{recursive:true});});
  const manager=format==='gguf'?lib.gguf:lib.snapshots,entered=Promise.withResolvers(),aborted=Promise.withResolvers(),done=Promise.withResolvers();let stall=true;
  manager.request=async(url,opts)=>{if(opts.method==='POST')return Response.json((src.files??[src]).map(f=>({type:'file',path:f.name,size:f.size,lfs:{oid:f.sha256,size:f.size}})));
    if(url.endsWith('.json'))return new Response('{}');
    if(stall){entered.resolve();opts.signal.addEventListener('abort',aborted.resolve,{once:true});await done.promise;opts.signal.throwIfAborted();}
    return new Response(model);
  };
  const {id}=await lib.start(src);await entered.promise;
  const jobDir=path.join(manager.root,id),note=path.join(jobDir,'notes.txt');await fs.writeFile(note,'keep');
  const cancelling=lib.cancel(id);await aborted.promise;
  try{await assert.rejects(lib.start(src),/remov/i);assert.ok((await fs.readdir(jobDir)).length>1);}finally{done.resolve();}
  assert.deepEqual(await cancelling,{id,removed:true});assert.deepEqual(await fs.readdir(jobDir),['notes.txt']);assert.equal(await fs.readFile(note,'utf8'),'keep');assert.deepEqual(await lib.list(),[]);
  const reopened=new ModelLibrary(root);try{assert.deepEqual(await reopened.list(),[]);}finally{await reopened.close();}
  // New snapshot jobs intentionally refuse to adopt a nonempty old job directory.
  const other={...src,revision:'d'.repeat(40)};stall=false;const next=await lib.start(other);await manager.jobs.get(next.id).task;
  assert.equal((await lib.list())[0].status,'completed');await assert.rejects(lib.cancel(next.id),/stale/i);assert.equal((await lib.list())[0].status,'completed');
});

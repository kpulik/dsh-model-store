import {test} from 'node:test';
import assert from 'node:assert/strict';
import {embedGGUF,embeddingInput,decodeEmbedding,embeddingWatch} from '../embeddings.js';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

test('SIGKILL of host closes ownership pipe and reaps actual embedding descendant', {timeout:12000,skip:process.platform==='win32'},async()=>{
  // Three real processes: disposable host, package supervisor, benign stand-in.
  const stub='console.log(process.pid);setInterval(()=>{},1000)';
  const host=spawn(process.execPath,['-e',`const {spawn}=require('node:child_process');const w=spawn(process.execPath,['-e',${JSON.stringify(embeddingWatch)},'--',process.execPath,'-e',${JSON.stringify(stub)}],{stdio:['pipe',1,'ignore',0,0]});`],{stdio:['ignore','pipe','ignore']});
  let pid;try{
    const [out]=await once(host.stdout,'data',{signal:AbortSignal.timeout(5000)});pid=Number(String(out).trim());assert.ok(Number.isSafeInteger(pid)&&pid>1);process.kill(pid,0);
    host.kill('SIGKILL');await once(host,'exit');
    for(let i=0;i<100;i++){try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH'){pid=undefined;return;}throw e;}await delay(30);}
    assert.fail('Native embedding process survived host death.');
  }finally{host.kill('SIGKILL');if(pid>1){try{process.kill(pid,'SIGKILL');}catch{}}}
});

test('anonymous input is bounded in UTF-8 bytes, without rewriting valid text',()=>{
  for(const invalid of ['',null,42,' \t','x\0x','é'.repeat(4097)])assert.throws(()=>embeddingInput(invalid));
  for(const valid of ['é'.repeat(4096),'--model /ignored\nsecond line'])assert.equal(embeddingInput(valid),valid);
});
test('only a single bounded finite nonzero pooled vector is accepted',()=>{
  assert.deepEqual(decodeEmbedding(' [[0.4,-0.9,0]]\n'),[0.4,-0.9,0]);
  for(const raw of ['not json','{}','[[]]','[[-1]]','[[0,0]]','[[1,1e999]]','[[1,"2"]]','[[1,2],[2,1]]',JSON.stringify([Array(32769).fill(1)])])assert.throws(()=>decodeEmbedding(raw));
});
test('validation failure or pre-cancel closes verified lease, without spawning',async()=>{
  for(const [params,text,signal] of [[{},''],[{format:'mlx'},'text'],[{},'text',AbortSignal.abort(Error('cancelled'))],[{format:'gguf',fd:-1},'text']]){
    let closed=0;await assert.rejects(embedGGUF({...params,id:'a'.repeat(64),close(){closed++;}},text,signal));assert.equal(closed,1);
  }
});

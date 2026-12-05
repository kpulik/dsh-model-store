import test from 'node:test';
import assert from 'node:assert/strict';
import {audioInput,transcribeWav} from '../audio-operation.js';
import {tensorBackend} from '../tensor-runtime.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
function wave(samples=1600){const n=2*samples,b=Buffer.alloc(44+n);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n,40);return b;}
test('accepts only canonical raw base64, RIFF integer PCM16 mono at 16 kHz, up to 30 seconds',()=>{
 assert.equal(audioInput(wave().toString('base64')).length,3200);assert.equal(audioInput(wave(480000).toString('base64')).length,960000);
 for(const inp of [null,{},'','hello','data:audio/wav;base64,'+wave().toString('base64'),' '+wave().toString('base64'),wave(480001).toString('base64'),wave(0).toString('base64')])assert.throws(()=>audioInput(inp));
 for(const [offset,value] of [[0,0],[4,0],[8,0],[16,255],[20,3],[22,2],[24,1],[28,1],[32,1],[34,8],[40,3]]){const b=wave();b[offset]=value;assert.throws(()=>audioInput(b.toString('base64')));}
});
test('always closes verified lease on invalid audio, cancellation or format mismatch',async()=>{
 let closed=0;const lease={format:'gguf',path:'/not-a-real-source',close:async()=>{closed++;}};
 await assert.rejects(transcribeWav(lease,'bad'));await assert.rejects(transcribeWav(lease,wave().toString('base64'),AbortSignal.abort()));await assert.rejects(transcribeWav(lease,wave().toString('base64')));assert.equal(closed,3);
});
test('offline generated Whisper runs encoder, decoder and tokenizer in a supervised worker',{skip:process.env.DSH_TEST_AUDIO!=='1'},async()=>{
 const backend=await tensorBackend('safetensors',true);assert.equal(backend.available,true,backend.reason);const base=await realpath(tmpdir()),root=await mkdtemp(join(base,'dsh-whisper-test-'));let closed=0;
 try{await promisify(execFile)(backend.bin,['-I','-B','-c',`import torch,json,sys
from transformers import WhisperConfig,WhisperForConditionalGeneration
from safetensors.torch import save_file
from pathlib import Path
p=Path(sys.argv[1]);c=WhisperConfig(vocab_size=16,num_mel_bins=8,d_model=8,encoder_layers=1,decoder_layers=1,encoder_attention_heads=2,decoder_attention_heads=2,encoder_ffn_dim=16,decoder_ffn_dim=16,max_source_positions=32,max_target_positions=8,pad_token_id=1,bos_token_id=1,eos_token_id=2,decoder_start_token_id=1)
m=WhisperForConditionalGeneration(c);save_file({k:torch.zeros_like(v) for k,v in m.state_dict().items()},str(p/'model.safetensors'));(p/'config.json').write_text(c.to_json_string(use_diff=False));(p/'tokenizer.json').write_text(json.dumps({'model':{'vocab':{'a':0}}}))`,root],{cwd:root,env:{HOME:root,TMPDIR:root,PATH:'/usr/bin:/bin',XDG_CACHE_HOME:root,HF_HUB_OFFLINE:'1'},timeout:45000});
 const result=await transcribeWav({format:'safetensors',path:root,close:async()=>{closed++;}},wave().toString('base64'));assert.deepEqual(result,{text:'aaaaaaa'});assert.equal(closed,1);
 }finally{assert.equal(dirname(root),base);assert.equal(await realpath(root),root);await rm(root,{recursive:true});}
});

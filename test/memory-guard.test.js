import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {createMemoryGuard,macMemorySample} from '../memory-guard.js';
const G=2**30,M=2**20,safe={total:24*G,available:16*G,pressure:'normal',source:'fixture'},job={format:'gguf',size:2*G};
const room=async()=>({bavail:20n*BigInt(G),bsize:1n});
test('macOS reads real page size and conservatively counts reclaimable memory; malformed pressure fails closed',()=>{
 const vm='Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10000.\nPages inactive: 20000.\nFile-backed pages: 4000.\nPages purgeable: 999999.\n';
 const s=macMemorySample(vm,'2\n',24*G);assert.equal(s.available,12000*16384);assert.equal(s.pressure,'warning');assert.throws(()=>macMemorySample(vm,'oops',24*G));assert.throws(()=>macMemorySample('', '1',24*G));
});
test('format, context and threads affect admission estimates; invalid settings never launch',async()=>{
 const {preflightMemory:check}=createMemoryGuard({sample:async()=>safe,space:room});const go=(format,settings)=>check({...job,format,settings});
 const a=await go('gguf',{contextLength:2048,threads:1}),b=await go('gguf',{contextLength:8192,threads:1}),c=await go('gguf',{contextLength:8192,threads:64}),d=await go('mlx'),e=await go('safetensors');
 assert.ok(a.requiredBytes<b.requiredBytes&&b.requiredBytes<c.requiredBytes&&a.requiredBytes<d.requiredBytes&&d.requiredBytes<e.requiredBytes);await assert.rejects(go('mlx',{threads:31}));await assert.rejects(check({...job,size:-1}));await assert.rejects(go('unknown'));
});
test('verified GGUF attention dimensions change admission independent of file-size buckets',async()=>{
 const {preflightMemory:check}=createMemoryGuard({sample:async()=>safe});const settings={contextLength:8192},cacheConfig={model_type:'llama',num_hidden_layers:32,num_attention_heads:32,hidden_size:4096,num_key_value_heads:8};
 const a=await check({...job,settings,cacheConfig}),b=await check({...job,settings,cacheConfig:{...cacheConfig,num_key_value_heads:4}});assert.equal(a.contextBasis,'architecture');assert.equal(a.contextBytes,4*8192*32*8*128);assert.equal(a.contextBytes,2*b.contextBytes);assert.equal(a.requiredBytes-b.requiredBytes,b.contextBytes);
 const c=await check({...job,settings,cacheConfig:{model_type:'unmodeled'}});assert.equal(c.contextBasis,'provisional');assert.equal(c.contextBytes,8192*384*1024);
 const low=createMemoryGuard({sample:async()=>({...safe,available:3*G})});await assert.rejects(low.preflightMemory({...job,settings}),/provisional size-based context allowance/);await assert.rejects(low.preflightMemory({...job,settings,cacheConfig}),/modeled context cache/);
});
test('hybrid GGUF admission uses only the full/sliding caches and fixed recurrent state modeled for one slot',async()=>{
 const config={model_type:'lfm3',num_hidden_layers:24,hidden_size:2048,num_attention_heads:16,num_key_value_heads:4,head_dim:128,conv_L_cache:7,sliding_window:256,layer_types:Array.from({length:24},(_,i)=>i%4===2?'full_attention':i>0&&i%4===0?'sliding_attention':'conv')};
 const s=await createMemoryGuard({sample:async()=>safe}).preflightMemory({...job,cacheConfig:config,settings:{contextLength:32768}});assert.equal(s.contextBasis,'architecture');assert.equal(s.contextBytes,6*32768*4*128*4+5*768*4*128*4+638976);
});
test('one-shot embeddings reserve extra headroom and only run on GGUF',async()=>{const {preflightMemory:check}=createMemoryGuard({sample:async()=>safe});const emb=await check({...job,mode:'embedding'});assert.ok(emb.requiredBytes>(await check(job)).requiredBytes);await assert.rejects(check({...job,format:'mlx',mode:'embedding'}));});
test('current pressure/low headroom and measurement failure deny load, even with ample total RAM',async()=>{
 for(const s of [{...safe,available:2*G},{...safe,pressure:'warning'},{...safe,pressure:'critical'},{...safe,available:Infinity},{...safe,available:-1}])await assert.rejects(createMemoryGuard({sample:async()=>s}).preflightMemory(job));
 await assert.rejects(createMemoryGuard({sample:async()=>{throw Error('measurement failure');}}).preflightMemory(job),/could not measure/);
});
test('disk free is checked only for snapshot copies and includes reserve; abort before measuring',async()=>{
 let sampled=0,spaceCalls=0;const {preflightMemory:check}=createMemoryGuard({sample:async()=>{sampled++;return safe;},space:async()=>{spaceCalls++;return {bavail:BigInt(job.size),bsize:1n};}});
 await assert.rejects(check(job,AbortSignal.abort()));assert.equal(sampled,0);await check(job);assert.equal(spaceCalls,0);await assert.rejects(check({...job,format:'mlx'}),/temporary disk space/);assert.equal(spaceCalls,1);
});
function harness(seq,level){ let cb,ticks=0,stopped=0;const messages=[];const g=createMemoryGuard({sample:async()=>{const x=seq[ticks++];if(x instanceof Error)throw x;return x;},schedule:f=>{cb=f;return 7;},cancel:id=>{assert.equal(id,7);stopped++;}});const dispose=g.startMemoryMonitor(e=>messages.push(e.message),level);return {async tick(){cb();await flush();},messages,dispose,stopped:()=>stopped};}
test('live monitor requires sustained warning, resets on recovery, stops only once',async()=>{
 const warn={...safe,pressure:'warning'},h=harness([warn,safe,warn,warn]);for(let i=0;i<3;i++)await h.tick();assert.deepEqual(h.messages,[]);await h.tick();await h.tick();assert.match(h.messages[0],/sustained/);h.dispose();assert.equal(h.stopped(),1);assert.equal(h.messages.length,1);
});
test('critical pressure, critically low free bytes and repeated measurement failures trip monitor',async()=>{
 for(const s of [{...safe,pressure:'critical'},{...safe,available:50*M}]){const h=harness([s]);await h.tick();assert.match(h.messages[0],/critical/);}
 const h=harness(Array(3).fill(Error()));await h.tick();await h.tick();assert.deepEqual(h.messages,[]);await h.tick();assert.match(h.messages[0],/unavailable/);
});
test('disposed monitor never signals an obsolete runtime',async()=>{const h=harness([{...safe,pressure:'critical'}]);h.dispose();await h.tick();assert.deepEqual(h.messages,[]);assert.equal(h.stopped(),1);});
test('strict reserves more than balanced; advisory permits an overestimate but no invalid measurements or temp-disk overrides',async()=>{
 let s={...safe};const g=createMemoryGuard({sample:async()=>s,space:async()=>({bavail:0n,bsize:1n})});const check=(level,extra)=>g.preflightMemory({...job,level,...extra});
 const b=await check('balanced'),strict=await check('strict');assert.ok(strict.reserveBytes>b.reserveBytes);
 s.available=b.requiredBytes+b.reserveBytes;await check('balanced');await assert.rejects(check('strict'),/Insufficient available memory/);
 s.available=G;s.pressure='warning';const a=await check('advisory');assert.ok(a.requiredBytes>a.availableBytes);await assert.rejects(check('advisory',{format:'mlx'}),/disk space/);
 await assert.rejects(check('advisory',{size:0}),/verified model size/);await assert.rejects(check('off'),/Invalid memory protection/);
 for(const sample of [{...safe,pressure:'critical'},{...safe,available:48*M},{...safe,available:NaN}]){s=sample;await assert.rejects(check('advisory'),/critical|could not measure/);}
});
test('strict stops on first warning; advisory continues until a critical signal or repeated measurement failure',async()=>{
 const warn={...safe,pressure:'warning'},a=harness([warn,warn,{...safe,available:M}],'advisory'),s=harness([warn],'strict');
 await a.tick();await a.tick();assert.deepEqual(a.messages,[]);await a.tick();assert.match(a.messages[0],/critical/);
 await s.tick();assert.match(s.messages[0],/elevated/);
 const unavailable=harness(Array(3).fill(Error()),'advisory');await unavailable.tick();await unavailable.tick();await unavailable.tick();assert.match(unavailable.messages[0],/unavailable/);
});

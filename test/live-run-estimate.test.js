import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryGuard} from '../memory-guard.js';
import {estimate} from '../catalog.js';
const G=2**30;
test('a catalog fit can be blocked at launch; denial carries the same measured counters and settings as admission',async()=>{
  const config={model_type:'llama',num_hidden_layers:12,hidden_size:1024,num_attention_heads:8,num_key_value_heads:4};
  const input={format:'gguf',size:G,cacheConfig:config,settings:{contextLength:4096,gpuLayers:0,threads:1},level:'balanced'};
  assert.equal(estimate({size:G,format:'gguf'},config,{totalBytes:24*G},4096).label,'Likely fits');
  let available=16*G,pressure='normal';const {preflightMemory}=createMemoryGuard({sample:async()=>({total:24*G,available,pressure,source:'fixture'})});
  const pass=await preflightMemory(input);assert.equal(pass.verdict,'allowed');const draft=await preflightMemory({...input,settings:{...input.settings,gpuLayers:-1,threads:8}});assert.ok(draft.requiredBytes>pass.requiredBytes);
  available=pass.requiredBytes+pass.reserveBytes;await preflightMemory(input);await assert.rejects(preflightMemory({...input,level:'strict'}),e=>e.admission.level==='strict'&&e.admission.code==='headroom');available-=1;
  await assert.rejects(preflightMemory(input),e=>{assert.deepEqual(e.admission,{...pass,availableBytes:available,verdict:'blocked',code:'headroom',error:e.message});return true;});
  assert.equal((await preflightMemory({...input,level:'advisory'})).verdict,'allowed');pressure='critical';await assert.rejects(preflightMemory({...input,level:'advisory'}),e=>e.admission.verdict==='blocked'&&e.admission.code==='critical');
});
test('measurement failure and missing snapshot disk capacity are denied rather than marked likely fits',async()=>{
  const input={format:'mlx',size:G,settings:{},level:'advisory'};
  await assert.rejects(createMemoryGuard({sample:async()=>null}).preflightMemory(input),e=>e.admission.code==='sample'&&e.admission.availableBytes===undefined);
  await assert.rejects(createMemoryGuard({sample:async()=>({total:24*G,available:12*G,pressure:'normal'}),space:async()=>({bavail:0n,bsize:1n})}).preflightMemory(input),e=>e.admission.code==='disk'&&e.admission.availableBytes===12*G);
});

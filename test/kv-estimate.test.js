import assert from 'node:assert/strict';
import test from 'node:test';
import {estimateHybridCache as estimate} from '../kv-estimate.js';

// HF config snapshots: LiquidAI/LFM3-1.7B@f382538cba9c99c6706a608e91c567c7b530b751
// and vaultpls/LFM3-1.7B-Looped@898081572c621e7490f9bbc215bad16113a59fe0.
// For Looped, the first 16 KiB of gguf/LFM3-1.7B-loop-8-11-Q8_0.gguf
// independently confirms block_count, per-layer head_count_kv, SWA mask, and widths.
function config(layers) {
  return {model_type:'lfm3',num_hidden_layers:layers,layer_types:Array.from({length:layers},(_,i)=>
    i%4===2?'full_attention':i>0&&i%4===0?'sliding_attention':'conv'),
    hidden_size:2048,num_attention_heads:16,num_key_value_heads:4,head_dim:128,conv_L_cache:7,sliding_window:256};
}
test('base LFM3 single-slot 64k: attention rows and fixed conv state, not proportional to file size',()=>{
  assert.deepEqual(estimate(config(24),65536),{bytes:813809664,kvBytes:813170688,recurrentBytes:638976,
    fullBytes:805306368,slidingBytes:7864320,fullLayers:6,slidingLayers:5,convLayers:13,fullCells:65536,slidingCells:768});
});
test('Looped actual 28-layer layout at total 262144, four unified slots matches Studio 3.52 GiB f16 KV',()=>{
  const v=estimate({text_config:config(28)},262144,{slots:4});
  assert.equal(v.kvBytes,3776970752);assert.equal(v.recurrentBytes,2949120);assert.equal((v.kvBytes/2**30).toFixed(2),'3.52');
  assert.equal(v.fullLayers,7);assert.equal(v.slidingLayers,6);assert.equal(v.convLayers,15);assert.equal(v.slidingCells,1536);
});
test('compact SWA cells respect context and both allocations round up to 256',()=>{
  let v=estimate(config(24),257);assert.equal(v.fullCells,512);assert.equal(v.slidingCells,512);
  v=estimate({...config(24),sliding_window:257},1025);assert.equal(v.fullCells,1280);assert.equal(v.slidingCells,1024);
});
test('unrecognized layouts, incomplete metadata and invalid dimensions do not silently become GQA',()=>{
  for(const bad of [null,{}, {...config(24),model_type:'lfm2'}, {...config(24),num_hidden_layers:28},
    {...config(24),layer_types:Array(24).fill('linear_attention')},{...config(24),num_key_value_heads:3},
    {...config(24),conv_L_cache:0},{...config(24),sliding_window:1.5},{...config(24),head_dim:Infinity}]) assert.equal(estimate(bad,4096),null);
  for(const ctx of [0,NaN,'4096',2**24])assert.equal(estimate(config(24),ctx),null);
  assert.equal(estimate(config(24),1024,{slots:0}),null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {runSettingsFields,validateRunSettings} from '../run-settings.js';

test('verified bounds constrain both defaults and inputs, including long contexts and conditional reasoning',()=>{
 const make=(ctx,repo='Qwen/Qwen3-4B')=>({repo,format:'gguf',runConfig:{max_position_embeddings:ctx,num_hidden_layers:20},cacheConfig:{model_type:'qwen3'}});const j=make(128),v=validateRunSettings('gguf',{},j);assert.equal(v.contextLength,128);assert.ok(v.maxTokens>=1&&v.maxTokens<128);assert.equal(v.reasoningMode,'auto');assert.throws(()=>validateRunSettings('gguf',{contextLength:129},j));assert.throws(()=>validateRunSettings('gguf',{gpuLayers:21},j));assert.throws(()=>validateRunSettings('gguf',{reasoningMode:'arbitrary'},j));assert.throws(()=>validateRunSettings('gguf',{reasoningMode:'think'},make(128,'other/Qwen3-4B')));assert.equal(validateRunSettings('gguf',{contextLength:131072,reasoningMode:'no-think'},make(131072)).reasoningMode,'no-think');assert.throws(()=>validateRunSettings('gguf',{contextLength:131072},{}));
});
test('run settings fill safe defaults and expose only applicable bounded fields',()=>{
  for (const f of ['gguf','mlx','safetensors']) {
    const fields=runSettingsFields(f),settings=validateRunSettings(f,{});
    assert.deepEqual(settings,Object.fromEntries(fields.map(d=>[d.key,d.default])));
    assert.equal(Object.hasOwn(settings,'gpuLayers'),f==='gguf');
    assert.equal(validateRunSettings(f,{temperature:0}).temperature,0);
    for (const d of fields) for (const v of [d.max+1,d.min-1,'1',null,NaN,Infinity]) assert.throws(()=>validateRunSettings(f,{[d.key]:v}));
    for(const obj of [{arbitrary:true},{maxTokens:4096},{contextLength:130.5},[],JSON.parse('{"__proto__":{}}')])assert.throws(()=>validateRunSettings(f,obj));
  }
  assert.throws(()=>validateRunSettings('safetensors',{threads:2}));
  assert.throws(()=>validateRunSettings('pickle'));
});

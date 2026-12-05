import test from 'node:test';
import assert from 'node:assert/strict';
import {runSettingsFields,validateRunSettings} from '../run-settings.js';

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

import test from 'node:test';
import assert from 'node:assert/strict';
let conversion;const prev=globalThis.window;try{globalThis.window={__ModuleLoader__:{load:({factory})=>{conversion=factory(()=>({})).qwenConversion;}}};await import('../client.js');}finally{if(prev===undefined)delete globalThis.window;else globalThis.window=prev;}
test('community Qwen4 conversion is offered only for reviewed official revisions',()=>{
 const repo='Qwen/Qwen4-35B-A3B',sha='849378c8db0d4537b7c6731738147378729d8920',fp='4d35041fcd017a5608bd83bb65388757919d029c';
 const expected={repo:'bartowski/Qwen4-35B-A3B-GGUF',revision:'beca70cfdea28322e3ed11e224848936fb0ccfc6',minimumBytes:21796426016};
 assert.deepEqual(conversion(repo,sha),expected);assert.deepEqual(conversion(repo+'-FP8',fp),expected);
 for(const [r,s] of [[repo,'main'],['someone/Qwen4-35B-A3B',sha],[repo,fp],[repo+'-FP8',sha],[undefined,undefined]])assert.equal(conversion(r,s),null);
});

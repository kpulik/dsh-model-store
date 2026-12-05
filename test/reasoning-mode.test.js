import test from 'node:test';
import assert from 'node:assert/strict';
import {supportsReasoningMode} from '../reasoning-mode.js';
import {backendChatRequest} from '../local-runtime.js';

test('switchable Qwen3 requires architecture and exact original instruction family',()=>{
  const job={repo:'Qwen/Qwen3-0.6B-GGUF',cacheConfig:{model_type:'qwen3'}};
  assert.equal(supportsReasoningMode(job),true);
  for(const repo of ['other/Qwen3-0.6B','Qwen/Qwen3-0.6B-Base','Qwen/Qwen3-4B-Thinking-2507','Qwen/Qwen3.5-4B']) assert.equal(supportsReasoningMode({...job,repo}),false);
  assert.equal(supportsReasoningMode({...job,cacheConfig:{}}),false);
});
test('proxy applies reasoning choices only to the backend copy of the current turn',()=>{
  const input={model:'id',reasoningMode:'think',messages:[{role:'user',content:'old'},{role:'assistant',content:'reply'},{role:'user',content:'new'}]};
  for(const [mode,suffix] of [['think','\n/think'],['no-think','\n/no_think'],['auto',''],[undefined,'']]){
    const req=backendChatRequest(input,'id',{reasoningMode:mode},false);assert.equal(req.messages[0].content,'old');assert.equal(req.messages[2].content,'new'+suffix);assert.equal(input.messages[2].content,'new');
  }
});

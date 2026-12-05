// Run with ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/native-chat-smoke.js
// Uses shipped Cordis/Agent/Session/LLM services in memory. No web UI, real profile,
// persistence, tools, paid adapters, CLI install, or provider-default mutations.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join,dirname,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {Downloads} from '../downloads.js';
import {LocalRuntime} from '../local-runtime.js';
import {LocalControl} from '../local-control.js';
import {registerLocalProvider,LOCAL_PROVIDER} from '../local-provider.js';

assert.ok(process.env.DSH_INSTALL_DIR,'Use the installed DSH runtime and DSH_INSTALL_DIR');
const require=createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'));
const installed=n=>require(`@deepseek-ai/${n}`);
const fixture={repo:'ggml-org/test-model-stories260K',revision:'479896ec924af6d40fd419ab8f4d1eb2101de00d',name:'stories260K-f32.gguf',size:1185376,sha256:'270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d'};
const base=await realpath(tmpdir()),root=await mkdtemp(join(base,'dsh-native-chat-'));
const ctx=new (installed('cordis').Context)(),store=new Downloads(root),runtime=new LocalRuntime();
const local=new LocalControl(store,runtime,()=>{throw Error('Cold send must not create a second session');});
let handle,coldLoads=0;
try {
  for(const name of ['dsh-session','dsh-session-projection','dsh-system-prompt','dsh-tools','dsh-agent','dsh-llm','dsh-agent-loop','dsh-tool-executor-native']) await ctx.plugin(installed(name).default ?? installed(name),{});
  const {id}=await store.start(fixture);
  const signal=AbortSignal.timeout(90000);
  for (;;) {
    const job=(await store.list()).find(x=>x.id===id);
    if(job?.status==='completed') break;
    if(['error','paused'].includes(job?.status)) throw Error(job.error||job.status);
    await delay(100,undefined,{signal});
  }
  registerLocalProvider(ctx,runtime,{list:async()=>(await store.list()).filter(j=>j.status==='completed'&&j.operations?.includes('chat')).map(j=>({...j,contextLength:2048})),acquire:(id,signal)=>local.acquireTurn(id,async()=>{coldLoads++;return {contextLength:2048};},signal)});
  assert.ok((await ctx.llm.listModels(LOCAL_PROVIDER)).some(m=>m.id===id&&m.provider===LOCAL_PROVIDER),'Stopped local model missing from native list');
  handle=await ctx.agents.create({sessionId:randomUUID(),meta:{cwd:root},agentOptions:{maxTokens:32}});
  const {agent}=handle,selection={provider:LOCAL_PROVIDER,model:id};
  await agent.model.select(selection);
  assert.deepEqual(agent.model.current(),selection);
  assert.equal(runtime.status().status,'stopped','Picking a model must not start it');assert.equal(coldLoads,0);
  const prompt='Once upon a time,';
  await agent.followup({id:randomUUID(),role:'user',content:[{type:'text',text:prompt}],source:{kind:'user'}});
  let timer;
  try { await Promise.race([agent.whenIdle(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Native agent turn timed out')),30000);})]); }
  finally {clearTimeout(timer);}
  assert.equal(runtime.status().status,'running');assert.equal(coldLoads,1);
  const history=agent.session.deriveMessages();
  assert.ok(history.some(m=>m.role==='user' && m.content.some(b=>b.text===prompt)));
  const assistant=history.findLast(m=>m.role==='assistant');
  assert.equal(assistant?.source?.provider, LOCAL_PROVIDER, 'Assistant message must come from the local route');
  assert.equal(assistant.source.model,id,'Assistant message must come from the selected verified model');
  const reply=assistant.content.filter(b=>b.type==='text').map(b=>b.text).join('').trim();
  assert.ok(reply,'No native assistant reply in session history');
  console.log(JSON.stringify({version:require('./package.json').version,route:selection,sessionId:agent.id,modelBytes:fixture.size,prompt,reply}));
} finally {
  try { await handle?.dispose(); await ctx.fiber.dispose(); }
  finally { try {await local.close(); await store.close();} finally {const p=await realpath(root);assert.ok(p===root && dirname(p)===base && basename(p).startsWith('dsh-native-chat-'));await rm(p,{recursive:true});} }
}

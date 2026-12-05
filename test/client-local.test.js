import test from 'node:test';
import assert from 'node:assert/strict';

let plugin;
const old=globalThis.window;
try {
  globalThis.window={__ModuleLoader__:{load:({factory})=>{plugin=factory(()=>({}));}}};
  await import('../client.js');
} finally { if(old===undefined)delete globalThis.window;else globalThis.window=old; }

test('a local chat handoff requires the exact job, dedicated provider, and fresh session identity',()=>{
  const model='a'.repeat(64),good={provider:'dsh-model-store-local',model,sessionId:'session-1'};
  assert.equal(plugin.checkedChat(good,model),'session-1');
  for(const patch of [{provider:'another-provider'},{model:'other'},{sessionId:''},{sessionId:null}]){
    assert.throws(()=>plugin.checkedChat({...good,...patch},model));
  }
  assert.throws(()=>plugin.checkedChat(null,model));
});

test('client opens and stops by ID only; native navigation targets the returned session',async()=>{
  let entries={},calls=[],opened=[],translations;
  const ctx={slots:{inject:(_,fn)=>fn(),register:(options,view)=>{entries[options.name]={options,view};}},
    effect:fn=>fn(),locale:{register:(_,dict)=>{translations=dict;},bind:()=>k=>k},uiWorkspace:{openSession:id=>opened.push(id)},
    connection:{rpc:{call:async(path,method,body)=>{calls.push({path,method,body});return {ok:true,value:{provider:'dsh-model-store-local',model:body.args.id,sessionId:'created'}};}}}};
  plugin.apply(ctx);
  assert(entries['settings.models.footer']);assert.deepEqual(Object.keys(translations.en).sort(),Object.keys(translations.zh).sort());
  const api=entries.main.options.inject().api;
  const data=await api.openLocal('x');api.navigate(plugin.checkedChat(data,'x'));await api.stopLocal('x');
  assert.deepEqual(opened,['created']);assert.deepEqual(calls.map(c=>[c.path,c.method,c.body]),[['/api','modelStore/openLocal',{args:{id:'x'}}],['/api','modelStore/stopLocal',{args:{id:'x'}}]]);
});

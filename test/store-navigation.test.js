import test from 'node:test';
import assert from 'node:assert/strict';

let plugin;
const old=globalThis.window;
try {
  globalThis.window={__ModuleLoader__:{load:({factory})=>{plugin=factory(()=>({}));}}};
  await import('../client.js');
} finally { if(old===undefined) delete globalThis.window; else globalThis.window=old; }

test('native panel id is stable; passive requests and superseded launches cannot reveal a conversation',async()=>{
  const entries={},opened=[],disposers=[];
  let controller;
  const layout={beginNavigation(){controller?.abort();controller=new AbortController();return controller.signal;}};
  plugin.apply({layout,uiWorkspace:{openSession:id=>opened.push(id)},
    locale:{register(){},bind:()=>s=>s},effect:fn=>{const dispose=fn();if(typeof dispose==='function')disposers.push(dispose);},
    slots:{inject:(_,f)=>f(),register:(o,view)=>{entries[o.name]={o,view};}},
    connection:{rpc:{call:async()=>({ok:true,value:{}})}}});
  const panel=entries.main.o;
  assert.equal(panel.key,entries['sidebar.panellist'].o.id);
  const api=panel.inject().api;
  await api.state();await api.search('sample');await api.details('test/sample',2048);
  assert.deepEqual(opened,[]);
  const earlier=api.beginNavigation();
  layout.beginNavigation(); // A later user navigation supersedes the still-pending Open chat.
  api.navigate('delayed',earlier);assert.deepEqual(opened,[]);
  api.navigate('new',api.beginNavigation());assert.deepEqual(opened,['new']);
  const disposed=api.beginNavigation();disposers.forEach(f=>f());
  api.navigate('disposed',disposed);assert.deepEqual(opened,['new']);
});

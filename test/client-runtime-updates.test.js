import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
function fixture(lang='en') {
  let cursor=0,plugin,dict,timer;const slots=[],cleanups=[],calls=[];
  const react={Fragment:Symbol(),createElement:(tag,props,...children)=>({tag,props:props||{},children:children.flat(Infinity)}),useState(v){const i=cursor++;if(!(i in slots))slots[i]=v;return [slots[i],w=>{slots[i]=w}];},useRef(v){return slots[cursor++]??={current:v};},useEffect(f){const i=cursor++;if(!(i in slots)){slots[i]=true;cleanups.push(f());}}};
  vm.runInNewContext(source,{window:{__ModuleLoader__:{load:({factory})=>{plugin=factory(()=>react);}}},AbortController,setTimeout:fn=>{timer=fn;return 1},clearTimeout:()=>{timer=null}});
  plugin.apply({effect:f=>f(),locale:{register:(_,d)=>dict=d[lang],bind:()=>k=>dict[k]},slots:{inject(){}}});
  const state={checking:false,checkedAt:0,error:false,updating:null,rows:[{id:'mlx',owner:'external',canManage:true,enabled:false,packages:[{name:'mlx',current:'1',latest:'2',status:'update'}]},{id:'gguf',owner:'external',canManage:false,packages:[]},{id:'safetensors',owner:'missing',canManage:false,packages:[]},{id:'xet',owner:'managed',canManage:true,enabled:true,packages:[]}]};
  const api={runtimeUpdates:async()=>{calls.push(['read']);return structuredClone(state);},checkRuntimeUpdates:async()=>{calls.push(['check']);},setRuntimeAuto:async(id,v)=>{calls.push(['set',id,v]);state.rows.find(r=>r.id===id).enabled=v;}};
  const flat=n=>typeof n!=='object'||!n?[]:[n,...n.children.flatMap(flat)],draw=()=>{cursor=0;return flat(plugin.RuntimeUpdates({api,t:k=>{assert.ok(dict[k],k);return dict[k];}}));};
  return {dict,state,calls,api,draw,get:label=>draw().find(n=>n.tag==='button'&&n.children.includes(dict[label])),text:()=>draw().flatMap(n=>n.children).filter(n=>typeof n==='string').join(' '),poll:()=>timer(),close:()=>cleanups.forEach(f=>f?.())};
}
for(const lang of ['en','zh'])test(`runtime settings (${lang}): versions are read-only; explicit per-runtime review before opt-in`,async()=>{
  const f=fixture(lang);try{f.draw();await new Promise(setImmediate);assert.deepEqual(f.calls,[['read']]);assert(f.text().includes(f.dict.rtUpdate));assert(f.text().includes(f.dict.rtManual));assert(f.text().includes(f.dict.rtNoInstall));assert.equal(f.draw().filter(n=>n.children.includes(f.dict.rtReview)).length,1);
    await f.get('rtCheck').props.onClick();assert.deepEqual(f.calls.slice(-2),[['check'],['read']]);f.get('rtReview').props.onClick();assert(f.text().includes(f.dict.rtReviewText));assert(f.text().includes(f.dict.rtCopy));f.get('cancel').props.onClick();assert(!f.get('rtEnable'));assert(!f.calls.some(([kind])=>kind==='set'));
    f.get('rtReview').props.onClick();await f.get('rtEnable').props.onClick();assert.deepEqual(f.calls.slice(-2),[['set','mlx',true],['read']]);assert(f.text().includes(f.dict.rtKeep));await f.get('rtDisable').props.onClick();assert.deepEqual(f.calls.slice(-2),[['set','mlx',false],['read']]);
  }finally{f.close();}
});
test('polls update state; translates wait/failure status and prevents duplicate actions',async()=>{const f=fixture();try{f.state.rows[0].note='waiting-idle';f.state.error=true;f.state.updating='xet';f.draw();await new Promise(setImmediate);assert(f.get('rtCheck').props.disabled);assert(f.text().includes(f.dict.rtWaitIdle));assert(f.text().includes(f.dict.rtCheckError));f.state.error=false;f.state.updating=null;f.state.rows[0].note='generation-limit';await f.poll();assert(f.text().includes(f.dict.rtFull));let resolve;f.api.checkRuntimeUpdates=()=>new Promise(r=>{f.calls.push(['attempt']);resolve=r});const handler=f.get('rtCheck').props.onClick,first=handler();await handler();assert.equal(f.calls.filter(([v])=>v==='attempt').length,1);resolve();await first;f.api.checkRuntimeUpdates=async()=>{throw Error('offline')};await f.get('rtCheck').props.onClick();assert(f.text().includes('offline'));}finally{f.close();}});

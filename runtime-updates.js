import fs from 'node:fs/promises';
import path from 'node:path';
import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {inspectRuntimeVersions} from './runtime-versions.js';
import {stageManaged} from './managed-runtimes.js';

const pythonKinds=['mlx','safetensors','xet'],day=86400000;
const owned=s=>(typeof process.getuid!=='function'||s.uid===process.getuid()) && !(s.mode&0o022);
async function prefs(directory, next){
  if(!path.isAbsolute(directory))throw Error('Invalid runtime settings directory.');
  const file=path.join(directory,'runtime-auto.json');let handle;
  try{
    if(next)await fs.mkdir(directory,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    const parent=await fs.lstat(directory);if(!parent.isDirectory()||!owned(parent)||await fs.realpath(directory)!==directory)throw Error('Unsafe runtime settings directory.');
    if(next){const tmp=path.join(directory,`.runtime-auto-${randomUUID()}.tmp`);await fs.writeFile(tmp,JSON.stringify(next),{flag:'wx',mode:0o600});try{await fs.rename(tmp,file);}finally{await fs.unlink(tmp).catch(()=>{});}return;}
    handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const s=await handle.stat();
    if(!s.isFile()||!owned(s)||s.nlink!==1||s.size>1024)throw Error('Invalid runtime settings.');
    const obj=JSON.parse(await handle.readFile('utf8'));if(!Array.isArray(obj)||obj.length>3||obj.some(k=>!pythonKinds.includes(k)))throw Error('Invalid runtime settings.');return new Set(obj);
  }catch(e){if(!next&&e.code==='ENOENT')return new Set();throw e;}finally{await handle?.close();}
}

// The only write RPC accepts an enum and a boolean. Paths and package versions
// are supplied by the Host's trusted runtime discovery, never by the Client.
export function createRuntimeUpdates({directory,busy,inspect=inspectRuntimeVersions,stage=stageManaged,now=Date.now}){
  const life=new AbortController(),failed=new Map(),notes=new Map();
  let rows=[],enabled=new Set(),last=null,error=false,loading,scan,cycle,changing=Promise.resolve(),active;
  function init(){return loading??=prefs(directory).then(v=>{enabled=v;}).catch(e=>{loading=null;throw e;});}
  function manageable(r){return pythonKinds.includes(r.id)&&['external','managed'].includes(r.owner)&&typeof r.python==='string'&&path.isAbsolute(r.python);}
  function snapshot(){return {checkedAt:last,checking:!!scan,updating:active?.id??null,error,rows:rows.map(r=>({id:r.id,owner:r.owner,packages:r.packages,enabled:enabled.has(r.id),canManage:manageable(r),...(notes.has(r.id)&&{note:notes.get(r.id)})}))};}
  async function refresh(){
    life.signal.throwIfAborted();await init();if(!scan)scan=(async()=>{
      try{const next=await inspect({signal:life.signal});life.signal.throwIfAborted();if(!Array.isArray(next))throw Error('Invalid runtime inventory.');rows=next;error=false;}
      catch{error=true;}finally{last=now();scan=null;}
    })();await scan;
  }
  async function status(){await init();return snapshot();}
  async function check(){await refresh();failed.clear();return snapshot();}
  async function work(){
    await init();life.signal.throwIfAborted();if(last===null||now()-last>=(error?3600000:day)||now()<last)await refresh();
    if(error||life.signal.aborted)return;
    for(const r of [...rows]){
      if(!enabled.has(r.id)||!manageable(r)||failed.has(r.id)&&now()-failed.get(r.id)<day)continue;
      if(!r.packages?.length||r.packages.some(p=>!p.current||!p.latest||!['current','update'].includes(p.status))){notes.set(r.id,'waiting-versions');continue;}
      if(r.owner==='managed'&&!r.packages.some(p=>p.status==='update')){notes.delete(r.id);continue;}
      if(!(await prefs(directory)).has(r.id)){enabled.delete(r.id);notes.delete(r.id);continue;}
      if(await busy()){notes.set(r.id,'waiting-idle');continue;}
      if(life.signal.aborted||!enabled.has(r.id))continue;
      const ctrl=new AbortController(),signal=AbortSignal.any([life.signal,ctrl.signal]);active={id:r.id,ctrl};notes.delete(r.id);
      const targets=Object.fromEntries(r.packages.map(p=>[p.name,p.status==='update'?p.latest:p.current]));
      // Re-read consent before committing: another Host may have turned it off.
      const canActivate=async()=>{const consent=await prefs(directory);const inUse=await busy();return consent.has(r.id)&&!inUse&&!signal.aborted&&enabled.has(r.id);};
      try{await stage(r.id,{python:r.python,targets,signal,canActivate});if(!signal.aborted)await refresh();}
      catch(e){if(!signal.aborted){if(await busy())notes.set(r.id,'waiting-idle');else{failed.set(r.id,now());notes.set(r.id,e.code==='GENERATION_LIMIT'?'generation-limit':e.code==='STAGE_LOCKED'?'stage-locked':'update-failed');}}}
      finally{active=null;}
    }
  }
  // Foreground operations take priority even if they arrive during a wheel download.
  function foreground(){if(active){notes.set(active.id,'waiting-idle');active.ctrl.abort();}}
  function tick(){return cycle??=work().finally(()=>{cycle=null;});}
  function setAuto(id,value){
    if(!pythonKinds.includes(id)||typeof value!=='boolean')return Promise.reject(Error('Invalid runtime update preference.'));
    const action=changing.then(async()=>{
      life.signal.throwIfAborted();await init();if(value&&!rows.some(r=>r.id===id&&manageable(r)))throw Error('Check for a compatible installed runtime first.');
      const next=new Set(enabled);if(value)next.add(id);else next.delete(id);await prefs(directory,[...next]);enabled=next;failed.delete(id);notes.delete(id);
      if(!value&&active?.id===id)active.ctrl.abort();
      if(value){notes.set(id,'pending');void tick().catch(()=>{});}return snapshot();
    });changing=action.catch(()=>{});return action;
  }
  return {status,check,tick,setAuto,foreground,async close(){life.abort();await Promise.allSettled([scan,cycle,changing]);}};
}

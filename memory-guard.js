// Admission is deliberately conservative, not an architecture-aware fit guarantee.
// Never allocate a model (or simulate pressure) to measure headroom.
import os from 'node:os';
import { readFile, statfs, mkdir, lstat, open, unlink, rename } from 'node:fs/promises';
import path from 'node:path';
import {constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { estimate } from './catalog.js';
import { validateRunSettings } from './run-settings.js';

const exec=promisify(execFile), MiB=2**20, GiB=2**30;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const fmt=n=>(n/GiB).toFixed(2)+' GiB';
const reserve=(total,level)=>level==='strict'?Math.max(GiB,Math.min(8*GiB,Math.ceil(total*.20))):Math.max(512*MiB,Math.min(4*GiB,Math.ceil(total*.12)));
const critical=s=>s.pressure==='critical'||s.available<Math.max(192*MiB,s.total*.008);
function checked(level){if(!['strict','balanced','advisory'].includes(level))throw Error('Invalid memory protection level.');return level;}
// A host-wide preference, separate from any model. A read never creates a folder.
export class MemoryProtectionSettings {
  constructor(dir){this.dir=dir;this.file=path.join(dir,'memory-protection.json');}
  async get(){let h;try{
    if(!(await lstat(this.dir)).isDirectory())throw Error('Invalid memory settings folder.');
    h=await open(this.file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=await h.stat();if(!stat.isFile()||stat.size>128)throw Error('Invalid memory settings file.');
    return checked(JSON.parse(await h.readFile('utf8')).level);
  }catch(e){if(e.code==='ENOENT')return 'balanced';throw e;}finally{await h?.close();}}
  async set(level){checked(level);await mkdir(this.dir,{recursive:true,mode:0o700});if(!(await lstat(this.dir)).isDirectory())throw Error('Invalid memory settings folder.');
    const tmp=path.join(this.dir,`memory-${randomUUID()}.tmp`),h=await open(tmp,'wx',0o600);
    try{try{await h.writeFile(JSON.stringify({level}));}finally{await h.close();}await rename(tmp,this.file);}finally{await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
    return level;
  }
}
function field(source,key){const m=new RegExp('^'+key+':\\s*(\\d+)\\.?\\s*$','m').exec(source);if(!m)throw Error('Unavailable macOS memory counters');return Number(m[1]);}
export function macMemorySample(vm,pressure,total){
  const page=Number(/page size of (\d+) bytes/.exec(vm)?.[1]);const level=Number(pressure.trim());
  if(!positive(page)||![1,2,4].includes(level))throw Error('Unavailable macOS memory pressure');
  // Inactive anonymous pages may require compression/swap. Count at most half
  // the lower of file-backed and inactive pools, not all inactive/purgeable RAM.
  const available=page*(field(vm,'Pages free')+Math.floor(Math.min(field(vm,'Pages inactive'),field(vm,'File-backed pages'))/2));
  return {total,available:Math.min(total,available),pressure:({1:'normal',2:'warning',4:'critical'})[level],source:'macOS VM and kernel pressure'};
}
async function measure(signal){
  signal?.throwIfAborted();const total=os.totalmem();
  if(process.platform==='darwin'){
    const opts={encoding:'utf8',timeout:1200,maxBuffer:32768,signal,env:{LANG:'C',LC_ALL:'C',PATH:'/usr/bin:/bin'}};
    const [vm,p]=await Promise.all([exec('/usr/bin/vm_stat',[],opts),exec('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level'],opts)]);
    return macMemorySample(vm.stdout,p.stdout,total);
  }
  let available=os.freemem(),source='OS free memory';
  if(process.platform==='linux'){
    const info=await readFile('/proc/meminfo',{encoding:'utf8',signal});const value=/^MemAvailable:\s*(\d+) kB$/m.exec(info);if(value){available=Number(value[1])*1024;source='Linux MemAvailable';}
  }
  // Node/libuv accounts for supported process or cgroup limits. Its answer can
  // be less than system-wide MemAvailable even without a visible cgroup file.
  const constrained=process.constrainedMemory?.();let effectiveTotal=total;
  if(positive(constrained)&&constrained<total){effectiveTotal=constrained;const processFree=process.availableMemory?.();if(!Number.isSafeInteger(processFree))throw Error('Unavailable constrained memory');available=Math.min(available,processFree);source+=' (process constrained)';}
  return {total:effectiveTotal,available:Math.min(available,effectiveTotal),pressure:'normal',source};
}
function validSample(s){if(!s||!positive(s.total)||!Number.isSafeInteger(s.available)||s.available<0||s.available>s.total||!['normal','warning','critical'].includes(s.pressure))throw Error('Memory guard could not measure current host memory');return s;}
function cost(format,size,cfg,cacheConfig){
  // Keep the runtime's separate working-space budget; share only the modeled
  // cache term with discovery. Unknown layouts retain the old planning margin.
  const tensor=format!=='gguf',weightFactor=format==='mlx'?1.4:format==='safetensors'?2.5:cfg.gpuLayers===0?1.12:1.25;
  const base=format==='gguf'?180*MiB:format==='mlx'?384*MiB:768*MiB;
  const kvPerToken=size<256*MiB?32*1024:size<2*GiB?128*1024:size<8*GiB?384*1024:768*1024;
  const modeled=!tensor&&cacheConfig&&estimate({size,format},cacheConfig,null,cfg.contextLength);
  const architecture=modeled?.basis==='architecture';
  const contextBytes=architecture?modeled.breakdown.contextAllowance:cfg.contextLength*kvPerToken;
  return {contextBasis:architecture?'architecture':'provisional',contextBytes,bytes:Math.ceil(size*weightFactor+base+contextBytes+(tensor?0:Math.max(1,cfg.threads||4)*3*MiB))};
}
export function createMemoryGuard({sample=measure,space=()=>statfs(os.tmpdir(),{bigint:true}),schedule=(f,n)=>setInterval(f,n),cancel=clearInterval}={}){
  async function preflightMemory({format,size,settings,cacheConfig,job,mode='chat',level='balanced'},signal){
    checked(level);
    if(mode!=='chat' && !(mode==='embedding'&&format==='gguf'))throw Error('Unsupported memory guard mode');
    if(!positive(size))throw Error('Memory protection requires a known verified model size');
    const cfg=validateRunSettings(format,settings,job),{contextBasis,contextBytes,bytes}=cost(format,size,cfg,cacheConfig),requiredBytes=Math.ceil(bytes*(mode==='embedding'?1.25:1));
    const basis=contextBasis==='architecture'?'modeled context cache':'provisional size-based context allowance; cache layout not modeled';
    if(!Number.isSafeInteger(requiredBytes))throw Error('Invalid estimated model requirement.');
    const report={format,level,requiredBytes,contextBasis,contextBytes};
    const deny=(code,error)=>{throw Object.assign(Error(error),{admission:{...report,verdict:'blocked',code,error}});};
    signal?.throwIfAborted();let s;try{s=validSample(await sample(signal));}catch{signal?.throwIfAborted();deny('sample','Memory guard could not measure current host memory; model not loaded');}signal?.throwIfAborted();
    const reserveBytes=level==='advisory'?0:reserve(s.total,level);
    Object.assign(report,{reserveBytes,availableBytes:s.available,pressure:s.pressure,source:s.source});
    if(critical(s))deny('critical','Current host memory pressure is critical or free memory is critically low; model not loaded.');
    if(level!=='advisory'&&s.pressure!=='normal')deny('pressure',`Current host memory pressure is ${s.pressure}: estimated requirement ${fmt(requiredBytes)} (${basis}), ${fmt(s.available)} available, ${fmt(reserveBytes)} reserved. Close other apps before loading.`);
    if(level!=='advisory'&&requiredBytes>s.available-reserveBytes)deny('headroom',`Insufficient available memory: estimated model requirement ${fmt(requiredBytes)} (${basis}), ${fmt(s.available)} available, ${fmt(reserveBytes)} reserved. Reduce context or choose a smaller model.`);
    if(format!=='gguf'){
      let free;try{const stats=await space();free=BigInt(stats.bavail)*BigInt(stats.bsize);}catch{signal?.throwIfAborted();deny('diskSample','Cannot measure temporary disk space; model not loaded.');}signal?.throwIfAborted();if(free<BigInt(size)+BigInt(512*MiB))deny('disk',`Insufficient temporary disk space: ${fmt(size)} execution copy, ${fmt(Number(free))} available, 512 MiB reserved.`);
    }
    return {...report,verdict:'allowed'};
  }
  function startMemoryMonitor(onUnsafe,level='balanced'){
    checked(level);
    if(typeof onUnsafe!=='function')throw TypeError('Memory monitor requires a stop callback');
    let closed=false,busy=false,low=0,failures=0;const ctrl=new AbortController();let timer;
    const stop=()=>{if(!closed){closed=true;ctrl.abort();cancel(timer);}};
    const trip=reason=>{stop();void Promise.resolve().then(()=>onUnsafe(Error(reason))).catch(()=>{});};
    async function tick(){if(closed||busy)return;busy=true;
      try{const s=validSample(await sample(ctrl.signal));if(closed)return;failures=0;
        if(critical(s)){trip('Runtime stopped: critical host memory pressure');return;}
        if(level==='advisory')return;
        low=(s.pressure==='warning'||s.available<reserve(s.total,level)/2)?low+1:0;
        if(low>=(level==='strict'?1:2))trip(`Runtime stopped: ${level==='strict'?'elevated':'sustained'} host memory pressure`);
      }catch{if(!closed && ++failures>=3)trip('Runtime stopped: live memory protection unavailable');}finally{busy=false;}
    }
    timer=schedule(()=>void tick(),2500);timer?.unref?.();return stop;
  }
  return {preflightMemory,startMemoryMonitor};
}
export const {preflightMemory,startMemoryMonitor}=createMemoryGuard();

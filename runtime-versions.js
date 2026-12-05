// Read-only inventory. Never import model code, run pip/brew or query a URL
// supplied by a model, a release payload, or the client.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {isAbsolute} from 'node:path';
import {addAbortListener} from 'node:events';
import {llamaServerBinary} from './local-runtime.js';
import {tensorBackend} from './tensor-runtime.js';
import {xetPython} from './transport.js';
import {runtimePackages,managedPython} from './managed-runtimes.js';
const exec=promisify(execFile);
const llamaAPI='https://api.github.com/repos/ggml-org/llama.cpp/releases/latest';
const version=s=>typeof s==='string'&&s.length<=80&&/^[a-z0-9][a-z0-9.+!-]*$/i.test(s)?s:null;
const stable=/^\d{1,8}(?:\.\d{1,8}){0,5}$/;
// Python build metadata (+cpu, +cu...) does not make a release older. Do
// not compare a historic build tag to semver. PyPI latest is a stable release;
// only normalize supported PEP 440 installed suffixes, not arbitrary strings.
function compare(current,latest){
  if(!current||!latest)return 'unknown';
  if(current===latest)return 'current';
  let a=current.split('+')[0],b=latest;
  if(/^b\d{1,8}$/.test(a)&&/^b\d{1,8}$/.test(b)){a=a.slice(1);b=b.slice(1);}
  const suffix=/^(\d{1,8}(?:\.\d{1,8}){0,5})(a\d+|b\d+|rc\d+|\.dev\d+|\.post\d+)?$/.exec(a);
  if(!suffix||!stable.test(b))return 'unknown';
  const x=suffix[1].split('.').map(Number),y=b.split('.').map(Number);
  for(let i=0;i<Math.max(x.length,y.length);i++)if((x[i]??0)!==(y[i]??0))return (x[i]??0)<(y[i]??0)?'update':'current';
  return suffix[2]&&!suffix[2].startsWith('.post')?'update':'current';
}
async function readJSON(url,signal,request,limit){
  const r=await request(url,{headers:{Accept:'application/json'},credentials:'omit',redirect:'error',signal});
  if(!r.ok||!r.body||Number(r.headers.get('content-length'))>limit){await r.body?.cancel();throw Error('Release metadata unavailable');}
  let n=0;const parts=[];for await(const chunk of r.body){if((n+=chunk.byteLength)>limit)throw Error('Release metadata too large');parts.push(chunk);}
  return JSON.parse(Buffer.concat(parts,n).toString('utf8'));
}
async function latest(name,signal,request){
  const native=name==='llama.cpp',source=native?llamaAPI:`https://pypi.org/pypi/${name}/json`;
  const local=AbortSignal.timeout(8000),s=signal?AbortSignal.any([local,signal]):local;
  try{const j=await readJSON(source,s,request,native?256*1024:4*1024*1024);
    if(native){if(j.draft!==false||j.prerelease!==false||typeof j.tag_name!=='string')return null;const tag=j.tag_name.replace(/^v/,'');return (stable.test(tag)||/^b\d{1,8}$/.test(tag))?tag:null;}
    const v=version(j.info?.version);return j.info?.name?.toLowerCase().replaceAll('_','-')===name&&v&&stable.test(v)&&Array.isArray(j.urls)&&j.urls.some(f=>f.yanked===false)?v:null;
  }catch{signal?.throwIfAborted();return null;}
}
// importlib.metadata reads dist-info rather than importing torch/Transformers.
const script=`import importlib.metadata as m,json,sys\nr={}\nfor name in sys.argv[1:]:\n try:r[name]=m.version(name)\n except m.PackageNotFoundError:r[name]=None\nprint(json.dumps(r))`;
const options=signal=>({timeout:6000,maxBuffer:32768,killSignal:'SIGKILL',signal,cwd:'/',env:{PATH:'/usr/bin:/bin',HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'}});
async function installed(id,bin,names,signal){
  if(id==='gguf'){const {stdout,stderr}=await exec(bin,['--version'],options(signal));const text=stdout+'\n'+stderr;
    const m=text.match(/^version:\s*v?(\d+(?:\.\d+)+)\b/im)??text.match(/^version:\s*(b?\d+)\b/im);
    return {'llama.cpp':m?version(m[1].includes('.')?m[1]:'b'+m[1].replace(/^b/,'')):null};}
  const {stdout}=await exec(bin,['-I','-B','-c',script,...names],options(signal));return JSON.parse(stdout);
}
async function launchBin(id){if(id==='gguf')return llamaServerBinary();if(id==='xet')return xetPython();return (await tensorBackend(id,true)).bin;}
function cancellable(work,signal){if(!signal)return work;signal.throwIfAborted();let disposable;return Promise.race([work,new Promise((_,reject)=>{disposable=addAbortListener(signal,()=>reject(signal.reason));})]).finally(()=>disposable?.[Symbol.dispose]());}
export async function inspectRuntimeVersions({signal}={}, {resolve=launchBin,managed=managedPython,probe=installed,request=fetch}={}){
  signal?.throwIfAborted();const upstream=new Map();
  async function row(id){
    const names=id==='gguf'?['llama.cpp']:runtimePackages[id];
    let bin;try{bin=await cancellable(resolve(id),signal);}catch{signal?.throwIfAborted();}
    if(typeof bin!=='string'||!isAbsolute(bin))bin=null;
    let owner=bin?'external':'missing',local={};
    if(bin){if(id!=='gguf'&&bin===await managed(id))owner='managed';try{local=await probe(id,bin,names,signal);}catch{signal?.throwIfAborted();}}
    const packages=await Promise.all(names.map(async name=>{
      if(!upstream.has(name))upstream.set(name,latest(name,signal,request));
      const v=await upstream.get(name),current=version(local?.[name]);return {name,current,latest:v,status:compare(current,v)};
    }));
    return {id,owner,packages,...(id!=='gguf'&&bin&&{python:bin})};
  }
  return Promise.all(['gguf','mlx','safetensors','xet'].map(row));
}

// All native reconstruction is private staging. Existing download managers
// stream and cryptographically verify the result before publication as usual.
import {managedPython,managedEpoch} from './managed-runtimes.js';
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {Readable} from 'node:stream';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir,tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('./xet-worker.py',import.meta.url)),exec=promisify(execFile);
export function transportMode(value='auto'){if(!['auto','https','xet'].includes(value))throw Error('Unsupported download transport');return value;}
const env=dir=>({HOME:dir,TMPDIR:dir,HF_HOME:dir,HF_XET_CACHE:dir,XDG_CACHE_HOME:dir,HF_XET_CHUNK_CACHE_SIZE_BYTES:'0',HF_XET_NUM_CONCURRENT_RANGE_GETS:'4',HF_HUB_DISABLE_TELEMETRY:'1',RUST_LOG:'off',PATH:'/usr/bin:/bin'});
async function stage(){const base=await fs.realpath(tmpdir()),dir=await fs.mkdtemp(path.join(base,'dsh-xet-')),identity=await fs.lstat(dir,{bigint:true});return {dir,async close(){const current=await fs.lstat(dir,{bigint:true});if(!current.isDirectory()||current.ino!==identity.ino||current.dev!==identity.dev||path.dirname(dir)!==base||await fs.realpath(dir)!==dir)throw Error('Replaced Xet staging directory');await fs.rm(dir,{recursive:true});}};}
async function discover(){const h=homedir(),pyenv=path.join(h,'.pyenv','versions');const versions=(await fs.readdir(pyenv).catch(()=>[])).filter(s=>/^3\.\d+\.\d+$/.test(s)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})).slice(0,4);
  const managed=await managedPython('xet');const local=await stage();try{for(const bin of [...(managed?[managed]:[]),path.join(h,'.dsh-model-store/runtimes/xet/bin/python3'),path.join(h,'.dsh-model-store/runtimes/safetensors/bin/python3'),...versions.map(v=>path.join(pyenv,v,'bin/python3')),'/opt/homebrew/bin/python3','/usr/local/bin/python3','/usr/bin/python3']){
    try{await fs.access(bin,constants.X_OK);await exec(bin,['-I','-B',script,'--probe'],{cwd:local.dir,env:env(local.dir),timeout:2500,maxBuffer:1024,killSignal:'SIGKILL'});return bin;}catch{/* Only an already-installed, compatible module is eligible. */}
  }return null;}finally{await local.close();}}
let cache;function backend(){if(!cache||cache.epoch!==managedEpoch('xet')||Date.now()-cache.at>300000)cache={epoch:managedEpoch('xet'),at:Date.now(),bin:discover()};return cache.bin;}
export const xetPython=backend;
export async function xetStatus(){return {available:!!await backend()};}
async function metadata(file,request,signal){const resolve=`https://huggingface.co/${file.repo}/resolve/${file.revision}/${file.name.split('/').map(encodeURIComponent).join('/')}`;
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(15000)]);const head=await request(resolve,{method:'HEAD',redirect:'manual',signal:deadline});await head.body?.cancel();const hash=head.headers.get('x-xet-hash');if(![200,301,302,303,307,308].includes(head.status)||!hash||!/^[a-f0-9]{64}$/.test(hash)||Number(head.headers.get('x-linked-size'))!==file.size)throw Error('Pinned file has no matching Xet object');
  return {hash,size:file.size};}
export async function publicGrant(file,request,signal){if(typeof file.repo!=='string'||file.repo.length>200||!/^[-\w][-\w.]*(?:\/[-\w][-\w.]*)?$/.test(file.repo)||! /^[a-f0-9]{40}$/.test(file.revision))throw Error('Invalid pinned grant request');
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(15000)]);const r=await request(`https://huggingface.co/api/models/${file.repo}/xet-read-token/${file.revision}`,{method:'GET',credentials:'omit',cache:'no-store',redirect:'error',signal:deadline});let n=0,chunks=[];if(!r.ok||!r.body){await r.body?.cancel();throw Error('Xet read grant unavailable');}for await(const chunk of r.body){n+=chunk.length;if(n>16384)throw Error('Oversized Xet grant');chunks.push(chunk);}const v=JSON.parse(Buffer.concat(chunks).toString());
  if(v.casUrl!=='https://cas-server.xethub.hf.co'||typeof v.accessToken!=='string'||!v.accessToken||v.accessToken.length>12000||!Number.isSafeInteger(v.exp)||v.exp<=Date.now()/1000)throw Error('Invalid public Xet grant');return {token:v.accessToken,exp:v.exp};}
export function xetProgressGuard(size,onProgress,abort,timeout=setTimeout){
  const stall=timeout(abort,90000);stall.unref();let pending='',seen=0;
  return {close:()=>clearTimeout(stall),data(chunk){pending+=chunk;let end;while((end=pending.indexOf('\n'))!==-1){const line=pending.slice(0,end);pending=pending.slice(end+1);const value=Number(line);if(!/^\d{1,16}$/.test(line)||!Number.isSafeInteger(value)||value<seen||value>size){abort();return;}if(value>seen){seen=value;stall.refresh();try{onProgress(value);}catch{abort();return;}}}if(pending.length>17)abort();}};
}
async function native(file,request,signal,bin,onProgress){const grant=await metadata(file,request,signal);signal.throwIfAborted();const local=await stage();let handle;
  try{const disk=await fs.statfs(local.dir,{bigint:true});if(disk.bavail*disk.bsize<BigInt(file.size)*2n+64n*1048576n)throw Error('Insufficient disk for Xet staging');signal.throwIfAborted();
    await new Promise((resolve,reject)=>{const child=spawn(bin,['-I','-B',script],{cwd:local.dir,env:env(local.dir),stdio:['pipe','ignore','ignore','pipe','pipe']});const scope=new AbortController(),abort=()=>{scope.abort();child.kill('SIGKILL');};signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const guard=xetProgressGuard(file.size,onProgress,abort);
      let refreshing=false;const pipe=child.stdio[4];pipe.on('error',abort).on('data',async bytes=>{if(refreshing||bytes.length!==1||bytes[0]!==82){abort();return;}refreshing=true;try{const next=await publicGrant(file,request,scope.signal);scope.signal.throwIfAborted();pipe.write(JSON.stringify(next)+'\n');}catch{abort();}finally{refreshing=false;}});
      child.stdio[3].setEncoding('ascii').on('error',abort).on('data',guard.data);child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(grant));child.on('error',()=>{});child.once('close',code=>{scope.abort();guard.close();signal.removeEventListener('abort',abort);if(code===0)resolve();else reject(Error('Native Xet reconstruction failed'));});});
    signal.throwIfAborted();handle=await fs.open(path.join(local.dir,'reconstructed'),constants.O_RDONLY|(constants.O_NOFOLLOW||0));const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1||stat.size!==file.size)throw Error('Invalid Xet staging result');const body=Readable.toWeb(handle.createReadStream({autoClose:false,signal}));return {status:200,headers:new Headers({'content-length':String(file.size)}),body,async closeTransport(){try{await body.cancel().catch(()=>{});}finally{await handle.close();await local.close();}}};
  }catch(e){await handle?.close();await local.close();throw e;}}
export async function transportResponse({file,mode,request,signal,https,onSelected=()=>{},onProgress=()=>{},range=false},deps={}){
  mode=transportMode(mode);signal.throwIfAborted();if(file.sha256&&mode!=='https'&&(mode==='xet'||(!range&&(request===fetch||deps.native)))){
    try{const bin=await (deps.backend||backend)();signal.throwIfAborted();if(!bin)throw Error('Native Xet backend is unavailable');onSelected('xet');return await (deps.native||native)(file,request,signal,bin,onProgress);}catch(e){signal.throwIfAborted();if(mode==='xet')throw Error('Native Xet unavailable or failed. Check hf-xet or choose HTTPS.');}
  }onSelected('https');return https();}

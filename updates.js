import manifest from './package.json' with {type:'json'};
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const repo='kpulik/dsh-model-store',name='dsh-model-store',day=86400000;
const origin=/^(?:(?:git\+)?https:\/\/github\.com\/|github:|)kpulik\/dsh-model-store(?:\.git)?(?:#(main|[a-f0-9]{40}))?$/i;
const version=/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;
function compare(a,b){const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return Math.sign(x[i]-y[i]);return 0;}
// The caller supplies the fixed per-user settings directory, never a model storage path or an RPC argument.
async function diskCache(dir,value){
 if(!dir||!path.isAbsolute(dir))return;
 let tmp,fh;
 try{
  if(value)await fs.mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const s=await fs.lstat(dir),owned=s=>process.getuid===undefined||s.uid===process.getuid()&&!(s.mode&0o022);
  if(!s.isDirectory()||!owned(s))return;
  const file=path.join(dir,'github-update.json'),before=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(before&&(!before.isFile()||!owned(before)||before.nlink!==1||before.size>1024))return;
  if(value){const candidate=path.join(dir,`.github-update-${randomUUID()}.tmp`);fh=await fs.open(candidate,'wx',0o600);tmp=candidate;await fh.writeFile(JSON.stringify(value));await fh.close();fh=null;await fs.rename(tmp,file);tmp=null;}
  else if(before){fh=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|constants.O_NONBLOCK);const s2=await fh.stat();if(s2.dev!==before.dev||s2.ino!==before.ino)return;const buf=Buffer.alloc(1025),{bytesRead}=await fh.read(buf);if(bytesRead>1024)return;const x=JSON.parse(buf.toString('utf8',0,bytesRead));if(typeof x.sha==='string'&&/^[a-f0-9]{40}$/.test(x.sha)&&typeof x.latest==='string'&&version.test(x.latest)&&Number.isSafeInteger(x.checkedAt)&&x.checkedAt>=0)return {sha:x.sha,latest:x.latest,checkedAt:x.checkedAt};}
 }catch{/* A missing, unsafe or unavailable cache never blocks a live check. */}finally{await fh?.close().catch(()=>{});if(tmp)await fs.unlink(tmp).catch(()=>{});}
}
export function createUpdater({manager,busy,cacheDir,current=manifest.version,request=fetch,now=Date.now}){
 let cached,pending,applying=false,closed=false;const stop=new AbortController();
 async function json(url){const r=await request(url,{redirect:'error',credentials:'omit',signal:AbortSignal.any([stop.signal,AbortSignal.timeout(8000)])});if(!r.ok||!r.body)throw Error('GitHub update check unavailable');let n=0;const chunks=[];for await(const chunk of r.body){if((n+=chunk.length)>262144)throw Error('Oversized GitHub response');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 async function latest(force=false){if(closed)throw Error('Updater closed');if(!force&&cached&&now()-cached.checkedAt<day)return cached;
   if(!pending)pending=(async()=>{try{if(cacheDir&&!cached&&!force){const x=await diskCache(cacheDir);if(x&&now()>=x.checkedAt&&now()-x.checkedAt<day)return cached=x;}const {sha}=await json(`https://api.github.com/repos/${repo}/commits/main`);if(typeof sha!=='string'||!/^[a-f0-9]{40}$/.test(sha))throw Error('Invalid GitHub commit');const m=await json(`https://raw.githubusercontent.com/${repo}/${sha}/package.json`);if(m.name!==name||typeof m.version!=='string'||!version.test(m.version))throw Error('Invalid update manifest');const x={sha,latest:m.version,checkedAt:now()};if(cacheDir&&!closed)await diskCache(cacheDir,x);return cached=x;}catch{return cached={error:true,checkedAt:now()};}finally{pending=null;}})();return pending;
 }
 async function row(){const m=manager();if(typeof m?.listBundles!=='function'||typeof m.installBundle!=='function')return null;const r=(await m.listBundles()).find(r=>r.name===name);return r?.installed&&r.availability==='profile'&&!r.readOnlyReason&&!r.error&&origin.test(r.source)&&r.version===current?r:null;}
 async function status(refresh=false){if(typeof refresh!=='boolean')throw Error('Invalid refresh');const x=await latest(refresh),r=await row(),installedSha=r&&origin.exec(r.source)?.[1],cmp=!x.error&&version.test(current)?compare(x.latest,current):-1;return {...x,current,available:cmp>0||(cmp===0&&!!r&&installedSha!==x.sha),eligible:cmp>=0,managed:!!r};}
 async function applyUpdate(v,sha){if(applying||closed)throw Error('Update already active or closed');applying=true;try{const x=await status(),r=await row();if(!x.eligible||!r||x.latest!==v||x.sha!==sha)throw Error('No reviewed managed GitHub update. Linked checkouts must be updated manually.');if(await busy())throw Error('Finish or pause active downloads and stop local inference before updating.');const m=manager(),spec=`git+https://github.com/${repo}.git#${sha}`;
   const out=r.update==='git'&&compare(v,current)>0&&typeof m.updateBundle==='function'?await m.updateBundle(name,v,{spec}):{step:'install',result:await m.installBundle(spec,{expected:{name,version:v}})};
   return {step:out.step,application:out.result.application,...(out.result.error&&{code:out.result.error.code}),...(out.restore&&{restore:out.restore.application})};}finally{applying=false;}}
 return {latest,status,applyUpdate,close(){closed=true;stop.abort();}};
}

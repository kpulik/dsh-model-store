// Privileged Host API. The caller supplies its own discovered Python and a
// reviewed registry plan, never a client-provided executable, pip arg or URL.
import * as fs from 'node:fs/promises';
import {constants as C} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve,isAbsolute,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
export const runtimePackages=Object.freeze(Object.fromEntries(Object.entries({mlx:['mlx','mlx-lm','tokenizers'],safetensors:['torch','transformers','safetensors','tokenizers'],xet:['hf-xet']}).map(([k,v])=>[k,Object.freeze(v)])));
const uuid=/^gen-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const version=/^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){1,4}(?:(?:a|b|rc|\.post|\.dev)\d{1,5})?$/;
function kindCheck(k){if(!Object.hasOwn(runtimePackages,k))throw Error('Unsupported managed runtime.');}
function released(k,t){kindCheck(k);const keys=runtimePackages[k];if(!t||![Object.prototype,null].includes(Object.getPrototypeOf(t))||Object.keys(t).length!==keys.length||keys.some(p=>!Object.hasOwn(t,p)||typeof t[p]!=='string'||!version.test(t[p])))throw Error('Expected exact reviewed package versions.');return keys.map(p=>`${p}==${t[p]}`);}
const owner=s=>s.uid===process.getuid()&&!(s.mode&0o022),id=s=>`${s.dev}:${s.ino}:${s.birthtimeMs}`;
async function checked(path,dir=false){const s=await fs.lstat(path);if(!owner(s)||(dir?!s.isDirectory():!s.isFile()||s.nlink!==1)||await fs.realpath(path)!==path)throw Error('Unsafe managed runtime path.');return s;}
async function smallJson(p){const s=await checked(p);if(s.size>8192)throw Error('Invalid managed runtime receipt.');const h=await fs.open(p,C.O_RDONLY|C.O_NOFOLLOW);try{if(id(s)!==id(await h.stat()))throw Error('Replaced managed runtime receipt.');return JSON.parse(await h.readFile('utf8'));}finally{await h.close();}}
async function drop(p,identity,dir){if(id(await checked(p,dir))!==identity)throw Error('Refusing to remove a replaced managed runtime path.');await fs.rm(p,{recursive:dir});}
async function createDir(p){try{await fs.mkdir(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}await checked(p,true);}
// Use an isolated process group so cancellation/timeout also stops pip helpers.
function command(bin,args,{dir,signal,timeout}){signal.throwIfAborted();return new Promise((ok,fail)=>{const child=spawn(bin,args,{detached:true,cwd:dir,stdio:'ignore',env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:dir,HF_HOME:dir,HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',PIP_CONFIG_FILE:'/dev/null',PIP_DISABLE_PIP_VERSION_CHECK:'1',PIP_NO_INPUT:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}});const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}};const timer=setTimeout(kill,timeout);signal.addEventListener('abort',kill,{once:true});if(signal.aborted)kill();child.on('error',()=>{});child.once('close',code=>{clearTimeout(timer);signal.removeEventListener('abort',kill);if(signal.aborted)fail(signal.reason);else if(code!==0)fail(Error('Managed runtime stage or compatibility check failed; previous runtime unchanged.'));else ok();});});}
const verify=`import sys,json,importlib.metadata as m\nfrom pathlib import Path\nassert Path(sys.prefix)==Path(sys.argv[1]) and sys.prefix!=sys.base_prefix\nassert all(m.version(k)==v for k,v in json.loads(sys.argv[2]).items())`;
const smoke={safetensors:`import torch\nfrom transformers import LlamaConfig,LlamaForCausalLM\nfrom safetensors.torch import load,save\nx=load(save({'x':torch.tensor([[1,2]])}))['x']\nm=LlamaForCausalLM(LlamaConfig(vocab_size=16,hidden_size=8,intermediate_size=16,num_hidden_layers=1,num_attention_heads=2,num_key_value_heads=1)).eval()\nwith torch.inference_mode(): assert m(x).logits.shape==(1,2,16)`,mlx:`import mlx.core as mx\nfrom mlx_lm.models.llama import Model, ModelArgs\na=ModelArgs(model_type='llama',hidden_size=8,num_hidden_layers=1,intermediate_size=16,num_attention_heads=2,num_key_value_heads=1,rms_norm_eps=1e-5,vocab_size=16)\ny=Model(a)(mx.array([[1,2]])); mx.eval(y); assert y.shape==(1,2,16)`,xet:`from hf_xet import PyXetDownloadInfo,download_files\nfixture=PyXetDownloadInfo('fixture','0'*64,0)\nassert fixture is not None\ndownload_files([],endpoint='http://127.0.0.1:1',token_info=('fixture',4102444800),token_refresher=lambda: ('fixture',4102444800),progress_updater=[])`};
const script=(k)=>fileURLToPath(new URL(k==='xet'?'./xet-worker.py':'./tensor-worker.py',import.meta.url));
export function createManagedRuntimes({home=homedir(),run=command}={}){
 const root=join(home,'.dsh-model-store','managed-runtimes'),epoch={};
 async function tree(k,create=false){kindCheck(k);if(resolve(home)!==home)throw Error('Invalid managed runtime home.');await checked(home,true);for(const p of [dirname(root),root,join(root,k)]){if(create)await createDir(p);else await checked(p,true);}return join(root,k);}
 async function generation(dir,k,gen){if(!uuid.test(gen))throw Error('Invalid selected generation.');const g=join(dir,gen),gs=await checked(g,true),receipt=await smallJson(join(g,'managed.json'));const bin=join(g,'bin','python3');await checked(dirname(bin),true);const st=await checked(bin);if(receipt.kind!==k||receipt.generation!==gen||receipt.identity!==id(gs)||receipt.python!==id(st)||!(st.mode&0o100))throw Error('Invalid managed generation receipt.');released(k,receipt.targets);return bin;}
 async function selected(k){const dir=await tree(k),p=await smallJson(join(dir,'active.json'));return generation(dir,k,p.generation);}
 async function managedPython(k){kindCheck(k);try{return await selected(k);}catch{return null;}}
 async function stageManaged(k,{python,targets,signal:cancel,canActivate}){
   const pins=released(k,targets);targets={...targets};if(typeof python!=='string'||!isAbsolute(python)||typeof canActivate!=='function')throw Error('A trusted interpreter and activation guard are required.');
   const signal=AbortSignal.any([AbortSignal.timeout(20*60*1000),...(cancel?[cancel]:[])]);signal.throwIfAborted();const dir=await tree(k,true),lock=join(dir,'stage.lock');try{await fs.mkdir(lock,{mode:0o700});}catch(e){if(e.code==='EEXIST')throw Object.assign(Error('Runtime staging is locked. If a prior update crashed, quit all Harness processes and inspect the empty stage.lock before removing that lock only.'),{code:'STAGE_LOCKED'});throw e;}const lockId=id(await checked(lock,true));let g,gid,tmp,tid,activated=false;
   try{
    // Never silently overwrite a broken pointer or reclaim a generation that
    // another process may still be using. Refuse new generations at the cap.
    const ptr=join(dir,'active.json');if(await fs.lstat(ptr).catch(e=>{if(e.code!=='ENOENT')throw e;}))await selected(k);
    if((await fs.readdir(dir)).filter(x=>uuid.test(x)).length>=3)throw Object.assign(Error('Three managed generations already exist. Quit all Harness processes; preserve active.json and its selected generation. Move only an inactive gen-* with its matching managed.json receipt aside before retrying.'),{code:'GENERATION_LIMIT'});
    const floor=BigInt(k==='safetensors'?4:k==='mlx'?2:1)*1024n**3n;const space=async()=>{const s=await fs.statfs(dir,{bigint:true});if(s.bavail*s.bsize<floor)throw Error('Not enough free disk space for an isolated runtime update.');};await space();
    const gen='gen-'+randomUUID();g=join(dir,gen);await fs.mkdir(g,{mode:0o700});gid=id(await checked(g,true));const scratch=join(g,'scratch');await fs.mkdir(scratch,{mode:0o700});const scratchId=id(await checked(scratch,true));const bin=join(g,'bin','python3'),invoke=(b,args,timeout)=>run(b,['-I','-B',...args],{dir:scratch,signal,timeout});
    await invoke(python,['-m','venv','--copies',g],120000);await checked(dirname(bin),true);await checked(bin);
    await invoke(bin,['-c',verify,g,'{}'],10000);await invoke(bin,['-m','pip','--isolated','install','--require-virtualenv','--index-url','https://pypi.org/simple','--only-binary=:all:','--no-input','--disable-pip-version-check','--no-cache-dir','--retries','1','--timeout','30',...pins],15*60*1000);
    await invoke(bin,['-m','pip','--isolated','check'],60000);await invoke(bin,['-c',verify,g,JSON.stringify(targets)],10000);await invoke(bin,[script(k),'--probe',...(k==='xet'?[]:[k])],60000);await invoke(bin,['-c',smoke[k]],90000);await drop(scratch,scratchId,true);
    await tree(k);if(id(await checked(g,true))!==gid)throw Error('Replaced managed generation.');await fs.writeFile(join(g,'managed.json'),JSON.stringify({kind:k,generation:gen,targets,identity:gid,python:id(await checked(bin))}),{flag:'wx',mode:0o600});await generation(dir,k,gen);
    tmp=join(dir,`.pointer-${randomUUID()}`);await fs.writeFile(tmp,JSON.stringify({generation:gen}),{flag:'wx',mode:0o600});tid=id(await checked(tmp));signal.throwIfAborted();if((await canActivate())!==true)throw Error('Runtime is in use. Stop active work before applying the update.');signal.throwIfAborted();await fs.rename(tmp,ptr);activated=true;epoch[k]=(epoch[k]||0)+1;return bin;
   }finally{try{if(!activated&&tid)await drop(tmp,tid,false);}finally{try{if(!activated&&gid)await drop(g,gid,true);}finally{if(id(await checked(lock,true))!==lockId)throw Error('Replaced staging lock.');await fs.rmdir(lock);}}}
 }
 return {managedPython,stageManaged,managedEpoch:k=>epoch[k]||0};
}
export const {managedPython,stageManaged,managedEpoch}=createManagedRuntimes();

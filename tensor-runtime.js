import {managedPython,managedEpoch} from './managed-runtimes.js';
import {access,readdir,mkdtemp,realpath,rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile), home=homedir(), cache=new Map();
export const workerPath=fileURLToPath(new URL('./tensor-worker.py',import.meta.url));
async function dirs(base,pattern){return (await readdir(base).catch(()=>[])).filter(k=>pattern.test(k)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})).slice(0,4).map(k=>join(base,k,'bin','python3'));}
export async function tensorBackend(format,probe=false){
  if(!['mlx','safetensors'].includes(format))throw Error('Unsupported tensor format.');
  const old=cache.get(format);if(old&&old.epoch===managedEpoch(format)&&Date.now()-old.at<300000)return old.value;
  if(!probe)return {available:null,reason:'Not checked. Check runtimes or load the model to verify.'};
  const value=(async()=>{
    if(format==='mlx'&&(process.platform!=='darwin'||process.arch!=='arm64'))return {available:false,reason:'MLX requires Apple silicon on macOS.'};
    const managed=await managedPython(format),candidates=[...(managed?[managed]:[]),join(home,'.dsh-model-store','runtimes',format,'bin/python3'),...(format==='mlx'?await dirs(join(home,'.lmstudio/extensions/backends/vendor/_amphibian'),/^app-mlx-generate-mac\d+-arm64@\d+$/):[]),...await dirs(join(home,'.pyenv/versions'),/^3\.\d+\.\d+$/),'/opt/homebrew/bin/python3','/usr/local/bin/python3','/usr/bin/python3'];
    const base=await realpath('/tmp'),dir=await mkdtemp(join(base,'dsh-tensor-probe-'));
    try {for(const bin of candidates){try{await access(bin,constants.X_OK);await exec(bin,['-I','-B',workerPath,'--probe',format],{env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,HF_HOME:dir,XDG_CACHE_HOME:dir,HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'},cwd:dir,timeout:12000,maxBuffer:4096,killSignal:'SIGKILL'});return {available:true,bin};}catch{/* not compatible */}}}
    finally {if(await realpath(dir)===dir && dir.startsWith(join(base,'dsh-tensor-probe-')))await rm(dir,{recursive:true});}
    return {available:false,reason:`Provide a trusted Python environment with ${format==='mlx'?'mlx-lm and tokenizers':'torch, transformers, safetensors and tokenizers'} at ~/.dsh-model-store/runtimes/${format}/bin/python3. Nothing is installed automatically.`};
  })();cache.set(format,{at:Date.now(),epoch:managedEpoch(format),value});return value;
}

import {spawn} from 'node:child_process';
import {constants,fstatSync,readSync} from 'node:fs';
import {access,realpath,stat,open,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';

const paths=['/opt/homebrew/bin/llama-embedding','/usr/local/bin/llama-embedding','/usr/bin/llama-embedding'];
// The parent holds the only writer to the supervisor's control pipe. EOF on
// abrupt Harness death kills the native process, even before its first output.
export const embeddingWatch = `
const {spawn}=require('node:child_process');
const c=spawn(process.argv[1],process.argv.slice(2),{stdio:[4,1,'ignore',3]});
const stop=()=>c.kill('SIGKILL');
process.stdin.on('end',stop).on('error',stop).resume();process.on('SIGTERM',stop);process.on('SIGINT',stop);
const hard=setTimeout(stop,90000);c.on('error',()=>{});c.once('close',code=>{clearTimeout(hard);process.exit(code===0?0:1)});
`;
const outputLimit=1024*1024;
let busy=false;
export function decodeEmbedding(raw){
  let rows;try{rows=JSON.parse(raw);}catch{throw Error('Invalid local embedding output.');}
  const vector=rows?.[0];
  if(!Array.isArray(rows)||rows.length!==1||!Array.isArray(vector)||vector.length<2||vector.length>32768||!vector.every(Number.isFinite)||!vector.some(v=>v!==0))throw Error('Expected one finite, nonzero pooled embedding.');
  return vector;
}
export function embeddingInput(text){
  if(typeof text!=='string'||!text.trim()||text.includes('\0')||Buffer.byteLength(text)>8192)throw Error('Expected nonempty embedding text up to 8192 UTF-8 bytes.');return text;
}
async function binary(){
  for(const p of paths){try{
    const actual=await realpath(p),s=await stat(actual);
    // Resolve the expected Homebrew Cellar link, never follow arbitrary PATH or
    // user-supplied symlinks outside known install layouts.
    const brew=/^\/(opt\/homebrew|usr\/local)\/Cellar\/llama\.cpp\/[A-Za-z0-9_.+-]+\/bin\/llama-embedding$/;
    if(!(paths.includes(actual)||brew.test(actual))||!s.isFile()||(s.mode&0o022)||![0,process.getuid()].includes(s.uid))continue;
    await access(actual,constants.X_OK);return actual;
  }catch{/* Try another known installation. */}}throw Error('Install a trusted llama.cpp llama-embedding to run local GGUF embeddings.');
}
export async function embeddingBackend(){try{if(!['darwin','linux'].includes(process.platform))throw Error('Local GGUF embeddings require macOS or Linux.');await binary();return {available:true};}catch(e){return {available:false,reason:e.message};}}
async function anonymousInput(text){
  const base=await realpath(tmpdir()),p=join(base,`dsh-embedding-${randomUUID()}`),f=await open(p,'wx+',0o600);
  try {
    // Remove the exclusively-created empty file BEFORE writing private text.
    if(await realpath(p)!==p)throw Error('Unexpected embedding input path.');await unlink(p);
    const bytes=Buffer.from(text);let pos=0;while(pos<bytes.length){const {bytesWritten}=await f.write(bytes,pos,bytes.length-pos,pos);if(!bytesWritten)throw Error('Short embedding input write.');pos+=bytesWritten;}return f;
  } catch(e){await f.close();throw e;}
}
export async function embedGGUF(lease,text,signal){
  let active=false,input;
  try {
    embeddingInput(text);signal?.throwIfAborted();
    if(!lease || (lease.format??'gguf')!=='gguf' || !/^[a-f0-9]{64}$/.test(lease.id)||!Number.isSafeInteger(lease.fd)||lease.fd<0)throw Error('Expected a verified GGUF descriptor.');
    if(!['darwin','linux'].includes(process.platform))throw Error('Local GGUF embeddings require macOS or Linux.');
    if(busy)throw Error('Another local embedding operation is running.');busy=active=true;
    const s=fstatSync(lease.fd),magic=Buffer.alloc(4);if(!s.isFile()||s.size!==lease.size||readSync(lease.fd,magic,0,4,0)!==4||magic.toString()!=='GGUF')throw Error('Invalid verified GGUF descriptor.');
    const bin=await binary();input=await anonymousInput(text);signal?.throwIfAborted();
    const fd=process.platform==='linux'?'/proc/self/fd/3':'/dev/fd/3';
    const vector=await new Promise((resolve,reject)=>{
      const args=['--model',fd,'--offline','--no-warmup','--no-escape','--file','/dev/stdin','--embd-output-format','array','--embd-normalize','2','--embd-separator',randomUUID(),'--ctx-size','512','--batch-size','512','--ubatch-size','512','--threads','2','--gpu-layers','0'];
      const child=spawn(process.execPath,['-e',embeddingWatch,'--',bin,...args],{cwd:'/',env:{ELECTRON_RUN_AS_NODE:'1',PATH:'/usr/bin:/bin',HOME:'/nonexistent',HF_HUB_OFFLINE:'1',GGML_METAL_LOG_LEVEL:'0'},stdio:['pipe','pipe','ignore',lease.fd,input.fd]});
      child.stdin.on('error',()=>{});
      let failure,size=0;const chunks=[];
      const kill=reason=>{failure??=reason;child.stdin.end();};
      const abort=()=>kill(Error('Embedding operation cancelled.'));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
      const timer=setTimeout(()=>kill(Error('Embedding operation timed out.')),90000);timer.unref();
      child.once('error',()=>{failure=Error('Unable to launch local embedding executable.');});
      child.stdout.on('data',buf=>{if((size+=buf.length)>outputLimit)kill(Error('Embedding output exceeded limit.'));else chunks.push(buf);});
      child.once('close',code=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);
        if(failure)return reject(failure);if(code!==0)return reject(Error('Local embedding failed. Use a compatible pooled embedding GGUF and a shorter input (512-token limit).'));
        try{resolve(decodeEmbedding(Buffer.concat(chunks).toString('utf8')));}catch(e){reject(e);}
      });
    });
    return {id:lease.id,dimensions:vector.length,embedding:vector};
  } finally {if(active)busy=false;try{await input?.close();}finally{await lease?.close?.();}}
}

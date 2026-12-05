import {spawn} from 'node:child_process';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tensorBackend} from './tensor-runtime.js';

const max=1024*1024,worker=fileURLToPath(new URL('./audio-worker.py',import.meta.url));
// Returns validated raw PCM only. No filenames, codecs, or media container parsers.
export function audioInput(audio){
  if(typeof audio!=='string'||!audio.length||audio.length>4*Math.ceil(max/3)||audio.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(audio))throw Error('Expected raw base64 WAV, at most 1 MiB');
  const b=Buffer.from(audio,'base64');if(b.length<46||b.length>max||b.toString('base64')!==audio||b.toString('latin1',0,4)!=='RIFF'||b.toString('latin1',8,12)!=='WAVE'||b.readUInt32LE(4)!==b.length-8)throw Error('Invalid PCM WAV');
  let fmt=false,data;
  for(let i=12;i<b.length;){if(i+8>b.length)throw Error('Invalid WAV chunks');const type=b.toString('latin1',i,i+4),len=b.readUInt32LE(i+4),p=i+8;i=p+len+(len%2);if(i>b.length)throw Error('Invalid WAV chunk size');
    if(type==='fmt '){if(fmt||len!==16||b.readUInt16LE(p)!==1||b.readUInt16LE(p+2)!==1||b.readUInt32LE(p+4)!==16000||b.readUInt32LE(p+8)!==32000||b.readUInt16LE(p+12)!==2||b.readUInt16LE(p+14)!==16)throw Error('Only 16 kHz mono PCM16 WAV is supported');fmt=true;}
    if(type==='data'){if(!fmt||data||len<2||len%2||len>960000)throw Error('WAV requires up to 30 seconds of PCM16 audio');data=b.subarray(p,p+len);}
  }
  if(!data)throw Error('Missing WAV audio');return data;
}
// Dedicated supervisor: Host death closes fd 0; the worker independently dies
// even if its inference thread is in native code. PCM uses a separate pipe.
const watcher=`const {spawn}=require('node:child_process');const [bin,script,dir]=process.argv.slice(1);
const c=spawn(bin,['-I','-B',script,dir],{stdio:[3,1,2]});let finished=false;const kill=()=>{if(!finished)c.kill('SIGKILL');};
process.stdin.resume();process.stdin.once('end',kill);process.stdin.once('error',kill);process.once('SIGTERM',kill);process.once('SIGINT',kill);
const timer=setTimeout(kill,85000);c.once('error',()=>process.exit(1));c.once('exit',code=>{finished=true;clearTimeout(timer);process.exit(code===0?0:1);});`;
export async function transcribeWav(lease,audio,signal){
  let dir,base;
  try{
    const pcm=audioInput(audio);signal?.throwIfAborted();if(lease?.format!=='safetensors'||!isAbsolute(lease.path)||typeof lease.close!=='function')throw Error('Expected verified Whisper Safetensors lease');
    const probeSignal=AbortSignal.any([AbortSignal.timeout(20000),...(signal?[signal]:[])]);
    let onAbort;const ended=new Promise((_,reject)=>{onAbort=()=>reject(Error('Transcription cancelled or runtime probe timed out'));probeSignal.addEventListener('abort',onAbort,{once:true});if(probeSignal.aborted)onAbort();});
    let backend;try{backend=await Promise.race([tensorBackend('safetensors',true),ended]);}finally{probeSignal.removeEventListener('abort',onAbort);}signal?.throwIfAborted();if(!backend.available)throw Error(backend.reason);
    base=await realpath(tmpdir());dir=await mkdtemp(join(base,'dsh-whisper-'));signal?.throwIfAborted();
    const body=await new Promise((resolve,reject)=>{
      const c=spawn(process.execPath,['-e',watcher,'--',backend.bin,worker,lease.path],{cwd:dir,stdio:['pipe','pipe','ignore','pipe'],env:{ELECTRON_RUN_AS_NODE:'1',PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,HF_HOME:dir,XDG_CACHE_HOME:dir,HF_HUB_DISABLE_TELEMETRY:'1',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',OMP_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'1',MKL_NUM_THREADS:'1',TOKENIZERS_PARALLELISM:'false'}});
      let error,bytes=0,chunks=[];const halt=e=>{error??=e;c.stdin.destroy();};const abort=()=>halt(Error('Transcription cancelled'));const deadline=setTimeout(()=>halt(Error('Transcription timed out')),80000);deadline.unref();
      signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();c.stdio[3].on('error',()=>{});c.stdin.on('error',()=>{});c.stdio[3].end(pcm);
      c.stdout.on('data',buf=>{bytes+=buf.length;if(bytes>49152)halt(Error('Oversized transcription output'));else chunks.push(buf);});c.on('error',()=>{error??=Error('Could not start transcription worker');});
      c.on('close',code=>{clearTimeout(deadline);signal?.removeEventListener('abort',abort);if(error||code!==0)reject(error||Error('Whisper could not process this model or audio'));else resolve(Buffer.concat(chunks).toString('utf8'));});
    });
    const result=JSON.parse(body);if(typeof result.text!=='string'||result.text.length>8192)throw Error('Invalid Whisper output');return {text:result.text};
  }finally{try{if(dir&&dirname(dir)===base&&await realpath(dir)===dir)await rm(dir,{recursive:true});}finally{await lease?.close?.();}}
}

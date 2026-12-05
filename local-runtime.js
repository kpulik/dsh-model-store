import http from 'node:http';
import {applyReasoningMode} from './reasoning-mode.js';
import {validateRunSettings} from './run-settings.js';
import {workerPath,tensorBackend} from './tensor-runtime.js';
import {spawn} from 'node:child_process';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {mkdtemp, realpath, access} from 'node:fs/promises';
import fs, {constants} from 'node:fs';
import path, {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// The native process only listens on a private Unix socket. Never select a TCP
// port then release/rebind it, or send credentials to a guessed localhost port.
const modelId = /^[a-f0-9]{64}$/;
const cap = 2 * 1024 * 1024;
const install = 'Install a current llama.cpp llama-server (macOS: brew install llama.cpp; Linux: /usr/local/bin/llama-server or /usr/bin/llama-server).';
async function binary() {
  for (const p of ['/opt/homebrew/bin/llama-server','/usr/local/bin/llama-server','/usr/bin/llama-server']) {
    try { await access(p,constants.X_OK); return p; } catch { /* next trusted location */ }
  }
  throw Error(install);
}
export {binary as llamaServerBinary};
function auth(req, key) {
  const got=Buffer.from(req.headers.authorization || ''), want=Buffer.from(`Bearer ${key}`);
  return got.length === want.length && timingSafeEqual(got,want);
}
export function backendChatRequest(body, id, settings, imageInput) {
  if (body?.model !== id || !Array.isArray(body.messages) || !body.messages.length || body.messages.length>4096) throw Error();
  let images=0;const messages=body.messages.map(m=>{
    if(!['system','developer','user','assistant'].includes(m?.role)) throw Error();
    if(imageInput && m.role==='user' && Array.isArray(m.content) && m.content.some(p=>p?.type==='image_url')) {
      const content=m.content.map(p=>{if(p?.type==='text'&&typeof p.text==='string')return {type:'text',text:p.text};
        const url=p?.image_url?.url;if(p?.type!=='image_url'||++images>1||typeof url!=='string'||url.length>1400100||!/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(url))throw Error();return {type:'image_url',image_url:{url}};});return {role:'user',content};}
    const content = Array.isArray(m.content) ? m.content.map(p=>{if(p?.type!=='text'||typeof p.text!=='string') throw Error(); return p.text;}).join('\n') : m.content;
    if(typeof content!=='string') throw Error(); return {role:m.role==='developer'?'system':m.role,content};
  });
  if(body.tools?.length || body.tool_choice && body.tool_choice!=='none') throw Error();
  const out={model:id,messages:applyReasoningMode(messages,settings.reasoningMode),stream:body.stream===true,temperature:settings.temperature,top_k:settings.topK,top_p:settings.topP,max_tokens:settings.maxTokens};
  if(out.stream && body.stream_options?.include_usage===true) out.stream_options={include_usage:true};
  for(const k of ['seed','frequency_penalty','presence_penalty']) if(Number.isFinite(body[k])) out[k]=body[k];
  if(typeof body.stop==='string'&&body.stop.length<=1024)out.stop=body.stop;
  else if(Array.isArray(body.stop)&&body.stop.length<=4&&body.stop.every(x=>typeof x==='string'&&x.length<=1024))out.stop=body.stop;
  const max=body.max_completion_tokens ?? body.max_tokens; if(Number.isSafeInteger(max)&&max>0)out.max_tokens=Math.min(max,settings.maxTokens);
  return out;
}
function reply(res,status,message) {res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify({error:{message}}));}
async function serve(s,req,res) {
  if(!auth(req,s.key)) return reply(res,401,'Unauthorized');
  if(s.status!=='running')return reply(res,503,'Model is not ready');
  if(req.method==='GET'&&req.url==='/v1/models'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({object:'list',data:[{id:s.id,object:'model'}]}));}
  if(req.method!=='POST'||req.url!=='/v1/chat/completions')return reply(res,404,'Unknown route');
  let body;try{let n=0;const chunks=[];for await(const chunk of req){n+=chunk.length;if(n>cap) return reply(res,413,'Request too large');chunks.push(chunk);}body=JSON.stringify(backendChatRequest(JSON.parse(Buffer.concat(chunks).toString()),s.id,s.settings,s.imageInput));}catch{return reply(res,400,'Unsupported chat content for this model');}
  if(s.status!=='running')return reply(res,503,'Model stopped');
  const proxy=http.request({socketPath:s.socket,path:'/v1/chat/completions',method:'POST',agent:false,headers:{authorization:`Bearer ${s.backendKey}`,'content-type':'application/json','content-length':Buffer.byteLength(body)}},up=>{
    res.writeHead(up.statusCode,{'content-type':up.headers['content-type']||'application/json','cache-control':'no-store'});
    up.on('error',()=>res.destroy());up.pipe(res);
  });
  proxy.on('error',()=>{if(res.destroyed)return;if(res.headersSent)res.destroy();else reply(res,503,'Local model disconnected');});
  res.on('close',()=>proxy.destroy());proxy.end(body);
}
// Capture identity at mkdtemp time; reuse this exact guard in the orphan watcher.
// rmSync unlinks symlinks in the tree, never recursing through them.
function privateIdentity(dir,fs,path) {
  const base=fs.realpathSync('/tmp');
  if(path.dirname(dir)!==base || !/^dsh-llama-[a-zA-Z0-9]{6}$/.test(path.basename(dir)) || fs.realpathSync(dir)!==dir) throw Error('Unrecognized runtime directory.');
  const root=fs.lstatSync(dir,{bigint:true}),parent=fs.statSync(base,{bigint:true});
  if(!root.isDirectory() || root.uid!==BigInt(process.getuid()) || (root.mode&0o077n)!==0n) throw Error('Unsafe runtime directory.');
  return [parent.dev,parent.ino,root.dev,root.ino].join(':');
}
function cleanPrivate(dir,identity,fs,path) {
  if(!dir||!identity)return;
  try {if(privateIdentity(dir,fs,path)!==identity)throw Error('Runtime directory identity changed; refusing cleanup.');
    fs.rmSync(dir,{recursive:true,maxRetries:2,retryDelay:10});
  }catch(e){if(e.code!=='ENOENT')throw e;}
}
// Parent death closes stdin even after an ungraceful Host exit. The watcher
// holds a ChildProcess handle and never reads a pid file or signals a port owner.
const watch = `
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const args=process.argv.slice(1), bin=args.shift(), socket=args[args.indexOf('--host')+1], dir=process.cwd();
const child=spawn(bin,args,{stdio:args[0]==='-I'?'ignore':['ignore','ignore','ignore',3]});
let timer;
function stop(){if(timer)return;child.kill('SIGTERM');timer=setTimeout(()=>child.kill('SIGKILL'),1200);}
process.stdin.on('end',stop).on('error',stop).resume();process.on('SIGTERM',stop);process.on('SIGINT',stop);
${privateIdentity.toString()}
${cleanPrivate.toString()}
child.on('error',()=>{});child.once('close',()=>{clearTimeout(timer);try{cleanPrivate(dir,process.env.DSH_RUNTIME_IDENTITY,fs,require('node:path'));}catch{process.exit(1);}process.exit(0)});
`;
function probe(s) {
  return new Promise(resolve=>{
    const req=http.get({socketPath:s.socket,path:'/v1/models',agent:false,headers:{authorization:`Bearer ${s.backendKey}`}},res=>{
      let body='';res.on('error',()=>resolve(false));res.on('data',d=>{body+=d;if(body.length>65536)req.destroy();});res.on('end',()=>{try{const m=JSON.parse(body).data.find(m=>m.id===s.id);s.imageInput=res.statusCode===200&&s.format==='safetensors'&&m?.image_input===true;resolve(res.statusCode===200&&!!m);}catch{resolve(false);}});
    });req.on('error',()=>resolve(false));req.setTimeout(1200,()=>req.destroy());
  });
}

// Never let GGUF-provided Jinja source reach the template constructor. Match
// familiar families to names built into llama.cpp, never to caller-supplied text.
function templateFor(lease){
  const text=`${lease.repo?.split('/').pop()} ${lease.name}`.toLowerCase();
  for(const [rx,template] of [[/llama[-_. ]?4/,'llama4'],[/llama[-_. ]?3/,'llama3'],[/llama[-_. ]?2/,'llama2-sys'],[/gemma[-_. ]?[23]\b/,'gemma'],[/phi[-_. ]?3/,'phi3'],[/phi[-_. ]?4/,'phi4'],[/gpt[-_. ]oss/,'gpt-oss'],[/deepseek[-_. ]?v3/,'deepseek3'],[/command[-_. ]r/,'command-r'],[/mistral[-_. ]7b[-_. ]instruct[-_. ]v0\.3/,'mistral-v3'],[/mistral[-_. ]7b[-_. ]instruct[-_. ]v0\.[12]/,'mistral-v1']])if(rx.test(text))return template;
  return 'chatml';
}
export async function backendAvailability({probe=false}={}) {
  const result={};await Promise.all(['gguf','mlx','safetensors'].map(async f=>{
    if(f==='gguf') {try{await binary();result[f]={available:true};}catch{result[f]={available:false,reason:install};}}
    else {const {available,reason}=await tensorBackend(f,probe);result[f]={available,...reason&&{reason}};}
  }));return result;
}
export class LocalRuntime {
  #s; #closed=false; #onChange;
  constructor(options={}){this.#onChange=typeof options==='function'?options:options?.onChange;}
  #emit(){try{Promise.resolve(this.#onChange?.(this.status())).catch(()=>{});}catch{/* A registry observer cannot own the process. */}}
  status(){const s=this.#s;return s?{status:s.status,id:s.id,name:s.lease.name,repo:s.lease.repo,...s.status==='running'&&{settings:s.settings,format:s.format,...s.imageInput&&{imageInput:true}}}:{status:'stopped'};}
  connection(id){const s=this.#s;if(!s||s.id!==id||s.status!=='running'||!s.child||s.child.exitCode!==null||s.child.signalCode!==null)throw Error('This local model is not loaded.');return {baseURL:s.url,model:s.id,apiKey:s.key};}
  async start(lease,settings={},job=lease){
    if(!lease || typeof lease.close!=='function')throw Error('Expected a verified model lease.');
    const format=lease.format??'gguf'; try{settings=validateRunSettings(format,settings,job);}catch(e){await lease.close();throw e;}
    if(!modelId.test(lease.id)||(format==='gguf'?(!Number.isInteger(lease.fd)||lease.fd<0):!(typeof lease.path==='string'&&lease.path.startsWith('/')))){await lease.close();throw Error('Expected a verified model descriptor.');}
    if(this.#closed || this.#s){const old=this.#s;await lease.close();if(!this.#closed&&this.#s===old&&old?.id===lease.id&&old.format===format&&JSON.stringify(settings)===JSON.stringify(old.settings)&&['starting','running'].includes(old.status)){await old.start;return this.connection(lease.id);}throw Error(this.#closed?'Local runtime is closed.':'Stop the current local model before loading another.');}
    const s={id:lease.id,lease,settings,format,status:'starting',key:randomBytes(32).toString('hex'),backendKey:randomBytes(32).toString('hex')};this.#s=s;
    s.start=this.#launch(s).catch(async e=>{await this.#clean(s);throw e;});this.#emit();return s.start;
  }
  async #launch(s){
    const check=()=>{if(s.status==='stopping')throw Error('Model loading was stopped.');};
    if(!['linux','darwin'].includes(process.platform))throw Error('Verified local inference requires macOS or Linux.');
    const tensor=s.format!=='gguf'; const backend=tensor?await tensorBackend(s.format,true):null;if(tensor&&!backend.available)throw Error(backend.reason);const bin=tensor?backend.bin:await binary();check();
    s.dir=await mkdtemp(join(await realpath('/tmp'),'dsh-llama-'));s.identity=privateIdentity(s.dir,fs,path);check();s.socket=join(s.dir,'server.sock');
    const fdPath=process.platform==='linux'?'/proc/self/fd/3':'/dev/fd/3';
    const args=tensor?['-I','-B',workerPath,s.format,s.lease.path,s.id,String(s.settings.contextLength),'--host',s.socket]:['--model',fdPath,'--alias',s.id,'--host',s.socket,'--offline','--no-mmproj','--no-agent','--no-webui','--no-webui-mcp-proxy','--no-slots','--no-jinja','--chat-template',templateFor(s.lease),'--parallel','1','--ctx-size',String(s.settings.contextLength),'--gpu-layers',s.settings.gpuLayers===-1?'auto':String(s.settings.gpuLayers),...(s.settings.threads?['--threads',String(s.settings.threads)]:[]),'--cache-ram','0','--log-disable'];
    s.child=spawn(process.execPath,['-e',watch,'--',bin,...args],{stdio:['pipe','ignore','ignore',tensor?'ignore':s.lease.fd],cwd:s.dir,env:{DSH_RUNTIME_IDENTITY:s.identity,ELECTRON_RUN_AS_NODE:'1',HOME:s.dir,TMPDIR:s.dir,PATH:'/usr/bin:/bin',LLAMA_API_KEY:s.backendKey,HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',TRANSFORMERS_OFFLINE:'1',TOKENIZERS_PARALLELISM:'false'}});
    s.child.stdin.on('error',()=>{});
    s.exit=new Promise(resolve=>s.child.once('close',resolve));s.child.once('error',()=>{});
    let exited=false;void s.exit.then(()=>{exited=true;if(s.status==='running')void this.#clean(s);});
    const end=Date.now()+180000;
    while(true){check();if(exited)throw Error(tensor?'The local Python backend could not load this architecture, tokenizer or safetensors snapshot.':`llama-server could not load this GGUF with the required safety flags. ${install}`);if(Date.now()>end)throw Error('Local model loading timed out.');if(await probe(s))break;await delay(120);}
    check();if(exited)throw Error('Local model stopped during startup.');
    s.relay=http.createServer((req,res)=>{void serve(s,req,res).catch(()=>res.destroy());});
    await new Promise((resolve,reject)=>{s.relay.once('error',reject);s.relay.listen(0,'127.0.0.1',resolve);});check();
    s.url=`http://127.0.0.1:${s.relay.address().port}/v1`;s.status='running';this.#emit();return this.connection(s.id);
  }
  #clean(s){
    if(s.status!=='stopping'){s.status='stopping';queueMicrotask(()=>this.#emit());}return s.cleanup??=(async()=>{
      try{
        if(s.relay){const closed=new Promise(r=>s.relay.close(r));s.relay.closeAllConnections();await closed;}
        if(s.child){s.child.stdin.end();await s.exit;}
      }finally{
        try{await s.lease.close();}finally{try{cleanPrivate(s.dir,s.identity,fs,path);}finally{if(this.#s===s){this.#s=null;this.#emit();}}}
      }
    })();
  }
  async stop(){const s=this.#s;if(!s)return;if(s.cleanup)return s.cleanup;const running=s.status==='running';if(s.status!=='stopping'){s.status='stopping';queueMicrotask(()=>this.#emit());}if(running)await this.#clean(s);else await s.start.catch(()=>{});}
  async close(){this.#closed=true;await this.stop();}
}

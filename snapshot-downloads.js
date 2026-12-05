import {cleanConfig} from './catalog.js';
import {contextLength} from './format-catalog.js';
import {transportMode,transportResponse} from './transport.js'
// Flat, pinned, data-only Hub snapshots. A completed receipt is the publication
// boundary. Restart reuses verified whole files; an interrupted file restarts.
import * as fs from 'node:fs/promises';
import {constants as C} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';

const MiB=1048576, metadataLimit=2*MiB, sidecars=new Set(['config.json','preprocessor_config.json','processor_config.json','video_preprocessor_config.json','tiktoken.model','generation_config.json','tokenizer.json','tokenizer_config.json','special_tokens_map.json','added_tokens.json','tokenizer.model','vocab.json','vocab.txt','merges.txt','chat_template.jinja','model.safetensors.index.json']);
const shard=/^model-(\d{5})-of-(\d{5})\.safetensors$/;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const hash=(alg,x)=>createHash(alg).update(x).digest('hex');
const oid=f=>f.sha256||f.blobId;
function hasher(f){const h=createHash(f.sha256?'sha256':'sha1');if(!f.sha256)h.update(`blob ${f.size}\0`);return h;}
function manifest(x){
  if(!x || typeof x.repo!=='string'||x.repo.length>200||!/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(x.repo)||typeof x.revision!=='string'||!/^[a-f0-9]{40}$/.test(x.revision)||!['mlx','safetensors'].includes(x.format)||typeof x.name!=='string'||!x.name.trim()||x.name.length>256||/[\x00-\x1f\x7f]/.test(x.name)||!Array.isArray(x.files)||!x.files.length||x.files.length>256)throw Error('Invalid pinned snapshot manifest');
  let sideBytes=0,size=0;const names=new Set(),shards=[];
  const files=x.files.map(f=>{
    if(!f||typeof f.name!=='string'||names.has(f.name)||!positive(f.size))throw Error('Invalid or duplicate snapshot file');
    names.add(f.name);const part=shard.exec(f.name),weight=f.name==='model.safetensors'||part;
    if(!weight && (!sidecars.has(f.name)||f.size>64*MiB||(sideBytes+=f.size)>128*MiB))throw Error('Unsafe snapshot sidecar or sidecar size');
    if(part)shards.push(part);
    if((f.sha256!==undefined)===(f.blobId!==undefined)||typeof oid(f)!=='string'||!(f.sha256!==undefined?/^[a-f0-9]{64}$/:/^[a-f0-9]{40}$/).test(oid(f))||(weight&&!f.sha256))throw Error('Invalid pinned snapshot digest');
    size+=f.size;if(!Number.isSafeInteger(size))throw Error('Snapshot size overflow');
    return {name:f.name,size:f.size,...(f.sha256?{sha256:f.sha256}:{blobId:f.blobId})};
  }).sort((a,b)=>a.name.localeCompare(b.name,'en'));
  if(!names.has('config.json')||!(names.has('tokenizer.json')||names.has('tokenizer.model')||(names.has('tiktoken.model')&&names.has('tokenizer_config.json'))||(names.has('vocab.json')&&names.has('merges.txt'))))throw Error('Snapshot lacks config or tokenizer');
  if(shards.length){if(names.has('model.safetensors')||!names.has('model.safetensors.index.json')||shards.some(m=>+m[2]!==shards.length||+m[1]<1||+m[1]>shards.length))throw Error('Incomplete or inconsistent weight shards');}
  else if(!names.has('model.safetensors'))throw Error('Snapshot lacks standalone weights');
  return {transport:transportMode(x.transport),repo:x.repo,revision:x.revision,format:x.format,name:x.name,files,size,...(!names.has('tokenizer.json')&&{storageOnly:true})};
}
const key=m=>hash('sha256',JSON.stringify(['snapshot-v1',m.repo,m.revision,m.format,m.files]));
const stat=p=>fs.lstat(p,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
const inode=s=>`${s.dev}:${s.ino}:${s.birthtimeNs}`;
const stamp=s=>`${inode(s)}:${s.size}:${s.mtimeNs}`;
const regular=s=>s?.isFile()&&s.nlink===1n;
const nofollow=C.O_NOFOLLOW||0;
async function parents(root,dir){for(const p of [root,dir])if(!(await stat(p))?.isDirectory())throw Error('Unsafe snapshot directory');}
async function owned(p,expected,partial=false){const s=await stat(p);if(!regular(s)||(partial?inode(s):stamp(s))!==expected)throw Error('Missing, unsafe or replaced snapshot file: '+path.basename(p));return s;}
async function tree(j){await parents(j.root,j.dir);if(inode(await stat(j.dir))!==j.dirId)throw Error('Replaced snapshot directory');}
async function persist(j,complete=false){
  await tree(j);const p=path.join(j.dir,'snapshot.json');if(j.receipt)await owned(p,j.receipt);else if(await stat(p))throw Error('Existing snapshot receipt');
  const temp=path.join(j.dir,`receipt-${randomUUID()}.tmp`);await fs.writeFile(temp,JSON.stringify({manifest:j.m,done:j.done,partial:j.partial,complete}),{flag:'wx',mode:0o600});
  const s=await stat(temp);await fs.rename(temp,p);j.receipt=stamp(s);
}
const view=j=>({transport:j.m.transport,...(j.status==='downloading'&&j.activeTransport&&{activeTransport:j.activeTransport}),id:j.id,repo:j.m.repo,revision:j.m.revision,name:j.m.name,format:j.m.format,size:j.m.size,fileCount:j.m.files.length,received:j.status==='downloading'&&j.activeTransport==='xet'?(j.xetReceived??j.received):j.received,status:j.status,error:j.error,...(j.m.storageOnly&&{storageOnly:true,operations:[]}),...(j.operations&&{operations:j.operations}),...(j.runConfig&&{runConfig:j.runConfig,cacheConfig:j.cacheConfig}),path:j.dir,removePath:j.dir});
// These are candidate actions, not a runtime attestation. Read only the small,
// pinned configuration via its managed file identity, never arbitrary sidecars.
async function actionsFor(j){
  const f=j.m.files.find(f=>f.name==='config.json');if(!f||f.size>256*1024)return [];
  let fd;
  try{
    await tree(j);const p=path.join(j.dir,f.name);await owned(p,j.done[f.name]);fd=await fs.open(p,C.O_RDONLY|nofollow);
    const st=await fd.stat({bigint:true});if(!regular(st)||stamp(st)!==j.done[f.name]||st.size!==BigInt(f.size))return [];
    const bytes=Buffer.alloc(f.size);let n=0;while(n<f.size){const r=await fd.read(bytes,n,f.size-n,n);if(!r.bytesRead)return [];n+=r.bytesRead;}
    if(hasher(f).update(bytes).digest('hex')!==oid(f))return [];
    const c=JSON.parse(bytes),sf=j.m.format==='safetensors';const meta=cleanConfig(c),ctx=contextLength(c),layers=(c.text_config??c).n_layer??meta.num_hidden_layers;
    j.runConfig={...(ctx&&{max_position_embeddings:ctx}),...(Number.isSafeInteger(layers)&&layers>0&&layers<=1024&&{num_hidden_layers:layers}),...(meta.model_type&&{model_type:meta.model_type})};j.cacheConfig={...meta,...j.runConfig};if(!j.m.files.some(f=>f.name==='tokenizer.json')||c.auto_map||c.custom_generate)return [];
    if(sf&&c.model_type==='whisper'&&j.m.files.some(f=>f.name==='model.safetensors'))return ['transcribe'];
    if(sf&&c.model_type==='llava'&&c.vision_config?.model_type==='clip_vision_model'&&(c.text_config?.model_type??'llama')==='llama')return ['chat','vision'];
    return ['llama','qwen2','qwen3','gemma','gemma2','mistral',...(sf?['gpt2']:[])].includes(c.model_type)?['chat']:[];
  }catch{return [];}finally{await fd?.close();}
}
async function bounded(response,limit){
  if(!response.ok||!response.body)throw Error(`Hub snapshot metadata HTTP ${response.status}`);
  let size=0;const chunks=[];for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('Oversized Hub snapshot metadata');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString());
}
async function checkSource(j,request,signal){
  const url=`https://huggingface.co/api/models/${j.m.repo}/paths-info/${j.m.revision}`;
  for(let i=0;i<j.m.files.length;i+=32){const files=j.m.files.slice(i,i+32),body=new URLSearchParams();for(const f of files)body.append('paths',f.name);
    const rows=await bounded(await request(url,{method:'POST',body,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])}),metadataLimit);
    if(!Array.isArray(rows)||rows.length!==files.length||files.some(f=>{const r=rows.find(r=>r?.path===f.name);return !r||r.type!=='file'||r.size!==f.size||(f.sha256?(r.lfs?.oid!==f.sha256||r.lfs?.size!==f.size):!!r.lfs||r.oid!==f.blobId);}))throw Error('Pinned Hub snapshot metadata mismatch');
  }
}
async function fetchFile(j,f,request,signal){let url=new URL(`https://huggingface.co/${j.m.repo}/resolve/${j.m.revision}/${f.name}`);
  for(let i=0;i<8;i++){
    if(url.protocol!=='https:'||url.username||url.password||url.port||!/(^|\.)(huggingface\.co|hf\.co)$/.test(url.hostname))throw Error('Unexpected snapshot redirect');
    const r=await request(url.href,{redirect:'manual',headers:{'accept-encoding':'identity'},signal});if(r.status===200 && r.body)return r;
    const next=r.headers.get('location');await r.body?.cancel();if(![301,302,303,307,308].includes(r.status)||!next)throw Error(`Hub snapshot file HTTP ${r.status}`);url=new URL(next,url);
  }throw Error('Too many snapshot redirects');
}
async function writeAll(fd,buf){let pos=0;while(pos<buf.length){const {bytesWritten}=await fd.write(buf,pos,buf.length-pos);if(!bytesWritten)throw Error('Short snapshot write');pos+=bytesWritten;}}
async function free(space,dir,size){const s=await space(dir,{bigint:true});if(BigInt(s.bavail)*BigInt(s.bsize)<BigInt(size))throw Error('Insufficient snapshot disk space');}
export class SnapshotDownloads {
  constructor(root,{request=fetch,space=fs.statfs,guardRoot,onPublished}={}){this.onPublished=onPublished;this.guardRoot=guardRoot;this.root=path.resolve(root);this.request=request;this.space=space;this.jobs=new Map();this.closed=false;}
  async init(){await(this.ready??=this.restore().catch(e=>{this.ready=null;throw e;}));}
  job(m){const id=key(m);return {id,m,root:this.root,dir:path.join(this.root,id),done:{},partial:null,status:'paused',received:0};}
  async restore(){
    const r=await stat(this.root);if(!r)return;if(!r.isDirectory())throw Error('Unsafe snapshot root');
    for(const e of await fs.readdir(this.root,{withFileTypes:true})){if(!e.isDirectory()||!/^[0-9a-f]{64}$/.test(e.name))continue;
      let fd;try{const dir=path.join(this.root,e.name),meta=path.join(dir,'snapshot.json');await parents(this.root,dir);const s=await stat(meta);if(!regular(s)||s.size>BigInt(metadataLimit))continue;
        fd=await fs.open(meta,C.O_RDONLY|nofollow);if(stamp(await fd.stat({bigint:true}))!==stamp(s))continue;const rec=JSON.parse(await fd.readFile('utf8')),j=this.job(manifest({transport:'https',...rec.manifest}));if(j.id!==e.name)continue;
        j.dirId=inode(await stat(dir));j.receipt=stamp(s);j.done={};for(const f of j.m.files)if(typeof rec.done?.[f.name]==='string'){j.done[f.name]=rec.done[f.name];await owned(path.join(dir,f.name),j.done[f.name]);j.received+=f.size;}
        if(rec.partial && j.m.files.some(f=>f.name===rec.partial.name)&&!j.done[rec.partial.name]&&typeof rec.partial.inode==='string')j.partial=rec.partial;
        if(rec.complete&&j.received===j.m.size&&!j.partial){j.operations=await actionsFor(j);j.status='completed';}this.jobs.set(j.id,j);
      }catch{/* Invalid/substituted library content is never adopted. */}finally{await fd?.close();}
    }
  }
  async list(){await this.init();return [...this.jobs.values()].map(view);}
  async start(input){const m=manifest(input);await this.init();if(this.closed)throw Error('Closed snapshot store');let j=this.jobs.get(key(m));if(!j){j=this.job(m);this.jobs.set(j.id,j);}if(j.removing)throw Error('Removing snapshot');if(j.task||j.status==='completed')return view(j);
    j.m.transport=m.transport;delete j.activeTransport;j.status='downloading';delete j.error;j.ctrl=new AbortController();j.task=this.run(j,j.ctrl.signal).catch(e=>{j.status=j.ctrl.signal.aborted?'paused':'error';j.error=j.status==='error'?String(e.message):undefined;}).finally(()=>{delete j.task;delete j.ctrl;});return view(j);
  }
  async run(j,signal){await checkSource(j,this.request,signal);signal.throwIfAborted();if(this.guardRoot)await this.guardRoot(this.root);else await fs.mkdir(this.root,{recursive:true,mode:0o700});if(!(await stat(this.root))?.isDirectory())throw Error('Unsafe snapshot root');
    if(!j.dirId){await fs.mkdir(j.dir,{mode:0o700});j.dirId=inode(await stat(j.dir));await persist(j);}await tree(j);await owned(path.join(j.dir,'snapshot.json'),j.receipt);
    j.received=0;for(const f of j.m.files)if(j.done[f.name]){await owned(path.join(j.dir,f.name),j.done[f.name]);j.received+=f.size;}
    await free(this.space,j.dir,j.m.size-j.received);
    for(const f of j.m.files){if(j.done[f.name])continue;signal.throwIfAborted();await tree(j);const p=path.join(j.dir,f.name),existing=j.partial?.name===f.name;
      if(existing)await owned(p,j.partial.inode,true);
      const fd=await fs.open(p,(existing?C.O_WRONLY:C.O_WRONLY|C.O_CREAT|C.O_EXCL)|nofollow,0o600);
      try{const st=await fd.stat({bigint:true});if(!regular(st)||(existing&&inode(st)!==j.partial.inode))throw Error('Unsafe partial snapshot file');j.partial={name:f.name,inode:inode(st)};await persist(j);await fd.truncate(0);
        const baseline=j.received,h=hasher(f),r=await transportResponse({file:{...f,repo:j.m.repo,revision:j.m.revision},mode:j.m.transport,request:this.request,signal,onSelected:v=>{j.activeTransport=v;j.xetReceived=baseline;},onProgress:n=>j.xetReceived=baseline+n,https:()=>fetchFile(j,f,this.request,signal)});let size=0;try{
        for await(const chunk of r.body){signal.throwIfAborted();size+=chunk.length;if(size>f.size)throw Error('Snapshot file exceeds pinned size');h.update(chunk);await writeAll(fd,chunk);j.received+=chunk.length;}
        }finally{await r.closeTransport?.();}
         if(size!==f.size||h.digest('hex')!==oid(f))throw Error('Snapshot file digest or size mismatch');await fd.sync();const identity=stamp(await fd.stat({bigint:true}));await owned(p,identity);j.done[f.name]=identity;j.partial=null;await persist(j);
      }finally{await fd.close();}
    }
    signal.throwIfAborted();await validateIndex(j.dir,j.m);await persist(j,true);j.operations=await actionsFor(j);j.status='completed';this.onPublished?.();
  }
  async resume(id){await this.init();const j=this.jobs.get(id);if(!j)throw Error('Unknown snapshot');return this.start(j.m);}
  async pause(id){await this.init();const j=this.jobs.get(id);if(!j)throw Error('Unknown snapshot');j.ctrl?.abort();await j.task;return view(j);}
  async close(){this.closed=true;await Promise.all([...this.jobs.values()].map(j=>{j.ctrl?.abort();return j.task;}));}
  cancel(id){return this.remove(id,'transfer');}
  async remove(id,kind){await this.init();const j=this.jobs.get(id);if(!j||this.closed||j.removing)throw Error('Unknown or busy snapshot');if(kind!==(j.status==='completed'?'model':'transfer'))throw Error('Stale snapshot removal confirmation');j.removing=true;
    try{j.ctrl?.abort();await j.task;if(kind==='transfer'&&j.status==='completed')throw Error('Stale snapshot removal confirmation');if(j.dirId){await tree(j);const entries=Object.entries(j.done).map(([name,mark])=>[path.join(j.dir,name),mark,false]);if(j.partial)entries.push([path.join(j.dir,j.partial.name),j.partial.inode,true]);if(j.receipt)entries.push([path.join(j.dir,'snapshot.json'),j.receipt,false]);
        for(const entry of entries)await owned(...entry);for(const entry of entries){await tree(j);await owned(...entry);await fs.unlink(entry[0]);}await fs.rmdir(j.dir).catch(e=>{if(e.code!=='ENOTEMPTY')throw e;});}this.jobs.delete(id);return {id,removed:true};
    }finally{delete j.removing;}
  }
  async verifiedArtifact(id,signal=new AbortController().signal){await this.init();const j=this.jobs.get(id);const eligible=()=>{signal.throwIfAborted();if(this.closed||!j||j.status!=='completed'||this.jobs.get(id)!==j||j.removing)throw Error('Expected completed snapshot');};eligible();await tree(j);await owned(path.join(j.dir,'snapshot.json'),j.receipt);
    const base=await fs.realpath(tmpdir()),dir=await fs.mkdtemp(path.join(base,'dsh-snapshot-lease-'));const entries=new Map(),dirId=inode(await stat(dir));
    const close=async()=>{const st=await stat(dir);if(!st)return;if(!st.isDirectory()||inode(st)!==dirId)throw Error('Replaced snapshot lease');await fs.chmod(dir,0o700);for(const [p,identity] of entries){if(await stat(p)){await owned(p,identity,true);await fs.unlink(p);}}await fs.rmdir(dir);};
    try{await free(this.space,dir,j.m.size);const buf=Buffer.allocUnsafe(MiB);
      for(const f of j.m.files){eligible();await tree(j);const p=path.join(j.dir,f.name),out=path.join(dir,f.name),mark=j.done[f.name];await owned(p,mark);const src=await fs.open(p,C.O_RDONLY|nofollow);let dst;
        try{const st=await src.stat({bigint:true});if(!regular(st)||stamp(st)!==mark||st.size!==BigInt(f.size))throw Error('Snapshot source changed');dst=await fs.open(out,'wx',0o600);entries.set(out,inode(await dst.stat({bigint:true})));const h=hasher(f);let n=0;
          while(n<f.size){eligible();const {bytesRead}=await src.read(buf,0,Math.min(buf.length,f.size-n),n);if(!bytesRead)throw Error('Short snapshot source');const chunk=buf.subarray(0,bytesRead);h.update(chunk);await writeAll(dst,chunk);n+=bytesRead;}
          if(h.digest('hex')!==oid(f)||stamp(await src.stat({bigint:true}))!==mark)throw Error('Snapshot digest or identity mismatch');await owned(p,mark);await dst.chmod(0o400);
        }finally{try{await dst?.close();}finally{await src.close();}}
      }
      await validateIndex(dir,j.m);await fs.chmod(dir,0o500);eligible();await tree(j);await owned(path.join(j.dir,'snapshot.json'),j.receipt);
      return {id,repo:j.m.repo,name:j.m.name,revision:j.m.revision,format:j.m.format,size:j.m.size,path:dir,close};
    }catch(e){await close();throw e;}
  }
}
async function validateIndex(dir,m){const f=m.files.find(f=>f.name==='model.safetensors.index.json');if(!f)return;const fd=await fs.open(path.join(dir,f.name),C.O_RDONLY|nofollow);try{const st=await fd.stat();if(!st.isFile()||st.size!==f.size||st.nlink!==1)throw Error('Unsafe shard index');const data=JSON.parse(await fd.readFile('utf8')),map=data.weight_map;
    if(!map||typeof map!=='object'||Array.isArray(map))throw Error('Invalid shard index');const shards=new Set(m.files.filter(f=>f.name==='model.safetensors'||shard.test(f.name)).map(f=>f.name)),refs=new Set(Object.values(map));if(refs.size!==shards.size||[...refs].some(n=>!shards.has(n)))throw Error('Unsafe or incomplete shard index');
  }finally{await fd.close();}}

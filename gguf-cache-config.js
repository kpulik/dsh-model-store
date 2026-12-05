// Metadata only. Never reads a full model or follows references to a base model.
const LIMIT=32768, positive=(n,max)=>Number.isSafeInteger(n)&&n>0&&n<=max;
const widths=[1,1,2,2,4,4,4,1,0,0,8,8,8];
function parseConfig(prefix,limitsOnly=false){
  try{
    const b=prefix.subarray(0,LIMIT);if(!Buffer.isBuffer(b)||b.length<24||b.readUInt32LE(0)!==0x46554747||![2,3].includes(b.readUInt32LE(4)))return null;
    const fields=new Map(),seen=new Set();let p=24;const count=Number(b.readBigUInt64LE(16));if(!positive(count,4096))return null;
    function take(n){if(!Number.isSafeInteger(n)||n<0||p+n>b.length)throw Error();const start=p;p+=n;return start;}
    const u32=()=>b.readUInt32LE(take(4)),u64=()=>Number(b.readBigUInt64LE(take(8)));
    const string=()=>{const n=u64(),at=take(n);return b.toString('utf8',at,at+n);};
    for(let i=0;i<count;i++){
      const key=string(),type=u32();if(key.length>256||seen.has(key))return null;seen.add(key);
      // Standard ggml writer emits architecture metadata before the tokenizer vocabulary.
      if(key==='tokenizer.ggml.tokens'&&type===9){
         const arch=fields.get('general.architecture');
         if(arch&&seen.has(arch+'.block_count')&&seen.has(arch+'.context_length')&&seen.has(arch+'.attention.head_count'))break;
         // Some writers emit a small vocabulary first. Skip its length-prefixed
         // bytes without decoding tokens, and never read beyond this prefix.
         const elem=u32(),length=u64();if(elem!==8||!Number.isSafeInteger(length)||length>(b.length-p)/8)return null;
         for(let j=0;j<length;j++)take(u64());continue;
       }
      if(type===8)fields.set(key,string());
      else if(type===9){const t=u32(),n=u64();if(!Number.isSafeInteger(n)||n<0||n>4096)return null;const values=[];for(let j=0;j<n;j++){if(t===8)string();else if(t===4||t===5)values.push(u32());else if(t===7)values.push(b[take(1)]);else if(widths[t])take(widths[t]);else return null;}fields.set(key,values);}
      else if(type===4||type===5)fields.set(key,u32());else if(widths[type])take(widths[type]);else return null;
    }
    const arch=fields.get('general.architecture');if(typeof arch!=='string'||!/^[a-z][a-z0-9_-]{0,63}$/.test(arch))return null;
    const get=k=>fields.get(arch+'.'+k),layers=get('block_count'),heads=get('attention.head_count'),kv=seen.has(arch+'.attention.head_count_kv')?get('attention.head_count_kv'):heads,hidden=get('embedding_length'),ctx=get('context_length');
    if(limitsOnly){const limits={};if(positive(ctx,2**25))limits.max_position_embeddings=ctx;if(positive(layers,1024))limits.num_hidden_layers=layers;return Object.keys(limits).length?limits:null;}
    if(!['lfm3','llama','qwen2','qwen3','qwen2moe','qwen3moe','gemma','olmo','olmo2','granite','phi3','gpt2','gptneox','bloom'].includes(arch))return null;
    if(!positive(layers,1024)||!positive(heads,1024)||!positive(hidden,131072)||!positive(ctx,2**25)||hidden%heads)return null;
    const width=k=>seen.has(arch+'.'+k)?get(k):hidden/heads;const key=width('attention.key_length'),value=width('attention.value_length');if(!positive(key,2048)||value!==key)return null;
    const out={model_type:arch,num_hidden_layers:layers,num_attention_heads:heads,hidden_size:hidden,head_dim:key,max_position_embeddings:ctx};
    if(arch!=='lfm3'){
      if(!positive(kv,heads)||heads%kv||[...seen].some(k=>k.startsWith(arch+'.')&&/sliding|swa|recurrent|shortconv|\.ssm\.|kv_lora|lat(ent|tice)|kv_shared|hybrid/.test(k)))return null;return {...out,num_key_value_heads:kv};
    }
    const pat=get('attention.sliding_window_pattern'),win=get('attention.sliding_window'),kernel=get('shortconv.l_cache');
    if(!Array.isArray(kv)||kv.length!==layers||!Array.isArray(pat)||pat.length!==layers||!positive(win,2**24)||!positive(kernel,1024))return null;
    const h=kv.find(Boolean);if(!positive(h,heads)||heads%h||kv.some(n=>n!==0&&n!==h)||pat.some((x,i)=>!(x===0||x===1&&kv[i]>0)))return null;
    const types=kv.map((v,i)=>!v?'conv':pat[i]?'sliding_attention':'full_attention');if(new Set(types).size!==3)return null;
    return {...out,num_key_value_heads:h,layer_types:types,sliding_window:win,conv_L_cache:kernel};
  }catch{return null;}
}
export const parseGGUFCacheConfig=prefix=>parseConfig(prefix);
export const parseGGUFRunConfig=prefix=>parseConfig(prefix,true);
const cache=new Map();
export async function ggufCacheConfig(selection,signal,request=fetch){
  return (await ggufArtifactConfig(selection,signal,request))?.cacheConfig ?? null;
}
export async function ggufArtifactConfig({repo,revision,name,size},signal,request=fetch){
  if(typeof repo!=='string'||repo.length>200||!/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(repo)||typeof revision!=='string'||!/^\w{40}$/.test(revision)||!/^[0-9a-f]+$/.test(revision)||typeof name!=='string'||name.length>1024||!name.toLowerCase().endsWith('.gguf')||name.split('/').some(p=>!p||p==='.'||p==='..'||/[\\:\x00-\x1f\x7f]/.test(p))||!Number.isSafeInteger(size)||size<=LIMIT)return null;
  signal?.throwIfAborted();const id=JSON.stringify([repo,revision,name,size]);if(request===fetch&&cache.has(id))return structuredClone(cache.get(id));
  const ctrl=new AbortController(),s=AbortSignal.any([ctrl.signal,AbortSignal.timeout(5000),...(signal?[signal]:[])]);
  let url=new URL(`https://huggingface.co/${repo}/resolve/${revision}/${name.split('/').map(encodeURIComponent).join('/')}`);
  try{for(let i=0;i<4;i++){
    if(url.protocol!=='https:'||url.port||url.username||url.password||!/(^|\.)(hf\.co|huggingface\.co)$/.test(url.hostname))return null;
    const r=await request(url.href,{signal:s,credentials:'omit',redirect:'manual',headers:{Range:`bytes=0-${LIMIT-1}`,'Accept-Encoding':'identity'}});
    if([301,302,303,307,308].includes(r.status)){const next=r.headers.get('location');await r.body?.cancel();if(!next)return null;url=new URL(next,url);continue;}
    if(r.status!==206||r.headers.get('content-range')!==`bytes 0-${LIMIT-1}/${size}`||r.headers.has('content-length')&&r.headers.get('content-length')!==String(LIMIT)||!r.body){await r.body?.cancel();return null;}
    const buf=Buffer.alloc(LIMIT),reader=r.body.getReader();let n=0;for(;;){const {value,done}=await reader.read();if(done)break;if(n+value.length>LIMIT){await reader.cancel();return null;}buf.set(value,n);n+=value.length;}if(n!==LIMIT)return null;const config={cacheConfig:parseGGUFCacheConfig(buf),runConfig:parseGGUFRunConfig(buf)};if((config.cacheConfig||config.runConfig)&&request===fetch){if(cache.size>=128)cache.delete(cache.keys().next().value);cache.set(id,structuredClone(config));}return config;
  }}catch{signal?.throwIfAborted();}finally{ctrl.abort();}return null;
}

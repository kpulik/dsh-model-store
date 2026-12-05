// Only public anonymous Hub routes constructed here are fetched. Markdown is
// untrusted display data; consumers must render it as text, not active HTML.
import {generationOnly,discovery,validateFilters,matches,contextLength} from './format-catalog.js';
import {details, estimate, estimateGGUF, fitLabel, hardware} from './catalog.js';
const hub = 'https://huggingface.co';
const sorts = new Map([['downloads','downloads'],['likes','likes'],['lastModified','lastModified'],['trending','trendingScore']]);
const validRepo = id => typeof id === 'string' && /^[\w][\w.-]{0,95}\/[\w][\w.-]{0,95}$/.test(id) && !id.includes('..') && !id.endsWith('.');
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const metadataLimit = 4 * 1024 * 1024, cardLimit = 64 * 1024;

async function read(path, limit, markdown = false) {
  const res = await fetch(hub + path, {redirect:'error', credentials:'omit', signal:AbortSignal.timeout(12000), headers:{Accept:markdown ? 'text/plain' : 'application/json'}});
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    if (markdown && res.status === 404) return {markdown:'', truncated:false};
    throw Error(`Hugging Face returned HTTP ${res.status}${res.status === 429 ? ' (rate limited)' : ''}.`);
  }
  const parts = [];
  let size = 0, truncated = false;
  for await (const chunk of res.body) {
    const left = limit - size;
    if (chunk.byteLength > left) {
      if (!markdown) throw Error('Hugging Face metadata is too large.');
      if (left) parts.push(chunk.subarray(0, left));
      size += left;
      truncated = true;
      break; // Cancels the reader rather than draining a large response.
    }
    parts.push(chunk);
    size += chunk.byteLength;
  }
  // For truncated UTF-8, retain only complete code points at the boundary.
  const text = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,size),{stream:truncated});
  return markdown ? {markdown:text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,''), truncated} : JSON.parse(text);
}
function row(r) {
  const item = {id:r.id, downloads:validCount(r.downloads) ? r.downloads : 0};
  if (validCount(r.likes)) item.likes = r.likes;
  if (typeof r.lastModified === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]{8,16}Z$/.test(r.lastModified) && Number.isFinite(Date.parse(r.lastModified))) item.updatedAt = r.lastModified;
  if (typeof r.pipeline_tag === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(r.pipeline_tag)) item.task = r.pipeline_tag;
  return item;
}
const visible = r => validRepo(r?.id) && !r.private && !r.gated && !r.disabled && !generationOnly(r);
// Pinned bytes, not parameter counts: GGUF quantizations in one repo may differ by orders of magnitude.
const fitCache=new Map();
async function fitSizes(repo,revision){
  const key=`${repo}@${revision}`;
  if(fitCache.has(key))return fitCache.get(key);
  const info=await details(repo,revision), variants=[];
  for(const format of ['gguf','mlx','safetensors']){
    const rows=format==='gguf'?info.files:info.snapshots.filter(v=>v.format===format&&!v.storageOnly);
    if(!rows.length)continue;
    const f=rows.reduce((a,b)=>a.size<=b.size?a:b);
    const e=format==='gguf'?await estimateGGUF(info,f,{}):estimate(f,info.config,{});
    variants.push({format,bytes:e.bytes,size:f.size});
  }
  const value={variants,config:info.config};if(fitCache.size>=180)fitCache.delete(fitCache.keys().next().value);fitCache.set(key,value);return value;
}
async function select(rows,f) {
  const items=rows.filter(visible).map(r=>({r,item:{...row(r),...discovery(r)}}));
  // Only fetch config for a requested context filter, from a validated pinned
  // commit; never follow config URLs or infer context from a repository name.
  if(f.minContext||f.maxContext){
    const pending=items.filter(({r,item})=> !item.contextLength && /^[a-f0-9]{40}$/.test(r.sha) && matches(item,{...f,minContext:undefined,maxContext:undefined}));
    await Promise.all(Array.from({length:Math.min(5,pending.length)},async()=>{
      while(pending.length){const {r,item}=pending.shift();try{const n=contextLength(await read(`/${r.id}/raw/${r.sha}/config.json`,256*1024));if(n)item.contextLength=n;}catch{/* No usable published limit. */}}
    }));
  }
  const candidates=items.filter(({item})=>matches(item,f)).slice(0,30);
  if (!f.likelyFits) return candidates.map(({item})=>item);
  const host=hardware(), hits=new Set(); let next=0, unavailable=0;
  await Promise.all(Array.from({length:Math.min(4,candidates.length)},async()=>{
    while(next<candidates.length){const {r,item}=candidates[next++];
      if(!/^[a-f0-9]{40}$/.test(r.sha))continue;
      try{const sizes=await fitSizes(r.id,r.sha);
        if(sizes.variants.some(v=>(f.format==='all'||v.format===f.format)&&fitLabel(v.bytes,v.size,host.totalBytes).label==='Likely fits'))hits.add(item);
      }catch{unavailable++;}
    }
  }));
  if(unavailable && unavailable===candidates.length)throw Error('Could not check memory estimates. Retry the search or turn off Likely fits only.');
  return candidates.map(({item})=>item).filter(item=>hits.has(item));
}
export async function search(query = '', sort = 'downloads', filters) {
  const f=filters===undefined?null:validateFilters(filters);
  if (!sorts.has(sort)) throw Error('Unknown search order.');
  if (typeof query !== 'string' || query.length > 200 || /[\x00-\x1f\x7f]/.test(query)) throw Error('Invalid model search.');
  const term = query.trim();
  if (/^https?:\/\//i.test(term)) {
    const match = /^https:\/\/huggingface\.co\/([^/?#]+\/[^/?#]+)\/?$/i.exec(term);
    if (!validRepo(match?.[1])) throw Error('Paste a Hugging Face model page URL, such as https://huggingface.co/owner/model.');
    const r = await read(`/api/models/${match[1]}`,metadataLimit);
    if(!visible(r)||r.id.toLowerCase()!==match[1].toLowerCase())return [];
    return f ? select([r],f) : Array.isArray(r.tags) && r.tags.includes('gguf') ? [row(r)] : [];
  }
  const params = new URLSearchParams({filter:'gguf',sort:sorts.get(sort),direction:'-1',limit:'30',search:term});
  if(f){
    if(f.format==='all')params.delete('filter');else params.set('filter',f.format);
    if(f.uploader)params.set('author',f.uploader);
    const range=[f.minParameters&&`min:${f.minParameters}`,f.maxParameters&&`max:${f.maxParameters}`].filter(Boolean).join(',');
    if(range)params.set('num_parameters',range);
    for(const key of ['sha','tags','gguf','safetensors','library_name'])params.append('expand',key);
  }
  for (const key of ['downloads','likes','lastModified','pipeline_tag','private','gated','disabled']) params.append('expand',key);
  const rows = await read(`/api/models?${params}`,metadataLimit);
  if (!Array.isArray(rows)) throw Error('Invalid Hugging Face search result.');
  return f ? select(rows.slice(0,30),f) : rows.slice(0,30).filter(visible).map(row);
}
export async function card(repo, revision) {
  if (!validRepo(repo)) throw Error('Expected a Hugging Face owner/model ID.');
  if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)) throw Error('Expected an immutable model revision.');
  const meta = await read(`/api/models/${repo}/revision/${revision}?expand=sha&expand=private&expand=gated&expand=disabled`,metadataLimit);
  if (!validRepo(meta?.id) || meta.id.toLowerCase() !== repo.toLowerCase() || meta.sha !== revision) throw Error('Unexpected repository or revision.');
  if (meta.private !== false || meta.gated !== false || meta.disabled !== false) throw Error('Only public, ungated repositories are supported.');
  const pinned = `${meta.id}/raw/${revision}/README.md`;
  return {repo:meta.id,revision,url:`${hub}/${meta.id}/blob/${revision}/README.md`,...await read('/'+pinned,cardLimit,true)};
}

import {generationOnly} from './format-catalog.js';
import os from 'node:os';
import {estimateHybridCache} from './kv-estimate.js';
import {ggufArtifactConfig} from './gguf-cache-config.js';
import {discovery, snapshotPlan, contextLength} from './format-catalog.js';

const hub = 'https://huggingface.co';
const GiB = 2 ** 30;
const positive = n => Number.isSafeInteger(n) && n > 0;
const validRepo = id => typeof id === 'string' && /^[\w][\w.-]{0,95}\/[\w][\w.-]{0,95}$/.test(id) && !id.includes('..') && !id.endsWith('.');
const safeBasename = name => /^[a-z0-9][a-z0-9_.-]{0,190}\.gguf$/i.test(name) && !name.includes('..') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name) && !/(?:mmproj|projector|imatrix|adapter|(?:^|[-_.])(?:lora|mtp|drafter|dspark|vocab|clip|engram|be)(?:[-_.]|$)|\d+-of-\d+)/i.test(name);
// Hub-relative only. The download manager hashes the complete name into its ID;
// no remote component becomes a writable local directory or filename.
const safeFile = name => {if(typeof name!=='string'||name.length>512)return false;const parts=name.split('/'),base=parts.pop();return parts.length<=8&&parts.every(p=>p.length<=100&&!p.endsWith('.')&&safeBasename(p+'.gguf'))&&safeBasename(base);};

const trustedLfs = f => positive(f?.size) && f.size === f.lfs?.size && typeof f.lfs?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(f.lfs.sha256);
function groupShards(siblings) {
  const groups = new Map();
  for (const f of siblings) {
    if (typeof f?.rfilename !== 'string' || f.rfilename.length > 512) continue;
    const path = f.rfilename.split('/'), m = /^(.+)-(\d{5})-of-(\d{5})\.gguf$/i.exec(path.pop());
    if (!m || !path.every(s => /^[a-z0-9][a-z0-9_.-]{0,100}$/i.test(s) && safeFile(`${s}.gguf`)) || !safeFile(`${m[1]}.gguf`)) continue;
    const k = [...path,m[1]].join('/'), idx = Number(m[2]), total = Number(m[3]);
    const group = groups.get(k) ?? {name:`${m[1]}.gguf`,size:0,parts:total,seen:new Set(),invalid:false};
    groups.set(k,group);
    if (total < 2 || total !== group.parts || idx < 1 || idx > total || group.seen.has(idx) || !trustedLfs(f) || !Number.isSafeInteger(group.size + f.size)) group.invalid = true;
    else {group.seen.add(idx); group.size += f.size;}
  }
  return [...groups.values()].filter(g => !g.invalid && g.seen.size === g.parts).map(({name,size,parts}) => ({name,size,parts})).sort((a,b) => a.size-b.size || a.name.localeCompare(b.name));
}

// Bound decompressed bytes as well as elapsed time. Do not run repository code.
async function json(path, limit = 4 * 1024 * 1024) {
  const res = await fetch(hub + path, {signal: AbortSignal.timeout(12000), redirect: 'error', headers: {Accept: 'application/json'}});
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`Hugging Face returned HTTP ${res.status}${res.status === 429 ? ' (rate limited)' : ''}.`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const part of res.body) {
    bytes += part.length;
    if (bytes > limit) throw new Error('Hugging Face metadata is too large.');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
}

export {search} from './hub-browser.js';

const dimensions = {num_hidden_layers:1024, num_attention_heads:1024, hidden_size:131072, num_key_value_heads:1024, head_dim:2048,sliding_window:2**24,conv_L_cache:65536,max_position_embeddings:2**24};
// Hub's GGUF summary is repository-level, not a promise about every file. Use
// only architecture/context hints, never its representative totalFileSize as weights.
function ggufHints(g) {
  const c = {};
  if (typeof g?.architecture === 'string' && /^[\w-]{1,64}$/.test(g.architecture)) c.model_type = g.architecture;
  if (positive(g?.context_length) && g.context_length <= dimensions.max_position_embeddings) c.max_position_embeddings = g.context_length;
  return c;
}
export function cleanConfig(value) {
  const c = value?.text_config ?? value;
  const out = {};
  for (const [k, max] of Object.entries(dimensions)) if (positive(c?.[k]) && c[k] <= max) out[k] = c[k];
  if (typeof c?.model_type === 'string' && /^[\w-]{1,64}$/.test(c.model_type)) out.model_type = c.model_type;
  // Retain bounded schedules. Never flatten mixed attention into a dense model.
  if (Array.isArray(c?.layer_types)) out.layer_types = c.layer_types.length <= 1024 && c.layer_types.every(v=>typeof v==='string' && /^[a-z_]{1,40}$/.test(v)) ? c.layer_types.slice() : [];
  return out;
}

export async function details(repo, revision) {
  if (!validRepo(repo)) throw new Error('Expected a Hugging Face owner/model ID.');
  if(revision!==undefined && (typeof revision!=='string'||!/^[a-f0-9]{40}$/.test(revision)))throw Error('Expected an immutable model revision.');
  const d = await json(`/api/models/${repo}${revision?'/revision/'+revision:''}?blobs=true`);
  if(revision && d?.sha!==revision)throw Error('Unexpected model revision.');
  if (!validRepo(d?.id) || d.id.toLowerCase() !== repo.toLowerCase() || typeof d.sha !== 'string' || !/^[a-f0-9]{40}$/.test(d.sha) || !Array.isArray(d.siblings)) throw new Error('Invalid model revision or file listing.');
  if (d.private || d.gated || d.disabled) throw new Error('Only public, ungated repositories are supported.');
  if(generationOnly(d))throw Error('Image and video generation models are not supported.');
  const files = d.siblings.filter(f => safeFile(f?.rfilename) && trustedLfs(f)).map(f => ({name:f.rfilename, size:f.size, sha256:f.lfs.sha256})).sort((a,b) => a.size-b.size || a.name.localeCompare(b.name));
  const sharded = groupShards(d.siblings);
  const info=discovery(d), snapshots=snapshotPlan(d.id,d.sha,d.siblings,info);
  if((files.length || sharded.length) && !info.formats.includes('gguf'))info.formats.push('gguf');
  for(const s of snapshots)if(!info.formats.includes(s.format))info.formats.push(s.format);
  let config = cleanConfig(d.config);
  const base = Array.isArray(d.cardData?.base_model) ? (d.cardData.base_model.length === 1 && d.cardData.base_model[0]) : d.cardData?.base_model;
  const paths = [d.siblings.some(f => f?.rfilename === 'config.json') && `${repo}/raw/${d.sha}/config.json`, validRepo(base) && `${base}/raw/main/config.json`];
  for (const path of paths) {
    if ((!files.length && !sharded.length && !snapshots.length) || !path || (config.model_type && config.num_hidden_layers && config.num_attention_heads && config.num_key_value_heads && (config.head_dim || config.hidden_size))) continue;
    // Base-model metadata is an optional hint, never an artifact download authority.
    try {
      const hint = cleanConfig(await json(`/${path}`, 256 * 1024));
      if (!config.model_type || !hint.model_type || config.model_type === hint.model_type) config = {...hint,...config};
    } catch { /* Missing/gated/malformed configs do not prevent downloading. */ }
  }
  config = {...ggufHints(d.gguf), ...config};
  const context=contextLength(config);if(context)info.contextLength=context;
  return {repo:d.id, revision:d.sha, files, sharded, config,...info,snapshots};
}

export function hardware() {
  const platform = os.platform(), arch = os.arch();
  return {platform, arch, cpu:os.cpus()[0]?.model || arch, totalBytes:os.totalmem(), freeBytes:os.freemem(), unified:platform === 'darwin' && arch === 'arm64'};
}

export function fitLabel(bytes,weights,total){
  const budgetBytes = positive(total) ? Math.floor(Math.max(0,total - Math.max(2 * GiB,total * 0.2))) : null;
  const label = budgetBytes===null?'Uncertain':(bytes??weights)>budgetBytes?'Exceeds budget':bytes===null?'Uncertain':bytes>budgetBytes*0.8?'Tight fit':'Likely fits';
  return {budgetBytes,label};
}

export function estimate(file, config, machine, context = 4096) {
  if (!positive(file?.size) || !positive(context) || context > 2 ** 20) throw new Error('Invalid file size or context length.');
  const c = cleanConfig(config);
  const width = c.head_dim || c.hidden_size / c.num_attention_heads;
  const gguf = !file.format || file.format==='gguf';
  // Llama.cpp's sliding cache and recurrent state allocation differ from tensor backends.
  const hybrid = gguf ? estimateHybridCache(c,context) : null;
  // MoE feed-forward experts don't change KV rows when attention itself is uniform.
  const uniform = /^(?:llama|mistral|qwen2(?:_?moe)?|qwen3(?:_?moe)?|smollm3|gemma|olmo|olmo2|granite|phi3|bloom|gptneox|gpt2)$/.test(c.model_type) && !c.sliding_window &&
    (!c.layer_types || (c.layer_types.length===c.num_hidden_layers && c.layer_types.every(t=>t==='full_attention'))) &&
    positive(width) && width <= 2048 && c.num_hidden_layers && c.num_key_value_heads && c.num_key_value_heads <= c.num_attention_heads;
  const base = Math.ceil(file.size * 1.08 + 0.5 * GiB);
  const cache = hybrid?.bytes ?? (uniform ? 4 * (gguf?Math.ceil(context/256)*256:context) * c.num_hidden_layers * c.num_key_value_heads * width : null);
  const bytes = cache===null ? null : base + cache;
  const {budgetBytes,label}=fitLabel(bytes,file.size,machine?.totalBytes);
  const overContext = c.max_position_embeddings && context > c.max_position_embeddings;
  const method = hybrid ? `FP16 KV cache: ${hybrid.fullLayers} full and ${hybrid.slidingLayers} sliding attention layers, plus state for ${hybrid.convLayers} short-convolution layers` : uniform ? 'FP16 key and value cache, uniform attention' : 'Unknown cache allocation: missing or unsupported architecture metadata. Weight size does not determine cache size';
  const note = `${method}. ${context} tokens, one slot. Runtime overhead is approximate. ${machine?.unified ? 'Unified memory' : 'System RAM only, not GPU VRAM'}. Reserves 20% (at least 2 GiB) for OS/apps; current memory pressure may change fit.${overContext ? ` Requested context exceeds the reported ${c.max_position_embeddings}-token model context; fit is memory only.` : ''}`;
  return {bytes,label,note,breakdown:{weights:file.size,runtimeOverhead:base-file.size,contextAllowance:cache},...(hybrid&&{cacheDetails:hybrid}),basis:bytes===null?'unknown':'architecture',provisional:bytes===null,budgetBytes,context,slots:1};
}

// Only the selected GGUF (or shortest downloadable candidate during fit search)
// needs a header probe. Do not share another quantization's physical layer map.
export async function estimateGGUF(entry,file,machine,context=4096){
  const config=await ggufArtifactConfig({repo:entry.repo,revision:entry.revision,name:file.name,size:file.size});
  // Missing/unsupported file metadata must not fall back to the repository's
  // base model: conversions, looped models and subfolders may have different
  // layouts. A reported context limit remains a display hint, not cache proof.
  const modelContextLimit=config?.runConfig?.max_position_embeddings;
  return {...estimate(file,config?.cacheConfig ?? config?.runConfig ?? {max_position_embeddings:entry.config?.max_position_embeddings},machine,context),...(modelContextLimit&&{modelContextLimit})};
}

import os from 'node:os';

const hub = 'https://huggingface.co';
const GiB = 2 ** 30;
const positive = n => Number.isSafeInteger(n) && n > 0;
const validRepo = id => typeof id === 'string' && /^[\w][\w.-]{0,95}\/[\w][\w.-]{0,95}$/.test(id) && !id.includes('..') && !id.endsWith('.');
const safeFile = name => typeof name === 'string' && /^[a-z0-9][a-z0-9_.-]{0,190}\.gguf$/i.test(name) && !name.includes('..') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name) && !/(?:mmproj|projector|imatrix|adapter|(?:^|[-_.])(?:lora|mtp|drafter|vocab|clip|engram|be)(?:[-_.]|$)|\d+-of-\d+)/i.test(name);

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

const dimensions = {num_hidden_layers:1024, num_attention_heads:1024, hidden_size:131072, num_key_value_heads:1024, head_dim:2048,max_position_embeddings:2**24};
// Hub's GGUF summary is repository-level, not a promise about every file. Use
// only architecture/context hints, never its representative totalFileSize as weights.
function ggufHints(g) {
  const c = {};
  if (typeof g?.architecture === 'string' && /^[\w-]{1,64}$/.test(g.architecture)) c.model_type = g.architecture;
  if (positive(g?.context_length) && g.context_length <= dimensions.max_position_embeddings) c.max_position_embeddings = g.context_length;
  return c;
}
function cleanConfig(value) {
  const c = value?.text_config ?? value;
  const out = {};
  for (const [k, max] of Object.entries(dimensions)) if (positive(c?.[k]) && c[k] <= max) out[k] = c[k];
  if (typeof c?.model_type === 'string' && /^[\w-]{1,64}$/.test(c.model_type)) out.model_type = c.model_type;
  return out;
}

export async function details(repo) {
  if (!validRepo(repo)) throw new Error('Expected a Hugging Face owner/model ID.');
  const d = await json(`/api/models/${repo}?blobs=true`);
  if (!validRepo(d?.id) || d.id.toLowerCase() !== repo.toLowerCase() || typeof d.sha !== 'string' || !/^[a-f0-9]{40}$/.test(d.sha) || !Array.isArray(d.siblings)) throw new Error('Invalid model revision or file listing.');
  if (d.private || d.gated || d.disabled) throw new Error('Only public, ungated repositories are supported.');
  const files = d.siblings.filter(f => safeFile(f?.rfilename) && trustedLfs(f)).map(f => ({name:f.rfilename, size:f.size, sha256:f.lfs.sha256})).sort((a,b) => a.size-b.size || a.name.localeCompare(b.name));
  const sharded = groupShards(d.siblings);
  let config = cleanConfig(d.config);
  const base = Array.isArray(d.cardData?.base_model) ? (d.cardData.base_model.length === 1 && d.cardData.base_model[0]) : d.cardData?.base_model;
  const paths = [d.siblings.some(f => f?.rfilename === 'config.json') && `${repo}/raw/${d.sha}/config.json`, validRepo(base) && `${base}/raw/main/config.json`];
  for (const path of paths) {
    if ((!files.length && !sharded.length) || !path || (config.model_type && config.num_hidden_layers && config.num_attention_heads && config.num_key_value_heads && (config.head_dim || config.hidden_size))) continue;
    // Base-model metadata is an optional hint, never an artifact download authority.
    try {
      const hint = cleanConfig(await json(`/${path}`, 256 * 1024));
      if (!config.model_type || !hint.model_type || config.model_type === hint.model_type) config = {...hint,...config};
    } catch { /* Missing/gated/malformed configs do not prevent downloading. */ }
  }
  config = {...ggufHints(d.gguf), ...config};
  return {repo:d.id, revision:d.sha, files, sharded, config};
}

export function hardware() {
  const platform = os.platform(), arch = os.arch();
  return {platform, arch, cpu:os.cpus()[0]?.model || arch, totalBytes:os.totalmem(), freeBytes:os.freemem(), unified:platform === 'darwin' && arch === 'arm64'};
}

export function estimate(file, config, machine, context = 4096) {
  if (!positive(file?.size) || !positive(context) || context > 2 ** 20) throw new Error('Invalid file size or context length.');
  const c = cleanConfig(config);
  const width = c.head_dim || c.hidden_size / c.num_attention_heads;
  // Only model common uniform-attention layouts; never assume an unknown model uses GQA.
  const known = /^(?:llama|mistral|qwen2|qwen3|smollm3)$/.test(c.model_type) && positive(width) && width <= 2048 && c.num_hidden_layers && c.num_key_value_heads && c.num_key_value_heads <= c.num_attention_heads;
  // For missing/hybrid layouts this is a planning allowance, NOT a KV formula or
  // upper bound. Only offer a provisional positive result with substantial slack.
  const base = Math.ceil(file.size * 1.08 + 0.5 * GiB);
  const cache = known ? 4 * context * c.num_hidden_layers * c.num_key_value_heads * width : Math.ceil(Math.max(0.25 * GiB, file.size * 0.25) * context / 4096);
  const bytes = base + cache;
  const total = machine?.totalBytes;
  const budgetBytes = positive(total) ? Math.floor(Math.max(0,total - Math.max(2 * GiB,total * 0.2))) : null;
  const overContext = c.max_position_embeddings && context > c.max_position_embeddings;
  let label = 'Uncertain';
  if (budgetBytes !== null) {
    if ((known ? bytes : base) > budgetBytes) label = 'Exceeds budget';
    else if (known) label = bytes > budgetBytes * 0.8 ? 'Tight fit' : 'Likely fits';
    else if (bytes <= budgetBytes * 0.6 && context <= 32768) label = 'Likely fits';
  }
  const method = known ? `Single sequence, FP16 KV cache at ${context} tokens` : `Provisional, size-based: ${c.model_type || 'unknown'} cache layout not modeled; includes a rough context allowance at ${context} tokens, not a calculated KV cache`;
  const note = `${method}; includes approximate runtime overhead. ${machine?.unified ? 'Unified memory' : 'System RAM only, not GPU VRAM'}. Reserves 20% (at least 2 GiB) for OS/apps; current memory pressure may change fit.${overContext ? ` Requested context exceeds the reported ${c.max_position_embeddings}-token model context; fit is memory only.` : ''}`;
  return {bytes,label,note,basis:known ? 'architecture' : 'size',provisional:!known,budgetBytes,context};
}

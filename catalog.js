import os from 'node:os';

const hub = 'https://huggingface.co';
const GiB = 2 ** 30;
const positive = n => Number.isSafeInteger(n) && n > 0;
const validRepo = id => typeof id === 'string' && /^[\w][\w.-]{0,95}\/[\w][\w.-]{0,95}$/.test(id) && !id.includes('..') && !id.endsWith('.');
const safeFile = name => typeof name === 'string' && /^[a-z0-9][a-z0-9_.-]{0,190}\.gguf$/i.test(name) && !name.includes('..') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name) && !/(?:mmproj|projector|imatrix|adapter|(?:^|[-_.])(?:lora|mtp|drafter|vocab|clip|engram|be)(?:[-_.]|$)|\d+-of-\d+)/i.test(name);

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

export async function search(query = '', sort = 'downloads') {
  if (!['downloads','likes','lastModified'].includes(sort)) throw new Error('Unknown search order.');
  if (typeof query !== 'string' || query.length > 200 || /[\x00-\x1f]/.test(query)) throw new Error('Invalid model search.');
  const term = query.trim();
  if (/^https?:\/\//i.test(term)) {
    // Treat a model-card URL as a selector, never a fetch destination. Refuse file,
    // revision and query URLs rather than silently resolving them to another artifact.
    const match = /^https:\/\/huggingface\.co\/([^/?#]+\/[^/?#]+)\/?$/i.exec(term);
    if (!validRepo(match?.[1])) throw new Error('Paste a Hugging Face model page URL, such as https://huggingface.co/owner/model.');
    const exact = await json(`/api/models/${match[1]}`);
    if (!validRepo(exact?.id) || exact.id.toLowerCase() !== match[1].toLowerCase() || exact.private || exact.gated || exact.disabled || !exact.tags?.includes('gguf')) return [];
    return [{id:exact.id, downloads:positive(exact.downloads) ? exact.downloads : 0}];
  }
  const params = new URLSearchParams({filter:'gguf', sort, direction:'-1', limit:'30', search:term});
  const rows = await json(`/api/models?${params}`);
  if (!Array.isArray(rows)) throw new Error('Invalid Hugging Face search result.');
  return rows.slice(0, 30).filter(r => validRepo(r?.id) && !r.private && !r.gated && !r.disabled).map(r => ({id:r.id, downloads:positive(r.downloads) ? r.downloads : 0}));
}

const dimensions = {num_hidden_layers:1024, num_attention_heads:1024, hidden_size:131072, num_key_value_heads:1024, head_dim:2048};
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
  const files = d.siblings.filter(f => safeFile(f?.rfilename) && positive(f.size) && f.size === f.lfs?.size && typeof f.lfs?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(f.lfs.sha256)).map(f => ({name:f.rfilename, size:f.size, sha256:f.lfs.sha256})).sort((a,b) => a.size-b.size || a.name.localeCompare(b.name));
  let config = cleanConfig(d.config);
  const base = Array.isArray(d.cardData?.base_model) ? (d.cardData.base_model.length === 1 && d.cardData.base_model[0]) : d.cardData?.base_model;
  const path = d.siblings.some(f => f?.rfilename === 'config.json') ? `${repo}/raw/${d.sha}/config.json` : validRepo(base) ? `${base}/raw/main/config.json` : null;
  if (files.length && path && !config.num_hidden_layers) {
    // Base-model metadata is an optional hint, never an artifact download authority.
    try { config = cleanConfig(await json(`/${path}`, 256 * 1024)); } catch { /* Missing/gated/malformed configs do not prevent downloading. */ }
  }
  return {repo:d.id, revision:d.sha, files, config};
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
  const kv = known ? 4 * context * c.num_hidden_layers * c.num_key_value_heads * width : 0;
  const bytes = Math.ceil(file.size * 1.08 + 0.5 * GiB + kv);
  const total = machine?.totalBytes;
  const budget = positive(total) ? Math.max(0,total - Math.max(2 * GiB,total * 0.2)) : null;
  const label = budget !== null && bytes > budget ? 'Exceeds budget' : !known || budget === null ? 'Uncertain' : bytes > budget * 0.8 ? 'Tight fit' : 'Likely fits';
  const note = `${known ? `Single sequence, FP16 KV cache at ${context} tokens` : 'Partial estimate: missing or unsupported architecture; context cache excluded'}; includes approximate runtime overhead. ${machine?.unified ? 'Unified memory' : 'System RAM only, not GPU VRAM'}. Reserves 20% (at least 2 GiB) for OS/apps; current memory pressure may change fit.`;
  return {bytes,label,note};
}

// Only public anonymous Hub routes constructed here are fetched. Markdown is
// untrusted display data; consumers must render it as text, not active HTML.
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
const visible = r => validRepo(r?.id) && !r.private && !r.gated && !r.disabled;
export async function search(query = '', sort = 'downloads') {
  if (!sorts.has(sort)) throw Error('Unknown search order.');
  if (typeof query !== 'string' || query.length > 200 || /[\x00-\x1f\x7f]/.test(query)) throw Error('Invalid model search.');
  const term = query.trim();
  if (/^https?:\/\//i.test(term)) {
    const match = /^https:\/\/huggingface\.co\/([^/?#]+\/[^/?#]+)\/?$/i.exec(term);
    if (!validRepo(match?.[1])) throw Error('Paste a Hugging Face model page URL, such as https://huggingface.co/owner/model.');
    const r = await read(`/api/models/${match[1]}`,metadataLimit);
    return visible(r) && r.id.toLowerCase() === match[1].toLowerCase() && Array.isArray(r.tags) && r.tags.includes('gguf') ? [row(r)] : [];
  }
  const params = new URLSearchParams({filter:'gguf',sort:sorts.get(sort),direction:'-1',limit:'30',search:term});
  for (const key of ['downloads','likes','lastModified','pipeline_tag','private','gated','disabled']) params.append('expand',key);
  const rows = await read(`/api/models?${params}`,metadataLimit);
  if (!Array.isArray(rows)) throw Error('Invalid Hugging Face search result.');
  return rows.slice(0,30).filter(visible).map(row);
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

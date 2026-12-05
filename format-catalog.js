// Hub tags describe a repository, not runtime compatibility. A downloadable
// snapshot requires a separate, complete materialization plan at one commit.
const positive = n => Number.isSafeInteger(n) && n > 0;
const caps = new Set(['text','vision','audio','embedding','reasoning','tools']);
const formats = new Set(['all','mlx','safetensors','gguf']);
const contextFields = ['max_position_embeddings','n_positions','max_seq_len','seq_length','max_seq_length','max_sequence_length','n_ctx','context_length','model_max_length'];
export function contextLength(c) {
  for (const node of [c?.text_config,c?.llm_config,c?.language_config,c,c?.tokenizer_config]) {
    for (const k of contextFields) if (positive(node?.[k]) && node[k] <= 2**24) return node[k];
  }
}
export function discovery(r) {
  const tags = new Set((Array.isArray(r.tags) ? r.tags : []).filter(s=>typeof s==='string').map(s=>s.toLowerCase()));
  const fs=[], capabilities=[];
  const mlx = r.library_name==='mlx' || (tags.has('mlx') && (!r.library_name || /^mlx-community\//i.test(r.id) || tags.has('mlx-my-repo') || /[-_.]mlx$/i.test(r.id)));
  if (r.gguf || (tags.has('gguf') && r.library_name!=='diffusers')) fs.push('gguf');
  if (mlx) fs.push('mlx');
  else if (r.safetensors || tags.has('safetensors')) fs.push('safetensors');
  const task = r.pipeline_tag; if (typeof task==='string') tags.add(task);
  const advertised=(...names)=>names.some(n=>tags.has(n));
  if(advertised('text-generation','text2text-generation','conversational','image-text-to-text','audio-text-to-text','any-to-any')) capabilities.push('text');
  if(advertised('image-text-to-text','visual-question-answering','image-to-text','image-classification','vision','vision-language')) capabilities.push('vision');
  if(advertised('audio-text-to-text','text-to-audio','text-to-speech','automatic-speech-recognition','audio-classification','audio-to-audio','audio')) capabilities.push('audio');
  if(advertised('sentence-similarity','feature-extraction','sentence-transformers','text-embeddings-inference')) capabilities.push('embedding');
  if(advertised('reasoning','thinking')) capabilities.push('reasoning');
  if(advertised('tool-calling','function-calling','tool-use')) capabilities.push('tools');
  if(advertised('text-to-image','image-to-image')) capabilities.push('image-gen');
  if(advertised('text-to-video','image-to-video','video-to-video')) capabilities.push('video-gen');
  const parameters=r.safetensors?.total ?? r.gguf?.total, context=contextLength(r.gguf) ?? contextLength(r.config);
  return {formats:fs,capabilities,...(positive(parameters) && {parameters}),...(context && {contextLength:context})};
}
export function generationOnly(r){const c=discovery(r).capabilities;return c.some(x=>x.endsWith('-gen'))&&!c.some(x=>!x.endsWith('-gen'));}
export function validateFilters(f={}) {
  if(!f || typeof f!=='object'||Array.isArray(f)) throw Error('Invalid model search filters.');
  for(const k of Object.keys(f)) if (!['format','capability','minParameters','maxParameters','minContext','maxContext','uploader','likelyFits'].includes(k)) throw Error('Unknown model search filter.');
  const out={...f,format:f.format??'all'};
  if(!formats.has(out.format) || (f.capability!==undefined&&!caps.has(f.capability)))throw Error('Unknown model format or capability.');
  if(f.likelyFits!==undefined&&typeof f.likelyFits!=='boolean')throw Error('Expected a boolean likelyFits filter.');
  if(f.uploader!==undefined && (typeof f.uploader!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(f.uploader)))throw Error('Expected a Hugging Face uploader name.');
  for(const [a,b] of [['minParameters','maxParameters'],['minContext','maxContext']]) {
    if((a in f && !positive(f[a])) || (b in f && !positive(f[b])) || f[a]>f[b])throw Error('Invalid model filter range.');
  }
  return out;
}
export function matches(row,f){
  return row.formats.length>0 && (f.format==='all'||row.formats.includes(f.format)) && (!f.uploader||row.id.split('/')[0].toLowerCase()===f.uploader.toLowerCase()) && (!f.capability||row.capabilities.includes(f.capability)) &&
    (!f.minParameters||row.parameters>=f.minParameters) && (!f.maxParameters||row.parameters<=f.maxParameters) && (!f.minContext||row.contextLength>=f.minContext) && (!f.maxContext||row.contextLength<=f.maxContext);
}
const sidecars=new Set(['config.json','preprocessor_config.json','processor_config.json','video_preprocessor_config.json','tiktoken.model','generation_config.json','tokenizer.json','tokenizer_config.json','special_tokens_map.json','added_tokens.json','tokenizer.model','vocab.json','vocab.txt','merges.txt','chat_template.jinja','model.safetensors.index.json']);
const shard=/^model-(\d{5})-of-(\d{5})\.safetensors$/;
export function snapshotPlan(repo,revision,siblings,meta) {
  const files=[], names=new Set(), parts=[];let size=0,sideBytes=0;
  for(const f of siblings){
    const name=f?.rfilename;
    if(typeof name!=='string')continue;
    const part=shard.exec(name),weight=part || name==='model.safetensors';
    if(!weight && !sidecars.has(name))continue;
    if(names.has(name)||!positive(f.size)||files.length>=256)return [];
    names.add(name);const file={name,size:f.size};
    if(f.lfs){if(f.size!==f.lfs.size||typeof f.lfs.sha256!=='string'||!/^[0-9a-f]{64}$/.test(f.lfs.sha256))return [];file.sha256=f.lfs.sha256;}
    else {if(weight||typeof f.blobId!=='string'||!/^[0-9a-f]{40}$/.test(f.blobId))return [];file.blobId=f.blobId;}
    if(part)parts.push([+part[1],+part[2]]);
    if(!weight && (f.size>64*2**20 || (sideBytes+=f.size)>128*2**20))return [];
    size+=f.size;if(!Number.isSafeInteger(size))return [];files.push(file);
  }
  if(!names.has('config.json')||!(names.has('tokenizer.json')||names.has('tokenizer.model')||(names.has('tiktoken.model')&&names.has('tokenizer_config.json'))||(names.has('vocab.json')&&names.has('merges.txt'))))return [];
  if(parts.length){if(names.has('model.safetensors')||parts.length<2||!names.has('model.safetensors.index.json')||parts.some(([i,n])=>n!==parts.length||i<1||i>n))return [];}
  else if(!names.has('model.safetensors'))return [];
  files.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const format=meta.formats.includes('mlx')?'mlx':'safetensors';
  return [{repo,revision,format,name:format==='mlx'?'MLX snapshot':'Safetensors snapshot',folder:'',size,fileCount:files.length,...(!names.has('tokenizer.json')&&{storageOnly:true,operations:[]}),files}];
}

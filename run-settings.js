import {supportsReasoningMode} from './reasoning-mode.js';
import os from 'node:os';
const fields = [
  ['contextLength','Context length',128,32768,4096], ['maxTokens','Maximum reply tokens',1,4096,256],
  ['temperature','Temperature',0,2,0.7,'number'], ['topP','Top P',0.01,1,0.95,'number'],
  ['topK','Top K (0 = disabled)',0,256,40], ['gpuLayers','GPU layers (-1 = automatic)',-1,256,-1],
  ['threads','CPU threads (0 = automatic)',0,64,0],
];
const dim=(v,limit)=>Number.isSafeInteger(v)&&v>0&&v<=limit;
export function runSettingsFields(format,job) {
  const model=job?.runConfig??job?.cacheConfig;
  if (!['gguf','mlx','safetensors'].includes(format)) throw Error('Unsupported model format.');
  const ctx=dim(model?.max_position_embeddings,2**25)?Math.min(2**20,model.max_position_embeddings):32768;
  // A one-token context cannot hold both a prompt and an output token.
  if(ctx<2)throw Error('Model context is too small for local chat.');
  const limits={contextLength:ctx,maxTokens:Math.min(4096,ctx-1)};
  if(dim(model?.num_hidden_layers,1024))limits.gpuLayers=model.num_hidden_layers;
  if(job)limits.threads=Math.min(64,os.availableParallelism());
  const defs=(format === 'gguf' ? fields : fields.slice(0,5)).map(([key,label,min,max,value,type='integer'])=>{max=limits[key]??max;return {key,label,min:Math.min(min,max),max,default:Math.min(value,key==='maxTokens'?Math.max(1,Math.floor(ctx/2)):max,max),type};});
  if(job&&supportsReasoningMode(job))defs.push({key:'reasoningMode',type:'enum',label:'Reasoning mode',options:['auto','think','no-think'],default:'auto'});
  return defs;
}
export function validateRunSettings(format, settings={},model) {
  const defs = runSettingsFields(format,model);
  if (!settings || typeof settings !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(settings)) || Object.keys(settings).some(k=>!defs.some(f=>f.key===k))) throw Error('Unknown run setting for this format.');
  const result={}; for (const f of defs) {
    const v=Object.hasOwn(settings,f.key)?settings[f.key]:f.default;
    if(f.type==='enum'){if(!f.options.includes(v))throw Error(`Invalid ${f.label}.`);result[f.key]=v;continue;}
    if (!Number.isFinite(v) || (f.type==='integer' && !Number.isInteger(v)) || v<f.min || v>f.max) throw Error(`Invalid ${f.label}: expected ${f.min} through ${f.max}.`);
    result[f.key]=v;
  }
  if(result.maxTokens>=result.contextLength) throw Error('Maximum reply tokens must be less than context length.');
  return Object.freeze(result);
}

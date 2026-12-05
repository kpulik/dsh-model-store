const fields = [
  ['contextLength','Context length',128,32768,4096], ['maxTokens','Maximum reply tokens',1,4096,256],
  ['temperature','Temperature',0,2,0.7,'number'], ['topP','Top P',0.01,1,0.95,'number'],
  ['topK','Top K (0 = disabled)',0,256,40], ['gpuLayers','GPU layers (-1 = automatic)',-1,256,-1],
  ['threads','CPU threads (0 = automatic)',0,64,0],
];
export function runSettingsFields(format) {
  if (!['gguf','mlx','safetensors'].includes(format)) throw Error('Unsupported model format.');
  return (format === 'gguf' ? fields : fields.slice(0,5)).map(([key,label,min,max,value,type='integer']) => ({key,label,min,max,default:value,type}));
}
export function validateRunSettings(format, settings={}) {
  const defs = runSettingsFields(format);
  if (!settings || typeof settings !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(settings)) || Object.keys(settings).some(k=>!defs.some(f=>f.key===k))) throw Error('Unknown run setting for this format.');
  const result={}; for (const f of defs) {
    const v=Object.hasOwn(settings,f.key)?settings[f.key]:f.default;
    if (!Number.isFinite(v) || (f.type==='integer' && !Number.isInteger(v)) || v<f.min || v>f.max) throw Error(`Invalid ${f.label}: expected ${f.min} through ${f.max}.`);
    result[f.key]=v;
  }
  if(result.maxTokens>=result.contextLength) throw Error('Maximum reply tokens must be less than context length.');
  return Object.freeze(result);
}

// Inspect only a bounded prefix for UI routing; full verification still precedes inference.
export function ggufActions(b){
  if(b.length<24||b.toString('ascii',0,4)!=='GGUF'||![2,3].includes(b.readUInt32LE(4)))return;
  let at=24,arch,pool;const widths=[1,1,2,2,4,4,4,1,0,0,8,8,8];
  function take(n){if(!Number.isSafeInteger(n)||n<0||at+n>b.length)throw Error();let a=at;at+=n;return a;}
  const u32=()=>b.readUInt32LE(take(4)),u64=()=>Number(b.readBigUInt64LE(take(8)));
  function str(want){const n=u64(),p=take(n);return want&&n<256?b.toString('utf8',p,p+n):'';}
  try{for(let i=0,n=Math.min(Number(b.readBigUInt64LE(16)),4096);i<n;i++){
    const key=str(true),t=u32();if(t===8){const s=str(key==='general.architecture');if(s)arch=s;}
    else if(t===9){const e=u32(),n=u64();if(e===8){if(n>4096)break;for(let j=0;j<n;j++)str(false);}else if(widths[e])take(n*widths[e]);else break;}
    else if(widths[t]){const p=take(widths[t]);if(key===arch+'.pooling_type'&&t===4)pool=b.readUInt32LE(p);}else break;
  }}catch{/* Large tokenizer tables are normal. */}
  if(!arch)return; if(/^(?:clip|stable-diffusion|flux)$/.test(arch))return [];
  if(pool===4)return []; // Rank scores are not sentence embeddings.
  if([1,2,3].includes(pool)||/^(?:bert|nomic-bert|nomic-bert-moe|jina-bert-v2|modern-bert)$/.test(arch))return ['embed'];
  return ['chat'];
}

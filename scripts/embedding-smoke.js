// A real, capped sentence embedding GGUF; no chat, profile, or network service.
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,basename,dirname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {details} from '../catalog.js';
import {Downloads} from '../downloads.js';
import {embedGGUF} from '../embeddings.js';
const repo='mradermacher/stsb-bert-tiny-safetensors-GGUF',revision='acfaa318c1b0592fd9737a1f8146f697ca96e8d6';
const {files}=await details(repo,revision),file=files.find(f=>f.name==='stsb-bert-tiny-safetensors.Q2_K.gguf');
assert.ok(file && file.size===5262752 && file.sha256==='981019b027692817b78f22a5e50a75ebc44188d0a54dcbb527c88afdb9964bb8');
const base=await realpath(tmpdir()),root=await mkdtemp(join(base,'dsh-embedding-smoke-')),store=new Downloads(root);
try {
  const {id}=await store.start({repo,revision,...file}),signal=AbortSignal.timeout(120000);
  for(;;){const j=(await store.list()).find(j=>j.id===id);if(j.status==='completed')break;if(['error','paused'].includes(j.status))throw Error(j.error||j.status);await delay(100,undefined,{signal});}
  const embed=async t=>embedGGUF(await store.verifiedArtifact(id,signal),t,signal);
  const a=await embed('A dog plays with a ball.'),b=await embed('Winter snow covers the forest.');
  assert.equal(a.id,id);assert.equal(a.dimensions,128);assert.equal(b.dimensions,a.dimensions);
  for(const {embedding:v} of [a,b])assert.ok(Math.abs(Math.hypot(...v)-1)<0.005);
  assert.notDeepEqual(a.embedding,b.embedding);await store.remove(id,'model');assert.deepEqual(await store.list(),[]);
  console.log(JSON.stringify({repo,revision,size:file.size,dimensions:a.dimensions,distinct:true,removed:true}));
} finally {try{await store.close();}finally{const p=await realpath(root);assert.ok(p===root&&dirname(p)===base&&basename(p).startsWith('dsh-embedding-smoke-'));await rm(p,{recursive:true});}}

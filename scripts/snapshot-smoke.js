// Real public Hub fixtures. Each pinned data-only snapshot is below 20 MB.
// Requires the requested inference backends already installed. No profile changes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {details} from '../catalog.js';
import {SnapshotDownloads} from '../snapshot-downloads.js';
import {LocalRuntime} from '../local-runtime.js';
import {temporaryCompletion} from '../local-provider.js';

const fixtures=[
  {repo:'hf-internal-testing/tiny-random-LlamaForCausalLM',revision:'9fb191250dd56d0ba7ec9785a025ed29c03d5998',format:'safetensors',size:6477074},
  {repo:'minpeter/webtext-8k-micro-250801-mlx-4Bit',revision:'175fd7902dcc498db6ee311548b69bf30d0808a2',format:'mlx',size:13771106},
];
const args=process.argv.slice(2);assert.ok(args.every(a=>fixtures.some(f=>f.format===a)),'Use mlx or safetensors, or no arguments for both');
for(const fixture of fixtures.filter(f=>!args.length||args.includes(f.format))){
  const {repo,revision,format,size}=fixture;
  const base=await realpath(tmpdir()),root=await mkdtemp(join(base,'dsh-snapshot-smoke-'));
  let store=new SnapshotDownloads(root);const runtime=new LocalRuntime(),signal=AbortSignal.timeout(180000);
  try {
    const info=await details(repo,revision),manifest=info.snapshots.find(s=>s.format===format);
    assert.ok(manifest,`No ${format} manifest for ${repo}`);assert.equal(manifest.size,size);
    assert.ok(size<20_000_000);assert.equal(manifest.files.reduce((n,f)=>n+f.size,0),size);
    const {id}=await store.start(manifest);
    for(;;){const j=(await store.list()).find(j=>j.id===id);if(j.status==='completed')break;
      if(['error','paused'].includes(j.status))throw Error(j.error||j.status);await delay(100,undefined,{signal});}
    await store.close();store=new SnapshotDownloads(root);assert.equal((await store.list())[0]?.status,'completed');
    const lease=await store.verifiedArtifact(id,signal);
    try {for(const f of manifest.files){
      const bytes=await readFile(join(lease.path,f.name));assert.equal(bytes.length,f.size);
      const hash=createHash(f.sha256?'sha256':'sha1');if(!f.sha256)hash.update(`blob ${f.size}\0`);
      assert.equal(hash.update(bytes).digest('hex'),f.sha256||f.blobId);
    }} catch(e){await lease.close();throw e;}
    await runtime.start(lease,{temperature:0,maxTokens:16,contextLength:256});assert.equal(runtime.status().format,format);
    const reply=await temporaryCompletion(runtime,id,[{role:'user',content:'Once upon a time,'}],signal);assert.ok(reply.trim());
    await runtime.stop();assert.equal(runtime.status().status,'stopped');await store.remove(id,'model');
    await store.close();store=new SnapshotDownloads(root);assert.deepEqual(await store.list(),[]);
    console.log(JSON.stringify({format,repo,revision,size,files:manifest.files.length,reply,removed:true}));
  } finally {
    try {await runtime.close();} finally {try {await store.close();} finally {
      const p=await realpath(root);assert.ok(p===root&&dirname(p)===base&&basename(p).startsWith('dsh-snapshot-smoke-'));await rm(p,{recursive:true});
    }}
  }
}

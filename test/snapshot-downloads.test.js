import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {SnapshotDownloads} from '../snapshot-downloads.js';
const repo='fixtures/testing', revision='b'.repeat(40);
const defaultData={'config.json':'{"model_type":"llama"}','tokenizer.json':'{}','model.safetensors':'TINY-SAFE-TENSOR'};
const dig=(a,b)=>createHash(a).update(b).digest('hex');
function fixture(data=defaultData){const files=Object.entries(data).map(([name,body])=>{const size=Buffer.byteLength(body);return {name,size,...(name.endsWith('.safetensors')?{sha256:dig('sha256',body)}:{blobId:dig('sha1',`blob ${size}\0${body}`)})};});return {repo,revision,name:'snapshot',format:'mlx',files};}
function hub(m,data=defaultData,over={}){return async (url,opts)=>{if(opts.method==='POST'){
    assert.equal(url,`https://huggingface.co/api/models/${repo}/paths-info/${revision}`);assert.equal(opts.redirect,'error');let rows=opts.body.getAll('paths').map(n=>{const f=m.files.find(f=>f.name===n);return {type:'file',path:n,size:f.size,...(f.sha256?{lfs:{oid:f.sha256,size:f.size}}:{oid:f.blobId})};});return Response.json(over.rows?over.rows(rows):rows);
  }assert.ok(url.startsWith(`https://huggingface.co/${repo}/resolve/${revision}/`));assert.equal(opts.redirect,'manual');const name=url.split('/').pop();return over.get?.(name)??new Response(data[name]);};}
async function setup(t){const base=await fs.realpath(tmpdir()),root=await fs.mkdtemp(path.join(base,'dsh-verified-snapshot-test-')),stores=[];
  t.after(async()=>{for(const s of stores)await s.close();const p=await fs.realpath(root);assert.ok(p===root&&path.dirname(p)===base&&path.basename(p).startsWith('dsh-verified-snapshot-test-'));await fs.rm(p,{recursive:true});});return {root,open(request,onPublished){const s=new SnapshotDownloads(root,{request,onPublished});stores.push(s);return s;}};}
async function settled(s){for(let i=0;i<300;i++){const [j]=await s.list();if(j&&j.status!=='downloading')return j;await delay(10);}throw Error('Timed out');}

test('pinned mixed LFS/Git snapshot survives restart; only verified private copies are leased',async t=>{
 let published=0;const {open,root}=await setup(t),m=fixture(),s=open(hub(m),()=>published++);const [x,y]=await Promise.all([s.start(m),s.start(m)]);assert.equal(x.id,y.id);const job=await settled(s);assert.equal(job.status,'completed',job.error);assert.equal(published,1);assert.equal(job.files,undefined);assert.deepEqual(job.operations,['chat']);await s.close();
 const offline=open(()=>assert.fail('unexpected network'));assert.equal((await offline.list())[0].id,job.id);const userPath=path.join(root,job.id,'arbitrary.py');await fs.writeFile(userPath,'NOT EXECUTED');const lease=await offline.verifiedArtifact(job.id);
 try{assert.notEqual(lease.path,job.path);assert.deepEqual((await fs.readdir(lease.path)).sort(),Object.keys(defaultData).sort());assert.equal(await fs.readFile(path.join(lease.path,'model.safetensors'),'utf8'),defaultData['model.safetensors']);await assert.rejects(offline.remove(job.id,'transfer'),/Stale/);await offline.remove(job.id,'model');assert.equal(await fs.readFile(userPath,'utf8'),'NOT EXECUTED');assert.equal(await fs.readFile(path.join(lease.path,'tokenizer.json'),'utf8'),'{}');}finally{await lease.close();}
 await assert.rejects(fs.stat(lease.path),{code:'ENOENT'});assert.deepEqual(await open().list(),[]);
});
test('tiktoken snapshot stores weights without declaring chat, including after restart',async t=>{
 const {open}=await setup(t),data={'config.json':'{"model_type":"qwen4_moe"}','model.safetensors':'tiny','tiktoken.model':'YQ== 1','tokenizer_config.json':'{}'},m={...fixture(data),format:'safetensors'},s=open(hub(m,data));
 await s.start(m);const j=await settled(s);assert.equal(j.status,'completed',j.error);assert.equal(j.storageOnly,true);assert.deepEqual(j.operations,[]);await s.close();const [restored]=await open().list();assert.equal(restored.storageOnly,true);assert.deepEqual(restored.operations,[]);
});
test('only validated bounded allowlisted pinned model manifests are accepted',async t=>{
 const {open}=await setup(t),s=open(()=>assert.fail('unexpected network')),m=fixture(),base=m.files[0];
 for(const bad of [{revision:'main'},{repo:'owner/../escaped'},{files:[...m.files,{...base,name:'extra.py'}]},{files:[...m.files,{...base,name:'sub/config.json'}]},{files:[...m.files,{...base,name:'../config.json'}]},{files:[...m.files,base]},{files:[...m.files,{...base,name:'vocab.json',size:64*1048576+1}]},{files:m.files.filter(f=>f.name!=='tokenizer.json')},{files:m.files.map(f=>({...f,blobId:'a'.repeat(40)}))}])await assert.rejects(s.start({...m,...bad}));assert.deepEqual(await s.list(),[]);
});
test('corrupt/replaced files and receipts neither execute nor delete other files',async t=>{
 const {open}=await setup(t),m=fixture(),s=open(hub(m));await s.start(m);const j=await settled(s);assert.equal(j.status,'completed');const p=path.join(j.path,'tokenizer.json'),other=path.join(j.path,'replacement');await fs.writeFile(other,'{}');await fs.rename(other,p);await assert.rejects(s.verifiedArtifact(j.id),/replaced/);await assert.rejects(s.remove(j.id,'model'),/replaced/);assert.equal(await fs.readFile(p,'utf8'),'{}');
});
test('links from receipt entries cannot expose targets',async t=>{
 const {open}=await setup(t),m=fixture(),s=open(hub(m));await s.start(m);const j=await settled(s),p=path.join(j.path,'config.json'),other=path.join(j.path,'saved');await fs.rename(p,other);await fs.symlink(other,p);await assert.rejects(s.verifiedArtifact(j.id),/unsafe|replaced/);await assert.rejects(s.remove(j.id,'model'));assert.equal(await fs.readFile(other,'utf8'),defaultData['config.json']);
});
for(const bad of ['metadata','git-blob','weight','large-body','redirect'])test(`untrusted ${bad} never produces completed snapshot`,async t=>{
 const {open}=await setup(t),m=fixture();const s=open(hub(m,defaultData,{rows:rs=>bad==='metadata'?[]:rs,get:n=>bad==='redirect'?new Response(null,{status:302,headers:{location:'http://localhost/file'}}):bad==='git-blob'&&n==='tokenizer.json'?new Response('[]'):bad==='large-body'?new Response('x'.repeat(50)):bad==='weight'&&n.endsWith('.safetensors')?new Response('x'.repeat(defaultData[n].length)):null}));await s.start(m);const j=await settled(s);assert.equal(j.status,'error');await assert.rejects(s.verifiedArtifact(j.id),/completed/);await s.remove(j.id,'transfer');assert.deepEqual(await s.list(),[]);
});
test('failed file resumes after restart, reusing only completed files',async t=>{
 const {open}=await setup(t),m=fixture(),a=open(hub(m,defaultData,{get:n=>n.endsWith('.safetensors')?new Response('x'):null}));await a.start(m);const j=await settled(a);assert.equal(j.status,'error');await a.close();const fetched=[];const b=open(hub(m,defaultData,{get:n=>{fetched.push(n);}}));assert.equal((await b.list())[0].status,'paused');await b.resume(j.id);assert.equal((await settled(b)).status,'completed');assert.ok(!fetched.includes('config.json'));assert.ok(fetched.includes('model.safetensors'));
});
for(const safe of [true,false])test(`index requires exact weight filenames (safe=${safe})`,async t=>{
 const {open}=await setup(t),weights=['model-00001-of-00002.safetensors','model-00002-of-00002.safetensors'];const data={'config.json':'{}','tokenizer.model':'123',[weights[0]]:'00',[weights[1]]:'11','model.safetensors.index.json':JSON.stringify({weight_map:{x:weights[0],y:safe?weights[1]:'../../private'}})};const m=fixture(data),s=open(hub(m,data));await s.start(m);const j=await settled(s);assert.equal(j.status,safe?'completed':'error',j.error);if(!safe)await assert.rejects(s.verifiedArtifact(j.id));
});

for(const format of ['mlx','safetensors'])test('verified tensor config provides text model limits on download and legacy reopen: '+format,async t=>{
 const {open}=await setup(t),data={...defaultData,'config.json':JSON.stringify({text_config:{model_type:'llama',num_hidden_layers:8,num_attention_heads:4,num_key_value_heads:2,hidden_size:512,max_position_embeddings:1024},max_position_embeddings:4096})},m={...fixture(data),format},s=open(hub(m,data));await s.start(m);const first=await settled(s);await s.close();const reopened=(await open().list())[0];for(const row of [first,reopened]){assert.equal(row.runConfig.max_position_embeddings,1024);assert.equal(row.runConfig.num_hidden_layers,8);assert.equal(row.cacheConfig.num_key_value_heads,2);}
});
for(const [c,expected] of [[{model_type:'whisper'},['transcribe']],[{model_type:'llava',vision_config:{model_type:'clip_vision_model'},text_config:{model_type:'llama'}},['chat','vision']],[{model_type:'diffusion'},[]]])test('pinned snapshot actions for '+c.model_type,async t=>{
 const {open}=await setup(t),data={...defaultData,'config.json':JSON.stringify(c)},m={...fixture(data),format:'safetensors'},s=open(hub(m,data));await s.start(m);assert.deepEqual((await settled(s)).operations,expected);await s.close();assert.deepEqual((await open().list())[0].operations,expected);
});

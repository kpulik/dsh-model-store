import test from 'node:test';
import assert from 'node:assert/strict';
import {discovery,validateFilters,matches,snapshotPlan} from '../format-catalog.js';
import {search} from '../hub-browser.js';
import {details} from '../catalog.js';
const repo='example/tiny',rev='a'.repeat(40),blobId='b'.repeat(40),sha256='c'.repeat(64);
const side=(rfilename,size=10)=>({rfilename,size,blobId});
const weight=rfilename=>({rfilename,size:101,lfs:{size:101,sha256}});
const config=side('config.json'),tokenizer=side('tokenizer.json'),single=weight('model.safetensors');
const plan=(files,formats=['mlx'])=>snapshotPlan(repo,rev,files,{formats});
test('classification distinguishes advertised formats from file extension and capabilities from names',()=>{
  assert.deepEqual(discovery({id:'foo/reasoning-model-32B',tags:['safetensors','mlx'],library_name:'transformers',pipeline_tag:'image-text-to-text'}),{formats:['safetensors'],capabilities:['text','vision']});
  assert.deepEqual(discovery({id:'publisher/converted-mlx',library_name:'transformers',tags:['mlx','safetensors']}).formats,['mlx']);
  assert.deepEqual(discovery({id:'publisher/converted-4Bit',library_name:'transformers',tags:['mlx','mlx-my-repo','safetensors']}).formats,['mlx']);
  assert.deepEqual(discovery({id:'publisher/unrelated-mlx',library_name:'transformers',tags:['safetensors']}).formats,['safetensors']);
  assert.deepEqual(discovery({id:'mlx-community/test',library_name:'mlx',tags:['safetensors','reasoning'],safetensors:{total:17},config:{text_config:{max_position_embeddings:2048}}}),{formats:['mlx'],capabilities:['reasoning'],parameters:17,contextLength:2048});
  assert.deepEqual(discovery({id:repo,library_name:'diffusers',tags:['gguf'],pipeline_tag:'text-to-image'}),{formats:[],capabilities:['image-gen']});
});
test('range, format, capability and owner constraints compose and exclude unknowns',()=>{
  const row={id:repo,formats:['mlx'],capabilities:['text'],parameters:16,contextLength:1024};
  const f=validateFilters({format:'mlx',uploader:'EXAMPLE',minParameters:16,maxParameters:16,minContext:1024,maxContext:1024,capability:'text'});
  assert.ok(matches(row,f));for(const key of ['parameters','contextLength'])assert.ok(!matches({...row,[key]:undefined},f));
  for(const invalid of [{minContext:8,maxContext:4},{maxParameters:Infinity},{format:'path'},{capability:'unknown'},{uploader:'../../x'},{foo:1}])assert.throws(()=>validateFilters(invalid));
});
test('manifest requires a complete pinned flat data-only set with verified identities',()=>{
  const files=[single,tokenizer,config,side('model.safetensors.index.json'),side('exploit.py'),side('../model.safetensors'),side('nested/config.json')];
  const [s]=plan(files);assert.equal(s.size,131);assert.equal(s.fileCount,4);assert.deepEqual(s.files.find(f=>f.name==='config.json'),{name:'config.json',size:10,blobId});
  assert.deepEqual(s.files.find(f=>f.name==='model.safetensors'),{name:'model.safetensors',size:101,sha256});
  assert.equal(plan(files,[])[0].format,'safetensors');
  const index=side('model.safetensors.index.json'),p1=weight('model-00001-of-00002.safetensors'),p2=weight('model-00002-of-00002.safetensors');
  assert.equal(plan([config,tokenizer,index,p2,p1])[0].fileCount,5);
  for(const fs of [[single,config],[single,tokenizer],[{...single,lfs:null},config,tokenizer],[single,config,{...tokenizer,size:2**30}],[single,config,{...tokenizer,blobId:undefined}],[single,config,config,tokenizer],[p1,index,config,tokenizer],[p1,p2,config,tokenizer],[p1,p2,single,index,config,tokenizer]])assert.deepEqual(plan(fs),[]);
});
test('Qwen root tiktoken layout offers data-only storage, never code or nested tokenizer',()=>{
 const index=side('model.safetensors.index.json'),shards=Array.from({length:33},(_,i)=>weight(`model-${String(i+1).padStart(5,'0')}-of-00033.safetensors`));
 const siblings=[...shards,index,config,side('tokenizer_config.json'),side('tiktoken.model'),side('processor_config.json'),side('video_preprocessor_config.json'),side('encoding_qwen4.py'),side('tokenizer-compat/tokenizer.json')];
 const [s]=plan(siblings);assert.equal(s.fileCount,39);assert.equal(s.storageOnly,true);assert.deepEqual(s.operations,[]);assert(!s.files.some(f=>f.name.includes('/')||f.name.endsWith('.py')));
 for(const skip of [shards[0].rfilename,'tokenizer_config.json','tiktoken.model'])assert.deepEqual(plan(siblings.filter(f=>f.rfilename!==skip)),[]);
});
test('filtered search pushes upstream limits, pins context lookups and ignores unusable configs',async t=>{
  const row={id:repo,sha:rev,private:false,gated:false,disabled:false,library_name:'mlx',tags:['mlx'],pipeline_tag:'text-generation',safetensors:{total:19}};
  const seen=[]; t.mock.method(globalThis,'fetch',async(url,o)=>{seen.push(url);const u=new URL(url);assert.equal(o.redirect,'error');if(u.pathname==='/api/models'){assert.equal(u.searchParams.get('filter'),'mlx');assert.equal(u.searchParams.get('num_parameters'),'min:19,max:100');assert.equal(u.searchParams.get('author'),'example');return Response.json([row,{...row,id:'other/repo'},{...row,id:'example/bad',sha:'main'},{...row,id:'example/private',private:true}]);}assert.equal(u.pathname,`/${repo}/raw/${rev}/config.json`);return Response.json({text_config:{n_positions:2048}});});
  const results=await search('tiny','trending',{format:'mlx',capability:'text',minParameters:19,maxParameters:100,minContext:1024,uploader:'example'});assert.equal(seen.length,2);assert.equal(results.length,1);assert.equal(results[0].contextLength,2048);
});
test('details accepts immutable revision selector and rejects a changed or invalid commit',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{assert.equal(new URL(url).pathname,`/api/models/${repo}/revision/${rev}`);return Response.json({id:repo,sha:'b'.repeat(40),siblings:[]});});
  await assert.rejects(details(repo,rev),/Unexpected/);await assert.rejects(details(repo,'main'),/immutable/);
});

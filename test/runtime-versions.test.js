import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectRuntimeVersions} from '../runtime-versions.js';

const python=id=>`/fixture/${id}/bin/python3`;
const rows=async overrides=>inspectRuntimeVersions({}, {
  resolve:async id=>id==='gguf'?'/fixture/bin/llama-server':python(id),
  managed:async id=>id==='mlx'?python(id):null,
  probe:async(_id,_bin,names)=>Object.fromEntries(names.map(n=>[n,n==='mlx'?'1.5+cpu':n==='torch'?'3.1':n==='hf-xet'?'1.5rc1':n==='llama.cpp'?'0.7.0':'1.1'])),
  request:async(url,opts)=>{
    assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.ok(opts.signal instanceof AbortSignal);
    const u=new URL(url);if(u.host==='api.github.com'){assert.equal(u.pathname,'/repos/ggml-org/llama.cpp/releases/latest');return Response.json({tag_name:'v1.1.1',prerelease:false,draft:false});}
    assert.equal(u.host,'pypi.org');const m=/^\/pypi\/([a-z0-9-]+)\/json$/.exec(u.pathname);assert.ok(m);
    return Response.json({info:{name:m[1].replaceAll('-','_'),version:'1.5.0'},urls:[{yanked:false}]});
  },...overrides});
test('checks every required direct dependency and uses selected environment, not a convenient global Python',async()=>{
  const [gguf,mlx,safe,xet]=await rows();assert.deepEqual(gguf,{id:'gguf',owner:'external',packages:[{name:'llama.cpp',current:'0.7.0',latest:'1.1.1',status:'update'}]});
  assert.equal(mlx.owner,'managed');assert.equal(mlx.python,python('mlx'));assert.deepEqual(mlx.packages.map(x=>x.name).sort(),['mlx','mlx-lm','tokenizers']);
  assert.deepEqual(mlx.packages.find(x=>x.name==='mlx'),{name:'mlx',current:'1.5+cpu',latest:'1.5.0',status:'current'});
  assert.equal(safe.owner,'external');assert.deepEqual(safe.packages.map(x=>x.name).sort(),['safetensors','tokenizers','torch','transformers']);assert.equal(safe.packages.find(x=>x.name==='torch').status,'current');
  assert.equal(xet.packages[0].status,'update');
});
test('missing, relative, offline, and incomplete probes preserve observations without declaring an update',async()=>{
  const a=await rows({resolve:async id=>id==='mlx'?null:id==='safetensors'?'python3':'/fixture/bin/tool',request:async()=>{throw Error('offline');}});
  for(const r of a){for(const p of r.packages){assert.equal(p.latest,null);assert.equal(p.status,'unknown');}if(['mlx','safetensors'].includes(r.id)){assert.equal(r.owner,'missing');assert.equal(r.python,undefined);assert.ok(r.packages.every(p=>p.current===null));}else assert.ok(r.packages[0].current);}
  const broken=await rows({probe:async()=>{throw Error('incompatible');}});assert.ok(broken.every(r=>r.packages.every(p=>p.latest&&p.current===null&&p.status==='unknown')));
});
test('oversized, yanked, mismatched, prerelease or malformed upstream data fails closed',async()=>{
  for(const response of [()=>new Response('x',{headers:{'content-length':'99999999'}}),()=>Response.json({info:{name:'hf-xet',version:'2.0'},urls:[{yanked:true}]}),()=>Response.json({info:{name:'wrong',version:'1.0'},urls:[{yanked:false}]}),()=>Response.json({tag_name:'v1.2.3',prerelease:true,draft:false}),()=>Response.json({info:{name:'hf-xet',version:'2.0;bad'},urls:[{yanked:false}]})]){
    const a=await rows({request:async()=>response()});assert.ok(a.every(r=>r.packages.every(p=>p.latest===null&&p.status==='unknown')));
  }
});
test('abort stops waiting for a slow launch resolver; no index check performed',async()=>{
  const controller=new AbortController();let requests=0;const p=inspectRuntimeVersions({signal:controller.signal},{resolve:()=>new Promise(()=>{}),request:()=>requests++});controller.abort();await assert.rejects(p,{name:'AbortError'});assert.equal(requests,0);
});

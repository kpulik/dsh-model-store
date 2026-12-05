import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,realpath,rm,writeFile,readFile,stat,symlink,mkdir} from 'node:fs/promises';
import {channel} from 'node:diagnostics_channel';
import {setTimeout as delay} from 'node:timers/promises';
import {basename,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {tensorBackend,workerPath} from '../tensor-runtime.js';
import {backendAvailability,LocalRuntime} from '../local-runtime.js';
import {temporaryCompletion} from '../local-provider.js';
const run=promisify(execFile);

test('unprobed optional backends never promise an installed engine',async()=>{
  const status=await backendAvailability();
  for (const format of ['mlx','safetensors']) {assert.equal(status[format].available,null);assert.match(status[format].reason,/Not checked/);}
});

test('rejects unsupported runtime path input and model-declared dimensions before importing any ML engine',async t=>{
  await assert.rejects(tensorBackend('../untrusted',true),/Unsupported/);
  try {await run('python3',['-I','-V']);} catch {return t.skip('Python 3 is optional');}
  await run('python3',['-I','-B','-c',`
import sys,runpy,tempfile,json
from pathlib import Path
check=runpy.run_path(sys.argv[1])['validate']
with tempfile.TemporaryDirectory(prefix='dsh-tensor-check-') as d:
 p=Path(d); (p/'tokenizer.json').write_text('{}'); (p/'model.safetensors').write_bytes(b'fixture')
 cfg={'model_type':'llama','num_hidden_layers':32,'num_attention_heads':32,'intermediate_size':32768,'vocab_size':65536,'hidden_size':8192,'max_position_embeddings':32768}
 (p/'config.json').write_text(json.dumps(cfg))
 try: check(p,'mlx'); raise AssertionError('unbounded allocation')
 except ValueError as e: assert 'budget' in str(e)
 (p/'model.safetensors.index.json').write_text(json.dumps({'weight_map':{'layer':'../outside.safetensors'}}))
 try: check(p,'safetensors'); raise AssertionError('unconfined index')
 except ValueError as e: assert 'index' in str(e)
`,workerPath]);
});

// Opt in to a tiny, completely offline real tensor load + generation on installed engines.
// Uses random synthetic Llama weights, not an existing model or an HF cache.
test('isolated real tensor workers return bounded completions and reject custom modules', {skip:!process.env.DSH_TEST_TENSOR},async()=>{
  const torch=await tensorBackend('safetensors',true);assert.ok(torch.available,torch.reason);
  const base=await realpath(tmpdir()),path=await mkdtemp(join(base,'dsh-tiny-tensors-'));
  const id='f'.repeat(64);const rt=new LocalRuntime();
  const workdirs=[],trace=channel('child_process'),observe=({process:child})=>child.once('spawn',()=>{
    const a=child.spawnargs;if(a.includes(id)&&a.includes('--host'))workdirs.push(dirname(a[a.indexOf('--host')+1]));
  });trace.subscribe(observe);
  try {
    await run(torch.bin,['-I','-B','-c',`
import sys,torch
from transformers import LlamaConfig,LlamaForCausalLM
from tokenizers import Tokenizer,models,pre_tokenizers
p=sys.argv[1];torch.manual_seed(23)
vocab=['<unk>','Hi','User','Assistant','hello','test','world',':','System','there']
t=Tokenizer(models.WordLevel(dict(zip(vocab,range(len(vocab)))),unk_token='<unk>'));t.pre_tokenizer=pre_tokenizers.Whitespace();t.save(p+'/tokenizer.json')
c=LlamaConfig(vocab_size=len(vocab),hidden_size=32,num_attention_heads=2,num_key_value_heads=2,intermediate_size=40,num_hidden_layers=1,max_position_embeddings=128,bos_token_id=None,eos_token_id=None);LlamaForCausalLM(c).save_pretrained(p,safe_serialization=True)
`,path],{cwd:base,timeout:60000});
    // A repository template is never evaluated or even passed into a template parser.
    await writeFile(join(path,'chat_template.jinja'),`{{not_callable()}}`);
    for(const format of (process.env.DSH_TEST_TENSOR==='all'?['safetensors','mlx']:['safetensors'])) {
      let closed=0;const lease=()=>({id,name:'synthetic',repo:'offline/tiny',format,path,close:async()=>{closed++;}});
      const settings={contextLength:128,maxTokens:3,temperature:0,topK:2};
      await rt.start(lease(),settings);assert.equal(rt.status().settings.topK,2);
      const out=await temporaryCompletion(rt,id,[{role:'user',content:'Hi'}]);assert.ok(out.length);
      const dir=workdirs.at(-1);assert.equal(dirname(dir),await realpath('/tmp'));assert.match(basename(dir),/^dsh-llama-/);
      await mkdir(join(dir,'extra-cache'));await symlink(path,join(dir,'extra-cache','outside'));
      console.log(`${format}: ${JSON.stringify(out)}`);await rt.stop();assert.equal(closed,1);
      await assert.rejects(stat(dir),{code:'ENOENT'});assert.ok((await stat(join(path,'model.safetensors'))).isFile());
      const cp=join(path,'config.json'),original=await readFile(cp,'utf8');
      await writeFile(cp,JSON.stringify({...JSON.parse(original),model_file:'../../anything.py'}));
      await assert.rejects(rt.start(lease(),settings),/could not load/);assert.equal(closed,2);assert.notEqual(workdirs.at(-1),dir);await assert.rejects(stat(workdirs.at(-1)),{code:'ENOENT'});await writeFile(cp,original);
    }
    // SIGKILL just the subprocess that owns the managed runtime. Its watchdog
    // must observe stdin EOF, terminate the Python worker, and remove its tree.
    const childScript=`import {channel} from 'node:diagnostics_channel';import {dirname} from 'node:path';import {writeSync} from 'node:fs';import {LocalRuntime} from ${JSON.stringify(new URL('../local-runtime.js',import.meta.url).href)};
    let dir;channel('child_process').subscribe(({process:c})=>c.once('spawn',()=>{const a=c.spawnargs;if(a.includes('--host'))dir=dirname(a[a.indexOf('--host')+1]);}));
    await new LocalRuntime().start({id:'${id}',format:'safetensors',path:process.argv[1],close(){}},{maxTokens:3,contextLength:128});
    writeSync(1,JSON.stringify(dir));process.kill(process.pid,'SIGKILL');`;
    let orphan;try{await run(process.execPath,['--input-type=module','-e',childScript,path],{timeout:60000});}catch(e){assert.equal(e.signal,'SIGKILL');orphan=JSON.parse(e.stdout);}
    assert.equal(dirname(orphan),await realpath('/tmp'));assert.match(basename(orphan),/^dsh-llama-/);
    for(let i=0;i<100;i++){try{await stat(orphan);}catch(e){assert.equal(e.code,'ENOENT');break;}await delay(50);}
    await assert.rejects(stat(orphan),{code:'ENOENT'});
  }finally{trace.unsubscribe(observe);await rt.close();assert.equal(await realpath(path),path);assert.equal(dirname(path),base);assert.ok(basename(path).startsWith('dsh-tiny-tensors-'));await rm(path,{recursive:true});}
});

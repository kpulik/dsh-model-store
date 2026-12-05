import test from 'node:test';import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {mkdtemp,rm,readFile,realpath} from 'node:fs/promises';import {basename,dirname,join} from 'node:path';import {tmpdir} from 'node:os';
import {LocalRuntime} from '../local-runtime.js';import {registerLocalProvider,LOCAL_PROVIDER} from '../local-provider.js';import {tensorBackend,workerPath} from '../tensor-runtime.js';
import {createServer} from 'node:http';
const run=promisify(execFile);
test('native reasoning block requires structured backend field; text markup is never interpreted',async t=>{
 const id='local-test',responses=[{reasoning_content:'private thought',content:'Answer'},{content:'<think>literal</think> Answer'}];
 const server=createServer((req,res)=>{req.resume();res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',...responses.shift()}}]}));});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 let adapter;registerLocalProvider({llm:{registerAdapter(_,a){adapter=a;}}},{status:()=>({status:'running',id}),connection:()=>({model:id,apiKey:'private',baseURL:`http://127.0.0.1:${server.address().port}/v1`})});
 const call=()=>adapter.stream({provider:LOCAL_PROVIDER,model:id,messages:[{role:'user',content:[{type:'text',text:'hi'}]}]});
 const read=async()=>{const blocks=[];for await(const x of call())if(x.type==='block-end')blocks.push(x.block);return blocks;};
 assert.deepEqual(await read(),[{type:'reasoning',text:'private thought'},{type:'text',text:'Answer'}]);assert.deepEqual(await read(),[{type:'text',text:'<think>literal</think> Answer'}]);
});
test('actual offline CLIP/Llama projector: equal prompt with red/blue verified pixels yields different calibrated tokens',{skip:!process.env.DSH_TEST_TENSOR}, async()=>{
 const torch=await tensorBackend('safetensors',true);assert.ok(torch.available);const base=await realpath(tmpdir()),dir=await mkdtemp(join(base,'dsh-color-vision-'));const rt=new LocalRuntime(),id='e'.repeat(64);
 try{
 await run(torch.bin,['-I','-B','-c',`
import sys,torch,base64,runpy
from pathlib import Path
from transformers import LlavaConfig,CLIPVisionConfig,LlamaConfig,LlavaForConditionalGeneration
from tokenizers import Tokenizer,models,pre_tokenizers,AddedToken
from PIL import Image
p=Path(sys.argv[1]);worker=runpy.run_path(sys.argv[2]);torch.manual_seed(123)
vocab=['<unk>','<image>','User','Assistant',':','Color','red','blue','?'];t=Tokenizer(models.WordLevel(dict(zip(vocab,range(len(vocab)))),unk_token='<unk>'));t.pre_tokenizer=pre_tokenizers.Whitespace();t.add_special_tokens([AddedToken('<image>',special=True)]);t.save(str(p/'tokenizer.json'))
text=LlamaConfig(hidden_size=32,intermediate_size=64,num_hidden_layers=2,num_attention_heads=4,num_key_value_heads=4,max_position_embeddings=128,vocab_size=len(vocab),bos_token_id=None,eos_token_id=None)
v=CLIPVisionConfig(hidden_size=32,intermediate_size=64,num_hidden_layers=2,num_attention_heads=4,image_size=16,patch_size=8)
c=LlavaConfig(text_config=text.to_dict(),vision_config=v.to_dict(),image_token_index=1,image_seq_length=4,vision_feature_layer=-1);m=LlavaForConditionalGeneration(c).eval()
ids=t.encode('User: <image>Color?\\nAssistant:').ids;ids=[j for i in ids for j in ([1]*4 if i==1 else [i])];vectors=[]
with torch.inference_mode():
 for color in ['red','blue']:
  f=p/(color+'.png');Image.new('RGB',(16,16),color).save(f);px=worker['vision_pixels']('data:image/png;base64,'+base64.b64encode(f.read_bytes()).decode(),16)
  out=m(input_ids=torch.tensor([ids]),pixel_values=px[None],output_hidden_states=True);vectors.append(out.hidden_states[-1][0,-1].float())
 # Calibrate just the output head from genuine pixel-conditioned features. With
 # pixels ignored both hidden states coincide and this assertion/test must fail.
 a,b=[torch.nn.functional.normalize(x,dim=0) for x in vectors];assert torch.linalg.norm(a-b)>1e-5
 m.lm_head.weight.zero_();m.lm_head.weight[6].copy_((a-b)*100);m.lm_head.weight[7].copy_((b-a)*100)
m.save_pretrained(p)
`,dir,workerPath],{timeout:60000});
 let adapter;const attachments={async readImage(ref){return {ref,data:await readFile(join(dir,ref.name))};}};registerLocalProvider({llm:{registerAdapter(_r,a){adapter=a;}},get:()=>attachments},rt);
 await rt.start({id,repo:'local/synthetic',format:'safetensors',name:'tiny CLIP/Llama',path:dir,async close(){}},{temperature:0,contextLength:128,maxTokens:1});assert.deepEqual((await adapter.listModels())[0].inputModalities,['text','image']);
 for(const color of ['red','blue']){const name=color+'.png',bytes=(await readFile(join(dir,name))).length;const opt={provider:LOCAL_PROVIDER,model:id,messages:[{role:'user',content:[{type:'image',attachment:{mediaType:'image/png',name,bytes,width:16,height:16}},{type:'text',text:'Color?'}]}]};let text='';for await(const x of adapter.stream(opt))if(x.type==='text-delta')text+=x.text;assert.equal(text,color);}
 const conn=rt.connection(id);for(const url of ['https://invalid.example/image.png','file:///outside.png','data:image/png;base64,AAAA']){const res=await fetch(conn.baseURL+'/chat/completions',{method:'POST',headers:{authorization:`Bearer ${conn.apiKey}`,'content-type':'application/json'},body:JSON.stringify({model:id,messages:[{role:'user',content:[{type:'image_url',image_url:{url}}]}]})});assert.equal(res.status,400);}
 }finally{await rt.close();assert.equal(await realpath(dir),dir);assert.equal(dirname(dir),base);assert.ok(basename(dir).startsWith('dsh-color-vision-'));await rm(dir,{recursive:true});}
});

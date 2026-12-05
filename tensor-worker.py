"""Private, text-only, offline inference. No AutoTokenizer, artifact templates, or custom code."""
import hmac
import json
import os
from pathlib import Path
import re
import socketserver
import sys
from http.server import BaseHTTPRequestHandler

FAMILIES = {'llama', 'mistral', 'qwen2', 'qwen3', 'gemma', 'gemma2', 'gpt2'}
WEIGHT = re.compile(r'model(?:-\d{5}-of-\d{5})?\.safetensors\Z')

def probe(fmt):
    from tokenizers import Tokenizer
    if fmt == 'mlx':
        import mlx.core as mx
        from mlx_lm.utils import load_model
        from mlx_lm.generate import generate_step
        from mlx_lm.sample_utils import make_sampler
    elif fmt == 'safetensors':
        from transformers import AutoConfig, AutoModelForCausalLM, GenerationConfig
        from safetensors.torch import load_file
        import torch
    else:
        raise ValueError('Unknown model format')

def read_json(path):
    if path.stat().st_size > 32 * 1024 * 1024:
        raise ValueError('Oversized configuration')
    return json.loads(path.read_bytes())

def validate(path, fmt, config=None):
    if config is None: config=read_json(path / 'config.json')
    family = config.get('model_type')
    def safe(obj):
        if isinstance(obj, dict):
            for k,v in obj.items():
                if k in {'model_file','auto_map','custom_generate','custom_pipelines','trust_remote_code','_attn_implementation','attn_implementation','_experts_implementation','experts_implementation','kernel_config','use_kernels'}:
                    raise ValueError('Unsupported custom model implementation')
                safe(v)
        elif isinstance(obj, list):
            for v in obj: safe(v)
    safe(config)
    if family=='llava' and fmt=='safetensors':
        if config.get('quantization_config') or config.get('quantization'): raise ValueError('Unsupported quantization')
        text=config.get('text_config',{}); vision=config.get('vision_config',{})
        if text.get('model_type')!='llama' or vision.get('model_type')!='clip_vision_model': raise ValueError('Expected CLIP/Llama')
        text=validate(path,fmt,text)
        def num(k,limit):
            n=vision.get(k)
            if type(n)!=int or not 1<=n<=limit: raise ValueError('Unsupported vision config')
            return n
        w=num('hidden_size',4096); layers=num('num_hidden_layers',64); heads=num('num_attention_heads',64); middle=num('intermediate_size',16384); size=num('image_size',768); patch=num('patch_size',64)
        vl=config.get('vision_feature_layer',-2); image_id=config.get('image_token_index'); length=(size//patch)**2
        if (size%patch or length>2048 or w%heads or vision.get('num_channels',3)!=3 or not isinstance(vl,int) or not -layers<=vl<=layers or
            type(image_id)!=int or not 0<=image_id<text['vocab_size'] or config.get('image_seq_length',length)!=length or
            config.get('vision_feature_select_strategy','default')!='default' or config.get('projector_hidden_act','gelu')!='gelu'): raise ValueError('Unsupported LLaVA settings')
        # Fixed preprocessing supports CLIP's standard center crop and RGB stats,
        # not arbitrary repository processor code or incompatible normalization.
        pre=path/'preprocessor_config.json'
        if pre.exists():
            cfg=read_json(pre); safe(cfg)
            expected={'do_resize':True,'do_center_crop':True,'do_rescale':True,'do_normalize':True,'image_mean':[0.48145466,0.4578275,0.40821073],'image_std':[0.26862954,0.26130258,0.27577711],'resample':3,'do_pad':False,'crop_size':{'height':size,'width':size},'size':{'shortest_edge':size}}
            if any(cfg.get(k,v)!=v for k,v in expected.items()) or abs(cfg.get('rescale_factor',1/255)-1/255)>1e-8: raise ValueError('Unsupported CLIP preprocessing')
        if layers*(4*w*w+2*w*middle)>4*sum(p.stat().st_size for p in path.iterdir() if WEIGHT.fullmatch(p.name)): raise ValueError('Vision model exceeds weight budget')
        vision={k:v for k,v in vision.items() if k in ('model_type','hidden_size','num_hidden_layers','num_attention_heads','intermediate_size','image_size','patch_size','hidden_act','layer_norm_eps')}
        return dict(model_type='llava',text_config=text,vision_config=vision,image_token_index=image_id,image_seq_length=length,vision_feature_layer=vl,multimodal_projector_bias=config.get('multimodal_projector_bias',True))
    if family not in FAMILIES or (fmt=='mlx' and family=='gpt2'): raise ValueError('Unsupported model architecture')
    if fmt == 'safetensors' and (config.get('quantization_config') or config.get('quantization')):
        raise ValueError('Unsupported Transformers quantization; use standard floating-point safetensors')
    index = path / 'model.safetensors.index.json'
    if index.exists():
        shards = set(read_json(index)['weight_map'].values())
        if not shards or any(not WEIGHT.fullmatch(s) or not (path/s).is_file() for s in shards):
            raise ValueError('Invalid shard index')
    tok=path/'tokenizer.json'
    if not tok.is_file() or tok.stat().st_size>64*1024*1024: raise ValueError('A bounded fast tokenizer.json is required')
    # A few tiny weights must not authorize constructing a huge claimed architecture.
    def dim(key, limit, fallback=None):
        v=config.get(key, fallback)
        if type(v) is not int or not 0<v<=limit: raise ValueError('Unsupported model dimension: '+key)
        return v
    gpt=family=='gpt2'; h=dim('n_embd' if gpt else 'hidden_size',32768);v=dim('vocab_size',1048576)
    layers=dim('n_layer' if gpt else 'num_hidden_layers',256);heads=dim('n_head' if gpt else 'num_attention_heads',512)
    intermediate=(dim('n_inner',262144,4*h) if config.get('n_inner') else 4*h) if gpt else dim('intermediate_size',262144)
    hd=dim('head_dim',2048,h//heads) if config.get('head_dim') is not None else h//heads
    kv=dim('num_key_value_heads',heads,heads); pos=dim('n_positions' if gpt else 'max_position_embeddings',4194304)
    weightbytes=sum(p.stat().st_size for p in path.iterdir() if WEIGHT.fullmatch(p.name))
    params=h*v+layers*(2*h*(heads+kv)*hd+2*h*intermediate)+(h*pos if gpt else 0)
    if hd<1 or params>max(32768,weightbytes*4) or weightbytes>int(os.sysconf('SC_PHYS_PAGES')*os.sysconf('SC_PAGE_SIZE')*.85): raise ValueError('Model shape exceeds weight or host memory budget')
    # Recreate only architecture fields used by these packaged loaders. Arbitrary
    # Transformers config attributes can otherwise select extension backends.
    fields = set('model_type hidden_size intermediate_size vocab_size num_hidden_layers num_attention_heads num_key_value_heads head_dim hidden_act hidden_activation rms_norm_eps layer_norm_epsilon rope_theta rope_scaling rope_parameters partial_rotary_factor max_position_embeddings tie_word_embeddings attention_bias mlp_bias attention_dropout initializer_range sliding_window use_sliding_window max_window_layers layer_types attention_multiplier query_pre_attn_scalar attn_logit_softcapping final_logit_softcapping bos_token_id eos_token_id pad_token_id n_positions n_ctx n_embd n_layer n_head n_inner activation_function scale_attn_weights scale_attn_by_inverse_layer_idx reorder_and_upcast_attn resid_pdrop embd_pdrop attn_pdrop'.split())
    if fmt == 'mlx': fields.update({'quantization', 'quantization_config'})
    return {k:v for k,v in config.items() if k in fields}

def render(messages, family, tokenizer):
    # These strings are package-owned. Never call apply_chat_template or eval.
    if family=='llama' and tokenizer.token_to_id('<|start_header_id|>') is not None:
        return ''.join('<|start_header_id|>'+m['role']+'<|end_header_id|>\n\n'+m['content']+'<|eot_id|>' for m in messages)+'<|start_header_id|>assistant<|end_header_id|>\n\n'
    if family in {'gemma','gemma2'}:
        return ''.join('<start_of_turn>'+('model' if m['role']=='assistant' else 'user')+'\n'+m['content']+'<end_of_turn>\n' for m in messages)+'<start_of_turn>model\n'
    if family in {'qwen2','qwen3'}:
        return ''.join('<|im_start|>'+m['role']+'\n'+m['content']+'<|im_end|>\n' for m in messages)+'<|im_start|>assistant\n'
    return '\n'.join(m['role'].capitalize()+': '+m['content'] for m in messages)+'\nAssistant:'

def vision_pixels(url,size):
    # CLIP LLaVA 1.5: bounded inline raster only; no path/URL loaders or processor code.
    import base64,io,torch,numpy as np
    from PIL import Image,ImageOps
    head,sep,payload=url.partition(','); formats={'data:image/png;base64':'PNG','data:image/jpeg;base64':'JPEG','data:image/webp;base64':'WEBP'}
    if not sep or head not in formats or len(payload)>1400000: raise ValueError('Expected inline raster')
    data=base64.b64decode(payload,validate=True)
    with Image.open(io.BytesIO(data),formats=[formats[head]]) as frame:
        if frame.width*frame.height>4194304 or getattr(frame,'n_frames',1)!=1: raise ValueError('Raster exceeds budget')
        im=ImageOps.fit(frame.convert('RGB'),(size,size),method=Image.Resampling.BICUBIC)
        x=torch.from_numpy(np.array(im)).permute(2,0,1).float()/255
    return (x-torch.tensor([0.48145466,0.4578275,0.40821073])[:,None,None])/torch.tensor([0.26862954,0.26130258,0.27577711])[:,None,None]

def engine(fmt,path,ctx):
    from tokenizers import Tokenizer
    config=validate(path,fmt)
    tokenizer=Tokenizer.from_file(str(path/'tokenizer.json'))
    tokenizer.no_padding(); tokenizer.no_truncation()
    # Materialize a minimal local view: discard generation config, adapter config,
    # tokenizer templates, custom files and every other artifact not needed by model loading.
    view=Path('weights');view.mkdir(mode=0o700)
    (view/'config.json').write_text(json.dumps(config))
    for p in path.iterdir():
        if WEIGHT.fullmatch(p.name) or p.name=='model.safetensors.index.json':
            if p.is_symlink() or not p.is_file(): raise ValueError('Invalid weight file')
            (view/p.name).symlink_to(p)
    image=config['model_type']=='llava'; textcfg=config.get('text_config',config)
    eos=textcfg.get('eos_token_id',[]); eos=set(eos if isinstance(eos,list) else [eos]); eos.discard(None)
    if fmt=='mlx':
        import mlx.core as mx
        from mlx_lm.utils import load_model
        from mlx_lm.generate import generate_step
        from mlx_lm.sample_utils import make_sampler
        model,_=load_model(view)
    else:
        import torch
        from transformers import AutoConfig, AutoModelForCausalLM, GenerationConfig
        cfg=AutoConfig.for_model(config['model_type'],**{k:v for k,v in config.items() if k!='model_type'})
        loader=AutoModelForCausalLM
        if image:
            from PIL import Image
            from transformers import LlavaForConditionalGeneration
            if tokenizer.token_to_id('<image>')!=config['image_token_index']: raise ValueError('Invalid image placeholder')
            loader=LlavaForConditionalGeneration
        model,info=loader.from_pretrained(str(view.resolve()),config=cfg,local_files_only=True,trust_remote_code=False,use_safetensors=True,attn_implementation='eager',output_loading_info=True)
        if image and any(info.get(k) for k in ('missing_keys','mismatched_keys','unexpected_keys','error_msgs')): raise ValueError('Incomplete vision model')
        model.eval()
    def predict(body):
        pixels=[];messages=[]
        for m in body['messages']:
            if image:
                content=[]
                for part in ([{'type':'text','text':m['content']}] if isinstance(m['content'],str) else m['content']):
                    if part['type']=='text':
                        if '<image>' in part['text']: raise ValueError('Reserved image token')
                        content.append(part['text'])
                    else:
                        if m['role']!='user' or pixels or part['type']!='image_url': raise ValueError('Only one user image per call')
                        pixels.append(vision_pixels(part['image_url']['url'],config['vision_config']['image_size']));content.append('<image>')
                messages.append(dict(role=m['role'],content=''.join(content)))
            else: messages.append(m)
        prompt=render(messages,config['model_type'],tokenizer)
        if len(prompt.encode('utf-8'))>max(16384,ctx*16): raise ValueError('Prompt exceeds input budget')
        ids=tokenizer.encode(prompt).ids
        if image:
            idx=config['image_token_index']
            if ids.count(idx)!=len(pixels): raise ValueError('Invalid image position')
            ids=[v for i in ids for v in ([idx]*config['image_seq_length'] if i==idx else [i])]
        limit=min(ctx,textcfg.get('max_position_embeddings',textcfg.get('n_positions',ctx)))
        count=min(body['max_tokens'],limit-len(ids))
        if not ids or count<=0: raise ValueError('Context limit reached')
        temperature=body['temperature']; top_p=body['top_p']; top_k=min(body['top_k'],config.get('vocab_size',2**31))
        if fmt=='mlx':
            sampler=make_sampler(temp=temperature,top_p=top_p,top_k=top_k)
            tokens=[]
            for token,_ in generate_step(mx.array(ids),model,max_tokens=count,sampler=sampler):
                tokens.append(token)
                if token in eos: break
        else:
            opts={'max_new_tokens':count,'do_sample':temperature>0,'pad_token_id':next(iter(eos),0),'eos_token_id':list(eos) or None}
            if temperature>0: opts.update(temperature=temperature,top_p=top_p,top_k=top_k)
            with torch.inference_mode():
                result=model.generate(torch.tensor([ids]),generation_config=GenerationConfig(**opts),**({'pixel_values':torch.stack(pixels).to(model.dtype)} if pixels else {}))
            tokens=result[0,len(ids):].tolist()
        answer=tokenizer.decode(tokens,skip_special_tokens=True)
        reason='length' if len(tokens)==count and tokens[-1] not in eos else 'stop'
        stops=body.get('stop',[]); stops=[stops] if isinstance(stops,str) else stops
        for stop in stops:
            if stop and stop in answer: answer=answer.split(stop,1)[0]; reason='stop'
        return {'choices':[{'message':{'role':'assistant','content':answer},'finish_reason':reason}], 'usage':{'prompt_tokens':len(ids),'completion_tokens':len(tokens)}}
    predict.image=image
    return predict

def main():
    if sys.argv[1]=='--probe': probe(sys.argv[2]); return
    fmt,path,ident,ctx,_,sock=sys.argv[1:]; predict=engine(fmt,Path(path),int(ctx));key=os.environ.pop('LLAMA_API_KEY')
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass
        def send(self,code,value):
            data=json.dumps(value).encode(); self.send_response(code);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
        def allowed(self): return hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+key)
        def do_GET(self): self.send(200,{'data':[{'id':ident,'image_input':predict.image}]}) if self.allowed() and self.path=='/v1/models' else self.send(403,{})
        def do_POST(self):
            if not self.allowed() or self.path!='/v1/chat/completions':self.send(403,{});return
            try:
                n=int(self.headers.get('Content-Length',0));assert 0<n<=2*1024*1024
                body=json.loads(self.rfile.read(n));assert body['model']==ident and not body.get('stream')
                self.send(200,predict(body))
            except Exception: self.send(400,{'error':{'message':'Local model could not generate within its supported context or format.'}})
    with socketserver.UnixStreamServer(sock,Handler) as server: server.serve_forever()

if __name__=='__main__':main()

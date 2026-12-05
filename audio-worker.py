"""Offline greedy Whisper inference. No automatic model, tokenizer, or remote loaders."""
import json
import os
import stat
import struct
import sys
from pathlib import Path


def integer(config, key, low, high):
    n = config.get(key)
    if type(n) is not int or not low <= n <= high:
        raise ValueError('Unsupported Whisper configuration')
    return n


def local_file(root, name, maximum):
    p = root / name
    st = p.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or not 0 < st.st_size <= maximum:
        raise ValueError('Unsafe or oversized Whisper file')
    return p


def read_config(root):
    c = json.loads(local_file(root, 'config.json', 256*1024).read_bytes())
    if c.get('model_type') != 'whisper' or any(k in c for k in ('auto_map','model_file','quantization_config','quantization','custom_pipelines')):
        raise ValueError('Expected standard Whisper weights')
    bounds = {'d_model':(8,1280), 'encoder_layers':(1,32), 'decoder_layers':(1,32),
              'encoder_attention_heads':(1,32), 'decoder_attention_heads':(1,32),
              'encoder_ffn_dim':(8,5120), 'decoder_ffn_dim':(8,5120), 'vocab_size':(8,53000),
              'num_mel_bins':(4,128), 'max_source_positions':(8,1500), 'max_target_positions':(8,512)}
    clean = {k:integer(c,k,*v) for k,v in bounds.items()}
    for key in ('bos_token_id','eos_token_id','pad_token_id','decoder_start_token_id'):
        clean[key] = integer(c,key,0,clean['vocab_size']-1)
    if any(clean['d_model']%clean[k] for k in ('encoder_attention_heads','decoder_attention_heads')):
        raise ValueError('Unsupported Whisper head size')
    return clean


def decode_map(root, vocab_size):
    # Decode only the standard byte-to-Unicode vocabulary. Never instantiate
    # repository-defined tokenizer processors, regexes, templates, or code.
    data = json.loads(local_file(root,'tokenizer.json',12*1024*1024).read_bytes())
    vocab = data['model']['vocab']
    if not isinstance(vocab,dict) or len(vocab)>vocab_size:
        raise ValueError('Unsupported Whisper vocabulary')
    keep = list(range(33,127))+list(range(161,173))+list(range(174,256))
    chars = keep[:]; extra=0
    for i in range(256):
        if i not in keep:
            keep.append(i);chars.append(256+extra);extra+=1
    reverse=dict(zip(map(chr,chars),keep)); decoded={}; specials={}
    for s,n in vocab.items():
        if type(n) is not int or not 0<=n<vocab_size or len(s)>1024 or n in decoded:
            raise ValueError('Invalid vocabulary entry')
        if s.startswith('<|') and s.endswith('|>'): specials[s]=n
        elif all(ch in reverse for ch in s): decoded[n]=bytes(reverse[ch] for ch in s)
    for t in data.get('added_tokens',[]):
        if isinstance(t,dict) and t.get('special') is True and type(t.get('id')) is int and 0<=t['id']<vocab_size:
            decoded.pop(t['id'],None)
            s=t.get('content')
            if isinstance(s,str) and len(s)<=32 and s.startswith('<|') and s.endswith('|>'): specials[s]=t['id']
    return decoded,specials


def transcribe(root,pcm):
    import numpy as np
    import torch
    from safetensors import safe_open
    from transformers import WhisperConfig, WhisperForConditionalGeneration, WhisperFeatureExtractor
    c=read_config(root); decoded,specials=decode_map(root,c['vocab_size']); weights=local_file(root,'model.safetensors',4*1024**3)
    if any(root.glob('model-*.safetensors')): raise ValueError('Sharded Whisper is unsupported')
    torch.set_num_threads(2);torch.set_num_interop_threads(1)
    cfg=WhisperConfig(**c);cfg._attn_implementation='eager'
    with torch.device('meta'):
        model=WhisperForConditionalGeneration(cfg)
    expected=model.state_dict(); tied='proj_out.weight'; source='model.decoder.embed_tokens.weight'
    with weights.open('rb') as fd:
        prefix=fd.read(8)
        if len(prefix)!=8 or not 0<struct.unpack('<Q',prefix)[0]<=8*1024**2: raise ValueError('Oversized tensor header')
    with safe_open(str(weights),framework='pt',device='cpu') as sf:
        keys=set(sf.keys()); missing=set(expected)-keys
        if keys-set(expected) or missing not in (set(),{tied}) or not keys: raise ValueError('Unexpected Whisper tensor names')
        total=0
        for name in keys:
            t=sf.get_slice(name); ref=expected[name]
            if tuple(t.get_shape())!=tuple(ref.shape) or t.get_dtype() not in ('F16','BF16','F32'): raise ValueError('Unexpected Whisper tensor layout')
            total+=ref.numel()*4
        if total>3*1024**3: raise ValueError('Whisper model exceeds local CPU processing limit')
        state={k:sf.get_tensor(k).float() for k in keys}
        if missing: state[tied]=state[source]
        model.load_state_dict(state,strict=True,assign=True)
    model.eval(); del state
    samples=np.frombuffer(pcm,dtype='<i2').astype('float32')/32768
    # Whisper expects exactly two frames per encoder position. Refuse to drop audio.
    frames=2*c['max_source_positions']; count=frames*160
    if len(samples)>count: raise ValueError('Audio exceeds model context')
    features=WhisperFeatureExtractor(feature_size=c['num_mel_bins'],sampling_rate=16000,hop_length=160,n_fft=400)
    x=features(samples,sampling_rate=16000,max_length=count,padding='max_length',return_tensors='pt').input_features
    tokens=[c['decoder_start_token_id']]; predicted=[]
    with torch.inference_mode():
        encoder=model.model.encoder(x,return_dict=True)
        # Multilingual Whisper predicts its language token before the task. Only
        # the scalar IDs below are used from the verified tokenizer data.
        if '<|en|>' in specials and '<|transcribe|>' in specials:
            scores=model(encoder_outputs=encoder,decoder_input_ids=torch.tensor([tokens]),use_cache=False).logits[0,-1]
            langs=[n for k,n in specials.items() if len(k) in (6,7) and k.startswith('<|') and k.endswith('|>') and k[2:-2].isascii() and k[2:-2].isalpha() and k[2:-2].islower()]
            if langs: tokens.append(max(langs,key=lambda n:float(scores[n])))
            tokens.append(specials['<|transcribe|>'])
        if '<|notimestamps|>' in specials: tokens.append(specials['<|notimestamps|>'])
        past=None
        for _ in range(min(128,c['max_target_positions']-len(tokens))):
            out=model(encoder_outputs=encoder,decoder_input_ids=torch.tensor([tokens if past is None else tokens[-1:]]),past_key_values=past,use_cache=True)
            past=out.past_key_values; token=int(out.logits[0,-1].argmax());
            if token==c['eos_token_id']: break
            tokens.append(token);predicted.append(token)
    return b''.join(decoded.get(n,b'') for n in predicted).decode('utf-8',errors='replace').strip()[:4096]

if __name__=='__main__':
    try:
        raw=sys.stdin.buffer.read(960002)
        if not 2<=len(raw)<=960000 or len(raw)%2: raise ValueError('Invalid PCM')
        sys.stdout.write(json.dumps({'text':transcribe(Path(sys.argv[1]),raw)}))
    except Exception:
        sys.stderr.write('Whisper could not process this verified model or audio.');sys.exit(1)

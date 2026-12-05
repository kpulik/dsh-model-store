import { request } from 'node:http';

// This is the durable DSH route; the model is the exact library entry, never 'current'.
export const LOCAL_PROVIDER = 'dsh-model-store-local';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function localConnection(runtime, provider, id) {
  if (provider !== LOCAL_PROVIDER || !id) throw new Error('Invalid Local model selection.');
  const conn = runtime.connection(id);
  if (conn?.model !== id || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(conn.baseURL)
      || !conn.apiKey || typeof conn.apiKey !== 'string') throw new Error('Invalid managed Local connection.');
  return { ...conn };
}

async function messagesFor(options, attachments) {
  const messages = options.system ? [{ role: 'system', content: options.system }] : [];
  let images=0;for (const { role, content } of options.messages) {
    // Native declaration changes have no wire equivalent on this text-only route.
    if (role === 'developer' && content.every(b => ['tool-addition', 'tool-removal'].includes(b.type))) continue;
    if (!['user', 'assistant', 'system'].includes(role)) throw new Error('Local supports text conversations without tool history.');
    const parts = content.filter(b => !(role === 'assistant' && b.type === 'reasoning'));
    if(role==='user' && attachments && parts.some(b=>b.type==='image')) {
      const blocks=[];for(const b of parts){if(b.type==='text'&&typeof b.text==='string'){blocks.push({type:'text',text:b.text});continue;}
        if(b.type!=='image'||b.offloaded||++images>1||!(b.attachment?.bytes>0&&b.attachment.bytes<=1048576)||!(b.attachment.width*b.attachment.height<=4194304))throw Error('Local vision accepts one inline raster per conversation (maximum 1 MiB / 4 MP).');
        const {ref,data}=await attachments.readImage(b.attachment,options.signal);if(!['image/png','image/webp','image/jpeg'].includes(ref.mediaType)||data.byteLength!==ref.bytes||ref.bytes>1048576)throw Error('Unsupported verified image.');
        blocks.push({type:'image_url',image_url:{url:`data:${ref.mediaType};base64,${Buffer.from(data).toString('base64')}`}});
      }messages.push({role,content:blocks});continue;
    }
    if (parts.some(b => b.type !== 'text' || typeof b.text !== 'string')) throw new Error('Local supports text only; start a text-only chat.');
    if (parts.length) messages.push({ role, content: parts.map(b => b.text).join('') });
  }
  return messages;
}

// Direct numeric loopback socket: no redirects, proxy, SDK endpoint defaults or ambient credentials.
function complete(connection, body, signal) {
  return new Promise((resolve, reject) => {
    const req = request(`${connection.baseURL}/chat/completions`, {
      method: 'POST', agent: false, signal,
      headers: { authorization: `Bearer ${connection.apiKey}`, 'content-type': 'application/json' },
    }, async res => {
      try {
        if (res.statusCode !== 200) throw new Error(`Managed Local runtime rejected chat (HTTP ${res.statusCode}).`);
        let size = 0;
        const parts = [];
        for await (const part of res) {
          size += part.length;
          if (size > MAX_RESPONSE_BYTES) throw new Error('Managed Local reply exceeded size limit.');
          parts.push(part);
        }
        let value;
        try { value = JSON.parse(Buffer.concat(parts).toString('utf8')); }
        catch { throw new Error('Managed Local runtime returned invalid JSON.'); }
        resolve(value);
      } catch (err) { res.destroy(); reject(err); }
    });
    req.once('error', reject);
    req.setTimeout(600_000, () => req.destroy(new Error('Managed Local runtime timed out.')));
    req.end(JSON.stringify(body));
  });
}

async function* dispatch(runtime, lease, options, attachments, preparedMessages) {
  const { signal, model, provider } = options;
  signal?.throwIfAborted();
  const current = localConnection(runtime, provider, model);
  if (current.model !== lease.model || current.apiKey !== lease.apiKey || current.baseURL !== lease.baseURL) {
    throw new Error('Managed Local runtime changed; retry the turn.');
  }
  const response = await complete(current, {
    model, messages: preparedMessages??await messagesFor(options,attachments), stream: false,
    max_tokens: options.maxTokens, temperature: options.temperature, stop: options.stop,
  }, signal);
  const choice = response?.choices?.[0];
  if (choice?.message?.role !== 'assistant' || typeof choice.message.content !== 'string'
      || !choice.message.content || choice.message.tool_calls?.length || !['stop', 'length'].includes(choice.finish_reason)) {
    throw new Error('Managed Local runtime returned no usable text completion.');
  }
  const text = choice.message.content;
  const reasoning=choice.message.reasoning_content;let index=0;
  if(typeof reasoning==='string'&&reasoning){yield {type:'block-start',index:0,blockType:'reasoning'};yield {type:'reasoning-delta',index:0,text:reasoning};yield {type:'block-end',index:0,block:{type:'reasoning',text:reasoning}};index++;}
  yield { type: 'block-start', index, blockType: 'text' };
  yield { type: 'text-delta', index, text };
  yield { type: 'block-end', index, block: { type: 'text', text } };
  const { prompt_tokens, completion_tokens } = response.usage ?? {};
  if ([prompt_tokens, completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
    yield { type: 'usage', usage: { inputTokens: prompt_tokens, outputTokens: completion_tokens, totalTokens: prompt_tokens + completion_tokens } };
  }
  yield { type: 'finish', reason: { kind: choice.finish_reason === 'length' ? 'max-tokens' : 'stop' } };
}

export async function temporaryCompletion(runtime, id, messages, signal) {
  const lease = localConnection(runtime, LOCAL_PROVIDER, id);
  const options = {provider:LOCAL_PROVIDER,model:id,signal,messages:messages.map(m=>({role:m.role,content:[{type:'text',text:m.content}]}))};
  let text=''; for await (const chunk of dispatch(runtime,lease,options)) if(chunk.type==='text-delta') text+=chunk.text;
  return text;
}

export function registerLocalProvider(ctx, runtime, library) {
  // Structural implementation of the installed LlmAdapter. Registration is fiber-owned.
  const imgs=s=>s.status==='running'&&s.imageInput&&ctx.get?.('attachments');
  const localRows=async()=> (await library.list()).filter(j=>j.id&&(!j.status||j.status==='completed')&&(!j.operations||j.operations.includes('chat')));
  const describe=(j,s)=>({provider:LOCAL_PROVIDER,id:j.id,name:j.name||j.id,...j.repo&&{description:j.repo},inputModalities:s.id===j.id&&imgs(s)?['text','image']:['text']});
  const adapter = {
    providerInfo: () => ({ id: LOCAL_PROVIDER, name: 'Local' }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => ({ width: image.width, height: image.height, maxBytes: image.bytes }),
    async listModels() {
      const s = runtime.status();
      if(library)return (await localRows()).map(j=>describe(j,s));
      return s.status === 'running' ? [{ provider: LOCAL_PROVIDER, id: s.id, name: s.name, inputModalities: imgs(s) ? ['text','image'] : ['text'] }] : [];
    },
    async resolveModel(provider, id, signal) {
      signal?.throwIfAborted();
      // Metadata lookup on restoration must work even when stopped. Only dispatch requires a live lease.
      const s = runtime.status();
      if(library){if(provider!==LOCAL_PROVIDER||!id)throw Error('Invalid local model selection.');const row=(await localRows()).find(j=>j.id===id);signal?.throwIfAborted();return {...describe(row??{id},s),context:{contextWindow:(s.id===id&&s.settings?.contextLength)||row?.contextLength||4096}};}
      return { provider, id, name: s.id === id ? s.name : id, inputModalities: imgs(s)&&s.id===id ? ['text','image'] : ['text'], context: { contextWindow: (s.id === id && s.settings?.contextLength) || 4096 } };
    },
    async prepareCall(provider, id, signal) {
      const info = await this.resolveModel(provider, id, signal);
      if(library)return {model:info,async *stream(options){
        if(options.provider!==provider||options.model!==id)throw Error('Prepared local model selection changed.');
        const sendSignal=signal&&options.signal?AbortSignal.any([signal,options.signal]):options.signal??signal;
        sendSignal?.throwIfAborted();const call={...options,signal:sendSignal};
        const messages=await messagesFor(call,info.inputModalities.includes('image')?imgs(runtime.status()):undefined);
        if(!messages.length)throw Error('No local chat messages.');sendSignal?.throwIfAborted();
        const release=await library.acquire(id,sendSignal);
        try{sendSignal?.throwIfAborted();const lease=localConnection(runtime,provider,id);yield* dispatch(runtime,lease,call,undefined,messages);}finally{release();}
      }};
      const lease = localConnection(runtime, provider, id);
      return { model: info, stream: options => dispatch(runtime, lease, options, info.inputModalities.includes('image')?imgs(runtime.status()):undefined) };
    },
    async *stream(options) { yield* (await this.prepareCall(options.provider, options.model, options.signal)).stream(options); },
  };
  return ctx.llm.registerAdapter([LOCAL_PROVIDER], adapter);
}

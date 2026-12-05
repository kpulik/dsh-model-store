import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { registerLocalProvider, LOCAL_PROVIDER as provider } from '../local-provider.js';

const model = 'library-entry-A';
const text = value => ({ type: 'text', text: value });
const options = { provider, model, messages: [{ role: 'user', content: [text('Hello')] }] };
function fixture() {
  let adapter;
  const state = { running: true, url: 'http://127.0.0.1:1/v1', key: 'test-private-key' };
  registerLocalProvider({ llm: { registerAdapter(routes, a) { assert.deepEqual(routes, [provider]); adapter = a; } } }, {
    status: () => state.running ? { status: 'running', id: model, name: 'Tiny' } : { status: 'idle' },
    connection: id => {
      if (!state.running || id !== model) throw new Error('not running');
      return { baseURL: state.url, apiKey: state.key, model: id };
    },
  });
  return { state, adapter };
}
async function collect(stream) { const result = []; for await (const chunk of stream) result.push(chunk); return result; }
async function server(t, handler) {
  const http = createServer(handler);
  await new Promise((resolve, reject) => http.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => http.close(resolve)));
  return `http://127.0.0.1:${http.address().port}/v1`;
}

test('advertises running model only; restored metadata never points at the latest model', async () => {
  const { state, adapter } = fixture();
  assert.deepEqual(adapter.providerInfo(), { id: provider, name: 'Local' });
  assert.equal((await adapter.listModels())[0].id, model);
  const call = await adapter.prepareCall(provider, model);
  state.running = false;
  assert.deepEqual(await adapter.listModels(), []);
  assert.equal((await adapter.resolveModel(provider, model)).id, model);
  await assert.rejects(collect(call.stream(options)), /not running/);
  await assert.rejects(adapter.prepareCall(provider, model), /not running/);
  state.running = true;
  await assert.rejects(adapter.prepareCall(provider, 'other'), /not running/);
  state.key = 'different-lease';
  await assert.rejects(collect(call.stream(options)), /changed/);
});

test('cold picker lists, resolves and prepares without running; only iterating sends and holds a lease', async t=>{
  let adapter,starts=0,releases=0,connections=0;const url=await server(t,(_req,res)=>res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}]})));
  const runtime={status:()=>({status:'stopped'}),connection:id=>{connections++;return {model:id,baseURL:url,apiKey:'test'};}};
  registerLocalProvider({llm:{registerAdapter:(_,a)=>adapter=a}},runtime,{list:async()=>[{id:model,name:'Tiny',contextLength:8192},{id:'vectors',operations:['embed']},{id:'unfinished',status:'paused'}],acquire:async id=>{assert.equal(id,model);starts++;return ()=>releases++;}});
  assert.deepEqual((await adapter.listModels()).map(j=>j.id),[model]);assert.equal((await adapter.resolveModel(provider,model)).context.contextWindow,8192);
  const call=await adapter.prepareCall(provider,model),iter=call.stream(options);assert.equal(starts,0);assert.equal(connections,0);
  await assert.rejects(collect(call.stream({...options,model:'other'})),/selection changed/);await assert.rejects(collect(call.stream({...options,signal:AbortSignal.abort()})),{name:'AbortError'});assert.equal(starts,0);
  assert.equal((await iter.next()).value.type,'block-start');assert.equal(starts,1);assert.equal(releases,0);await iter.return();assert.equal(releases,1);
});
test('authenticated loopback completion converts to native text, usage and finish chunks', async t => {
  const { state, adapter } = fixture();
  let seen;
  state.url = await server(t, async (req, res) => {
    let data = ''; for await (const chunk of req) data += chunk;
    seen = [req.url, req.headers.authorization, JSON.parse(data)];
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'world' }, finish_reason: 'length' }], usage: { prompt_tokens: 4, completion_tokens: 2 } }));
  });
  const actual = await collect(adapter.stream({ ...options, system: 'Be brief', tools: [{ name: 'unavailable' }], maxTokens: 2 }));
  assert.deepEqual(seen, ['/v1/chat/completions', 'Bearer test-private-key', { model, messages: [
    { role: 'system', content: 'Be brief' }, { role: 'user', content: 'Hello' },
  ], stream: false, max_tokens: 2 }]);
  assert.deepEqual(actual, [
    { type: 'block-start', index: 0, blockType: 'text' }, { type: 'text-delta', index: 0, text: 'world' },
    { type: 'block-end', index: 0, block: text('world') },
    { type: 'usage', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ]);
});

test('rejects foreign endpoints, redirects, tools, images and cancellation', async t => {
  const { state, adapter } = fixture();
  state.url = 'https://example.invalid/v1';
  await assert.rejects(collect(adapter.stream(options)), /Invalid managed/);
  let requests = 0;
  state.url = await server(t, (req, res) => { requests++; res.writeHead(302, { location: 'http://example.invalid/' }); res.end(); });
  await assert.rejects(collect(adapter.stream(options)), /302/);
  for (const message of [{ role: 'tool', content: [text('history')] }, { role: 'user', content: [{ type: 'image' }] }]) {
    await assert.rejects(collect(adapter.stream({ ...options, messages: [message] })), /Local supports text/);
  }
  await assert.rejects(collect(adapter.stream({ ...options, signal: AbortSignal.abort() })), { name: 'AbortError' });
  assert.equal(requests, 1);
});

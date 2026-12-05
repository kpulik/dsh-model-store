import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import { fstatSync, readSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Downloads } from '../downloads.js'

const body = Buffer.from('GGUF-fixture-weights')
const src = { repo: 'owner/repo', revision: 'f'.repeat(40), name: 'quant/a.gguf', size: body.length, sha256: createHash('sha256').update(body).digest('hex') }
const info = (d = src) => Response.json([{ path: d.name, type: 'file', size: d.size, lfs: { size: d.size, oid: d.sha256 } }])
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-model-store-test-'))
  const stores = []
  t.after(async () => {
    await Promise.all(stores.map(s => s.close()))
    if (path.dirname(root) === os.tmpdir().replace(/\/$/, '') && path.basename(root).startsWith('dsh-model-store-test-')) await fs.rm(root, { recursive: true })
  })
  return { root, open(request, space, onPublished) { const s = new Downloads(root, { request, space, onPublished }); stores.push(s); return s } }
}
async function wait(store, pred) {
  for (let i = 0; i < 350; i++) {
    const j = (await store.list())[0]
    if (j && pred(j)) return j
    await delay(10)
  }
  assert.fail(`Timed out: ${JSON.stringify(await store.list())}`)
}

function hub(file, d = src) {
  return async (url, options) => {
    if (url.includes('/paths-info/')) {
      assert.equal(url, `https://huggingface.co/api/models/${d.repo}/paths-info/${d.revision}`)
      assert.equal(options.body.get('paths'), d.name)
      return info(d)
    }
    assert.equal(url, `https://huggingface.co/${d.repo}/resolve/${d.revision}/${d.name}`)
    return file(options)
  }
}

test('deduplicates, publishes verified bytes, restores without network', async t => {
  const { open } = await setup(t); let calls = 0
  let published=0;const a = open(hub(() => { calls++; return new Response(body) }),undefined,()=>published++)
  const [j,k] = await Promise.all([a.start(src), a.start(src)])
  assert.equal(j.id, k.id)
  const done = await wait(a, j => j.status === 'completed')
  assert.deepEqual(await fs.readFile(done.path), body); assert.equal(calls, 1); assert.equal(published,1)
  await a.close(); const b = open(() => assert.fail('unexpected network'))
  assert.deepEqual(await b.list(), [done]); assert.deepEqual(await b.start(src), done)
})

test('restored artifact is rehashed and leased by descriptor, not a mutable pathname', async t => {
  const { open, root } = await setup(t)
  const a = open(hub(() => new Response(body))); await a.start(src)
  const j = await wait(a,j=>j.status === 'completed'); await a.close()
  const b = open(() => assert.fail('no network for execution'))
  const lease = await b.verifiedArtifact(j.id)
  try {
    assert.equal(lease.id,j.id); assert.equal(lease.sha256,src.sha256)
    const swap = path.join(root,j.id,'swap'); await fs.writeFile(swap, Buffer.alloc(body.length)); await fs.rename(swap,j.path)
    const data = Buffer.alloc(body.length); assert.equal(readSync(lease.fd,data,0,data.length,0),data.length); assert.deepEqual(data,body)
    await assert.rejects(b.verifiedArtifact(j.id),/changed/)
  } finally { await lease.close() }
  assert.throws(()=>fstatSync(lease.fd),{code:'EBADF'})
})

test('restored intact file stamps do not substitute for a content hash', async t => {
  const { open, root } = await setup(t)
  const a = open(hub(() => new Response(body))); await a.start(src)
  const j = await wait(a,j=>j.status === 'completed'); await a.close()
  const meta = path.join(root,j.id,'source.json'), receipt = JSON.parse(await fs.readFile(meta,'utf8'))
  receipt.sha256 = 'a'.repeat(64); await fs.writeFile(meta,JSON.stringify(receipt))
  await assert.rejects(open().verifiedArtifact(j.id),/SHA-256/)
})

for (const target of ['partial','file-link','dir-link','root-link','modified','receipt-link']) test(`execution lease rejects ${target}`, async t => {
  const { open, root } = await setup(t)
  const a = open(hub(() => new Response(target === 'partial' ? body.subarray(0,4) : body))); await a.start(src)
  const j = await wait(a,j=>j.status !== 'downloading'), dir = path.join(root,j.id)
  if (target === 'modified') await fs.writeFile(j.path, Buffer.alloc(src.size))
  if (target === 'root-link') {
    const nested = path.join(root,'alias'); await fs.symlink(root,nested,'dir'); await assert.rejects(new Downloads(nested).verifiedArtifact(j.id), /unsafe/i); return
  }
  const item = {'file-link':j.path,'dir-link':dir,'receipt-link':path.join(dir,'source.json')}[target]
  if (item) { const moved = path.join(root,'moved'); await fs.rename(item,moved); await fs.symlink(moved,item,target === 'dir-link' ? 'dir' : 'file') }
  await assert.rejects(a.verifiedArtifact(j.id),/unsafe|changed|completed/i)
})

test('verified receipt survives crash just before publication; rejects replaced file', async t => {
  const { root, open } = await setup(t)
  const a = open(hub(() => new Response(body))); await a.start(src)
  const job = await wait(a, j => j.status === 'completed'); await a.close()
  const dir = path.join(root, job.id), part = path.join(dir, 'model.part')
  assert.equal(job.path, path.join(dir, 'model.gguf'))
  await fs.rename(job.path, part) // Recreate the pre-publication state.
  const b = open(hub(() => assert.fail('full partial must not download again')))
  assert.equal((await b.list())[0].status, 'paused'); await b.start(src)
  await wait(b, j => j.status === 'completed'); await b.close()
  const replacement = path.join(dir, 'replacement')
  await fs.writeFile(replacement, Buffer.alloc(src.size))
  await fs.rename(replacement, job.path)
  const c = open(hub(() => assert.fail('existing destination must not be overwritten')))
  assert.notEqual((await c.list())[0].status, 'completed'); await c.start(src)
  assert.match((await wait(c, j => j.status === 'error')).error, /already exists/)
})

for (const mode of ['range', 'ignored', 'invalid']) test(`partial restart: ${mode} range response`, async t => {
  const { open } = await setup(t)
  const a = open(hub(() => new Response(body.subarray(0, 6))))
  await a.start(src)
  assert.equal((await wait(a, j => j.status === 'error')).received, 6)
  await a.close()
  const b = open(hub(({ headers }) => {
    assert.equal(headers.range, 'bytes=6-')
    if (mode === 'ignored') return new Response(body)
    return new Response(body.subarray(6), { status: 206, headers: { 'content-range': `bytes ${mode === 'invalid' ? 0 : 6}-${body.length - 1}/${body.length}` } })
  }))
  assert.equal((await b.list())[0].status, 'paused'); await b.start(src)
  const end = await wait(b, j => j.status !== 'downloading')
  if (mode === 'invalid') { assert.match(end.error, /Content-Range/); assert.equal(end.received, 6) }
  else { assert.equal(end.status, 'completed'); assert.deepEqual(await fs.readFile(end.path), body) }
})

test('pause and close abort active transfers; resume only on explicit start', async t => {
  const { open } = await setup(t)
  const a = open(hub(({signal}) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(body.subarray(0, 3)); signal.addEventListener('abort', () => controller.error(Error('aborted')), {once:true})
    }
  }))))
  const job = await a.start(src); await wait(a, j => j.received === 3)
  assert.equal((await a.pause(job.id)).status, 'paused')
  await a.start(src); await a.close()
  assert.equal((await a.list())[0].status, 'paused'); await assert.rejects(a.start(src), /closed/)
})

test('catalog nested Looped model selection resumes by full path and leases a fixed local filename',async t=>{
  const {details}=await import('../catalog.js'),{root,open}=await setup(t),name='gguf/LFM3-1.7B-loop-8-11-Q8_0.gguf',d={...src,repo:'vaultpls/LFM3-1.7B-Looped',name};
  const sibling=rfilename=>({rfilename,size:d.size,lfs:{size:d.size,sha256:d.sha256}});t.mock.method(globalThis,'fetch',async()=>Response.json({id:d.repo,sha:d.revision,siblings:[sibling(name),sibling('gguf/LFM3-1.7B-DSpark-loop-taps-Q8_0.gguf')]}));const catalog=await details(d.repo);assert.deepEqual(catalog.files.map(f=>f.name),[name]);const pick={repo:catalog.repo,revision:catalog.revision,...catalog.files[0],transport:'https'};
  const a=open(hub(()=>new Response(body.subarray(0,6)),d));const first=await a.start(pick);await wait(a,j=>j.status==='error');await a.close();const b=open(hub(({headers})=>{assert.equal(headers.range,'bytes=6-');return new Response(body.subarray(6),{status:206,headers:{'content-range':`bytes 6-${body.length-1}/${body.length}`}});},d));const same=await b.start(pick);assert.equal(same.id,first.id);await wait(b,j=>j.status==='completed');await b.close();
  const c=open(()=>assert.fail('no network after reopen')),stored=(await c.list())[0];assert.equal(stored.name,name);assert.equal(stored.path,path.join(root,stored.id,'model.gguf'));const lease=await c.verifiedArtifact(stored.id);try{assert.equal(lease.name,name);assert.deepEqual(await fs.readFile(lease.path),body);}finally{await lease.close();}await c.remove(stored.id,'model');assert.deepEqual(await c.list(),[]);
});

test('removes verified library entry after restart, preserving unrelated files', async t => {
  const { root, open } = await setup(t)
  const a = open(hub(() => new Response(body))); await a.start(src)
  const j = await wait(a, j => j.status === 'completed'); await a.close()
  const keep = path.join(root, j.id, 'notes.txt'); await fs.writeFile(keep, 'keep')
  const b = open(() => assert.fail('removal needs no network'))
  assert.equal(j.removePath, j.path)
  await assert.rejects(b.remove(j.id, 'transfer'), /confirmation is stale/)
  await assert.rejects(b.remove(j.id), /Expected removal kind/)
  assert.deepEqual(await fs.readFile(j.path), body)
  assert.deepEqual(await b.remove(j.id, 'model'), {id:j.id, removed:true})
  assert.deepEqual(await b.list(), []); assert.deepEqual(await open().list(), [])
  await assert.rejects(fs.stat(j.path), {code:'ENOENT'}); assert.equal(await fs.readFile(keep,'utf8'),'keep')
  await assert.rejects(b.remove('../notes.txt','model'), /Unknown/)
})

test('discards a running transfer, closes its writer, prevents concurrent restart', async t => {
  const { open } = await setup(t)
  const a = open(hub(({signal}) => new Response(new ReadableStream({
    start(c) { c.enqueue(body.subarray(0, 4)); signal.addEventListener('abort', () => c.error(Error('abort'))) }
  }))))
  await a.start(src); const j = await wait(a, j => j.received === 4)
  await assert.rejects(a.remove(j.id, 'model'), /confirmation is stale/)
  const removing = a.remove(j.id, 'transfer')
  await assert.rejects(a.start(src), /Removal in progress/)
  assert.deepEqual(await removing, {id:j.id, removed:true}); assert.deepEqual(await a.list(), [])
  await assert.rejects(fs.stat(j.removePath), {code:'ENOENT'})
})

test('legacy partial without ownership marker stays untouched; retry works after moving it aside', async t => {
  const { root, open } = await setup(t)
  const a = open(hub(() => new Response(body.subarray(0,4)))); await a.start(src)
  const j = await wait(a, j => j.status === 'error'); await a.close()
  const dir = path.join(root, j.id), meta = path.join(dir, 'source.json')
  await fs.writeFile(meta, JSON.stringify({...src, verified:null}))
  const b = open(hub(() => new Response(body))); await b.start(src)
  assert.match((await wait(b,j => j.status === 'error')).error,/legacy partial/)
  await assert.rejects(b.remove(j.id, 'transfer'),/unmanaged/)
  const aside = path.join(dir, 'keep.part'); await fs.rename(j.removePath, aside)
  await b.start(src); await wait(b,j => j.status === 'completed')
  assert.deepEqual(await fs.readFile(aside),body.subarray(0,4))
})

test('refuses externally hard-linked files and preserves their contents', async t => {
  const { root, open } = await setup(t)
  const a = open(hub(() => new Response(body))); await a.start(src)
  const j = await wait(a, j => j.status === 'completed')
  await fs.link(j.path, path.join(root, 'extra-link'))
  await assert.rejects(a.remove(j.id, 'model'), /multiply linked/)
  assert.deepEqual(await fs.readFile(j.path), body)
})

for (const target of ['final', 'partial', 'receipt', 'linked-directory']) test(`removal refuses replaced ${target}`, async t => {
  const { root, open } = await setup(t)
  const a = open(hub(() => new Response(target === 'partial' ? body.subarray(0, 4) : body)))
  await a.start(src); const j = await wait(a, j => j.status !== 'downloading')
  const dir = path.join(root, j.id)
  if (target === 'linked-directory') {
    const moved = path.join(root, 'outside'); await fs.rename(dir, moved); await fs.symlink(moved, dir, 'dir')
    await assert.rejects(a.remove(j.id, 'model'), /unsafe/); assert.deepEqual(await fs.readFile(j.path), body)
  } else {
    const file = target === 'receipt' ? path.join(dir, 'source.json') : j.removePath
    const tmp = path.join(dir, 'replacement'); await fs.writeFile(tmp, Buffer.alloc(j.received, 42)); await fs.rename(tmp, file)
    await assert.rejects(a.remove(j.id, target === 'partial' ? 'transfer' : 'model'), /replaced or unmanaged/)
    assert.deepEqual(await fs.readFile(file),Buffer.alloc(j.received,42))
    if (target === 'receipt') assert.deepEqual(await fs.readFile(j.path),body)
  }
})

test('rejects bad metadata, malformed identity and unsafe paths', async t => {
  const { open } = await setup(t)
  const a = open(url => { assert.ok(url.includes('paths-info')); return info({...src, sha256: '0'.repeat(64)}) })
  for (const override of [{name:'../escape.gguf'}, {name:'c:\\escape.gguf'}, {repo:'a/../../b'}, {revision:'main'}, {size:-4}]) await assert.rejects(a.start({...src, ...override}))
  await a.start(src); assert.match((await wait(a,j => j.status === 'error')).error,/metadata/)
})

test('corruption never publishes; discards corrupt bytes and permits retry', async t => {
  const { open } = await setup(t); let attempts = 0
  const a = open(hub(() => new Response(++attempts === 1 ? Buffer.alloc(body.length) : body)))
  await a.start(src); const j = await wait(a, j => j.status === 'error')
  assert.match(j.error, /SHA-256/); assert.equal(j.received, 0); await assert.rejects(fs.stat(j.path), {code:'ENOENT'})
  await a.start(src); await wait(a,j => j.status === 'completed')
})

test('preflights free space and preserves collisions', async t => {
  const { open } = await setup(t)
  const a = open(hub(() => assert.fail('no bytes expected')), async () => ({bavail:0n,bsize:4096n}))
  await a.start(src); const j = await wait(a, j => j.status === 'error'); assert.match(j.error, /free disk/)
  await fs.writeFile(j.path, 'keep'); await a.start(src)
  assert.match((await wait(a, j => j.status === 'error')).error,/already exists/); assert.equal(await fs.readFile(j.path, 'utf8'),'keep')
})

test('refuses redirected private hosts and symlink partial files', async t => {
  const { open, root } = await setup(t)
  const a = open(hub(() => new Response(null, {status:302, headers:{location:'https://localhost/secret'}})))
  await a.start(src); const job = await wait(a,j => j.status === 'error'); assert.match(job.error,/redirect/)
  const victim = path.join(root, 'keep'), partial = path.join(path.dirname(job.path), 'model.part')
  assert.equal(path.dirname(partial), path.join(root, job.id)); await fs.unlink(partial)
  await fs.writeFile(victim, 'keep'); await fs.symlink(victim, partial)
  await a.start(src); assert.match((await wait(a,j=>j.status === 'error')).error,/unsafe/); assert.equal(await fs.readFile(victim,'utf8'),'keep')
})

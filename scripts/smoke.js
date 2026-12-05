// Real Hub smoke test. Only this fixed, small public fixture may be downloaded.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { details, estimate, estimateGGUF, hardware } from '../catalog.js';
import { card, search } from '../hub-browser.js';
import { Downloads } from '../downloads.js';

const repo = 'ggml-org/test-model-stories260K';
const results = await search('stories260K');
assert.ok(results.some(m => m.id === repo), 'search returned the public fixture');
const trending = await search('', 'trending');
assert.ok(trending.length > 0, 'Hub returned trending GGUF repositories');
// Read a real publisher card and fit metadata, but never fetch its weights.
const example = await details('unsloth/Qwen4-35B-A3B-GGUF');
assert.ok(example.sharded.some(v => v.parts > 1 && v.size > 0), 'browser can compare the screenshot repository’s split variants');
const publisher = await card(example.repo, example.revision);
assert.ok(publisher.markdown.length > 100 && publisher.revision === example.revision, 'selected revision has publisher content');
const entry = await details(repo);
const file = entry.files.find(f => f.name === 'stories260K-f32.gguf');
assert.ok(file && file.size > 0 && file.size < 2_000_000, 'fixture fits smoke budget');
const host=hardware(), context=512;
const fit = await estimateGGUF(entry, file, host, context);
assert.ok(fit.bytes > file.size && fit.basis === 'architecture', 'selected fixture uses measured architecture, not a guessed total');
const base = await realpath(tmpdir());
const root = await mkdtemp(join(base, 'dsh-store-smoke-'));
const store = new Downloads(root);
let reopened;
try {
  const initial = await store.start({ repo, revision: entry.revision, ...file });
  const deadline = Date.now() + 90000;
  let job;
  do {
    job = (await store.list()).find(j => j.id === initial.id);
    if (['completed','error','paused'].includes(job?.status)) break;
    await delay(100);
  } while (Date.now() < deadline);
  assert.equal(job?.status, 'completed', job?.error || 'timed out');
  const bytes = await readFile(job.path);
  assert.equal(bytes.toString('ascii', 0, 4), 'GGUF');
  assert.equal(bytes.length, file.size);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
  await store.close();
  reopened = new Downloads(root);
  const installed=(await reopened.list()).find(j=>j.id===job.id && j.status==='completed');
  assert.ok(installed?.runConfig?.max_position_embeddings >= context, 'reopened file recovers its real context limit');
  assert.equal(estimate(file,installed.cacheConfig,host,context).bytes,fit.bytes,'Discover and the reopened download agree');
  // Delete only the model this run downloaded, under its unique temporary root.
  assert.equal(await realpath(job.path), join(root, initial.id, 'model.gguf'));
  assert.deepEqual(await reopened.remove(initial.id, 'model'), { id: initial.id, removed: true });
  await assert.rejects(readFile(job.path), { code: 'ENOENT' });
  await reopened.close();
  reopened = new Downloads(root);
  assert.equal((await reopened.list()).length, 0, 'deleted model must not reappear');
  console.log(JSON.stringify({ repo, revision: entry.revision, name: file.name, verifiedBytes: bytes.length, sha256: file.sha256, estimate: fit, trendingResults: trending.length, cardCharacters: publisher.markdown.length, splitVariants: example.sharded.length, persisted: true, removed: true }, null, 2));
} finally {
  await (reopened || store).close();
  const target = await realpath(root);
  assert.ok(target === root && dirname(target) === base && basename(target).startsWith('dsh-store-smoke-'));
  await rm(target, { recursive: true });
}

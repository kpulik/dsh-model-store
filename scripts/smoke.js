// Real Hub smoke test. Only this fixed, small public fixture may be downloaded.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { details, estimate, hardware, search } from '../catalog.js';
import { Downloads } from '../downloads.js';

const repo = 'ggml-org/test-model-stories260K';
const results = await search('stories260K');
assert.ok(results.some(m => m.id === repo), 'search returned the public fixture');
const entry = await details(repo);
const file = entry.files.find(f => f.name === 'stories260K-f32.gguf');
assert.ok(file && file.size > 0 && file.size < 2_000_000, 'fixture fits smoke budget');
const fit = estimate(file, entry.config, await hardware(), 4096);
assert.ok(fit.label && fit.note);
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
  assert.ok((await reopened.list()).some(j => j.id === job.id && j.status === 'completed'));
  // Delete only the model this run downloaded, under its unique temporary root.
  assert.equal(await realpath(job.path), join(root, initial.id, 'model.gguf'));
  assert.deepEqual(await reopened.remove(initial.id, 'model'), { id: initial.id, removed: true });
  await assert.rejects(readFile(job.path), { code: 'ENOENT' });
  await reopened.close();
  reopened = new Downloads(root);
  assert.equal((await reopened.list()).length, 0, 'deleted model must not reappear');
  console.log(JSON.stringify({ repo, revision: entry.revision, name: file.name, verifiedBytes: bytes.length, sha256: file.sha256, estimate: fit, persisted: true, removed: true }, null, 2));
} finally {
  await (reopened || store).close();
  const target = await realpath(root);
  assert.ok(target === root && dirname(target) === base && basename(target).startsWith('dsh-store-smoke-'));
  await rm(target, { recursive: true });
}

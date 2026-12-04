import { createHash, randomUUID } from 'node:crypto'
import { constants as C } from 'node:fs'
import * as fs from 'node:fs/promises'
import path from 'node:path'

const digest = (x) => createHash('sha256').update(x).digest('hex')
const nofollow = C.O_NOFOLLOW || 0
const absence = (err) => { if (err.code !== 'ENOENT') throw err; return null }
const stat = (p) => fs.lstat(p).catch(absence)
const encode = (s) => s.split('/').map(encodeURIComponent).join('/')

function descriptor({ repo, revision, name, size, sha256 }) {
  if (typeof repo !== 'string' || repo.length > 200 || !/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)?$/.test(repo)) throw Error('Invalid repository ID')
  if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)) throw Error('Expected a pinned commit SHA')
  if (typeof name !== 'string' || name.length > 1024 || !/\.gguf$/i.test(name) || name.split('/').some(s => !s || s === '.' || s === '..' || /[\\:\x00-\x1f\x7f]/.test(s))) throw Error('Invalid GGUF file path')
  if (!Number.isSafeInteger(size) || size <= 0 || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Expected LFS size and SHA-256')
  return { repo, revision, name, size, sha256 }
}
const key = (d) => digest(JSON.stringify([d.repo, d.revision, d.name]))
const snapshot = ({ id, repo, revision, name, size, sha256, received, status, path, part, error }) => ({ id, repo, revision, name, size, sha256, received, status, path, removePath: status === 'completed' ? path : part, error })
const locate = (root, d) => {
  const id = key(d), dir = path.join(root, id)
  // Never use a Hub path component as a directory or a writable host filename.
  return { id, dir, path: path.join(dir, 'model.gguf'), part: path.join(dir, 'model.part'), meta: path.join(dir, 'source.json') }
}

async function safeFile(file, flags) {
  const pre = await stat(file)
  if (pre && (!pre.isFile() || pre.nlink !== 1)) throw Error('Refusing unsafe library file')
  const fd = await fs.open(file, flags | nofollow, 0o600)
  try {
    const st = await fd.stat()
    if (!st.isFile() || st.nlink !== 1) throw Error('Refusing unsafe library file')
    return fd
  } catch (e) { await fd.close(); throw e }
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  if (!(await fs.lstat(dir)).isDirectory()) throw Error('Refusing unsafe library directory')
}

const bigStat = (p) => fs.lstat(p, { bigint: true }).catch(absence)
const inode = (s) => `${s.dev}:${s.ino}:${s.birthtimeNs}`
const stamp = (s) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`

async function persist(job, verified = null) {
  const temp = path.join(job.dir, `source-${randomUUID()}.tmp`)
  const previous = await bigStat(job.meta)
  if (previous && (!previous.isFile() || stamp(previous) !== job.receipt)) throw Error('Refusing to replace unknown receipt')
  await fs.writeFile(temp, JSON.stringify({ ...descriptor(job), partial: job.partial, verified }), { flag: 'wx', mode: 0o600 })
  const receipt = stamp(await bigStat(temp))
  // Commit the tiny receipt atomically. Path is a fixed child of a checked directory.
  await fs.rename(temp, job.meta)
  job.receipt = receipt; job.verified = verified
}

async function checkSource(d, request, signal) {
  const res = await request(`https://huggingface.co/api/models/${encode(d.repo)}/paths-info/${d.revision}`, {
    method: 'POST', body: new URLSearchParams({ paths: d.name }), redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
  })
  if (!res.ok) throw Error(`Hub metadata HTTP ${res.status}`)
  const data = await res.json()
  const f = Array.isArray(data) && data.find(x => x.type === 'file' && x.path === d.name)
  if (!f || f.size !== d.size || f.lfs?.size !== d.size || f.lfs?.oid !== d.sha256) throw Error('Pinned Hub LFS metadata does not match this download')
}

async function fetchWeights(job, request, headers, signal) {
  let url = new URL(`https://huggingface.co/${encode(job.repo)}/resolve/${job.revision}/${encode(job.name)}`)
  for (let hops = 0; hops < 8; hops++) {
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !/(^|\.)(huggingface\.co|hf\.co)$/.test(url.hostname)) throw Error('Refusing unexpected Hub redirect')
    const response = await request(url.href, { headers, redirect: 'manual', signal })
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    const next = response.headers.get('location')
    await response.body?.cancel()
    if (!next) throw Error('Hub redirect lacks a location')
    url = new URL(next, url)
  }
  throw Error('Too many Hub redirects')
}

export class Downloads {
  // Optional dependencies are only for deterministic, offline tests.
  constructor(root, { request = fetch, space = fs.statfs } = {}) {
    this.root = path.resolve(root); this.request = request; this.space = space
    this.jobs = new Map(); this.closed = false
  }
  async init() {
    this.ready ??= this.restore().catch(e => { this.ready = null; throw e })
    await this.ready
  }
  async restore() {
    const root = await stat(this.root)
    if (!root) return
    if (!root.isDirectory()) throw Error('Refusing unsafe library directory')
    for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[0-9a-f]{64}$/.test(entry.name)) continue
      try {
        const fd = await safeFile(path.join(this.root, entry.name, 'source.json'), C.O_RDONLY)
        let data, receipt
        try {
          const s = await fd.stat({ bigint: true }); if (s.size > 8192n) continue
          receipt = stamp(s); data = JSON.parse(await fd.readFile('utf8'))
        } finally { await fd.close() }
        const d = descriptor(data), j = { ...d, ...locate(this.root, d), receipt, verified: data.verified, partial: data.partial, error: null }
        if (j.id !== entry.name) continue
        const final = await fs.lstat(j.path, { bigint: true }).catch(absence), part = await stat(j.part)
        if (final?.isFile() && final.size === BigInt(j.size) && data.verified === stamp(final)) {
          j.status = 'completed'; j.received = j.size
        } else {
          j.status = 'paused'; j.received = part?.isFile() ? part.size : 0
        }
        this.jobs.set(j.id, j)
      } catch { /* Ignore directories without valid, locally generated receipts. */ }
    }
  }
  async list() { await this.init(); return [...this.jobs.values()].map(snapshot) }
  async start(input) {
    const d = descriptor(input)
    await this.init()
    if (this.closed) throw Error('Downloader is closed')
    const locations = locate(this.root, d)
    let j = this.jobs.get(locations.id)
    if (j?.removing) throw Error('Removal in progress')
    if (j && (j.size !== d.size || j.sha256 !== d.sha256)) throw Error('Conflicting metadata at pinned revision')
    if (j?.task || j?.status === 'completed') return snapshot(j)
    if (!j) { j = { ...d, ...locations, received: 0 }; this.jobs.set(j.id, j) }
    j.status = 'downloading'; j.error = null; j.ctrl = new AbortController()
    j.task = this.run(j, j.ctrl.signal).catch(e => {
      j.status = j.ctrl.signal.aborted ? 'paused' : 'error'
      j.error = j.status === 'error' ? String(e.message || e).slice(0, 500) : null
    }).finally(() => { delete j.task; delete j.ctrl })
    return snapshot(j)
  }
  async pause(id) {
    await this.init(); const j = this.jobs.get(id)
    if (!j) throw Error('Unknown download')
    j.ctrl?.abort(); await j.task; return snapshot(j)
  }
  async remove(id, kind) {
    if (kind !== 'model' && kind !== 'transfer') throw Error('Expected removal kind: model or transfer')
    await this.init()
    const j = this.jobs.get(id)
    if (this.closed || !j) throw Error('Unknown download or closed store')
    if (j.removing) throw Error('Removal in progress')
    const completed = j.status === 'completed'
    if (completed !== (kind === 'model')) throw Error('Removal confirmation is stale; check the current download status')
    j.removing = true
    try {
      j.ctrl?.abort(); await j.task
      if (!completed && j.status === 'completed') throw Error('Download completed; confirm deletion of the library file instead')
      // Only operate on this registered job's deterministic paths, never caller paths.
      const loc = locate(this.root, j)
      if (id !== loc.id || path.dirname(loc.dir) !== this.root) throw Error('Invalid download identity')
      const parents = async () => {
        const root = await stat(this.root)
        if (root && !root.isDirectory()) throw Error('Refusing unsafe library root')
        const dir = await stat(loc.dir)
        if (dir && !dir.isDirectory()) throw Error('Refusing unsafe download directory')
      }
      await parents()
      const candidates = [
        [loc.path, s => completed && !!j.verified && stamp(s) === j.verified],
        [loc.part, s => inode(s) === j.partial || (!!j.verified && stamp(s) === j.verified)],
        [loc.meta, s => s.nlink === 1n && stamp(s) === j.receipt]
      ]
      const checked = async ([p, owned]) => {
        const s = await bigStat(p)
        if (s && (!s.isFile() || !owned(s))) throw Error('Refusing to remove replaced or unmanaged file: ' + path.basename(p))
        return s
      }
      // Fail before modifying any known files if a receipt or weight was replaced.
      const [final, part] = await Promise.all(candidates.map(checked))
      const crashPair = final && part && inode(final) === inode(part) && final.nlink === 2n && part.nlink === 2n
      if (!crashPair && [final, part].some(s => s && s.nlink !== 1n)) throw Error('Refusing to remove multiply linked file')
      for (const item of candidates) {
        await parents()
        if (await checked(item)) await fs.unlink(item[0])
      }
      // Never recursively clean this directory; leave unrelated user files intact.
      this.jobs.delete(id)
      return { id, removed: true }
    } finally { delete j.removing }
  }
  async close() {
    this.closed = true
    const tasks = [...this.jobs.values()].map(j => { j.ctrl?.abort(); return j.task })
    await Promise.all(tasks)
  }
  async run(j, signal) {
    await checkSource(j, this.request, signal)
    signal.throwIfAborted()
    await ensureDir(this.root)
    await ensureDir(j.dir)
    if (await stat(j.path)) throw Error('Destination already exists; not overwriting')
    const prev = await bigStat(j.part)
    if (prev && j.receipt && !j.partial && !j.verified) throw Error(`Untracked legacy partial. Move it aside before retrying: ${j.part}`)
    if (prev && (!prev.isFile() || (inode(prev) !== j.partial && stamp(prev) !== j.verified))) throw Error('Refusing unsafe or replaced partial')
    const fd = await safeFile(j.part, C.O_RDWR | (prev ? 0 : C.O_CREAT | C.O_EXCL))
    try {
      const opened = await fd.stat({ bigint: true })
      if (prev && inode(prev) !== inode(opened)) throw Error('Partial file changed during open')
      j.partial = inode(opened); await persist(j)
      let offset = (await fd.stat()).size
      if (offset > j.size) throw Error('Partial file is larger than the pinned file')
      j.received = offset
      const checkSpace = async n => {
        const { bavail, bsize } = await this.space(j.dir, { bigint: true })
        if (BigInt(bavail) * BigInt(bsize) < BigInt(n)) throw Error('Not enough free disk space for this download')
      }
      await checkSpace(j.size - offset)
      const hash = createHash('sha256')
      if (offset < j.size) {
        const headers = { 'accept-encoding': 'identity' }
        if (offset) headers.range = `bytes=${offset}-`
        const r = await fetchWeights(j, this.request, headers, signal)
        try {
          if (r.status === 206) {
            if (r.headers.get('content-range') !== `bytes ${offset}-${j.size - 1}/${j.size}`) throw Error('Invalid Content-Range from Hub')
          } else if (r.status === 200) {
            if (offset) { await checkSpace(j.size - offset); await fd.truncate(0); offset = 0; j.received = 0 }
          } else throw Error(`Hub download HTTP ${r.status}`)
          if (!r.body) throw Error('Empty Hub response')
          if (r.headers.has('content-length') && Number(r.headers.get('content-length')) !== j.size - offset) throw Error('Content-Length differs from pinned file size')
          await hashPrefix(fd, offset, hash, signal)
          for await (const chunk of r.body) {
            signal.throwIfAborted()
            if (j.received + chunk.byteLength > j.size) throw Error('Hub sent more bytes than pinned size')
            let i = 0
            while (i < chunk.byteLength) {
              const { bytesWritten } = await fd.write(chunk, i, chunk.byteLength - i, j.received)
              if (!bytesWritten) throw Error('Disk write made no progress')
              i += bytesWritten; j.received += bytesWritten
            }
            hash.update(chunk)
          }
        } finally { await r.body?.cancel().catch(() => {}) }
      } else { await hashPrefix(fd, offset, hash, signal) }
      if (j.received !== j.size) throw Error('Interrupted: incomplete download; retry to resume')
      if (hash.digest('hex') !== j.sha256) {
        await fd.truncate(0); j.received = 0; throw Error('SHA-256 mismatch; retry to download a fresh copy')
      }
      signal.throwIfAborted(); await fd.sync()
      // Record the verified inode before publication. A crash on either side of
      // link() recovers as a full resumable partial or as a completed download.
      await persist(j, stamp(await fd.stat({ bigint: true })))
    } finally { await fd.close() }
    // Atomic no-clobber publication; even a concurrent unexpected destination is preserved.
    await fs.link(j.part, j.path)
    j.status = 'completed'
    await fs.unlink(j.part).catch(() => {})
  }
}

async function hashPrefix(fd, length, hash, signal) {
  if (!length) return
  const buf = Buffer.allocUnsafe(Math.min(1024 * 1024, length))
  for (let pos = 0; pos < length;) {
    signal.throwIfAborted()
    const { bytesRead } = await fd.read(buf, 0, Math.min(buf.length, length - pos), pos)
    if (!bytesRead) throw Error('Partial file changed during verification')
    hash.update(buf.subarray(0, bytesRead)); pos += bytesRead
  }
}

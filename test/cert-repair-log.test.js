const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const test = require('node:test')
const { repairPipVendoredBundle } = require('../kernel/cert_env')

const sha256 = data => createHash('sha256').update(data).digest('hex')
const MANAGED = 'new certificate bundle\n'
const STALE = 'old certificate bundle\n' // Equal sizes must still produce different hashes.

async function fixture(t, platform = 'linux') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-cert-log-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const prefix = path.join(root, 'env')
  const site = platform === 'win32' ? 'Lib/site-packages' : 'lib/python3.10/site-packages'
  const target = path.join(prefix, site, 'pip/_vendor/certifi/cacert.pem')
  const managed = path.join(root, 'managed.pem')
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, STALE)
  await fs.writeFile(managed, MANAGED)
  const messages = []
  t.mock.method(console, 'log', (...args) => messages.push(args))
  return { root, prefix, target, managed, messages }
}

test('console logs contain independently verifiable evidence even for equal-size replacements', async t => {
  for (const platform of ['linux', 'win32']) {
    await t.test(platform, async t => {
      const f = await fixture(t, platform)
      assert.deepEqual(await repairPipVendoredBundle(f.prefix, f.managed, platform), [f.target])
      assert.equal(f.messages.length, 1)
      assert.ok(f.messages[0][0].includes(f.target))
      const record = JSON.parse(f.messages[0][1])
      assert.equal(record.before_size_bytes, Buffer.byteLength(STALE))
      assert.equal(record.after_size_bytes, record.before_size_bytes)
      assert.equal(record.before_sha256, sha256(STALE))
      assert.equal(record.after_sha256, sha256(await fs.readFile(f.target)))
      assert.notEqual(record.before_sha256, record.after_sha256)
      assert.equal(new Date(record.timestamp).toISOString(), record.timestamp)
      const mtime = (await fs.stat(f.target)).mtimeMs
      assert.deepEqual(await repairPipVendoredBundle(f.prefix, f.managed, platform), [])
      assert.equal((await fs.stat(f.target)).mtimeMs, mtime)
      assert.ok(f.messages[1][0].includes('already current'))
      assert.equal(JSON.parse(f.messages[1][1]).sha256, record.after_sha256)
    })
  }
})

test('a created PEM logs a missing baseline and the written size/hash', async t => {
  const f = await fixture(t)
  await fs.rm(f.target)
  await repairPipVendoredBundle(f.prefix, f.managed, 'linux')
  const record = JSON.parse(f.messages[0][1])
  assert.equal(record.before_size_bytes, null)
  assert.equal(record.before_sha256, null)
  assert.equal(record.after_size_bytes, Buffer.byteLength(MANAGED))
  assert.equal(record.after_sha256, sha256(MANAGED))
})

test('a failed rename logs failure and leaves the stale file and no temp file', async t => {
  const f = await fixture(t)
  t.mock.method(fs, 'rename', async () => { throw Object.assign(new Error('file locked'), { code: 'EPERM' }) })
  await assert.rejects(repairPipVendoredBundle(f.prefix, f.managed, 'linux'), /file locked/)
  assert.equal(f.messages.length, 1)
  assert.equal(JSON.parse(f.messages[0][1]).error, 'file locked')
  assert.equal(await fs.readFile(f.target, 'utf8'), STALE)
  assert.deepEqual(await fs.readdir(path.dirname(f.target)), ['cacert.pem'])
})

test('logging a successful replacement adds no verification read or launch failure', async t => {
  const f = await fixture(t)
  const read = fs.readFile.bind(fs)
  const rename = fs.rename.bind(fs)
  let renamed = false
  let reread = false
  t.mock.method(fs, 'rename', async (...args) => {
    await rename(...args)
    renamed = true
  })
  t.mock.method(fs, 'readFile', async (file, ...args) => {
    if (file === f.target && renamed) {
      reread = true
      throw Object.assign(new Error('reread denied'), { code: 'EACCES' })
    }
    return read(file, ...args)
  })
  assert.deepEqual(await repairPipVendoredBundle(f.prefix, f.managed, 'linux'), [f.target])
  const record = JSON.parse(f.messages[0][1])
  assert.equal(reread, false)
  assert.equal(record.after_size_bytes, Buffer.byteLength(MANAGED))
  assert.equal(record.after_sha256, sha256(MANAGED))
  assert.equal(Object.hasOwn(record, 'verified'), false)
  assert.equal(await read(f.target, 'utf8'), MANAGED)
  assert.deepEqual(await fs.readdir(path.dirname(f.target)), ['cacert.pem'])
})

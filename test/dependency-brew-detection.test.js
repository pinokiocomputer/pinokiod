const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const Bin = require('../kernel/bin')

async function fixture(t, prefix = 'pinokio-brew-') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const kernel = { homedir: root, path: (...parts) => path.resolve(root, ...parts) }
  const bin = new Bin(kernel)
  kernel.bin = bin
  bin.platform = 'darwin'
  bin.installed = {}
  return { root, bin }
}

test('refresh detects changes in the managed Homebrew Cellar', async (t) => {
  const { root, bin } = await fixture(t)
  const cellar = path.join(root, 'bin', 'homebrew', 'Cellar')
  await fs.mkdir(cellar, { recursive: true })
  await bin.refreshInstalled()
  assert.equal(bin.installed.brew.has('example'), false)
  bin.requirements_cache.example = false
  await fs.mkdir(path.join(cellar, 'example'))
  await bin.refreshInstalled()
  assert.equal(bin.installed.brew.has('example'), true)
  assert.deepEqual(bin.requirements_cache, {})
})

test('fallback runs the managed Homebrew executable, including paths with quotes', { skip: process.platform === 'win32' }, async (t) => {
  const { root, bin } = await fixture(t, "pinokio's brew-")
  const executable = path.join(root, 'bin', 'homebrew', 'bin', 'brew')
  await fs.mkdir(path.dirname(executable), { recursive: true })
  await fs.writeFile(executable, '#!/bin/sh\nprintf "managed-package\\n"\n', { mode: 0o755 })
  let command
  bin.exec = async ({ message }) => {
    command = message
    return { response: execFileSync('/bin/sh', ['-c', message], { encoding: 'utf8' }) + '$ ' }
  }
  await bin.refreshInstalled()
  assert.equal(command, `'${executable.replace(/'/g, "'\\''")}' list -1`)
  assert.deepEqual([...bin.installed.brew], ['managed-package'])
})

test('a missing managed executable cannot fall back to system Homebrew', async (t) => {
  const { root, bin } = await fixture(t)
  await fs.mkdir(path.join(root, 'bin', 'homebrew'), { recursive: true })
  bin.exec = async () => { throw new Error('system Homebrew must not be used') }
  await bin.refreshInstalled()
  assert.deepEqual([...bin.installed.brew], [])
})


test('a check started before refresh cannot repopulate the new cache with a stale result', async (t) => {
  const { root, bin } = await fixture(t)
  const cellar = path.join(root, 'bin', 'homebrew', 'Cellar')
  await fs.mkdir(cellar, { recursive: true })
  await bin.refreshInstalled()
  bin.compatible = () => {}

  let release, started
  const began = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  const realCheck = bin.check_installed.bind(bin)
  bin.check_installed = async () => {
    started()
    await gate
    return false // This check observed the old, empty Cellar.
  }
  const pending = bin.check({ bin: { requirements: [{ type: 'brew', name: 'example' }] } })
  await began
  await fs.mkdir(path.join(cellar, 'example'))
  await bin.refreshInstalled()
  release()
  await pending

  assert.equal(bin.installed.brew.has('example'), true)
  assert.deepEqual(bin.requirements_cache, {})
  bin.check_installed = realCheck
  const result = await bin.check({ bin: { requirements: [{ type: 'brew', name: 'example' }] } })
  assert.equal(result.requirements[0].installed, true)
})


test('a failed refresh leaves status pending without admitting stale in-flight checks', async (t) => {
  const { root, bin } = await fixture(t)
  const cellar = path.join(root, 'bin', 'homebrew', 'Cellar')
  await fs.mkdir(path.join(cellar, 'existing'), { recursive: true })
  await bin.refreshInstalled()
  bin.compatible = () => {}
  bin.correct_conda = true
  bin.installed.conda = new Set(['preserved-conda'])
  bin.installed.conda_versions = { 'preserved-conda': '1.2.3' }
  const oldCache = bin.requirements_cache
  oldCache.preserved = true
  let release, started
  const began = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  bin.check_installed = async () => { started(); await gate; return false }
  const pending = bin.check({ bin: { requirements: [{ type: 'brew', name: 'in-flight' }] } })
  await began
  const realExists = bin.exists.bind(bin)
  bin.exists = async (value) => {
    if (value === path.join(root, 'bin', 'homebrew')) throw new Error('simulated scan failure')
    return realExists(value)
  }
  await assert.rejects(bin.refreshInstalled(), /simulated scan failure/)
  release()
  await pending

  assert.equal(bin.installed_initialized, false)
  assert.equal(bin.correct_conda, false)
  assert.deepEqual(bin.requirements_cache, {})
  assert.notEqual(bin.requirements_cache, oldCache)
  const status = await bin.check({ bin: { requirements: [{ type: 'brew', name: 'existing' }] } })
  assert.equal(status.requirements_pending, true)
})

test('overlapping refreshes finish in request order without restoring an old snapshot', async (t) => {
  const { bin } = await fixture(t)
  bin.platform = 'linux'
  bin.exists = async () => true
  let release, started
  let calls = 0
  const gate = new Promise((resolve) => { release = resolve })
  const began = new Promise((resolve) => { started = resolve })
  bin.tryList = async () => {
    calls++
    if (calls === 1) {
      started()
      await gate
      bin.installed.conda = new Set(['old'])
    } else {
      bin.installed.conda = new Set(['new'])
    }
  }
  const first = bin.refreshInstalled()
  await began
  const second = bin.refreshInstalled()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1, 'the second scan must wait for the first')
  release()
  await Promise.all([first, second])
  assert.equal(calls, 2)
  assert.deepEqual([...bin.installed.conda], ['new'])
  assert.equal(bin.installed_initialized, true)
  assert.equal(bin.refreshInstalledPending, null)
})

test('a queued refresh runs after an earlier refresh fails', async (t) => {
  const { bin } = await fixture(t)
  bin.platform = 'linux'
  bin.exists = async () => true
  bin.installed.conda = new Set(['before'])
  bin.requirements_cache = { before: true }
  bin.installed_initialized = true
  let release, started
  let calls = 0
  const gate = new Promise((resolve) => { release = resolve })
  const began = new Promise((resolve) => { started = resolve })
  bin.tryList = async () => {
    calls++
    if (calls === 1) {
      started()
      await gate
      throw new Error('simulated refresh failure')
    }
    bin.installed.conda = new Set(['after'])
  }
  const first = bin.refreshInstalled()
  const firstFailure = assert.rejects(first, /simulated refresh failure/)
  await began
  const second = bin.refreshInstalled()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
  release()
  await firstFailure
  await second
  assert.equal(calls, 2)
  assert.deepEqual([...bin.installed.conda], ['after'])
  assert.equal(bin.installed_initialized, true)
  assert.equal(bin.refreshInstalledPending, null)
})

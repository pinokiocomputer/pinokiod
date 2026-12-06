const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const Bin = require('../kernel/bin')

// Model a managed Homebrew Cellar without invoking Homebrew or touching user data.
// refreshInstalled and tryInstall are the real implementations; only the shell
// command is replaced so each test controls the outcome of a package operation.
async function fixture(t, command) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-install-safety-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const cellar = path.join(home, 'bin', 'homebrew', 'Cellar')
  await fs.mkdir(cellar, { recursive: true })
  const kernel = {
    homedir: home,
    path: (...parts) => path.resolve(home, ...parts),
    proto: { init: async () => {} },
    shell: { reset: () => {} },
  }
  const bin = new Bin(kernel)
  kernel.bin = bin
  bin.platform = 'darwin'
  bin.installed = {}
  bin.exec = async ({ message }) => command({ message, cellar, bin })
  await bin.refreshInstalled()
  return { bin, cellar }
}
const brew = (name) => ({ type: 'brew', name })
const run = (bin, requirements, ondata = () => {}) => bin.install({ id: 'fixture', params: requirements }, ondata)

test('refreshes the managed snapshot between ordered operations, including grouped names', async (t) => {
  const commands = []
  const notices = []
  const { bin } = await fixture(t, async ({ message, cellar, bin }) => {
    commands.push(message.trim())
    if (message.startsWith('brew install alpha beta')) {
      await fs.mkdir(path.join(cellar, 'alpha'))
      await fs.mkdir(path.join(cellar, 'beta'))
    } else if (message.startsWith('brew install gamma')) {
      assert.equal(bin.installed.brew.has('alpha'), true)
      assert.equal(bin.installed.brew.has('beta'), true)
      await fs.mkdir(path.join(cellar, 'gamma'))
    } else {
      assert.fail(`Unexpected shell command: ${message}`)
    }
  })
  await run(bin, [brew(['alpha', 'beta']), brew('gamma')], (data, type) => notices.push({ data, type }))
  assert.deepEqual(commands, ['brew install alpha beta', 'brew install gamma'])
  assert.deepEqual([...bin.installed.brew].sort(), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(notices.filter((notice) => notice.type === 'notify2').map((notice) => /\(\d+\/\d+\)/.exec(notice.data.html)[0]), ['(1/2)', '(2/2)'])
})

test('retries in passes so later requirements can enable an earlier one', async (t) => {
  const commands = []
  const { bin } = await fixture(t, async ({ message, cellar, bin }) => {
    commands.push(message.trim())
    if (message.startsWith('brew install first')) {
      if (bin.installed.brew.has('helper')) await fs.mkdir(path.join(cellar, 'first'))
    } else if (message.startsWith('brew install helper')) {
      await fs.mkdir(path.join(cellar, 'helper'))
    } else {
      assert.fail(`Unexpected shell command: ${message}`)
    }
  })
  await run(bin, [brew('first'), brew('helper')])
  assert.deepEqual(commands, ['brew install first', 'brew install helper', 'brew install first'])
  assert.equal(bin.installed.brew.has('first'), true)
})

test('retains pass-based retries while processing later requirements', async (t) => {
  const commands = []
  const { bin } = await fixture(t, async ({ message, cellar }) => {
    commands.push(message.trim())
    if (message.startsWith('brew install good')) await fs.mkdir(path.join(cellar, 'good'), { recursive: true })
    else assert.match(message, /^brew install broken/)
  })
  await run(bin, [brew('broken'), brew('good')])
  assert.equal(commands.filter((command) => command === 'brew install broken').length, 10)
  assert.equal(commands.filter((command) => command === 'brew install good').length, 1)
  assert.equal(bin.installed.brew.has('good'), true)
  assert.equal(bin.activeInstallCount, 0)
})

test('tracks concurrent native installs without rejecting either', async (t) => {
  let release
  let bothStarted
  let calls = 0
  const began = new Promise((resolve) => { bothStarted = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  const { bin } = await fixture(t, async ({ message, cellar }) => {
    calls++
    if (calls === 2) bothStarted()
    await gate
    const name = message.includes('alpha') ? 'alpha' : 'beta'
    await fs.mkdir(path.join(cellar, name), { recursive: true })
  })
  const first = run(bin, [brew('alpha')])
  const second = run(bin, [brew('beta')])
  await began
  assert.equal(bin.activeInstallCount, 2)
  release()
  await Promise.all([first, second])
  assert.equal(bin.activeInstallCount, 0)
})

test('waits for existing maintenance and releases its count after an error', async (t) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let calls = 0
  const { bin } = await fixture(t, async () => {
    calls++
    throw new Error('simulated shell failure')
  })
  bin.dependencyMaintenancePromise = gate
  const installing = run(bin, [brew('first')])
  assert.equal(bin.activeInstallCount, 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 0)
  delete bin.dependencyMaintenancePromise
  release()
  await assert.rejects(installing, /simulated shell failure/)
  assert.equal(calls, 1)
  assert.equal(bin.activeInstallCount, 0)
  await run(bin, [])
  assert.equal(bin.activeInstallCount, 0)
})

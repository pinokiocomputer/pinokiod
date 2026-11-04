const assert = require('node:assert/strict')
const test = require('node:test')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')

const { buildServeConfig, describeServeConfig, sameServeConfig } = require('../kernel/anywhere/serve')
const { assignPorts, loadPortMap, savePortMap } = require('../kernel/anywhere/ports')
const vm = require('node:vm')
const Anywhere = require('../kernel/anywhere')
const TailscaleCLI = require('../kernel/anywhere/cli')
const Tailscaled = require('../kernel/bin/tailscaled')
const { spawn } = require('node:child_process')
const { once, EventEmitter } = require('node:events')
const Setup = require('../kernel/bin/setup')

test('status reports os.hostname and cached system specs on every platform without spawning commands', async () => {
  const source = fs.readFileSync(require.resolve('../kernel/anywhere'), 'utf8')
  const baseRequire = require('node:module').createRequire(require.resolve('../kernel/anywhere'))
  for (const platform of ['darwin', 'win32', 'linux']) {
    const context = { module: { exports: {} }, process, console, require(name) {
      if (name === 'os') return { hostname: () => 'OS-HOST', arch: () => 'x64' }
      if (name === 'child_process') return { execFile() { assert.fail('metadata must not spawn commands') } }
      return baseRequire(name)
    } }
    vm.runInNewContext(source, context)
    const kernel = { platform, sysinfo: {
      osInfo: { distro: 'Test OS' }, cpu: { brand: 'Test CPU' },
      gpu_model: 'Test GPU', ram: 64, vram: 24,
    } }
    const anywhere = new context.module.exports(kernel)
    anywhere.loadConfig = async () => { anywhere.config = { enabled: false, hostname: 'pinokio' } }
    for (const installed of [false, true]) {
      anywhere.installed = async () => installed
      const status = await anywhere.snapshot()
      assert.equal(status.machineName, 'OS-HOST')
      assert.deepEqual(JSON.parse(JSON.stringify(status.system)), {
        platform, arch: 'x64', os: 'Test OS', cpu: 'Test CPU', gpu: 'Test GPU', ram: 64, vram: 24,
      })
      assert.equal(status.phase, installed ? 'off' : 'setup')
      assert.equal(anywhere.config.hostname, 'pinokio')
    }
    delete kernel.sysinfo
    assert.deepEqual(JSON.parse(JSON.stringify((await anywhere.snapshot()).system)), { platform, arch: 'x64' }, 'startup before system info is ready')
  }
})

test('serve config maps pinokiod to 443 and each app to its stable remote port', () => {
  const config = buildServeConfig({
    dnsName: 'pinokio.tail1234.ts.net.',
    serverPort: 42000,
    targets: [{ listen: 43001, target: 8188 }, { listen: 43000, target: 7860 }, { listen: 43000, target: 9999 }, { listen: 443, target: 1 }, { listen: 'nope', target: 1 }, { listen: 43002, target: 70000 }],
  })
  assert.deepEqual(Object.keys(config.TCP), ['443', '43000', '43001'])
  assert.equal(config.TCP['43000'].HTTPS, true)
  assert.equal(config.Web['pinokio.tail1234.ts.net:443'].Handlers['/'].Proxy, 'http://127.0.0.1:42000')
  assert.equal(config.Web['pinokio.tail1234.ts.net:43000'].Handlers['/'].Proxy, 'http://127.0.0.1:7860')
  assert.equal(config.Web['pinokio.tail1234.ts.net:43001'].Handlers['/'].Proxy, 'http://127.0.0.1:8188')
  assert.equal(config.AllowFunnel, undefined, 'serve-only: never emits funnel entries')

  const described = describeServeConfig(config, 'pinokio.tail1234.ts.net', { 43000: 'comfy' })
  assert.deepEqual(described.map((d) => [d.url, d.local, d.name]), [
    ['https://pinokio.tail1234.ts.net', 42000, null],
    ['https://pinokio.tail1234.ts.net:43000', 7860, 'comfy'],
    ['https://pinokio.tail1234.ts.net:43001', 8188, null],
  ])
  const same = buildServeConfig({ dnsName: 'pinokio.tail1234.ts.net', serverPort: 42000, targets: [{ listen: 43000, target: 7860 }, { listen: 43001, target: 8188 }] })
  assert.equal(sameServeConfig(config, same), true, 'order of targets does not matter')
  const relaunched = buildServeConfig({ dnsName: 'pinokio.tail1234.ts.net', serverPort: 42000, targets: [{ listen: 43000, target: 7861 }, { listen: 43001, target: 8188 }] })
  assert.equal(sameServeConfig(config, relaunched), false, 'a new local port changes the mapping but not the address')
  assert.equal(describeServeConfig(relaunched, 'pinokio.tail1234.ts.net')[1].url, 'https://pinokio.tail1234.ts.net:43000')
})

test('stable ports are allocated once, lowest free first, and never move', () => {
  let r = assignPorts({}, ['comfy', 'forge'])
  assert.deepEqual(r.map, { comfy: 43000, forge: 43001 })
  assert.equal(r.changed, true)
  r = assignPorts(r.map, ['forge', 'webui'])
  assert.deepEqual(r.map, { comfy: 43000, forge: 43001, webui: 43002 })
  r = assignPorts(r.map, ['forge'])
  assert.equal(r.changed, false, 'known apps need no write')
  assert.equal(assignPorts({ a: 43000, b: 43002 }, ['c']).map.c, 43001, 'gaps are reused')
})

test('anywhere preset requires tailscaled but not caddy', () => {
  const preset = Setup.anywhere({})
  const names = preset.requirements.map((r) => r.name)
  assert.deepEqual(names, ['conda', 'tailscaled'])
  assert.deepEqual(preset.conda_requirements, ['tailscaled', 'tailscale'])
  assert.ok(!names.includes('caddy'))
  assert.ok(preset.conda_requirements.includes('tailscaled'))
  assert.ok(!preset.conda_requirements.includes('caddy'))
})

test('tailscaled checks both package versions, binary versions and missing executables', async () => {
  const files = new Map()
  const calls = []
  const context = { module: { exports: {} }, console, require(name) {
    if (name === 'fs') return { promises: { stat: async (file) => {
      if (!files.has(file)) throw new Error('missing binary')
      return { mtimeMs: 1, size: 1 }
    } } }
    if (name === 'child_process') return { execFile(file, args, options, done) {
      calls.push([file, args, options])
      done(null, files.get(file), '')
    } }
    if (name === 'util') return { promisify: (fn) => (...args) => new Promise((resolve, reject) => {
      fn(...args, (error, stdout) => error ? reject(error) : resolve({ stdout }))
    }) }
    return require(name)
  } }
  vm.runInNewContext(fs.readFileSync(require.resolve('../kernel/bin/tailscaled'), 'utf8'), context)
  for (const platform of ['darwin', 'win32', 'linux']) {
    const mod = new context.module.exports()
    mod.kernel = { platform, bin: { path: (...parts) => path.join('/managed', ...parts),
      installed: { conda: new Set(['tailscaled', 'tailscale']), conda_versions: { tailscaled: '1.104.5', tailscale: '1.104.5' } } } }
    assert.equal(mod.cmd(), 'tailscaled=1.104.5 tailscale=1.104.5')
    files.clear()
    files.set(mod.binPath(), '1.104.5\n')
    assert.equal(await mod.installed(), false, 'missing CLI fails setup')
    files.set(mod.cliPath(), '1.104.5\n')
    assert.equal(await mod.installed(), true)
    mod.kernel.bin.installed.conda_versions.tailscale = '1.102.2'
    assert.equal(await mod.installed(), false, 'mismatched CLI package fails setup')
    mod.kernel.bin.installed.conda_versions.tailscale = '1.104.5'
    mod.verified.clear()
    files.set(mod.cliPath(), '1.102.2\n')
    assert.equal(await mod.installed(), false, 'binary version is verified independently')
  }
  assert.ok(calls.every(([, args, options]) => args[0] === '--version' && options.shell === false))
})

function fakeKernel(tmp, { installed = true } = {}) {
  return {
    platform: 'darwin',
    homedir: tmp,
    server_port: 42000,
    path: (...segments) => path.join(tmp, ...segments),
    processes: {},
    memory: { local: {} },
    bin: {
      path: (...segments) => path.join(tmp, 'bin', ...segments),
      mod: { tailscaled: { installed: async () => installed, binPath: () => path.join(tmp, 'bin', 'tailscaled'), cliPath: () => path.join(tmp, 'bin', 'tailscale') } },
    },
  }
}

function runningStatus() {
  return { BackendState: 'Running', Self: { DNSName: 'pinokio.tail1.ts.net.' }, CertDomains: ['pinokio.tail1.ts.net'] }
}

for (const method of ['writeFile', 'rename']) {
  test(`failed ${method} preserves Anywhere settings, cache and port assignments`, async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-save-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true, hostname: 'keep-name' })
    await savePortMap(anywhere.portMapPath(), { comfy: 43000 })
    const files = [anywhere.configPath(), anywhere.portMapPath()]
    const before = files.map((file) => fs.readFileSync(file, 'utf8'))
    const original = fs.promises[method]
    const code = method === 'writeFile' ? 'ENOSPC' : 'EACCES'
    t.mock.method(fs.promises, method, async function (...args) {
      const target = method === 'rename' ? args[1] : args[0]
      if (files.some((file) => target === file || String(target).startsWith(`${file}.`))) {
        if (method === 'writeFile') await original.call(this, target, '{"partial":')
        throw Object.assign(new Error('injected save failure'), { code })
      }
      return original.apply(this, args)
    })
    await assert.rejects(anywhere.saveConfig({ enabled: false, hostname: 'lost-name' }), { code })
    await assert.rejects(savePortMap(files[1], { comfy: 43000, other: 43001 }), { code })
    assert.deepEqual(files.map((file) => fs.readFileSync(file, 'utf8')), before)
    assert.equal(await anywhere.enabled(), true)
    assert.equal(await anywhere.hostname(), 'keep-name')
    assert.deepEqual(await loadPortMap(files[1]), { comfy: 43000 })
    assert.deepEqual(fs.readdirSync(anywhere.dir()).sort(), ['config.json', 'ports.json'])
  })
}

test('failed first Anywhere save leaves no partial config or enabled cache', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-save-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  t.mock.method(fs.promises, 'writeFile', async () => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
  })
  await assert.rejects(anywhere.saveConfig({ enabled: true }), { code: 'ENOSPC' })
  assert.equal(await anywhere.enabled(), false)
  assert.equal(await anywhere.configured(), false)
  assert.deepEqual(fs.readdirSync(anywhere.dir()), [])
})

test('Anywhere replacements persist settings and stable ports for a fresh reader', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-save-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const kernel = fakeKernel(tmp)
  const anywhere = new Anywhere(kernel)
  await anywhere.saveConfig({ enabled: true, hostname: 'keep-name' })
  await anywhere.saveConfig({ enabled: false })
  await savePortMap(anywhere.portMapPath(), { comfy: 43000 })
  await savePortMap(anywhere.portMapPath(), { comfy: 43000, other: 43001 })
  const fresh = new Anywhere(kernel)
  assert.equal(await fresh.enabled(), false)
  assert.equal(await fresh.hostname(), 'keep-name')
  assert.deepEqual(await loadPortMap(fresh.portMapPath()), { comfy: 43000, other: 43001 })
  assert.deepEqual(fs.readdirSync(anywhere.dir()).sort(), ['config.json', 'ports.json'])
})

const HOSTNAME = /^pinokio-[a-z2-7]{8}$/

// A started Remote with a verified owned daemon; records every hostname sent to Tailscale.
function startable(anywhere) {
  const prefs = []
  anywhere.readPid = () => 123
  anywhere.api = { cancel() {}, ping: async () => true, setPrefs: async (hostname) => { prefs.push(hostname) }, status: async () => runningStatus() }
  return prefs
}

test('a fresh install chooses pinokio-<id> on enable and a fresh instance reads it back', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-name-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const kernel = fakeKernel(tmp)
  const anywhere = new Anywhere(kernel)
  await anywhere.snapshot()
  assert.equal(await anywhere.hostname(), null)
  assert.equal(await anywhere.configured(), false, 'reading the config must not write it: the first /anywhere visit auto-enables on that')
  assert.equal(fs.existsSync(anywhere.dir()), false)
  const prefs = startable(anywhere)
  await anywhere.enable()
  const name = await anywhere.hostname()
  assert.match(name, HOSTNAME)
  assert.deepEqual(prefs, [name])
  assert.deepEqual(JSON.parse(fs.readFileSync(anywhere.configPath(), 'utf8')), { enabled: true, hostname: name })
  assert.equal(await anywhere.configured(), true)
  assert.equal(await anywhere.start(), true)
  assert.deepEqual(prefs, [name, name], 'later starts reuse the saved name')
  assert.equal(await new Anywhere(kernel).hostname(), name)
})

test('start keeps any saved name, pinokio included, and chooses one only when none is saved', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-name-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  for (const saved of ['pinokio', 'keep-name', null]) {
    const anywhere = new Anywhere(fakeKernel(path.join(tmp, String(saved))))
    await anywhere.saveConfig(saved ? { enabled: true, hostname: saved } : { enabled: true })
    const prefs = startable(anywhere)
    assert.equal(await anywhere.start(), true)
    const name = JSON.parse(fs.readFileSync(anywhere.configPath(), 'utf8')).hostname
    if (saved) assert.equal(name, saved)
    else assert.match(name, HOSTNAME)
    assert.deepEqual(prefs, [name])
    assert.equal(await anywhere.hostname(), name)
  }
})

test('overlapping enable and start calls settle on one name', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-name-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  await anywhere.saveConfig({ enabled: true })
  const prefs = startable(anywhere)
  const names = await Promise.all([anywhere.ensureHostname(), anywhere.enable().then(() => anywhere.hostname()), anywhere.start().then(() => anywhere.hostname()), anywhere.ensureHostname()])
  assert.match(names[0], HOSTNAME)
  assert.deepEqual(names, names.map(() => names[0]))
  assert.deepEqual(prefs, prefs.map(() => names[0]))
  assert.equal(JSON.parse(fs.readFileSync(anywhere.configPath(), 'utf8')).hostname, names[0])
})

test('a slower startup name write cannot resurrect On after Remote is switched off', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-name-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  await anywhere.saveConfig({ enabled: true })
  const prefs = startable(anywhere)
  anywhere.stop = async () => {}
  const original = fs.promises.writeFile
  let release
  const slow = new Promise((resolve) => { release = resolve })
  t.mock.method(fs.promises, 'writeFile', async function (...args) {
    if (String(args[0]).startsWith(anywhere.configPath()) && JSON.parse(args[1]).enabled) await slow
    return original.apply(this, args)
  })
  const started = anywhere.start()
  await new Promise(setImmediate)
  const disabled = anywhere.disable()
  await new Promise(setImmediate)
  release()
  await Promise.all([started, disabled])
  const config = JSON.parse(fs.readFileSync(anywhere.configPath(), 'utf8'))
  assert.equal(config.enabled, false, 'the slower startup write must not resurrect On')
  assert.match(config.hostname, HOSTNAME)
  assert.equal(await anywhere.enabled(), false)
})

test('a slow first config read cannot overwrite a config saved meanwhile', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-name-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  const original = fs.promises.readFile
  let release
  const slow = new Promise((resolve) => { release = resolve })
  const mock = t.mock.method(fs.promises, 'readFile', async function (...args) {
    try { return await original.apply(this, args) }
    finally { if (String(args[0]) === anywhere.configPath()) await slow }
  })
  const stale = anywhere.loadConfig()          // a status poll before the file exists
  mock.mock.restore()
  startable(anywhere)
  await anywhere.enable()                      // the first visit names the install
  const name = await anywhere.hostname()
  assert.match(name, HOSTNAME)
  release()
  assert.equal((await stale).hostname, name, 'the stale read yields the saved config')
  assert.equal(await anywhere.hostname(), name)
  assert.equal(await anywhere.configured(), true, 'the stale read must not forget the file exists')
  assert.equal(await anywhere.ensureHostname(), name, 'the next start reuses the name')
  assert.equal(JSON.parse(fs.readFileSync(anywhere.configPath(), 'utf8')).hostname, name)
})

test('a failed hostname save prevents start and sends Tailscale nothing', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-name-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  // a fresh install names itself on enable; a config without a name on start
  for (const saved of [false, true]) {
    const anywhere = new Anywhere(fakeKernel(path.join(tmp, String(saved))))
    if (saved) await anywhere.saveConfig({ enabled: true })
    const before = saved ? fs.readFileSync(anywhere.configPath(), 'utf8') : null
    const prefs = startable(anywhere)
    const original = fs.promises.writeFile
    const mock = t.mock.method(fs.promises, 'writeFile', async function (...args) {
      if (String(args[0]).startsWith(anywhere.configPath())) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      return original.apply(this, args)
    })
    await assert.rejects(saved ? anywhere.start() : anywhere.enable(), { code: 'ENOSPC' })
    mock.mock.restore()
    assert.deepEqual(prefs, [])
    if (saved) assert.equal(anywhere.error, 'disk full')
    assert.equal(anywhere.child, null)
    if (saved) assert.equal(fs.readFileSync(anywhere.configPath(), 'utf8'), before)
    else assert.equal(fs.existsSync(anywhere.configPath()), false)
    assert.equal(await anywhere.hostname(), null)
  }
})

test('anywhere snapshot walks setup -> off -> login -> https -> ready', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  try {
    const kernel = fakeKernel(tmp, { installed: false })
    const anywhere = new Anywhere(kernel)
    assert.equal((await anywhere.snapshot()).phase, 'setup')

    kernel.bin.mod.tailscaled.installed = async () => true
    assert.equal((await anywhere.snapshot()).phase, 'off')

    await anywhere.saveConfig({ enabled: true, hostname: 'pinokio-test' })
    assert.equal(await anywhere.configured(), true)
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'anywhere', 'config.json'), 'utf8')).enabled, true)

    // Stub a verified owned daemon.
    anywhere.readPid = () => 123
    let status = { BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/abc', Self: {}, Peer: null, User: null }
    let loginRequests = 0
    let pushed = null
    let applied = null
    anywhere.api = {
      status: async () => status,
      up: (update) => { loginRequests += 1; update({ AuthURL: status.AuthURL }); return new Promise(() => {}) },
      queryFeature: async () => ({ Complete: false, Text: 'approve', URL: 'https://login.tailscale.com/f/serve?node=1' }),
      serveConfig: async () => applied,
      setServeConfig: async (config) => { pushed = applied = config; return applied },
    }
    let snap = await anywhere.snapshot()
    assert.equal(snap.phase, 'starting', 'the first poll does not wait for asynchronous login ownership inspection')
    await new Promise(setImmediate)
    snap = await anywhere.snapshot()
    assert.equal(snap.phase, 'login')
    assert.equal(snap.loginUrl, 'https://login.tailscale.com/a/abc')
    assert.equal(loginRequests, 1, 'owns one CLI login flow')

    anywhere.lastStatusAt = 0
    status = { BackendState: 'NeedsLogin', AuthURL: '', Self: {}, Peer: null, User: null }
    snap = await anywhere.snapshot()
    assert.equal(loginRequests, 1, 'polling does not duplicate the pending CLI login')

    anywhere.lastStatusAt = 0
    status = {
      BackendState: 'Running',
      Version: '1.104.1',
      TailscaleIPs: ['100.1.2.3'],
      CertDomains: null,
      Self: { DNSName: 'pinokio.tail1.ts.net.', UserID: 7, KeyExpiry: '2027-04-20T04:33:03Z' },
      User: { '7': { LoginName: 'me@example.com', DisplayName: 'Me' } },
      Peer: { a: { HostName: 'iphone', OS: 'iOS', Online: true, DNSName: 'iphone.tail1.ts.net.', TailscaleIPs: ['100.1.2.4'], LastSeen: '0001-01-01T00:00:00Z' } },
      CurrentTailnet: { Name: 'me@example.com', MagicDNSSuffix: 'tail1.ts.net', MagicDNSEnabled: true },
    }
    snap = await anywhere.snapshot()
    assert.equal(snap.phase, 'https')
    assert.equal(snap.approval.url, 'https://login.tailscale.com/f/serve?node=1')
    assert.equal(snap.address, 'https://pinokio.tail1.ts.net')

    anywhere.lastStatusAt = 0
    anywhere.featureAt = 0
    status.CertDomains = ['pinokio.tail1.ts.net']
    kernel.memory.local = { [path.join(tmp, 'api', 'comfy', 'start.json')]: { url: 'http://localhost:7860', other: 'not a url' } }
    snap = await anywhere.snapshot()
    assert.equal(snap.phase, 'ready')
    assert.equal(snap.account.email, 'me@example.com')
    assert.equal(snap.keyExpiry, '2027-04-20T04:33:03Z')
    assert.equal(snap.mobilePeerPresent, true)
    assert.equal(snap.mobilePeerOnline, true)
    assert.equal(snap.connectUrl, 'https://pinokio.co/anywhere/connect#u=https%3A%2F%2Fpinokio.tail1.ts.net&a=me%40example.com')
    assert.deepEqual(snap.serve.map((s) => [s.url, s.local, s.name]), [['https://pinokio.tail1.ts.net', 42000, null], ['https://pinokio.tail1.ts.net:43000', 7860, 'comfy']])
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'anywhere', 'ports.json'), 'utf8')), { comfy: 43000 }, 'stable port persisted')

    // menu links are rewritten only for requests addressed to the node itself
    const menu = () => [
      { href: 'http://localhost:7860/?x=1#t', src: 'http://localhost:7860/?x=1#t', target_full: 'http://localhost:7860/?x=1#t', menu: [{ href: 'http://127.0.0.1:42000/home' }] },
      { href: 'http://localhost:9999/' },
      { href: '/files/api/comfy' },
      { href: 'https://example.com:7860/' },
    ]
    for (const host of ['localhost:42000', '192.168.1.5:42000', 'pinokio.p5.localhost', undefined]) {
      assert.deepEqual(await anywhere.rewriteMenu(host, menu()), menu(), `untouched for host ${host}`)
    }
    for (const host of ['pinokio.tail1.ts.net', 'PINOKIO.TAIL1.TS.NET:443']) {
      const rewritten = await anywhere.rewriteMenu(host, menu())
      assert.equal(rewritten[0].href, 'https://pinokio.tail1.ts.net:43000/?x=1#t')
      assert.equal(rewritten[0].src, 'https://pinokio.tail1.ts.net:43000/?x=1#t')
      assert.equal(rewritten[0].target_full, 'https://pinokio.tail1.ts.net:43000/?x=1#t', 'the popout target follows the href')
      assert.equal(rewritten[0].menu[0].href, 'https://pinokio.tail1.ts.net/home', 'pinokiod itself maps to the bare address')
      assert.equal(rewritten[1].href, 'http://localhost:9999/', 'unpublished ports are left alone')
      assert.equal(rewritten[2].href, '/files/api/comfy')
      assert.equal(rewritten[3].href, 'https://example.com:7860/')
    }
    // The ready snapshot already verified the routes; unchanged syncs do not write.
    assert.equal(await anywhere.sync(), false)
    assert.deepEqual(Object.keys(pushed.TCP), ['443', '43000'])
    pushed = null
    assert.equal(await anywhere.sync(), false)
    assert.equal(pushed, null)

    // an app that just published its URL gets its stable port at render time
    // and its route is pushed right away, without waiting for the next sync tick
    kernel.memory.local[path.join(tmp, 'api', 'forge', 'start.json')] = { url: 'http://127.0.0.1:8188' }
    const fresh = await anywhere.rewriteMenu('pinokio.tail1.ts.net', [{ href: 'http://127.0.0.1:8188/' }])
    assert.equal(fresh[0].href, 'https://pinokio.tail1.ts.net:43001/')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'anywhere', 'ports.json'), 'utf8')), { comfy: 43000, forge: 43001 })
    await anywhere.syncing
    assert.deepEqual(Object.keys(pushed.TCP), ['443', '43000', '43001'], 'route pushed at render time')
    pushed = null
    assert.equal(await anywhere.sync(), false)
    kernel.memory.local = {}
    assert.equal(await anywhere.sync(), true, 'stopped app removes its entry')
    assert.deepEqual(Object.keys(pushed.TCP), ['443'])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('unchanged menus reuse confirmed routes and changed apps sync before publishing links', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-menu-sync-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const kernel = fakeKernel(tmp)
  const local = kernel.memory.local
  const comfy = path.join(tmp, 'api/comfy/start.js')
  const forge = path.join(tmp, 'api/forge/start.js')
  local[comfy] = { url: 'http://localhost:7860' }
  const anywhere = new Anywhere(kernel)
  anywhere.config = { enabled: true }
  let applied = null, reads = 0, release
  anywhere.readPid = () => 123
  anywhere.api = {
    status: async () => runningStatus(),
    serveConfig: async () => { reads++; return applied },
    setServeConfig: async desired => {
      if (release) await release.promise
      return (applied = desired)
    },
  }
  await anywhere.sync()
  reads = 0
  for (let i = 0; i < 10; i++) {
    const menu = await anywhere.rewriteMenu('pinokio.tail1.ts.net', [{ href: local[comfy].url }])
    assert.equal(menu[0].href, 'https://pinokio.tail1.ts.net:43000/')
  }
  assert.equal(reads, 0, 'unchanged menu requests do not spawn more CLI reads')
  await anywhere.sync()
  assert.equal(reads, 1, 'the periodic refresh still checks the daemon')

  local[forge] = { url: 'http://localhost:8188' }
  const fresh = await anywhere.rewriteMenu('pinokio.tail1.ts.net', [{ href: local[forge].url }])
  assert.equal(fresh[0].href, 'https://pinokio.tail1.ts.net:43001/')
  delete local[forge]
  await anywhere.rewriteMenu('pinokio.tail1.ts.net', [])
  assert.equal(applied.TCP[43001], undefined)

  local[comfy].url = 'http://localhost:7861'
  release = {}
  release.promise = new Promise(resolve => { release.resolve = resolve })
  const sync = anywhere.sync()
  await new Promise(setImmediate)
  let published = false
  const menu = anywhere.rewriteMenu('pinokio.tail1.ts.net', [{ href: local[comfy].url }])
    .then(value => { published = true; return value })
  await new Promise(setImmediate)
  assert.equal(published, false, 'the new link waits for its pending route update')
  release.resolve()
  await sync
  assert.equal((await menu)[0].href, 'https://pinokio.tail1.ts.net:43000/')
})

test('concurrent syncs share one follow-up pass and include the latest targets', async () => {
  const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
  let release, target = 'old'
  const pending = new Promise(resolve => { release = resolve })
  const seen = []
  anywhere.pushServeConfig = async () => {
    seen.push(target)
    if (seen.length === 1) await pending
    return seen.length === 1
  }
  const calls = [anywhere.sync()]
  target = 'new'
  for (let i = 0; i < 7; i++) calls.push(anywhere.sync())
  release()
  assert.deepEqual(await Promise.all(calls), Array(8).fill(true))
  assert.deepEqual(seen, ['old', 'new'])
  assert.equal(anywhere.syncing, null)
})

test('anywhere uses dev mode flags on windows and a short socket path on long homes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  try {
    const kernel = fakeKernel(tmp)
    kernel.platform = 'win32'
    const win = new Anywhere(kernel)
    assert.ok(win.daemonArgs().includes('--windows-mode=dev'))
    assert.ok(win.daemonArgs().includes('--tun=userspace-networking'))
    assert.equal(win.socketPath(), '\\\\.\\pipe\\pinokio-tailscaled')

    const longHome = path.join(tmp, 'x'.repeat(120))
    const deep = new Anywhere(fakeKernel(longHome))
    assert.ok(Buffer.byteLength(deep.socketPath()) <= 100, deep.socketPath())
    assert.ok(deep.socketPath().startsWith(os.tmpdir()))
    const shallow = new Anywhere(fakeKernel('/Users/me/pinokio'))
    assert.equal(shallow.socketPath(), '/Users/me/pinokio/anywhere/tailscaled/tailscaled.sock')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('while Anywhere is off, sync and the menu rewrite are no-ops and never touch the daemon', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    anywhere.api = new Proxy({}, { get() { throw new Error('LocalAPI must not be called while Anywhere is off') } })
    assert.equal(await anywhere.sync(), false)
    await anywhere.loadConfig()
    assert.equal(await anywhere.sync(), false)
    const menu = [{ href: 'http://localhost:7860/' }, { href: 'http://127.0.0.1:42000/home' }]
    assert.deepEqual(await anywhere.rewriteMenu('pinokio.tail1.ts.net', JSON.parse(JSON.stringify(menu))), menu)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('serve targets follow the Home Server router rules for an app\'s URL variables', () => {
  const tmp = path.join(os.tmpdir(), 'pk-home')
  const kernel = fakeKernel(tmp)
  kernel.router = {
    localhost_variable_router: {
      domain(name, key) {
        if (name === 'comfy') return key === 'url' ? '@' : (key === 'api_url' ? 'api' : undefined)
        throw new Error('no pinokio config for ' + name)   // what Processor.domain does for an unknown app
      },
    },
  }
  kernel.memory.local = {
    [path.join(tmp, 'api', 'comfy', 'start.json')]: {
      url: 'http://localhost:7860',
      api_url: 'http://127.0.0.1:7861',
      other: 'http://localhost:7862',         // not dns-mapped
      remote: 'http://192.168.1.9:7863',      // not loopback: cannot be proxied
      noport: 'http://localhost',
      count: 3,
    },
    [path.join(tmp, 'api', 'nocfg', 'start.json')]: { url: 'http://localhost:8000', other: 'http://localhost:8001' },
    ['/elsewhere/start.json']: { url: 'http://localhost:9000' },   // outside ~/pinokio/api
  }
  const anywhere = new Anywhere(kernel)
  assert.deepEqual(anywhere.appTargets(), [   // `url` first, then the other keys alphabetically
    { key: 'comfy', name: 'comfy', local: 7860, origin: 'http://localhost:7860' },
    { key: 'api.comfy', name: 'comfy', local: 7861, origin: 'http://127.0.0.1:7861' },
    { key: 'nocfg', name: 'nocfg', local: 8000, origin: 'http://localhost:8000' },
  ])
})

test('Serve preserves upstream protocol and host, including changes on the same port', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-origin-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const kernel = fakeKernel(tmp)
  const app = path.join(tmp, 'api/app/start.js')
  const anywhere = new Anywhere(kernel)
  anywhere.config = { enabled: true }
  anywhere.lastStatus = runningStatus()
  let applied = null
  anywhere.readPid = () => 123
  anywhere.api = {
    status: async () => runningStatus(),
    serveConfig: async () => applied,
    setServeConfig: async desired => (applied = desired),
  }
  for (const [url, origin] of [
    ['http://127.0.0.1:7860/ui/', 'http://127.0.0.1:7860'],
    ['https://127.0.0.1:7860/ui/', 'https://127.0.0.1:7860'],
    ['https://localhost:7860/ui/', 'https://localhost:7860'],
    ['http://[::1]:7860/ui/', 'http://[::1]:7860'],
    ['http://0.0.0.0:7860/ui/', 'http://127.0.0.1:7860'],
  ]) {
    kernel.memory.local[app] = { url }
    await anywhere.rewriteMenu('pinokio.tail1.ts.net', [{ href: url }])
    assert.equal(applied.Web['pinokio.tail1.ts.net:43000'].Handlers['/'].Proxy, origin)
    assert.equal(describeServeConfig(applied, 'pinokio.tail1.ts.net')[1].local, 7860)
    assert.equal(anywhere.targets[0].listen, 43000, 'the remote address stays stable')
  }
})

test('a failed HTTPS query surfaces an error instead of looping in starting', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    let feature = () => { throw new Error('503 no netmap') }
    anywhere.readPid = () => 123
    anywhere.api = {
      status: async () => ({ BackendState: 'Running', CertDomains: null, Self: { DNSName: 'pinokio.tail1.ts.net.', UserID: 7 }, User: {}, Peer: null }),
      queryFeature: async () => feature(),
    }
    let snap = await anywhere.snapshot()
    assert.equal(snap.phase, 'error')
    assert.match(snap.error, /503 no netmap/)
    assert.equal(snap.approval, null)
    feature = () => ({ Complete: false, Text: 'approve', URL: 'https://login.tailscale.com/f/serve?node=1' })
    anywhere.lastStatusAt = 0
    snap = await anywhere.snapshot()
    assert.equal(snap.phase, 'https')
    assert.equal(snap.approval.url, 'https://login.tailscale.com/f/serve?node=1')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// a stand-in daemon process we can safely signal
function spawnIdle() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })   // self-exits if a run is cut short
  const exited = new Promise((resolve) => child.on('exit', () => resolve(true)))
  return { child, exited: (ms = 3000) => Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(false), ms))]) }
}

test('a stored PID never authorizes signaling an unrelated process', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  const idle = spawnIdle()
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    fs.mkdirSync(anywhere.stateDir(), { recursive: true })
    fs.writeFileSync(anywhere.pidPath(), String(idle.child.pid))
    let mutations = 0
    anywhere.api = {
      cancel() {}, ping: async () => true, setPrefs: async () => { mutations++ },
      status: async () => ({ BackendState: 'Running' }),
    }
    await assert.rejects(() => anywhere.start(), /Cannot verify ownership/)
    assert.equal(mutations, 0, 'an unverified daemon must not receive settings changes')
    assert.equal(anywhere.child, null, 'does not adopt a child handle from disk')
    assert.equal(await anywhere.readPid(), null)
    await assert.rejects(() => anywhere.stop(), /Cannot verify ownership/)
    anywhere.killSync()
    process.kill(idle.child.pid, 0)
    assert.equal(fs.readFileSync(anywhere.pidPath(), 'utf8'), String(idle.child.pid))
  } finally {
    idle.child.kill('SIGKILL')
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('a responding daemon requires a verified PID or a live owned child', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-adopt-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const owner of ['missing', 'verified', 'child']) {
      const kernel = fakeKernel(path.join(tmp, platform, owner))
      kernel.platform = platform
      const anywhere = new Anywhere(kernel)
      anywhere.config = { enabled: true }
      if (owner === 'child') anywhere.child = { pid: 123, exitCode: null }
      anywhere.readPid = () => owner === 'verified' ? 123 : null
      let mutations = 0
      anywhere.api = { cancel() {}, ping: async () => true,
        setPrefs: async () => { mutations++ }, status: async () => runningStatus() }
      if (owner === 'missing') await assert.rejects(anywhere.start(), /Cannot verify ownership/)
      else assert.equal(await anywhere.start(), true)
      assert.equal(mutations, owner === 'missing' ? 0 : 1)
    }
  }
})

test('unverified daemons cannot receive logout, login, approval or Serve changes', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-unowned-control-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  for (const platform of ['win32', 'darwin', 'linux']) {
    const kernel = fakeKernel(path.join(tmp, platform))
    kernel.platform = platform
    const anywhere = new Anywhere(kernel)
    anywhere.config = { enabled: true }
    anywhere.readPid = () => null
    const mutations = []
    anywhere.api = {
      cancel() {}, ping: async () => true, status: async () => runningStatus(),
      setPrefs: async () => { mutations.push('prefs') },
      logout: async () => { mutations.push('logout') },
      up: async () => { mutations.push('login') },
      queryFeature: async () => { mutations.push('approval'); return { Complete: true } },
      serveConfig: async () => null,
      setServeConfig: async config => { mutations.push('serve'); return config },
    }
    await assert.rejects(anywhere.start(), /Cannot verify ownership/)
    await assert.rejects(anywhere.logout(), /Cannot verify ownership/)
    anywhere.error = null
    anywhere.requestLogin()
    await anywhere.login.promise
    assert.match(anywhere.error, /Cannot verify ownership/)
    anywhere.error = null
    for (const backend of ['NeedsLogin', 'Stopped', 'Running']) {
      anywhere.lastStatus = null
      anywhere.api.status = async () => ({ ...runningStatus(), BackendState: backend, CertDomains: null })
      await assert.rejects(anywhere.snapshot(), /Cannot verify ownership/)
    }
    anywhere.api.status = async () => runningStatus()
    await assert.rejects(anywhere.sync(), /Cannot verify ownership/)
    assert.deepEqual(mutations, [])
  }
})

test('status reports starting before autostart begins', async () => {
  const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
  anywhere.config = { enabled: true }
  anywhere.readPid = () => assert.fail('ownership must wait for autostart')
  assert.equal(anywhere.starting, null)
  const snapshot = await anywhere.snapshot()
  assert.equal(snapshot.phase, 'starting')
  assert.equal(snapshot.running, false)
  assert.equal(snapshot.error, null)
  assert.equal(anywhere.api, null, 'polling must not create a client before autostart')
})

test('status cannot control an unowned daemon while autostart is checking installation', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-autostart-owner-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const kernel = fakeKernel(tmp)
  const anywhere = new Anywhere(kernel)
  anywhere.config = { enabled: true }
  anywhere.readPid = () => null
  let entered, release, checks = 0, writes = 0
  const checking = new Promise(resolve => { entered = resolve })
  const pending = new Promise(resolve => { release = resolve })
  kernel.bin.mod.tailscaled.installed = () => ++checks === 1 ? (entered(), pending) : Promise.resolve(true)
  anywhere.api = {
    cancel() {}, ping: async () => true, status: async () => runningStatus(),
    serveConfig: async () => null, setServeConfig: async config => { writes++; return config },
  }
  const startup = anywhere.autostart().catch(error => error)
  await checking
  try {
    assert.equal((await anywhere.snapshot()).phase, 'starting')
    assert.equal(writes, 0)
  } finally { release(true) }
  assert.match((await startup).message, /Cannot verify ownership/)
})

test('Stop drains autostart installation checks before a home change', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-autostart-stop-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const kernel = fakeKernel(path.join(tmp, 'old'))
  kernel.path = (...parts) => path.join(kernel.homedir, ...parts)
  const anywhere = new Anywhere(kernel)
  await anywhere.saveConfig({ enabled: true, hostname: 'old-home' })
  let entered, release
  const checking = new Promise(resolve => { entered = resolve })
  kernel.bin.mod.tailscaled.installed = () => new Promise(resolve => { release = resolve; entered() })
  anywhere.readPid = () => null
  anywhere.api = { cancel() {}, ping: async () => false,
    setPrefs: async () => assert.fail('cancelled startup must not change daemon preferences') }
  anywhere.waitForDaemon = async () => assert.fail('cancelled startup must not spawn a daemon')
  const startup = anywhere.autostart()
  await checking
  let stopped = false
  const stop = anywhere.stop().then(() => { stopped = true })
  await new Promise(setImmediate)
  assert.equal(stopped, false, 'the installation check is part of the pending startup')
  release(true)
  assert.equal(await startup, false)
  await stop
  assert.equal(anywhere.child, null)
  kernel.homedir = path.join(tmp, 'new')
  anywhere.config = null
  await anywhere.saveConfig({ enabled: false, hostname: 'new-home' })
  assert.equal(anywhere.child, null)
  assert.equal(fs.existsSync(anywhere.pidPath()), false)
})

test('a late status response after Off cannot start an HTTPS approval query', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-status-stop-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  await anywhere.saveConfig({ enabled: true })
  let owned = true, entered, release, queries = 0
  const checking = new Promise(resolve => { entered = resolve })
  const status = new Promise(resolve => { release = resolve })
  anywhere.readPid = () => owned ? 123 : null
  anywhere.api = { cancel() { owned = false }, ping: async () => false,
    status() { entered(); return status },
    queryFeature: async () => { queries++; return { Complete: false } } }
  const pending = anywhere.snapshot()
  await checking
  await anywhere.disable()
  release({ ...runningStatus(), CertDomains: null })
  const snapshot = await pending
  assert.equal(snapshot.phase, 'off')
  assert.equal(snapshot.enabled, false)
  assert.equal(queries, 0)
  assert.equal(anywhere.api, null, 'the late request must not recreate a CLI client')
})

test('status replies from a stopped client cannot control or overwrite a later session', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-status-session-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  for (const failure of [false, true]) {
    const anywhere = new Anywhere(fakeKernel(tmp))
    anywhere.config = { enabled: true }
    let release, reject, entered, owned = true
    const checking = new Promise(resolve => { entered = resolve })
    const status = new Promise((resolve, fail) => { release = resolve; reject = fail })
    anywhere.readPid = () => owned ? 123 : null
    anywhere.api = { cancel() { owned = false }, ping: async () => false,
      status() { entered(); return status } }
    const pending = anywhere.snapshot()
    await checking
    await anywhere.stop()
    // A home change or re-enable may have already installed a different client.
    anywhere.api = { queryFeature: async () => assert.fail('stale status must not act on the later session') }
    const fresh = { BackendState: 'Stopped' }
    anywhere.lastStatus = fresh
    anywhere.lastStatusAt = Date.now()
    if (failure) reject(new Error('old client failed'))
    else release({ ...runningStatus(), CertDomains: null })
    await pending
    assert.equal(anywhere.lastStatus, fresh)
    assert.equal(anywhere.error, null)
  }
})

test('Stop drains pending ownership checks without starting login or approval afterward', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-owner-stop-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  for (const operation of ['login', 'approval']) {
    const anywhere = new Anywhere(fakeKernel(path.join(tmp, operation)))
    await anywhere.saveConfig({ enabled: true, hostname: 'pinokio-test' })
    let release, reads = 0, controls = 0, enteredStop
    const stopping = new Promise(resolve => { enteredStop = resolve })
    anywhere.readPid = () => ++reads === 1 ? new Promise(resolve => { release = resolve }) : null
    anywhere.api = { cancel() { enteredStop() }, ping: async () => false,
      up: async () => { controls++ }, queryFeature: async () => { controls++; return { Complete: false } } }
    let pending
    if (operation === 'login') {
      anywhere.requestLogin()
      pending = anywhere.login.promise
    } else pending = anywhere.httpsFeature({ ...runningStatus(), CertDomains: null })
    let stopped = false
    const stop = anywhere.disable().then(() => { stopped = true })
    await stopping
    assert.equal(stopped, false, operation)
    release(123)
    await Promise.all([pending, stop])
    assert.equal(controls, 0, operation)
    assert.equal(anywhere.api, null)
  }
})

for (const adopted of [false, true]) {
  test(`Stop waits for ${adopted ? 'an adopted' : 'its owned'} process after endpoint closure`, {
    skip: process.platform === 'win32' && 'requires a POSIX SIGTERM handler', timeout: 10000,
  }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-stop-exit-'))
    const closed = path.join(tmp, 'closed')
    const child = spawn(process.execPath, ['-e', `
      const fs = require('node:fs')
      process.on('SIGTERM', () => {
        fs.writeFileSync(process.argv[1], '')
        setTimeout(() => process.exit(0), 300)
      })
      process.stdout.write('ready')
      setInterval(() => {}, 1000)
    `, closed], { stdio: ['ignore', 'pipe', 'ignore'] })
    const exited = once(child, 'exit')
    try {
      await once(child.stdout, 'data')
      const anywhere = new Anywhere(fakeKernel(tmp))
      if (!adopted) anywhere.child = child
      anywhere.readPid = () => child.exitCode === null ? child.pid : null
      anywhere.api = { cancel() {}, ping: async () => !fs.existsSync(closed) }
      fs.mkdirSync(anywhere.stateDir(), { recursive: true })
      fs.writeFileSync(anywhere.pidPath(), String(child.pid))
      await anywhere.stop()
      assert.equal(child.exitCode, 0, 'endpoint absence alone must not complete Stop')
      assert.equal(fs.existsSync(anywhere.pidPath()), false)
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL')
      await exited
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
}

test('a daemon that cannot be spawned reports the cause at once instead of waiting 20 s', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  try {
    const kernel = fakeKernel(tmp)
    kernel.bin.mod.tailscaled.binPath = () => path.join(tmp, 'no-such-tailscaled')
    const anywhere = new Anywhere(kernel)
    await anywhere.saveConfig({ enabled: true })
    const started = Date.now()
    await assert.rejects(() => anywhere.start(), /failed to start/)
    assert.ok(Date.now() - started < 5000, 'did not sit out the 20 s daemon timeout')
    assert.equal((await anywhere.snapshot()).phase, 'error')
    assert.equal(fs.existsSync(anywhere.pidPath()), false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

for (const operation of ['writeFileSync', 'rmSync']) {
  test(`PID ${operation} failure is handled without leaving an unmanaged child or throwing from exit`, async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-pid-io-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const child = new EventEmitter()
    child.pid = 123
    child.exitCode = null
    let killed = false
    child.kill = () => { killed = true }
    const failure = Object.assign(new Error(`PID ${operation} failed`), { code: operation === 'writeFileSync' ? 'ENOSPC' : 'EACCES' })
    const fixtureFs = Object.create(fs)
    fixtureFs[operation] = (file, ...args) => {
      if (file.endsWith('tailscaled.pid')) throw failure
      return fs[operation](file, ...args)
    }
    const filename = require.resolve('../kernel/anywhere')
    const baseRequire = require('node:module').createRequire(filename)
    const context = { module: { exports: {} }, console, process, Buffer, URL, setTimeout,
      require(name) {
        if (name === 'fs') return fixtureFs
        if (name === 'child_process') return { spawn: () => child }
        return baseRequire(name)
      } }
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context)
    const anywhere = new context.module.exports(fakeKernel(tmp))
    anywhere.config = { enabled: true }
    anywhere.api = { cancel() {}, ping: async () => false, setPrefs: async () => {}, status: async () => runningStatus() }
    anywhere.waitForDaemon = async () => true
    if (operation === 'writeFileSync') {
      await assert.rejects(anywhere.start(), error => error === failure)
      assert.equal(killed, true)
    } else await anywhere.start()
    assert.equal(child.listenerCount('error'), 1)
    assert.doesNotThrow(() => child.emit('exit', null, 'SIGTERM'))
    assert.equal(anywhere.child, null)
    assert.match(anywhere.error, new RegExp(failure.message))
    if (operation === 'rmSync') assert.equal(fs.readFileSync(anywhere.pidPath(), 'utf8'), '123')
  })
}

test('logout and rejected links are handled by one CLI flow, with a fresh retry', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true, hostname: 'pinokio-test' })
    anywhere.readPid = () => 123
    const calls = []
    anywhere.api = {
      cancel() { calls.push('cancel') },
      ping: async () => true, setPrefs: async () => {},
      status: async () => ({ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/stale' }),
      logout: async () => { calls.push('logout') },
      up: (update, force) => {
        calls.push(force ? 'up:force' : 'up')
        if (!force) return Promise.reject(new Error('login expired'))
        update({ AuthURL: 'https://login.tailscale.com/a/fresh' })
        return new Promise(() => {})
      },
    }
    await anywhere.logout()
    await anywhere.login.promise
    assert.deepEqual(calls, ['cancel', 'logout', 'up'])
    for (let i = 0; i < 3; i++) assert.equal((await anywhere.snapshot()).phase, 'error')
    assert.equal(calls.filter((call) => call === 'up').length, 1, 'no automatic login loop after rejection')
    await anywhere.start()
    const snap = await anywhere.snapshot()
    assert.equal(snap.phase, 'login')
    assert.equal(snap.loginUrl, 'https://login.tailscale.com/a/fresh')
    assert.ok(calls.includes('up:force'))
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('control failures preserve live-daemon records and logs on every platform', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const cause of ['401', '403', 'busy', 'reset', 'timeout']) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-error-'))
      try {
        const kernel = fakeKernel(tmp)
        kernel.platform = platform
        const anywhere = new Anywhere(kernel)
        await anywhere.saveConfig({ enabled: true, hostname: 'pinokio-test' })
        fs.mkdirSync(anywhere.stateDir(), { recursive: true })
        const files = [anywhere.pidPath(), anywhere.logPath(), anywhere.portMapPath(), anywhere.stateDir('tailscaled.state')]
        for (const file of files) fs.writeFileSync(file, 'preserve me')
        anywhere.api = { cancel() {}, ping: async () => { throw new Error(cause) } }
        await assert.rejects(() => anywhere.autostart(), new RegExp(cause))
        assert.equal((await anywhere.snapshot()).phase, 'error')
        assert.equal(anywhere.child, null)
        for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), 'preserve me')
      } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
    }
  }
})

test('saved Off neither probes the daemon nor removes its records', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-off-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: false })
    fs.mkdirSync(anywhere.stateDir(), { recursive: true })
    fs.writeFileSync(anywhere.pidPath(), '123')
    anywhere.api = new Proxy({}, { get() { throw new Error('off must not control the daemon') } })
    assert.equal(await anywhere.autostart(), false)
    assert.equal(fs.readFileSync(anywhere.pidPath(), 'utf8'), '123')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('stopping during a pending start prevents a later spawn', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-stop-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    let release
    let probing
    const probeStarted = new Promise((resolve) => { probing = resolve })
    anywhere.api = {
      cancel() {},
      ping: () => { probing(); return new Promise((resolve) => { release = resolve }) },
    }
    const starting = anywhere.start()
    await probeStarted
    const stopping = anywhere.stop()
    anywhere.api.ping = async () => false
    release(false)
    await Promise.all([starting, stopping])
    assert.equal(anywhere.child, null)
    assert.equal(fs.existsSync(anywhere.logPath()), false)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('PID ownership checks require the exact private daemon command on each platform', async () => {
  const source = fs.readFileSync(require.resolve('../kernel/anywhere'), 'utf8')
  const baseRequire = require('node:module').createRequire(require.resolve('../kernel/anywhere'))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-owner-'))
  try {
    for (const platform of ['darwin', 'win32', 'linux']) {
      let command
      const signals = []
      const context = { module: { exports: {} }, console, URL, Buffer, setTimeout,
        process: { ...process, kill(pid, signal) { signals.push(signal) } },
        require(name) {
          if (name === 'child_process') return { spawn, execFileSync: () => command,
            execFile: (file, args, options, done) => done(null, command) }
          return baseRequire(name)
        },
      }
      vm.runInNewContext(source, context)
      const kernel = fakeKernel(path.join(tmp, 'home with spaces é'))
      kernel.platform = platform
      const anywhere = new context.module.exports(kernel)
      fs.mkdirSync(anywhere.stateDir(), { recursive: true })
      const expected = [anywhere.binPath(), ...anywhere.daemonArgs()].join(' ')
      fs.writeFileSync(anywhere.pidPath(), '123')
      command = platform === 'win32' ? '"' + anywhere.binPath().toUpperCase() + '" ' + anywhere.daemonArgs().join(' ') : expected
      assert.equal(await anywhere.readPid(), 123, platform)
      assert.equal(anywhere.readPidSync(), 123, platform)
      for (const wrong of [expected.replace('tailscaled', 'unrelated'), expected + ' --other-state', expected.replace(anywhere.socketPath(), anywhere.socketPath() + '.wrong')]) {
        command = wrong
        assert.equal(await anywhere.readPid(), null, platform)
        assert.equal(anywhere.readPidSync(), null, platform)
        anywhere.killSync()
        assert.ok(!signals.includes('SIGKILL'), 'no wrong-process signal')
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('adopted-daemon status inspection leaves the event loop responsive on every platform', async t => {
  const source = fs.readFileSync(require.resolve('../kernel/anywhere'), 'utf8')
  const baseRequire = require('node:module').createRequire(require.resolve('../kernel/anywhere'))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-async-owner-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  for (const platform of ['darwin', 'win32', 'linux']) {
    let release, first = true, command, statusReads = 0
    const context = { module: { exports: {} }, console, URL, Buffer, setTimeout,
      process: { ...process, kill() {} }, require(name) {
        if (name === 'child_process') return { spawn,
          execFileSync() { assert.fail('request paths must not run synchronous process inspection') },
          execFile(file, args, options, done) {
            assert.equal(options.shell, false)
            assert.equal(options.timeout, 2000)
            assert.equal(file, platform === 'win32' ? 'powershell.exe' : '/bin/ps')
            if (first) { first = false; release = () => done(null, command) }
            else done(null, command)
          } }
        return baseRequire(name)
      } }
    vm.runInNewContext(source, context)
    const kernel = fakeKernel(path.join(tmp, platform))
    kernel.platform = platform
    const anywhere = new context.module.exports(kernel)
    await anywhere.saveConfig({ enabled: true })
    fs.mkdirSync(anywhere.stateDir(), { recursive: true })
    fs.writeFileSync(anywhere.pidPath(), '123')
    command = [anywhere.binPath(), ...anywhere.daemonArgs()].join(' ')
    anywhere.api = { status: async () => { statusReads++; return runningStatus() },
      serveConfig: async () => buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 }) }
    const pending = anywhere.snapshot()
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(typeof release, 'function')
    assert.equal(statusReads, 0, 'the status call waits for ownership while other work continues')
    release()
    assert.equal((await pending).phase, 'ready')
  }
})

test('a daemon exiting during process inspection is absent; live inspection failures still propagate', async t => {
  const source = fs.readFileSync(require.resolve('../kernel/anywhere'), 'utf8')
  const baseRequire = require('node:module').createRequire(require.resolve('../kernel/anywhere'))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-exit-inspect-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const disappeared of [true, false]) {
      let inspected = false
      const failure = Object.assign(new Error('inspection failed'), { code: 1 })
      const context = { module: { exports: {} }, console, URL, Buffer, setTimeout,
        process: { ...process, kill(pid, signal) {
          assert.equal(signal, 0, 'the existence probe never signals the process')
          if (inspected && disappeared) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
        } }, require(name) {
          if (name === 'child_process') return { execFile(file, args, options, done) {
            inspected = true
            done(failure)
          } }
          return baseRequire(name)
        } }
      vm.runInNewContext(source, context)
      const kernel = fakeKernel(path.join(tmp, platform))
      kernel.platform = platform
      const anywhere = new context.module.exports(kernel)
      fs.mkdirSync(anywhere.stateDir(), { recursive: true })
      fs.writeFileSync(anywhere.pidPath(), '123')
      if (disappeared) assert.equal(await anywhere.readPid(), null)
      else await assert.rejects(anywhere.readPid(), error => error === failure)
    }
  }
})

test('invalid port maps remain intact and failed saves cannot become ready', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-map-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    for (const text of ['invalid JSON', '[]', 'null']) {
      fs.writeFileSync(anywhere.portMapPath(), text)
      await assert.rejects(() => loadPortMap(anywhere.portMapPath()))
      assert.equal(fs.readFileSync(anywhere.portMapPath(), 'utf8'), text)
    }
    fs.rmSync(anywhere.portMapPath())
    fs.mkdirSync(anywhere.portMapPath())
    anywhere.portMap = {}
    anywhere.kernel.memory.local = { [path.join(tmp, 'api/comfy/start.js')]: { url: 'http://127.0.0.1:7860' } }
    await assert.rejects(() => anywhere.refreshTargets())
    assert.deepEqual(anywhere.portMap, {}, 'failed persistence does not cache an unsaved assignment')
    fs.rmSync(anywhere.portMapPath(), { recursive: true })
    await anywhere.refreshTargets()
    assert.equal(JSON.parse(fs.readFileSync(anywhere.portMapPath(), 'utf8')).comfy, 43000)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('first home selection skips Stop when there is no previous home', async () => {
  const Kernel = require('../kernel')
  const reached = new Error('reached existing initialization')
  const kernel = {
    homedir: undefined, path: Kernel.prototype.path,
    store: { get: () => '/new/home' },
    disposeVault: async () => { throw reached },
  }
  kernel.anywhere = new Anywhere(kernel)
  await assert.rejects(() => Kernel.prototype.init.call(kernel, {}), (error) => error === reached)
})

test('peer refresh proceeds during an Anywhere sync without queuing more syncs', async () => {
  const Kernel = require('../kernel')
  for (const fail of [false, true]) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-peer-refresh-'))
    const kernel = fakeKernel(tmp)
    let announced = 0, calls = 0, release
    const pending = new Promise((resolve) => { release = resolve })
    kernel.peer = {
      check: async () => {}, current_host: async () => ({}),
      notify_refresh: async () => {}, announce: () => { announced += 1 },
    }
    kernel.ensureRouterMode = async () => {}
    const anywhere = kernel.anywhere = new Anywhere(kernel)
    anywhere.config = { enabled: true }
    anywhere.readPid = () => 123
    anywhere.portMap = {}
    anywhere.lastStatus = runningStatus()
    anywhere.lastStatusAt = Date.now()
    anywhere.api = { serveConfig: async () => {
      calls += 1
      await pending
      if (fail) throw new Error('Serve unavailable')
      return buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 })
    } }
    const refresh = Kernel.prototype.refresh.call(kernel)
    try {
      await new Promise(setImmediate)
      assert.equal(announced, 1, 'peer notifications must not wait for Tailscale')
      await Kernel.prototype.refresh.call(kernel)
      assert.equal(announced, 2)
      assert.equal(calls, 1, 'the pending sync must not accumulate more work')
    } finally {
      release()
      await refresh
      if (anywhere.syncing) await anywhere.syncing
      fs.rmSync(tmp, { recursive: true, force: true })
    }
    assert.equal(anywhere.lastServeError, fail ? 'Serve unavailable' : null)
  }
})

test('home changes stop Anywhere against the old home and preserve it on failure', async () => {
  const Kernel = require('../kernel')
  for (const failStop of [true, false]) {
    const failure = new Error('stop test before the rest of initialization')
    const calls = []
    const ready = Promise.resolve()
    const kernel = {
      homedir: '/old/home', sysReady: ready, store: { get: () => '/new/home' },
      anywhere: { stop: async () => {
        assert.equal(kernel.homedir, '/old/home')
        calls.push('stop')
        if (failStop) throw failure
      } },
      disposeVault: async () => { calls.push('dispose'); throw failure },
    }
    await assert.rejects(() => Kernel.prototype.init.call(kernel, {}), (error) => error === failure)
    assert.equal(kernel.homedir, '/old/home')
    if (failStop) assert.equal(kernel.sysReady, ready)
    assert.deepEqual(calls, failStop ? ['stop'] : ['stop', 'dispose'])
  }
})

test('an unowned daemon does not block kernel re-init or lose its records', async t => {
  const Kernel = require('../kernel')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-init-unowned-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  t.mock.method(console, 'warn', () => {})
  const kernel = fakeKernel(tmp)
  const anywhere = kernel.anywhere = new Anywhere(kernel)
  const reached = new Error('reached existing initialization')
  kernel.store = { get: () => '/new/home' }
  kernel.disposeVault = async () => { throw reached }
  anywhere.readPid = () => null
  let cancelled = 0
  anywhere.api = { cancel() { cancelled++ }, ping: async () => true }
  fs.mkdirSync(anywhere.stateDir(), { recursive: true })
  const files = [anywhere.pidPath(), anywhere.logPath(), anywhere.stateDir('tailscaled.state')]
  for (const file of files) fs.writeFileSync(file, 'preserve')
  await assert.rejects(Kernel.prototype.init.call(kernel, {}), error => error === reached)
  assert.equal(cancelled, 1)
  assert.equal(kernel.homedir, tmp)
  for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), 'preserve')
  for (const code of ['EACCES', 'ETIMEDOUT']) {
    const failure = Object.assign(new Error('owned stop failed'), { code })
    anywhere.stop = async () => { throw failure }
    await assert.rejects(Kernel.prototype.init.call(kernel, {}), error => error === failure)
  }
})

test('a completed login allows a later stopped backend to resume', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-resume-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true, hostname: 'pinokio-test' })
    anywhere.readPid = () => 123
    let status = runningStatus(), ups = 0
    anywhere.api = {
      status: async () => status,
      up: async () => { ups++; status = runningStatus() },
      serveConfig: async () => buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 }),
    }
    anywhere.requestLogin()
    await anywhere.login.promise
    status = { ...runningStatus(), BackendState: 'Stopped' }
    assert.equal((await anywhere.snapshot()).phase, 'starting')
    anywhere.lastStatusAt = 0
    assert.equal((await anywhere.snapshot()).phase, 'ready')
    assert.equal(ups, 2)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('logout while Off does not start another login', async () => {
  const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
  anywhere.config = { enabled: false, hostname: 'pinokio-test' }
  anywhere.readPid = () => 123
  let logouts = 0, logins = 0
  anywhere.api = { cancel() {}, logout: async () => { logouts++ }, up: async () => { logins++ } }
  await anywhere.logout()
  assert.equal(logouts, 1)
  assert.equal(logins, 0)
  assert.equal(anywhere.login, null)
})

test('readiness requires a running backend and confirmed routes after sync', async () => {
  for (const failure of ['control error', 'stopped backend', 'skipped sync']) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-ready-'))
    try {
      const anywhere = new Anywhere(fakeKernel(tmp))
      await anywhere.saveConfig({ enabled: true, hostname: 'pinokio-test' })
      anywhere.readPid = () => 123
      let reads = 0
      anywhere.api = { status: async () => {
        if (++reads === 1) return runningStatus()
        if (failure === 'control error') throw new Error('control unavailable during sync')
        return { ...runningStatus(), BackendState: 'Stopped' }
      } }
      if (failure === 'stopped backend') anywhere.lastServe = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 })
      anywhere.httpsFeature = async () => {
        anywhere.lastStatusAt = 0
        if (failure === 'skipped sync') anywhere.stopping = Promise.resolve()
        return { Complete: true }
      }
      const snapshot = await anywhere.snapshot()
      assert.equal(snapshot.phase, failure === 'skipped sync' ? 'starting' : 'error', failure)
      if (failure !== 'skipped sync') assert.match(snapshot.error, failure === 'control error' ? /control unavailable/ : /Routes are not confirmed/)
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  }
})

test('a failed stop stays visible while disabled and a successful retry clears it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-stop-error-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    fs.mkdirSync(anywhere.stateDir(), { recursive: true })
    fs.writeFileSync(anywhere.pidPath(), '123')
    fs.writeFileSync(anywhere.logPath(), 'preserve log')
    anywhere.readPid = () => null
    anywhere.api = { cancel() {}, ping: async () => { throw new Error('pipe access denied') } }
    await assert.rejects(() => anywhere.disable(), /pipe access denied/)
    for (let i = 0; i < 2; i++) {
      const snapshot = await anywhere.snapshot()
      assert.equal(snapshot.enabled, false)
      assert.equal(snapshot.phase, 'error')
      assert.match(snapshot.error, /pipe access denied/)
    }
    assert.equal(fs.readFileSync(anywhere.pidPath(), 'utf8'), '123')
    assert.equal(fs.readFileSync(anywhere.logPath(), 'utf8'), 'preserve log')
    anywhere.api.ping = async () => false
    await anywhere.stop()
    assert.equal((await anywhere.snapshot()).phase, 'off')
    assert.equal(anywhere.error, null)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('ownership-inspection failures cannot spawn a daemon or overwrite its records', async () => {
  const source = fs.readFileSync(require.resolve('../kernel/anywhere'), 'utf8')
  const baseRequire = require('node:module').createRequire(require.resolve('../kernel/anywhere'))
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const code of ['ETIMEDOUT', 'EACCES', 'ENOENT']) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-inspect-'))
      try {
        const failure = Object.assign(new Error('process inspection failed'), { code })
        let spawns = 0
        const context = { module: { exports: {} }, console, URL, Buffer, setTimeout,
          process: { ...process, kill() {} },
          require(name) {
            if (name === 'child_process') return {
              execFileSync() { throw failure },
              execFile(file, args, options, done) { done(failure) },
              spawn() { spawns++; throw new Error('must not spawn') },
            }
            return baseRequire(name)
          },
        }
        vm.runInNewContext(source, context)
        const kernel = fakeKernel(tmp)
        kernel.platform = platform
        const anywhere = new context.module.exports(kernel)
        await anywhere.saveConfig({ enabled: true })
        fs.mkdirSync(anywhere.stateDir(), { recursive: true })
        fs.writeFileSync(anywhere.pidPath(), '123')
        fs.writeFileSync(anywhere.logPath(), 'preserve log')
        for (const alive of [false, true]) {
          anywhere.api = { cancel() {}, ping: async () => alive }
          await assert.rejects(() => anywhere.start(), (error) => error === failure)
        }
        assert.equal(spawns, 0)
        assert.equal(fs.readFileSync(anywhere.pidPath(), 'utf8'), '123')
        assert.equal(fs.readFileSync(anywhere.logPath(), 'utf8'), 'preserve log')
      } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
    }
  }
})

test('uninstall aborts when stopping fails and removes packages only after success', async () => {
  const mod = new Tailscaled()
  const order = []
  mod.kernel = {
    anywhere: { stop: async () => { throw new Error('cannot verify ownership') } },
    bin: { exec: async ({ message }) => { order.push(message) } },
  }
  await assert.rejects(() => mod.uninstall({}, () => {}), /cannot verify ownership/)
  assert.deepEqual(order, [])
  mod.kernel.anywhere.stop = async () => { order.push('stop') }
  await mod.uninstall({}, () => {})
  assert.deepEqual(order, ['stop', 'conda remove -y tailscaled tailscale'])
})

test('a changed Serve update reuses the initial read and confirms its result', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-reads-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    anywhere.readPid = () => 123
    const desired = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 })
    let reads = 0, writes = 0, applied = null
    anywhere.api = {
      status: async () => runningStatus(),
      serveConfig: async () => { reads++; return applied },
      run: async () => { writes++; applied = desired },
      setServeConfig(...args) { return TailscaleCLI.prototype.setServeConfig.call(this, ...args) },
    }
    assert.equal(await anywhere.sync(), true)
    assert.equal(reads, 2, 'one initial read and one confirmation read')
    assert.equal(writes, 1)
    assert.equal(await anywhere.sync(), false)
    assert.equal(reads, 3, 'unchanged routes need only one additional read')
    assert.equal(writes, 1)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('the first failed status response includes the actual cause', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-status-error-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    anywhere.readPid = () => 123
    anywhere.api = { status: async () => { throw new Error('status access denied') } }
    const snapshot = await anywhere.snapshot()
    assert.equal(snapshot.phase, 'error')
    assert.equal(snapshot.error, 'status access denied')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('concurrent status requests share a pending HTTPS approval query', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-approval-query-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    anywhere.readPid = () => 123
    let calls = 0, release
    const pendingQuery = new Promise((resolve) => { release = resolve })
    anywhere.api = {
      status: async () => ({ ...runningStatus(), CertDomains: null }),
      queryFeature: () => { calls++; return pendingQuery },
    }
    const pending = Promise.all(Array.from({ length: 4 }, () => anywhere.snapshot()))
    await new Promise(setImmediate)
    assert.equal(calls, 1)
    const url = 'https://login.tailscale.com/f/serve?node=1'
    release({ Complete: false, URL: url })
    for (const snapshot of await pending) {
      assert.equal(snapshot.phase, 'https')
      assert.equal(snapshot.approval.url, url)
    }
    assert.equal((await anywhere.snapshot()).approval.url, url)
    assert.equal(calls, 1, 'completed queries remain cached')
    anywhere.featureAt = 0
    anywhere.api.queryFeature = async () => ({ Complete: false, URL: url + '&fresh=1' })
    assert.equal((await anywhere.snapshot()).approval.url, url + '&fresh=1', 'an expired cache can query again')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('cancelling a pending HTTPS approval during Stop keeps the result Off', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-approval-stop-'))
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    let rejectQuery
    const pendingQuery = new Promise((_, reject) => { rejectQuery = reject })
    let owned = true
    anywhere.readPid = () => owned ? 123 : null
    anywhere.api = {
      status: async () => ({ ...runningStatus(), CertDomains: null }),
      queryFeature: () => pendingQuery,
      ping: async () => false,
      cancel() { owned = false; setImmediate(() => rejectQuery(Object.assign(new Error('query cancelled'), { cancelled: true }))) },
    }
    const pending = anywhere.snapshot()
    await new Promise(setImmediate)
    await anywhere.disable()
    await pending
    const snapshot = await anywhere.snapshot()
    assert.equal(snapshot.phase, 'off')
    assert.equal(snapshot.error, null)
    assert.equal(JSON.parse(fs.readFileSync(anywhere.configPath(), 'utf8')).enabled, false)
    await anywhere.saveConfig({ enabled: true })
    owned = true
    anywhere.api = {
      status: async () => ({ ...runningStatus(), CertDomains: null }),
      queryFeature: async () => ({ Complete: false, URL: 'https://login.tailscale.com/f/fresh' }),
    }
    assert.equal((await anywhere.snapshot()).approval.url, 'https://login.tailscale.com/f/fresh')
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})

test('a transient status failure recovers on the next snapshot without restarting Anywhere', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-status-recovery-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  await anywhere.saveConfig({ enabled: true })
  anywhere.readPid = () => 123
  let failed = true, statusReads = 0
  const routes = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 })
  anywhere.api = {
    status: async () => {
      statusReads++
      if (failed) throw new Error('temporary CLI timeout')
      return runningStatus()
    },
    serveConfig: async () => routes,
    setServeConfig: async () => assert.fail('confirmed routes do not need rewriting'),
    up: async () => assert.fail('recovery must not reauthenticate'),
  }
  const failure = await anywhere.snapshot()
  assert.equal(failure.phase, 'error')
  assert.equal(failure.error, 'temporary CLI timeout')
  failed = false
  const recovered = await anywhere.snapshot()
  assert.equal(recovered.phase, 'ready')
  assert.equal(recovered.error, null)
  assert.equal(anywhere.statusError, null)
  assert.equal(statusReads, 2)
})

test('successful status reads never clear a lifecycle failure', async () => {
  const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
  anywhere.config = { enabled: true }
  anywhere.error = 'could not stop the owned daemon'
  anywhere.api = { status: async () => runningStatus() }
  await anywhere.refreshStatus(true)
  const snapshot = await anywhere.snapshot()
  assert.equal(snapshot.phase, 'error')
  assert.equal(snapshot.error, 'could not stop the owned daemon')
})

test('repeated status snapshots join Serve sync without extending its passes', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-status-sync-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  await anywhere.saveConfig({ enabled: true })
  anywhere.readPid = () => 123
  anywhere.api = { status: async () => runningStatus() }
  anywhere.lastServe = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 })
  let release, passes = 0
  anywhere.pushServeConfig = async () => {
    passes++
    await new Promise(resolve => { release = resolve })
    return false
  }
  const work = anywhere.sync()
  // Actual target changes must still get their follow-up pass.
  const changed = anywhere.sync()
  const first = Array.from({ length: 6 }, () => anywhere.snapshot())
  await new Promise(setImmediate)
  release()
  await new Promise(setImmediate)
  assert.equal(passes, 2)
  const later = Array.from({ length: 6 }, () => anywhere.snapshot())
  await new Promise(setImmediate)
  assert.equal(anywhere.syncAgain, false, 'polling does not queue a third pass')
  release()
  await Promise.all([work, changed])
  for (const snapshot of await Promise.all([...first, ...later])) assert.equal(snapshot.phase, 'ready')
  assert.equal(passes, 2)
  assert.equal(anywhere.syncing, null)
})

test('unchanged menu reads join a slow Serve sync without requesting another pass', async () => {
  const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
  anywhere.config = { enabled: true }
  anywhere.lastStatus = runningStatus()
  anywhere.lastServe = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', serverPort: 42000 })
  let release, passes = 0
  anywhere.pushServeConfig = async () => {
    passes++
    await new Promise(resolve => { release = resolve })
    return false
  }
  const sync = anywhere.sync()
  const menus = Array.from({ length: 10 }, () => anywhere.rewriteMenu('pinokio.tail1.ts.net', []))
  assert.equal(anywhere.syncAgain, false)
  release()
  await Promise.all([sync, ...menus])
  assert.equal(passes, 1)
})

test('startup preserves the cause of a failed initial status read and an explicit retry can recover', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-start-status-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const anywhere = new Anywhere(fakeKernel(tmp))
  anywhere.config = { enabled: true }
  anywhere.readPid = () => 123
  let failed = true
  anywhere.api = {
    cancel() {}, ping: async () => true, setPrefs: async () => {},
    status: async () => {
      if (failed) throw new Error('initial status unavailable')
      return runningStatus()
    },
  }
  await assert.rejects(anywhere.start(), /initial status unavailable/)
  assert.equal((await anywhere.snapshot()).error, 'initial status unavailable')
  failed = false
  assert.equal(await anywhere.start(), true)
  assert.equal(anywhere.error, null)
  assert.equal(anywhere.statusError, null)
})

test('concurrent routine status reads share one CLI query and release it after success or failure', async () => {
  const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
  let reads = 0, resolve, reject
  anywhere.api = { status() {
    reads++
    return new Promise((ok, fail) => { resolve = ok; reject = fail })
  } }
  for (const failure of [false, true]) {
    anywhere.lastStatusAt = 0
    const pending = Array.from({ length: 8 }, () => anywhere.refreshStatus(false))
    assert.equal(reads, failure ? 2 : 1, 'concurrent readers share one CLI process')
    if (failure) reject(new Error('temporary read failure'))
    else resolve(runningStatus())
    const results = await Promise.all(pending)
    assert.ok(results.every(result => failure ? result === null : result.BackendState === 'Running'))
    assert.equal(anywhere.statusQuery, null)
  }
  const recovered = anywhere.refreshStatus(false)
  resolve(runningStatus())
  assert.equal((await recovered).BackendState, 'Running')
  assert.equal(anywhere.statusError, null)
})

test('a forced status read supersedes older success and failure without letting their finalizers remove its query', async () => {
  for (const oldFailure of [false, true]) {
    const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
    const reads = []
    anywhere.api = { status() {
      return new Promise((resolve, reject) => reads.push({ resolve, reject }))
    } }
    const older = anywhere.refreshStatus(false)
    const newer = anywhere.refreshStatus(true)
    assert.equal(reads.length, 2, 'a forced read bypasses the pending routine query')
    if (oldFailure) reads[0].reject(new Error('older CLI timeout'))
    else reads[0].resolve({ BackendState: 'Stopped' })
    assert.equal(await older, null)
    const joining = anywhere.refreshStatus(false)
    assert.equal(reads.length, 2, 'an old finalizer cannot drop the replacement query')
    reads[1].resolve(runningStatus())
    await Promise.all([newer, joining])
    assert.equal(anywhere.lastStatus.BackendState, 'Running')
    assert.equal(anywhere.statusError, null)
    assert.equal(anywhere.statusQuery, null)
    // Also check the reversed completion order: old errors must not erase recovery.
    const late = anywhere.refreshStatus(true)
    const latest = anywhere.refreshStatus(true)
    reads[3].resolve(runningStatus())
    await latest
    if (oldFailure) reads[2].reject(new Error('late CLI timeout'))
    else reads[2].resolve({ BackendState: 'Stopped' })
    await late
    assert.equal(anywhere.lastStatus.BackendState, 'Running')
    assert.equal(anywhere.statusError, null)
  }
})

test('a replaced CLI client has its own pending status query and ignores the former client', async () => {
  const anywhere = new Anywhere(fakeKernel(os.tmpdir()))
  let oldReply, newReply
  anywhere.api = { status: () => new Promise(resolve => { oldReply = resolve }) }
  const old = anywhere.refreshStatus(false)
  anywhere.api = { status: () => new Promise(resolve => { newReply = resolve }) }
  const fresh = anywhere.refreshStatus(false)
  newReply(runningStatus())
  await fresh
  oldReply({ BackendState: 'Stopped' })
  assert.equal(await old, null)
  assert.equal(anywhere.lastStatus.BackendState, 'Running')
  assert.equal(anywhere.statusQuery, null)
})

test('a PID whose identity cannot be read is unknown, not unrelated', { skip: process.platform === 'win32' && 'uses /usr/bin/true' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-anywhere-'))
  const idle = spawnIdle()
  try {
    const anywhere = new Anywhere(fakeKernel(tmp))
    await anywhere.saveConfig({ enabled: true })
    fs.mkdirSync(anywhere.stateDir(), { recursive: true })
    fs.writeFileSync(anywhere.pidPath(), String(idle.child.pid))
    // inspection answers with an empty command line, as Windows does for an elevated process
    const inspect = anywhere.pidInspection.bind(anywhere)
    anywhere.pidInspection = () => { const i = inspect(); return i && { ...i, file: '/usr/bin/true', args: [] } }
    anywhere.client = () => ({ ping: async () => false })   // and the daemon endpoint is unreachable
    await assert.rejects(() => anywhere.stop(), /Cannot verify ownership/)
    await assert.rejects(() => anywhere.start(), /Cannot verify ownership/)
    assert.throws(() => anywhere.killSync(), /Cannot verify ownership/)   // shutdown logs this and moves on
    process.kill(idle.child.pid, 0)
    assert.equal(fs.readFileSync(anywhere.pidPath(), 'utf8'), String(idle.child.pid), 'the record stays while the process lives')
    idle.child.kill('SIGKILL')
    assert.equal(await idle.exited(), true)
    assert.equal(await anywhere.readPid(), null, 'a gone process is gone')
  } finally {
    idle.child.kill('SIGKILL')
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

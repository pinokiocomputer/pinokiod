const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const Server = require('../server/index.js')
const Anywhere = require('../kernel/anywhere')
const { buildServeConfig, describeServeConfig } = require('../kernel/anywhere/serve')

// The Anywhere API (spec/requirements/pinokio-anywhere-api.md) with its
// collaborators stubbed: status, the installed catalog and launch.

const readyAnywhere = () => {
  const anywhere = new Anywhere({})
  anywhere.config = { enabled: true }
  anywhere.lastStatus = { Self: { DNSName: 'pinokio.tail1.ts.net.' } }
  anywhere.lastServe = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', targets: [{ listen: 43000, target: 7860 }] })
  anywhere.snapshot = async () => ({ phase: 'ready', machineName: 'OS-HOST', system: { platform: 'linux', arch: 'x64', cpu: 'Test CPU', gpu: 'Test GPU', ram: 64, vram: 24 }, dnsName: 'pinokio.tail1.ts.net', serve: describeServeConfig(anywhere.lastServe) })
  return anywhere
}

test('status carries app ids and complete remote addresses, and no installed count', async () => {
  const anywhere = readyAnywhere()
  let readyUrl
  const fake = {
    kernel: { anywhere, api: { listApps: async () => [{ id: 'comfy' }, { id: 'forge' }, { id: 'idle' }] } },
    // Home Server states (pending: up locally, no external address) never leak into Anywhere's
    collectHomeServerApps: async () => [
      { id: 'comfy', name: 'ComfyUI', icon: '/c.png', ready_url: readyUrl, state: 'pending' },
      { id: 'forge', name: 'Forge', icon: '/f.png', ready_url: '', state: 'starting' },
      { id: 'unrouted', name: 'Unrouted', icon: '/u.png', ready_url: 'http://127.0.0.1:9999', state: 'pending' },
    ],
    portFromUrl: Server.prototype.portFromUrl,
  }
  for (const [url, expected] of [
    ['http://127.0.0.1:7860/ui/?token=keep%20me#view', 'https://pinokio.tail1.ts.net:43000/ui/?token=keep%20me#view'],
    ['http://127.0.0.1:7860', 'https://pinokio.tail1.ts.net:43000/'],
  ]) {
    readyUrl = url
    const status = await Server.prototype.composeAnywhereStatus.call(fake, {})
    assert.equal(status.machineName, 'OS-HOST')
    assert.equal(status.system.gpu, 'Test GPU')
    assert.equal(status.installed, undefined)
    assert.deepEqual(status.apps.map((a) => [a.id, a.state, a.remote]), [['comfy', 'ready', expected], ['forge', 'starting', null], ['unrouted', 'publishing', null]])
  }
  const light = await Server.prototype.composeAnywhereStatus.call(fake, { light: true })
  assert.equal(light.machineName, 'OS-HOST')
  assert.equal(light.system.ram, 64)
  assert.equal(light.apps, undefined, 'the light status is unchanged')
})

test('remote links use captured routes when Anywhere stops during app collection', async () => {
  for (const stage of ['list', 'runtime']) {
    const anywhere = readyAnywhere()
    const stop = () => { anywhere.config.enabled = false; anywhere.lastServe = undefined; anywhere.lastStatus = null }
    const fake = {
      kernel: { anywhere, api: { listApps: async () => { if (stage === 'list') stop(); return [{ id: 'app' }] } } },
      collectHomeServerApps: async () => {
        if (stage === 'runtime') stop()
        return [{ id: 'app', state: 'ready', ready_url: 'http://127.0.0.1:7860/ui/?token=keep%20me#view' }]
      },
      portFromUrl: Server.prototype.portFromUrl,
    }
    const status = await Server.prototype.composeAnywhereStatus.call(fake)
    assert.equal(status.apps[0].remote, 'https://pinokio.tail1.ts.net:43000/ui/?token=keep%20me#view', stage)
    assert.equal(status.apps[0].exposed, true)
  }
})

test('apps are listed only in the ready phase, and a failed listing is an error', async () => {
  for (const phase of ['setup', 'off', 'starting', 'login', 'machine_auth', 'https', 'error']) {
    let listed = false
    const status = await Server.prototype.composeAnywhereStatus.call({
      kernel: { anywhere: { snapshot: async () => ({ phase }) }, api: { listApps: async () => { listed = true; return [] } } },
    })
    assert.equal(status.apps, undefined, phase)
    assert.equal(listed, false, phase)
  }
  const failed = await Server.prototype.composeAnywhereStatus.call({
    kernel: { anywhere: { snapshot: async () => ({ phase: 'ready' }) }, api: { listApps: async () => { throw new Error('unavailable') } } },
  })
  assert.equal(failed.phase, 'error')
  assert.match(failed.error, /unavailable/)
  assert.equal(failed.apps, undefined)
})

test('status reports runtime inspection failures while Home Server keeps its existing behavior', async () => {
  const fake = {
    kernel: {
      path: (...parts) => path.join('/managed', ...parts),
      anywhere: { snapshot: async () => ({ phase: 'ready', enabled: true, serve: [] }) },
      api: { listApps: async () => [{ id: 'comfy', name: 'ComfyUI' }] },
    },
    appRegistry: { collectAppRuntime() { throw new Error('runtime inspection failed') } },
    collectHomeServerApps: Server.prototype.collectHomeServerApps,
    portFromUrl: Server.prototype.portFromUrl,
  }
  const status = await Server.prototype.composeAnywhereStatus.call(fake)
  assert.equal(status.phase, 'error')
  assert.match(status.error, /runtime inspection failed/)
  assert.equal(status.apps, undefined)
  assert.deepEqual(await fake.collectHomeServerApps(), [])
})

test('the catalog maps installed apps to id, name and icon', async () => {
  const fake = { kernel: { api: { listApps: async () => [
    { id: 'comfy', name: 'comfy', title: 'ComfyUI', icon: '/api/comfy/icon.png', description: 'x' },
    { id: 'bare', name: 'bare', title: '', icon: '/pinokio-black.png' },
  ] } } }
  assert.deepEqual(await Server.prototype.composeAnywhereApps.call(fake), { apps: [
    { id: 'comfy', name: 'ComfyUI', icon: '/api/comfy/icon.png' },
    { id: 'bare', name: 'bare', icon: '/pinokio-black.png' },
  ] })
})

// a launch harness: one app "comfy" at /managed/api/comfy whose menu is set per case;
// kernel.status mirrors the kernel's session-aware running check
const launchHarness = ({ menu = [], running = {}, anywhere = readyAnywhere() } = {}) => {
  const calls = { process: [], cleared: [], reserved: [], counted: [], stopped: [] }
  const api = {
    exists: async (p) => p === '/managed/api/comfy',
    launcher_path: async (name) => `/managed/api/${name}`,
    launcher: async () => ({ script: { menu } }),
    running,
    logSessions: { reserveLaunch: async (uri) => { calls.reserved.push(uri) } },
    process: (req) => { calls.process.push(req); return Promise.resolve() },
    stop: async (req) => { calls.stopped.push(req.params.id) },
  }
  const server = Object.assign(Object.create(Server.prototype), {
    kernel: {
      api, anywhere,
      path: (...parts) => path.posix.join('/managed', ...parts),
      status: (uri) => Object.entries(running).some(([key, value]) => value && (key === uri || key.startsWith(uri + '&session='))),
      clearLog: async (id) => { calls.cleared.push(id) },
    },
    appPreferences: { recordLaunchByPath: async (p, options) => { calls.counted.push([p, options.source]) } },
  })
  return { server, calls, launch: (body) => server.composeAnywhereLaunch(body), stop: (body) => server.composeAnywhereStop(body) }
}

test('launch opens a loopback URL default at its Anywhere address, null until Serve carries it, other URLs as they are', async () => {
  const carried = launchHarness({ menu: [{ default: true, href: 'http://127.0.0.1:7860/?x=1' }] })
  assert.deepEqual(await carried.launch({ id: 'comfy' }), { status: 200, body: { action: 'open', url: 'https://pinokio.tail1.ts.net:43000/?x=1' } })
  const uncarried = launchHarness({ menu: [{ default: true, href: 'http://127.0.0.1:9999/' }] })
  assert.deepEqual(await uncarried.launch({ id: 'comfy' }), { status: 200, body: { action: 'open', url: null } })
  const elsewhere = launchHarness({ menu: [{ default: true, href: 'https://docs.example/x' }] })
  assert.deepEqual(await elsewhere.launch({ id: 'comfy' }), { status: 200, body: { action: 'open', url: 'https://docs.example/x' } })
  assert.deepEqual(carried.calls.process, [])
})

test('launch starts a script default as a desktop launch would, once', async () => {
  const h = launchHarness({ menu: [{ default: true, href: 'start.js?mode=fast' }] })
  assert.deepEqual(await h.launch({ id: 'comfy' }), { status: 200, body: { action: 'started' } })
  assert.deepEqual(h.calls.reserved, ['/managed/api/comfy/start.js'])
  assert.deepEqual(h.calls.counted, [['/managed/api/comfy/start.js', 'ui']])
  assert.deepEqual(h.calls.cleared, ['/managed/api/comfy/start.js'])
  assert.deepEqual(h.calls.process, [{ uri: '/managed/api/comfy/start.js', input: { mode: 'fast' } }])
  for (const key of ['/managed/api/comfy/start.js', '/managed/api/comfy/start.js&session=abc']) {
    const already = launchHarness({ menu: [{ default: true, href: 'start.js' }], running: { [key]: true } })
    assert.deepEqual(await already.launch({ id: 'comfy' }), { status: 200, body: { action: 'started' } })
    assert.deepEqual(already.calls.process, [], `${key}: not started again`)
    assert.deepEqual(already.calls.cleared, [], `${key}: log kept`)
  }
})

const menu = [
  { text: 'Install', icon: 'fa-solid fa-plug', href: 'install.js' },
  { text: 'Start', icon: 'fa-solid fa-power-off', menu: [
    { text: 'Start', href: 'start.js' },
    { text: 'Start (low VRAM)', href: 'start.js', params: { lowvram: true } },
  ] },
  { text: 'Web UI', icon: 'fa-solid fa-rocket', href: 'http://127.0.0.1:7860' },
  { text: '<div><strong>Tunnel</strong>\n<div>Start first, then run again.</div></div>', href: 'tunnel.js' },
  { text: 'Edit start', href: 'start.js?fs=view' },
  { text: 'View source', href: 'start.js?mode=source' },
  { text: 'Models', href: 'models?fs=true' },
  { text: 'README', href: 'README.md?raw=true' },
  { text: 'Section' },
]

test('launch returns the flattened launchable menu when there is no default', async () => {
  const h = launchHarness({ menu })
  assert.deepEqual(await h.launch({ id: 'comfy' }), { status: 200, body: { action: 'menu', menu: [
    { text: 'Install', icon: 'fa-solid fa-plug', href: 'install.js' },
    { text: 'Start', icon: '', href: 'start.js' },
    { text: 'Start (low VRAM)', icon: '', href: 'start.js?lowvram=true' },
    { text: 'Web UI', icon: 'fa-solid fa-rocket', href: 'http://127.0.0.1:7860' },
    { text: 'Tunnel Start first, then run again.', icon: '', href: 'tunnel.js' },
  ] } })
  assert.deepEqual(h.calls.process, [])
})

test('launch runs a chosen menu item with its input, and rejects anything else', async () => {
  const h = launchHarness({ menu })
  assert.deepEqual(await h.launch({ id: 'comfy', href: 'start.js?lowvram=true' }), { status: 200, body: { action: 'started' } })
  assert.deepEqual(h.calls.process, [{ uri: '/managed/api/comfy/start.js', input: { lowvram: 'true' } }])
  assert.deepEqual(await h.launch({ id: 'comfy', href: 'http://127.0.0.1:7860' }), { status: 200, body: { action: 'open', url: 'https://pinokio.tail1.ts.net:43000/' } })
  for (const href of ['start.js?fs=view', 'start.js?mode=source', 'models?fs=true', 'reset.js']) {
    assert.equal((await h.launch({ id: 'comfy', href })).status, 400, href)
  }
  for (const id of ['nope', '../comfy', 'comfy/start.js', 'comfy/..', '.', '..', '', 7, undefined]) {
    assert.equal((await h.launch({ id })).status, 400, String(id))
  }
  assert.equal(h.calls.process.length, 1)
})

// drive-relative ids ("D:", "D:comfy") resolve outside api/ on Windows; the containment rule
// uses the platform path module, so this case is only real on a Windows host
test('a drive-relative app id is refused on Windows', { skip: process.platform !== 'win32' }, async () => {
  const harness = launchHarness({ menu: [{ default: true, href: 'start.js' }] })
  harness.server.kernel.path = (...parts) => path.resolve('C:\\u\\pinokio', ...parts)
  harness.server.kernel.api.exists = async () => true
  assert.equal((await harness.launch({ id: 'comfy' })).status, 200)
  for (const id of ['D:', 'D:comfy', 'C:\\u\\pinokio\\api\\comfy', '..\\comfy']) {
    assert.equal((await harness.launch({ id })).status, 400, id)
  }
})

test('stop ends every run under the app folder by its running key, and nothing else', async () => {
  const running = {
    '/managed/api/comfy/start.js': true,
    '/managed/api/comfy/start.js&session=abc': true,
    '/managed/api/comfy/sub/worker.js?cwd=/managed/api/comfy': true,
    '/managed/api/comfy/old.js': false,
    '/managed/api/comfyui/start.js': true,
    '/managed/api/other/start.js': true,
  }
  const h = launchHarness({ running })
  assert.deepEqual(await h.stop({ id: 'comfy' }), { status: 200, body: { action: 'stopped' } })
  assert.deepEqual(h.calls.stopped, [
    '/managed/api/comfy/start.js',
    '/managed/api/comfy/start.js&session=abc',
    '/managed/api/comfy/sub/worker.js?cwd=/managed/api/comfy',
  ])
  const idle = launchHarness()
  assert.deepEqual(await idle.stop({ id: 'comfy' }), { status: 200, body: { action: 'stopped' } })
  assert.deepEqual(idle.calls.stopped, [])
  for (const id of ['nope', '../comfy', 'comfy/start.js', '', undefined]) {
    assert.equal((await h.stop({ id })).status, 400, String(id))
  }
  assert.equal(h.calls.stopped.length, 3)
})

test('launch and stop are allowed from pinokio.co and this computer only', () => {
  const server = Object.assign(Object.create(Server.prototype), { kernel: { anywhere: readyAnywhere() } })
  for (const origin of [undefined, 'https://pinokio.co', 'http://localhost:42000', 'http://127.0.0.1:42000', 'https://pinokio.tail1.ts.net']) {
    assert.equal(server.anywhereOriginAllowed(origin), true, String(origin))
  }
  for (const origin of ['https://evil.example', 'http://pinokio.co', 'https://pinokio.co.evil.example', 'http://pinokio.tail1.ts.net', 'not a url']) {
    assert.equal(server.anywhereOriginAllowed(origin), false, origin)
  }
})

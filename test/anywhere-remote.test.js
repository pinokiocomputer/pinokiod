const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const Server = require('../server/index.js')
const Anywhere = require('../kernel/anywhere')
const { buildServeConfig, describeServeConfig } = require('../kernel/anywhere/serve')
const { JSDOM } = require('jsdom')

const view = path.resolve(__dirname, '..', 'server', 'views', 'remote.ejs')

// composeAnywhereStatus with its collaborators stubbed: the launcher needs the
// installed count and each running app's id next to its remote address.
test('anywhere status carries the installed count, app ids and complete app URLs', async () => {
  const anywhere = new Anywhere({})
  anywhere.config = { enabled: true }
  anywhere.lastStatus = { Self: { DNSName: 'pinokio.tail1.ts.net.' } }
  anywhere.lastServe = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', targets: [{ listen: 43000, target: 7860 }] })
  anywhere.snapshot = async () => ({ phase: 'ready', dnsName: 'pinokio.tail1.ts.net', serve: describeServeConfig(anywhere.lastServe) })
  let readyUrl
  const fake = {
    kernel: {
      anywhere,
      api: { listApps: async () => [{ id: 'comfy' }, { id: 'forge' }, { id: 'idle' }] },
    },
    collectHomeServerApps: async () => [
      { id: 'comfy', name: 'ComfyUI', icon: '/c.png', ready_url: readyUrl, state: 'ready' },
      { id: 'forge', name: 'Forge', icon: '/f.png', ready_url: '', state: 'starting' },
    ],
    portFromUrl: Server.prototype.portFromUrl,
  }
  for (const [url, expected] of [
    ['http://127.0.0.1:7860/ui/?token=keep%20me#view', 'https://pinokio.tail1.ts.net:43000/ui/?token=keep%20me#view'],
    ['http://127.0.0.1:7860', 'https://pinokio.tail1.ts.net:43000/'],
  ]) {
    readyUrl = url
    const status = await Server.prototype.composeAnywhereStatus.call(fake, {})
    assert.equal(status.installed, 3)
    assert.deepEqual(status.apps.map((a) => [a.id, a.remote]), [['comfy', expected], ['forge', null]])
  }
  const light = await Server.prototype.composeAnywhereStatus.call(fake, { light: true })
  assert.equal(light.installed, undefined, 'the light status is unchanged')
})

test('remote links use captured routes when Anywhere stops during app collection', async () => {
  for (const stage of ['list', 'runtime']) {
    const anywhere = new Anywhere({})
    anywhere.config = { enabled: true }
    anywhere.lastStatus = { Self: { DNSName: 'pinokio.tail1.ts.net.' } }
    anywhere.lastServe = buildServeConfig({ dnsName: 'pinokio.tail1.ts.net', targets: [{ listen: 43000, target: 7860 }] })
    anywhere.snapshot = async () => ({ phase: 'ready', dnsName: 'pinokio.tail1.ts.net', serve: describeServeConfig(anywhere.lastServe) })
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

test('unavailable app lists remain distinct from a confirmed empty list', async () => {
  for (const phase of ['setup', 'off', 'starting', 'login', 'machine_auth', 'https', 'error']) {
    const status = await Server.prototype.composeAnywhereStatus.call({
      kernel: { anywhere: { snapshot: async () => ({ phase }) }, api: { listApps: async () => [] } },
    })
    assert.equal(status.apps, undefined, phase)
  }
  const failed = await Server.prototype.composeAnywhereStatus.call({
    kernel: { anywhere: { snapshot: async () => ({ phase: 'ready' }) }, api: { listApps: async () => { throw new Error('unavailable') } } },
  })
  assert.equal(failed.phase, 'error')
  assert.match(failed.error, /unavailable/)
  assert.equal(failed.apps, undefined)
})

test('Anywhere reports runtime inspection failures while Home Server keeps its existing behavior', async () => {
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
  const html = await ejs.renderFile(view, { status, theme: 'light', locals: {} })
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:42000' })
  try {
    dom.window.setTimeout = () => 0
    dom.window.eval(dom.window.document.querySelector('script').textContent)
    assert.match(dom.window.document.getElementById('notice').textContent, /runtime inspection failed/)
    assert.doesNotMatch(dom.window.document.getElementById('notice').textContent, /Nothing is running/)
  } finally { dom.window.close() }
  assert.deepEqual(await fake.collectHomeServerApps(), [])
})

test('launcher renders actual states, top-level links and polling failures', async () => {
  for (const status of [
    { phase: 'off' }, { phase: 'setup' }, { phase: 'error', error: '<broken>' },
    { phase: 'ready', installed: 0, apps: [] },
    { phase: 'ready', installed: 2, apps: [
      { id: 'comfy', name: 'Comfy', remote: 'https://pinokio.tail1.ts.net:43000' },
      { id: 'forge', name: 'Forge', state: 'starting', remote: null },
    ] },
  ]) {
    const html = await ejs.renderFile(view, { status, theme: 'light', locals: {} })
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:42000' })
    try {
      const timers = []
      dom.window.setTimeout = (fn) => timers.push(fn)
      dom.window.fetch = async () => ({ ok: false, status: 503 })
      dom.window.eval(dom.window.document.querySelector('script').textContent)
      const doc = dom.window.document
      assert.equal(doc.querySelector('base').target, '_top')
      assert.equal(doc.querySelector('#notice').textContent.includes('Nothing is running'), status.phase === 'ready')
      assert.equal(doc.querySelectorAll('a.open').length, status.apps && status.apps.length ? 1 : 0)
      if (status.error) assert.ok(doc.querySelector('#notice').textContent.includes('<broken>'))
      await timers.shift()()
      assert.equal(doc.querySelectorAll('a.open').length, 0)
      assert.match(doc.querySelector('#notice').textContent, /503/)
      assert.doesNotMatch(doc.querySelector('#notice').textContent, /Nothing is running/)
    } finally { dom.window.close() }
  }
})

test('the launcher page renders the running apps and one door to the full interface', async () => {
  const render = (status) => ejs.renderFile(view, { status, theme: 'light', locals: {} })

  const none = await render({ installed: 12, apps: [] })
  assert.match(none, /Nothing is running/)
  assert.match(none, /href="\/home"/)
  assert.match(none, /Open full Pinokio/)
  assert.match(none, /"installed":12/)

  const some = await render({ installed: 12, apps: [
    { id: 'comfy', name: 'ComfyUI', icon: '/c.png', state: 'ready', remote: 'https://pinokio.tail1.ts.net:43000' },
    { id: 'forge', name: 'Forge', icon: '/f.png', state: 'starting', remote: null },
  ] })
  assert.match(some, /"remote":"https:\/\/pinokio\.tail1\.ts\.net:43000"/)
  assert.match(some, /"id":"forge"/)
  assert.doesNotMatch(some, /<link rel="manifest"/, 'manifest tags only for the Tailscale host')
})

test('Anywhere shows polling failures and recovers on the next successful response', async () => {
  for (const failure of ['http', 'network']) {
    const status = { phase: 'ready', enabled: true }
    const html = await ejs.renderFile(path.resolve(__dirname, '..', 'server/views/anywhere.ejs'), {
      status, theme: 'light', agent: 'browser',
    }, { includer: () => ({ template: '' }) })
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:42000' })
    try {
      const timers = []
      let requests = 0
      dom.window.setTimeout = fn => timers.push(fn)
      dom.window.fetch = async () => {
        if (++requests === 1) {
          if (failure === 'network') throw new Error('Connection failed')
          return { ok: false, status: 503 }
        }
        return { ok: true, json: async () => status }
      }
      const { document } = dom.window
      dom.window.eval([...document.querySelectorAll('script')].at(-1).textContent)
      await timers.shift()()
      assert.equal(document.getElementById('anywhere-root').dataset.phase, 'error')
      assert.match(document.getElementById('anywhere-error').textContent, failure === 'http' ? /503/ : /Connection failed/)
      await timers.shift()()
      assert.equal(document.getElementById('anywhere-root').dataset.phase, 'ready')
    } finally { dom.window.close() }
  }
})

test('Anywhere retries the requested start or stop after API and network failures', async () => {
  for (const action of ['start', 'stop']) {
    for (const failure of ['saved', 'api', 'network']) {
      const enabled = action === 'start'
      const status = failure === 'saved'
        ? { phase: 'error', enabled, error: 'Previous failure' }
        : { phase: enabled ? 'off' : 'ready', enabled: !enabled }
      const html = await ejs.renderFile(path.resolve(__dirname, '..', 'server/views/anywhere.ejs'), {
        status, theme: 'light', agent: 'browser',
      }, { includer: () => ({ template: '' }) })
      const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:42000' })
      try {
        const requests = []
        const { document } = dom.window
        dom.window.setTimeout = () => 0
        dom.window.fetch = async (url, options) => {
          requests.push(url)
          assert.equal(options.method, 'POST')
          if (requests.length === 1 && failure !== 'saved') {
            if (failure === 'network') throw new Error('Connection failed')
            return { json: async () => ({ error: 'Operation failed' }) }
          }
          return { json: async () => ({ status: { phase: enabled ? 'starting' : 'off', enabled } }) }
        }
        dom.window.eval([...document.querySelectorAll('script')].at(-1).textContent)
        if (failure !== 'saved') {
          document.getElementById('anywhere-switch').click()
          await new Promise(setImmediate)
          assert.equal(document.getElementById('anywhere-root').dataset.phase, 'error')
          assert.match(document.getElementById('anywhere-error').textContent, /failed/)
        }
        document.getElementById('anywhere-retry').click()
        await new Promise(setImmediate)
        assert.deepEqual(requests, Array(failure === 'saved' ? 1 : 2).fill(`/anywhere/${action}`))
        assert.equal(document.getElementById('anywhere-root').dataset.phase, enabled ? 'starting' : 'off')
      } finally { dom.window.close() }
    }
  }
})

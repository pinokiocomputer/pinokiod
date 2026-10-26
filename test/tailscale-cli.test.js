const assert = require('node:assert/strict')
const test = require('node:test')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const TailscaleCLI = require('../kernel/anywhere/cli')
const Anywhere = require('../kernel/anywhere')
const Tailscaled = require('../kernel/bin/tailscaled')

test('Windows startup and login retain the profile after the CLI exits', async () => {
  const source = fs.readFileSync(require.resolve('../kernel/anywhere/cli'), 'utf8')
  const cliRequire = require('node:module').createRequire(require.resolve('../kernel/anywhere/cli'))
  for (const platform of ['win32', 'darwin', 'linux']) {
    const module = { exports: {} }
    vm.runInNewContext(source, { module, require: cliRequire, process: { platform } })
    const cli = new module.exports({ binPath: 'fixture', socketPath: 'fixture' })
    const calls = []
    cli.run = async args => { calls.push(args); return '' }
    await cli.setPrefs('pinokio')
    await cli.up(() => {})
    await cli.up(() => {}, true)
    for (const args of calls) {
      assert.equal(args.includes('--unattended=true'), platform === 'win32', `${platform} ${args[0]}`)
      assert.ok(args.includes('--accept-dns=false'))
      assert.ok(args.includes('--accept-routes=false'))
      assert.ok(args.includes('--exit-node='))
    }
    assert.ok(calls[2].includes('--force-reauth'))
  }
})

test('CLI login delivers each streamed update once and rejects output-handler failures', async () => {
  const source = fs.readFileSync(require.resolve('../kernel/anywhere/cli'), 'utf8')
  const cliRequire = require('node:module').createRequire(require.resolve('../kernel/anywhere/cli'))
  for (const failure of [null, 'json', 'callback']) {
    let finish, killed = false
    const child = { stdout: new EventEmitter(), kill() { killed = true } }
    const module = { exports: {} }
    vm.runInNewContext(source, { module, process, require(name) {
      if (name !== 'child_process') return cliRequire(name)
      return { execFile(file, args, options, callback) { finish = callback; return child } }
    } })
    const cli = new module.exports({ binPath: 'fixture', socketPath: 'fixture' })
    const seen = []
    let updates = 0
    const result = cli.up(value => {
      updates++
      if (failure === 'callback') throw new Error('handler failed')
      seen.push(value.AuthURL)
    })
    const checked = failure ? assert.rejects(result, failure === 'json' ? { name: 'SyntaxError' } : /handler failed/) : result
    const first = '{\n  "AuthURL": "first"\n}\n'
    const second = '{\n  "AuthURL": "second"\n}\n'
    assert.doesNotThrow(() => {
      child.stdout.emit('data', failure === 'json' ? '{\nINVALID JSON\n}\n' : first)
      if (!failure) {
        child.stdout.emit('data', second.slice(0, 10))
        child.stdout.emit('data', second.slice(10))
      } else {
        child.stdout.emit('data', second)
      }
    })
    finish(null, '', '')
    await checked
    assert.equal(killed, !!failure)
    assert.equal(cli.children.size, 0)
    assert.equal(updates, failure === 'json' ? 0 : failure === 'callback' ? 1 : 2)
    if (!failure) assert.deepEqual(seen, ['first', 'second'])
  }
})

// Run against the actual pinned binary on each native platform. No system
// Tailscale endpoint, account or network settings are used by these tests.
const binPath = process.env.PINOKIO_TEST_TAILSCALE
test('pinned CLI: login, approvals, conditional Serve writes, failures and cancellation', { skip: !binPath, timeout: 30000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-cli-'))
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\pinokio-test-${process.pid}` : path.join(tmp, 'api.sock')
  const seen = []
  let config = null
  let revision = 1
  let conflict = false
  let failure = 0
  let bus = null
  let loginNumber = 0
  let status = {
    BackendState: 'Running', Version: '1.104.1', TailscaleIPs: ['100.100.100.100'],
    Self: { DNSName: 'pinokio.tail1.ts.net.', TailscaleIPs: ['100.100.100.100'] },
    CertDomains: ['pinokio.tail1.ts.net'], CurrentTailnet: { MagicDNSSuffix: 'tail1.ts.net' },
  }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body, etag: req.headers['if-match'] })
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Tailscale-Version', '1.104.1')
      if (req.url.startsWith('/localapi/v0/status')) {
        if (failure) { res.statusCode = failure; return res.end('control failure') }
        return res.end(JSON.stringify(status))
      }
      if (req.url === '/localapi/v0/serve-config') {
        if (req.method === 'POST') {
          if (conflict || req.headers['if-match'] !== `v${revision}`) { res.statusCode = 412; return res.end('changed concurrently') }
          config = JSON.parse(body); revision += 1
          return res.end('{}')
        }
        res.setHeader('Etag', `v${revision}`)
        return res.end(JSON.stringify(config))
      }
      if (req.url === '/localapi/v0/query-feature?feature=serve') return res.end(JSON.stringify({ Complete: !!status.CertDomains, URL: 'https://login.tailscale.com/f/serve?node=1', Text: 'Approve HTTPS' }))
      if (req.url === '/localapi/v0/prefs' || req.url === '/localapi/v0/check-prefs') return res.end('{}')
      if (req.url.startsWith('/localapi/v0/watch-ipn-bus')) { bus = res; res.flushHeaders(); return }
      if (req.url === '/localapi/v0/start' || req.url === '/localapi/v0/login-interactive') {
        if (bus && req.url.endsWith('/login-interactive')) bus.write(JSON.stringify({ BrowseToURL: `https://login.tailscale.com/a/fresh${++loginNumber}` }) + '\n')
        res.statusCode = 204; return res.end()
      }
      if (req.url === '/localapi/v0/logout') { status.BackendState = 'NeedsLogin'; res.statusCode = 204; return res.end() }
      res.statusCode = 404; res.end(`unexpected ${req.url}`)
    })
  })
  const connections = new Set()
  server.on('connection', (socket) => { connections.add(socket); socket.on('close', () => connections.delete(socket)) })
  const cli = new TailscaleCLI({ binPath, socketPath })
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve) })
    assert.equal((await cli.status()).Version, '1.104.1')
    await cli.setPrefs('pinokio')
    const prefs = JSON.parse(seen.find((r) => r.method === 'PATCH' && r.url.endsWith('/prefs')).body)
    assert.equal(prefs.CorpDNS, false)
    assert.equal(prefs.RouteAll, false)
    assert.equal(prefs.Hostname, 'pinokio')
    status.CertDomains = null
    assert.equal((await cli.queryFeature()).URL, 'https://login.tailscale.com/f/serve?node=1')
    status.CertDomains = ['pinokio.tail1.ts.net']

    const kernel = {
      platform: process.platform, homedir: tmp, server_port: 42000,
      path: (...parts) => path.join(tmp, ...parts),
      memory: { local: { [path.join(tmp, 'api/comfy/start.js')]: { url: 'http://127.0.0.1:7860' } } },
      bin: { mod: { tailscaled: { installed: async () => true } } },
    }
    const anywhere = new Anywhere(kernel)
    anywhere.readPid = () => 123 // The mock endpoint represents a verified owned daemon.
    anywhere.api = cli
    await anywhere.saveConfig({ enabled: true })
    assert.equal((await anywhere.snapshot()).phase, 'ready', JSON.stringify({ config, seen }))
    assert.equal(config.Web['pinokio.tail1.ts.net:443'].Handlers['/'].Proxy, 'http://127.0.0.1:42000')
    assert.equal(config.Web['pinokio.tail1.ts.net:43000'].Handlers['/'].Proxy, 'http://127.0.0.1:7860')
    assert.equal(config.AllowFunnel, undefined)
    assert.equal(await anywhere.sync(), false, 'unchanged routes do not write')
    const portMap = fs.readFileSync(anywhere.portMapPath(), 'utf8')
    kernel.memory.local[path.join(tmp, 'api/comfy/start.js')].url = 'http://127.0.0.1:7861'
    conflict = true
    assert.equal((await anywhere.snapshot()).phase, 'error')
    assert.equal(anywhere.rewriteHref('pinokio.tail1.ts.net', 'http://127.0.0.1:7861/'), 'http://127.0.0.1:7861/')
    assert.equal(config.Web['pinokio.tail1.ts.net:43000'].Handlers['/'].Proxy, 'http://127.0.0.1:7860')
    conflict = false
    assert.equal((await anywhere.snapshot()).phase, 'ready')
    assert.equal(fs.readFileSync(anywhere.portMapPath(), 'utf8'), portMap)
    assert.equal(config.Web['pinokio.tail1.ts.net:43000'].Handlers['/'].Proxy, 'http://127.0.0.1:7861')
    for (const [origin, expected] of [
      ['https://127.0.0.1', 'https://127.0.0.1'],
      ['https://localhost', 'https://localhost'],
      ['http://[::1]', 'http://[::1]'],
      ['http://0.0.0.0', 'http://127.0.0.1'],
    ]) {
      kernel.memory.local[path.join(tmp, 'api/comfy/start.js')].url = `${origin}:7861/ui/`
      assert.equal((await anywhere.snapshot()).phase, 'ready')
      assert.equal(config.Web['pinokio.tail1.ts.net:43000'].Handlers['/'].Proxy, `${expected}:7861`)
    }
    kernel.memory.local = {}
    await anywhere.sync()
    assert.deepEqual(Object.keys(config.TCP), ['443'])
    assert.ok(seen.filter((r) => r.method === 'POST' && r.url.endsWith('/serve-config')).every((r) => /^v\d+$/.test(r.etag)))

    for (const code of [401, 403, 503]) {
      failure = code
      await assert.rejects(() => cli.ping(), /control failure/, `HTTP ${code} is not absence`)
    }
    failure = 0
    await cli.logout()
    let gotLink
    const link = new Promise((resolve) => { gotLink = resolve })
    const pending = cli.up((update) => { if (update.AuthURL) gotLink(update.AuthURL) })
    const completed = pending.catch((error) => error)
    assert.equal(await link, 'https://login.tailscale.com/a/fresh1')
    cli.cancel()
    assert.equal((await completed).cancelled, true)
    let gotFresh
    const fresh = new Promise((resolve) => { gotFresh = resolve })
    const retried = cli.up((update) => { if (update.AuthURL) gotFresh(update.AuthURL) }, true)
    const retriedResult = retried.catch((error) => error)
    assert.equal(await fresh, 'https://login.tailscale.com/a/fresh2')
    status.BackendState = 'Running'
    bus.write(JSON.stringify({ State: 6, SelfChange: { Key: 'nodekey:' + '01'.repeat(32) } }) + '\n')
    assert.equal(typeof await retriedResult, 'string')
  } finally {
    cli.cancel()
    for (const socket of connections) socket.destroy()
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('native daemon: setup, simultaneous start, adoption, stop and saved Off', {
  skip: !binPath || !process.env.PINOKIO_TEST_TAILSCALED, timeout: 45000,
}, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-native-'))
  const binDir = path.join(tmp, 'managed tools')
  fs.mkdirSync(binDir)
  const cliBin = path.join(binDir, path.basename(binPath))
  const daemonBin = path.join(binDir, path.basename(process.env.PINOKIO_TEST_TAILSCALED))
  fs.copyFileSync(binPath, cliBin)
  fs.copyFileSync(process.env.PINOKIO_TEST_TAILSCALED, daemonBin)
  const mod = new Tailscaled()
  const kernel = {
    platform: process.platform, homedir: tmp, path: (...parts) => path.join(tmp, ...parts),
    bin: { mod: { tailscaled: mod }, installed: { conda: new Set(['tailscaled', 'tailscale']),
      conda_versions: { tailscaled: '1.104.1', tailscale: '1.104.1' } } },
  }
  mod.kernel = kernel
  mod.binPath = () => daemonBin
  mod.cliPath = () => cliBin
  const first = new Anywhere(kernel)
  if (process.platform === 'win32') first._socketPath = `\\\\.\\pipe\\pinokio-native-test-${process.pid}`
  let adopted
  try {
    assert.equal(await mod.installed(), true, 'both actual executable versions match')
    await first.saveConfig({ enabled: true })
    await Promise.all([first.start(), first.start(), first.start()])
    assert.ok(first.child && first.child.pid)
    const pid = first.child.pid
    const statePath = first.stateDir('tailscaled.state')
    // A fresh daemon must show sign-in or the pending CLI flow, never ready.
    const snap = await first.snapshot()
    assert.ok(['starting', 'login'].includes(snap.phase), JSON.stringify(snap))
    const deadline = Date.now() + 15000
    while (!first.login.url && !first.error && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(first.login.url, first.error || 'native login did not produce a URL within 15 seconds')
    first.client().cancel()
    if (first.login) await first.login.promise
    adopted = new Anywhere(kernel)
    adopted._socketPath = first.socketPath()
    await adopted.start()
    assert.equal(adopted.child, null, 'a second controller uses the existing endpoint')
    assert.equal(first.child.pid, pid, 'no duplicate daemon')
    assert.ok(fs.existsSync(statePath))
    await adopted.disable()
    assert.equal((await adopted.snapshot()).phase, 'off')
    assert.equal(await adopted.autostart(), false)
    assert.ok(fs.existsSync(statePath), 'disable retains node state')
    assert.equal(await new TailscaleCLI({ binPath: cliBin, socketPath: first.socketPath() }).ping(), false)
  } finally {
    try { first.killSync() } catch (_) { }
    try { if (adopted) adopted.killSync() } catch (_) { }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

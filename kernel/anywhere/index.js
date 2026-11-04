/*
  Pinokio Anywhere: owns the bundled `tailscaled` daemon (installed from
  conda-forge by kernel/bin/tailscaled.js) and controls it with the bundled CLI so
  the user can reach this Pinokio and every app it launches from their phone
  or another computer on their private tailnet, over HTTPS.

  Serve-only: nothing is ever exposed publicly (no Funnel).

  Layout under the Pinokio home:
    anywhere/config.json              { enabled, hostname }  hostname: pinokio-<id> chosen on first
                                           enable; installs named before that keep `pinokio`
    anywhere/tailscaled/tailscaled.state   node key + prefs (tailscaled --state)
    anywhere/tailscaled/               certs, logs (tailscaled --statedir, TS_LOGS_DIR)
    anywhere/tailscaled/tailscaled.sock    LocalAPI socket (mac/linux; falls back to
                                           os.tmpdir() when the path is too long for
                                           a unix socket)
    \\.\pipe\pinokio-tailscaled        LocalAPI pipe (Windows, --windows-mode=dev)
*/
const os = require('os')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn, execFile, execFileSync } = require('child_process')
const TailscaleCLI = require('./cli')
const writeJson = require('./state')
const { buildServeConfig, describeServeConfig, sameServeConfig, rewriteHref, LOOPBACK_HOSTS } = require('./serve')
const { loadPortMap, savePortMap, assignPorts } = require('./ports')
const Util = require('../util')

const HOSTNAME_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'   // RFC 4648 base32, lowercase

// Eight base32 characters, one random byte each (256 is a multiple of 32, so uniform).
function randomHostname() {
  return 'pinokio-' + Array.from(crypto.randomBytes(8), (byte) => HOSTNAME_ID_ALPHABET[byte % 32]).join('')
}
const DEFAULT_CONNECT_URL_TEMPLATE = 'https://pinokio.co/anywhere/connect#u={address}&a={email}'
const MAX_UNIX_SOCKET_PATH = 100   // sun_path is 104 bytes on macOS, 108 on Linux
const DAEMON_READY_TIMEOUT_MS = 20000
const STATUS_CACHE_MS = 1500
const FEATURE_QUERY_CACHE_MS = 30000
const MOBILE_OS = new Set(['ios', 'ipados', 'android'])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const unowned = () => Object.assign(new Error('Cannot verify ownership of tailscaled; its process and PID record were preserved.'), { code: 'ERR_ANYWHERE_UNOWNED' })

class Anywhere {
  constructor(kernel) {
    this.kernel = kernel
    this.platform = kernel && kernel.platform ? kernel.platform : os.platform()
    this.child = null
    this.api = null
    this.config = null
    this.saving = null             // config writes run one at a time (saveConfig)
    this.starting = null
    this.lastStatus = null
    this.lastStatusAt = 0
    this.statusQuery = null
    this.lastServe = undefined     // last serve config we pushed (undefined = unknown)
    this.lastServeError = null
    this.portMap = null            // app key -> stable remote port (ports.json)
    this.targets = []              // [{ key, name, local, listen }] behind the current serve config
    this.feature = null            // cached query-feature result
    this.featureAt = 0
    this.error = null
    this.statusError = null
    this.featureError = null
    this.login = null
    this.stopping = null
  }

  // ---------- paths ----------
  dir(...args) {
    return this.kernel.path('anywhere', ...args)
  }
  stateDir(...args) {
    return this.dir('tailscaled', ...args)
  }
  configPath() {
    return this.dir('config.json')
  }
  logPath() {
    return this.stateDir('tailscaled.log')
  }
  pidPath() {
    return this.stateDir('tailscaled.pid')
  }
  socketPath() {
    if (this._socketPath) return this._socketPath
    if (this.platform === 'win32') {
      this._socketPath = '\\\\.\\pipe\\pinokio-tailscaled'
    } else {
      const candidate = this.stateDir('tailscaled.sock')
      if (Buffer.byteLength(candidate) <= MAX_UNIX_SOCKET_PATH) {
        this._socketPath = candidate
      } else {
        const hash = crypto.createHash('sha1').update(this.kernel.homedir || '').digest('hex').slice(0, 8)
        this._socketPath = path.join(os.tmpdir(), `pinokio-ts-${hash}.sock`)
      }
    }
    return this._socketPath
  }
  binPath() {
    const mod = this.kernel.bin && this.kernel.bin.mod ? this.kernel.bin.mod.tailscaled : null
    if (mod && typeof mod.binPath === 'function') {
      return mod.binPath()
    }
    return null
  }
  daemonArgs() {
    const args = [
      '--tun=userspace-networking',
      '--state', this.stateDir('tailscaled.state'),
      '--statedir', this.stateDir(),
      '--socket', this.socketPath(),
      '--port', '0',
    ]
    if (this.platform === 'win32') {
      // 1.104+: run as a per-user console process, no service / admin needed
      args.push('--windows-mode=dev')
    }
    return args
  }

  // ---------- config ----------
  async loadConfig() {
    if (this.config) return this.config
    let config = {}
    let exists = false
    try {
      config = JSON.parse(await fs.promises.readFile(this.configPath(), 'utf8')) || {}
      exists = true
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    // A save or another read may have finished meanwhile; a stale read must not replace it.
    if (this.config) return this.config
    this.configExists = exists
    this.config = Object.assign({ enabled: false }, config)
    return this.config
  }
  // The saved Tailscale hostname, or null until enable/start has chosen one.
  async hostname() {
    return (await this.loadConfig()).hostname || null
  }
  // Chooses this install's hostname once and saves it, together with `patch`,
  // before anything is sent to Tailscale. Any saved name is kept, so installs
  // named before this keep `pinokio` and are never renamed. The choice happens
  // inside the write queue, so overlapping enable/start calls agree on one
  // name and the saved name is authoritative only once its atomic write succeeds.
  async ensureHostname(patch) {
    const config = await this.saveConfig((current) => current.hostname
      ? (patch || null)
      : Object.assign({ hostname: randomHostname() }, patch))
    return config.hostname
  }
  // Writes run one at a time so a later save never resurrects what an earlier,
  // slower one read. `patch` is an object, or a function of the current config
  // returning the object to merge (null: nothing to write).
  saveConfig(patch) {
    const run = async () => {
      const current = await this.loadConfig()
      const change = typeof patch === 'function' ? patch(current) : patch
      if (!change) return current
      const config = Object.assign({}, current, change)
      await writeJson(this.configPath(), config)
      this.config = config
      this.configExists = true
      return config
    }
    this.saving = (this.saving || Promise.resolve()).then(run, run)
    return this.saving
  }
  // true once config.json exists (the first page visit writes it)
  async configured() {
    await this.loadConfig()
    return !!this.configExists
  }
  async enabled() {
    const config = await this.loadConfig()
    return !!config.enabled
  }
  connectUrlTemplate() {
    const fromEnv = (process.env.PINOKIO_ANYWHERE_CONNECT_URL || '').trim()
    if (fromEnv) return fromEnv
    return DEFAULT_CONNECT_URL_TEMPLATE
  }
  connectUrl(address, email) {
    if (!address) return null
    return this.connectUrlTemplate()
      .replace('{address}', encodeURIComponent(address))
      .replace('{email}', encodeURIComponent(email || ''))
  }

  // ---------- install state ----------
  async installed() {
    const mod = this.kernel.bin && this.kernel.bin.mod ? this.kernel.bin.mod.tailscaled : null
    if (!mod || typeof mod.installed !== 'function') return false
    try {
      return !!(await mod.installed())
    } catch (e) {
      return false
    }
  }

  // ---------- daemon lifecycle ----------
  client() {
    if (!this.api) {
      this.api = new TailscaleCLI({
        binPath: this.kernel.bin.mod.tailscaled.cliPath(), socketPath: this.socketPath(),
      })
    }
    return this.api
  }
  async daemonAlive() {
    return this.client().ping()
  }
  // Called from kernel/bin/tailscaled.js start() during bin init.
  async autostart() {
    return this.start(true)
  }
  async start(automatic = false) {
    if (this.stopping) await this.stopping
    if (this.starting) return this.starting
    this.starting = this._start(automatic).catch((e) => {
      if (!this.stopping) this.error = e.message
      throw e
    }).finally(() => { this.starting = null })
    return this.starting
  }
  async assertOwnership() {
    const api = this.api
    const config = this.config
    const owned = (this.child && this.child.pid && this.child.exitCode === null) || await this.readPid()
    if (this.stopping || this.api !== api || this.config !== config) return false
    if (!owned) {
      throw new Error('Cannot verify ownership of tailscaled; its process and PID record were preserved.')
    }
    return true
  }
  async _start(automatic) {
    await this.loadConfig()
    if (!this.config.enabled) return false
    if (!(await this.installed())) {
      if (automatic) return false
      throw new Error('Install the matching Tailscale daemon and CLI through Remote setup.')
    }
    if (this.stopping) return false
    const hostname = await this.ensureHostname()
    if (this.stopping) return false
    this.error = null
    this.statusError = null
    this.featureError = null
    this.statusQuery = null
    if (this.api) this.api.cancel()
    if (this.syncing) await this.syncing.catch(() => {})
    const forceLogin = !!(this.login && this.login.error)
    this.login = null
    await fs.promises.mkdir(this.stateDir(), { recursive: true })
    const bin = this.binPath()
    if (!bin) {
      throw new Error('tailscaled module is not available')
    }
    const alive = await this.daemonAlive()
    if (this.stopping) return false
    if (alive && (!(await this.assertOwnership()) || this.stopping)) return false
    if (!alive) {
      const pid = await this.readPid()
      if (this.stopping) return false
      if (pid) throw new Error('tailscaled is still running but its private endpoint is unavailable; no second daemon was started.')
      const logFd = fs.openSync(this.logPath(), 'a')
      const env = Object.assign({}, process.env, {
        TS_LOGS_DIR: this.stateDir(),
      })
      const child = spawn(bin, this.daemonArgs(), {
        cwd: this.stateDir(),
        env,
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
      })
      fs.closeSync(logFd)
      this.child = child
      child.on('exit', (code, signal) => {
        console.log(`[anywhere] tailscaled exited (code=${code} signal=${signal})`)
        if (this.child === child) {
          // not a stop() of ours: surface it, the page offers "Try again"
          this.child = null
          if (!this.stopping && !this.error) this.error = `tailscaled exited (code=${code} signal=${signal})`
          try { fs.rmSync(this.pidPath(), { force: true }) }
          catch (error) { this.error = `Could not remove tailscaled PID record: ${error.message}` }
        }
      })
      child.on('error', (err) => {
        console.log('[anywhere] tailscaled spawn error', err && err.message ? err.message : err)
        this.error = `tailscaled failed to start: ${err && err.message ? err.message : err}`
      })
      try {
        if (child.pid) fs.writeFileSync(this.pidPath(), String(child.pid))
      } catch (error) {
        child.kill()
        throw error
      }
      const ready = await this.waitForDaemon(DAEMON_READY_TIMEOUT_MS)
      if (!ready) {
        let tail = ''
        try {
          tail = (await fs.promises.readFile(this.logPath(), 'utf8')).split(/\r?\n/).slice(-10).join('\n')
        } catch (e) { }
        if (!this.error) {
          this.error = `tailscaled did not answer on ${this.socketPath()} within ${DAEMON_READY_TIMEOUT_MS / 1000}s\n${tail}`
        }
        throw new Error(this.error)
      }
    }
    if (this.stopping) return false
    await this.client().setPrefs(hostname)
    this.lastServe = undefined
    this.lastServeError = null
    this.lastStatusAt = 0
    const status = await this.refreshStatus(true)
    if (!status) throw new Error(this.error || this.statusError || 'Could not read Tailscale status.')
    if (status.BackendState !== 'Running') this.requestLogin(forceLogin)
    return true
  }
  async waitForDaemon(timeout) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (this.stopping || this.error || (this.child && this.child.exitCode !== null)) {
        return false
      }
      if (await this.daemonAlive()) {
        return true
      }
      await sleep(250)
    }
    return false
  }
  async stop() {
    if (this.stopping) return this.stopping
    this.stopping = this._stop().catch((e) => { this.error = e.message; throw e }).finally(() => { this.stopping = null })
    return this.stopping
  }
  pidInspection() {
    let pid
    try { pid = Number(fs.readFileSync(this.pidPath(), 'utf8').trim()) }
    catch (e) { if (e.code === 'ENOENT') return null; throw e }
    if (!Number.isInteger(pid) || pid <= 0) return null
    try { process.kill(pid, 0) }
    catch (e) {
      if (e.code === 'ESRCH') return null
      if (e.code !== 'EPERM') throw e
    }
    return { pid, file: this.platform === 'win32' ? 'powershell.exe' : '/bin/ps',
      args: this.platform === 'win32' ? ['-NoProfile', '-NonInteractive', '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]
        : ['-ww', '-p', String(pid), '-o', 'args='],
      options: { encoding: 'utf8', shell: false, windowsHide: true, timeout: 2000 } }
  }
  ownedPid(inspection, command) {
    command = command.trim()
    if (!command) {
      // No identity (Windows gives none for an elevated process): unknown, not unrelated.
      try { process.kill(inspection.pid, 0) }
      catch (e) { if (e.code === 'ESRCH') return null }
      throw unowned()
    }
    let expected = [this.binPath(), ...this.daemonArgs()].join(' ')
    if (this.platform === 'win32') {
      command = command.replace(/"/g, '').toLowerCase()
      expected = expected.toLowerCase()
    }
    return command === expected ? inspection.pid : null
  }
  async readPid() {
    const inspection = this.pidInspection()
    if (!inspection) return null
    const command = await new Promise((resolve, reject) => {
      execFile(inspection.file, inspection.args, inspection.options, (error, stdout) => error ? reject(error) : resolve(stdout))
    }).catch(error => {
      // The daemon can exit between the liveness probe and process inspection.
      try { process.kill(inspection.pid, 0) }
      catch (cause) { if (cause.code === 'ESRCH') return null }
      throw error
    })
    if (command === null) return null
    return this.ownedPid(inspection, command)
  }
  readPidSync() {
    const inspection = this.pidInspection()
    return inspection ? this.ownedPid(inspection, execFileSync(inspection.file, inspection.args, inspection.options)) : null
  }
  async _stop() {
    this.statusQuery = null
    if (this.api) this.api.cancel()
    if (this.starting) await this.starting.catch(() => {})
    if (this.saving) await this.saving.catch(() => {})   // a queued write must land in this home
    if (this.syncing) await this.syncing.catch(() => {})
    if (this.login) await this.login.promise
    if (this.featureQuery) await this.featureQuery.catch(() => {})
    const pid = this.child && this.child.exitCode === null ? this.child.pid : await this.readPid()
    if (pid) process.kill(pid, 'SIGTERM')
    else if (await this.daemonAlive()) throw unowned()
    const deadline = Date.now() + 5000
    while ((this.child && this.child.exitCode === null) || (pid && await this.readPid()) || await this.daemonAlive()) {
      if (Date.now() >= deadline) throw new Error('tailscaled did not stop; its state and PID record were preserved.')
      await sleep(100)
    }
    this.error = null
    this.statusError = null
    this.featureError = null
    this.lastServeError = null
    this.child = null
    this.login = null
    this.api = null
    fs.rmSync(this.pidPath(), { force: true })
    this.lastStatus = null
    this.lastStatusAt = 0
    this.lastServe = undefined
    return true
  }
  // synchronous: used from the process shutdown path
  killSync() {
    if (this.api) this.api.cancel()
    const pid = this.child && this.child.exitCode === null ? this.child.pid : this.readPidSync()
    if (pid) {
      process.kill(pid, 'SIGKILL')
      fs.rmSync(this.pidPath(), { force: true })
    }
  }
  async enable() {
    await this.ensureHostname({ enabled: true })
    await this.start()
    return true
  }
  async disable() {
    await this.saveConfig({ enabled: false })
    await this.stop()
    return true
  }
  requestLogin(force = false) {
    if (!this.config || !this.config.enabled || this.login || this.stopping || this.error) return
    const hostname = this.config.hostname
    if (!hostname) { this.error = 'Remote has no saved hostname. Turn it off and on again.'; return }
    const login = { url: null, error: null, done: false }
    this.login = login
    login.promise = this.assertOwnership().then((owned) => {
      if (!owned || this.stopping || this.login !== login || !this.config.enabled) return
      return this.client().up((update) => {
        if (this.login !== login) return
        if (update.AuthURL) login.url = update.AuthURL
        if (update.Error) { login.url = null; login.error = update.Error; this.error = update.Error }
        this.lastStatusAt = 0
      }, force, hostname)
    }).then(() => {
      login.done = true
      if (this.login === login) this.login = null
      this.lastStatusAt = 0
    }).catch((e) => {
      login.done = true
      if (this.login === login && !e.cancelled) {
        login.url = null
        login.error = this.error = e.message
      }
    })
  }
  async logout() {
    if (!(await this.assertOwnership()) || this.stopping) return false
    this.statusQuery = null
    if (this.api) this.api.cancel()
    this.login = null
    await this.client().logout()
    this.error = null
    this.statusError = null
    this.featureError = null
    this.lastStatus = null
    this.lastStatusAt = 0
    this.lastServe = undefined
    this.feature = null
    this.featureAt = 0
    this.requestLogin()
    return true
  }

  // ---------- status ----------
  async refreshStatus(force) {
    if (!force && this.statusQuery && this.statusQuery.api === this.api) {
      return this.statusQuery.promise
    }
    const now = Date.now()
    if (!force && this.lastStatus && now - this.lastStatusAt < STATUS_CACHE_MS) {
      return this.lastStatus
    }
    const api = this.client()
    const query = { api, promise: null }
    this.statusQuery = query
    query.promise = (async () => {
      try {
        const status = await api.status()
        if (this.api !== api || this.statusQuery !== query) return null
        this.lastStatus = status
        this.statusError = null
        this.lastStatusAt = Date.now()
        return status
      } catch (e) {
        if (this.api !== api || this.statusQuery !== query) return null
        if (!e.cancelled) this.statusError = e.message
        this.lastStatus = null
        this.lastStatusAt = Date.now()
        return null
      } finally {
        if (this.statusQuery === query) this.statusQuery = null
      }
    })()
    return query.promise
  }
  dnsNameFrom(status) {
    if (!status || !status.Self || !status.Self.DNSName) return null
    return String(status.Self.DNSName).replace(/\.$/, '')
  }
  async httpsFeature(status) {
    if (!this.config || !this.config.enabled || this.stopping) return null
    if (!status || status.BackendState !== 'Running') return null
    if (Array.isArray(status.CertDomains) && status.CertDomains.length > 0) {
      this.feature = { Complete: true }
      this.featureError = null
      return this.feature
    }
    if (this.feature && Date.now() - this.featureAt < FEATURE_QUERY_CACHE_MS) {
      return this.feature
    }
    try {
      if (!this.featureQuery) {
        this.featureQuery = this.assertOwnership().then((owned) => {
          if (!owned || this.stopping || !this.config.enabled) return null
          return this.client().queryFeature()
        })
      }
      this.feature = await this.featureQuery
      this.featureError = null
      this.featureAt = Date.now()
    } catch (e) {
      if (!e.cancelled) this.featureError = e.message
      this.feature = null
      this.featureAt = 0
    } finally {
      this.featureQuery = null
    }
    return this.feature
  }
  peersFrom(status) {
    const peers = []
    if (!status || !status.Peer) return peers
    for (const key of Object.keys(status.Peer)) {
      const p = status.Peer[key]
      if (!p) continue
      const osName = String(p.OS || '')
      const dnsLabel = p.DNSName ? String(p.DNSName).split('.')[0] : ''
      const hostName = String(p.HostName || '').trim()
      // phones often report a generic HostName ("localhost"); MagicDNS has the nicer one
      const generic = !hostName || /^(localhost|iphone|ipad|android)$/i.test(hostName)
      peers.push({
        name: (generic && dnsLabel) ? dnsLabel : (hostName || dnsLabel || key),
        os: osName,
        mobile: MOBILE_OS.has(osName.toLowerCase()),
        online: !!p.Online,
        lastSeen: p.LastSeen && !String(p.LastSeen).startsWith('0001-') ? p.LastSeen : null,
        ips: Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs : [],
      })
    }
    peers.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1
      if (a.mobile !== b.mobile) return a.mobile ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return peers
  }
  accountFrom(status) {
    if (!status || !status.Self || !status.User) return null
    const user = status.User[String(status.Self.UserID)]
    if (!user) return null
    return {
      email: user.LoginName || '',
      name: user.DisplayName || '',
    }
  }
  keyExpiryFrom(status) {
    if (!status || !status.Self) return null
    const value = status.Self.KeyExpiry
    if (!value || String(value).startsWith('0001-')) return null
    return value
  }

  // ---------- serve config ----------
  serverPort() {
    return Number(this.kernel.server_port || 42000)
  }
  portMapPath() {
    return this.dir('ports.json')
  }
  // Running Pinokio apps and their web UI ports, taken from the same URL
  // variables the Home Server router publishes (an app's `url`, plus any key
  // its pinokio.json dns config maps). Only loopback URLs can be proxied.
  appTargets() {
    const local = this.kernel.memory && this.kernel.memory.local ? this.kernel.memory.local : {}
    const router = this.kernel.router && this.kernel.router.localhost_variable_router
    const targets = []
    const seen = new Set()
    for (const scriptPath of Object.keys(local).sort()) {
      const vars = local[scriptPath]
      if (!vars || typeof vars !== 'object') continue
      const name = Util.api_name(scriptPath, this.kernel)
      if (!name || name.startsWith('..')) continue
      // `url` first so an app's main UI gets its first (and therefore lowest) stable port
      for (const key of Object.keys(vars).sort((a, b) => a === 'url' ? -1 : b === 'url' ? 1 : a.localeCompare(b))) {
        if (typeof vars[key] !== 'string') continue
        let url
        try { url = new URL(vars[key]) } catch (_) { continue }
        if (!/^https?:$/.test(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname) || !url.port) continue
        let domain
        try { domain = router ? router.domain(name, key) : (key === 'url' ? '@' : null) } catch (_) { domain = key === 'url' ? '@' : null }
        if (!domain) continue
        const port = Number(url.port)
        if (seen.has(port)) continue
        seen.add(port)
        targets.push({ key: domain === '@' ? name : `${domain}.${name}`, name, local: port, origin: url.origin.replace('://0.0.0.0:', '://127.0.0.1:') })
      }
    }
    return targets
  }
  // Recomputes this.targets from the running apps, giving a new app its stable
  // port (kept in ports.json).
  async refreshTargets() {
    if (!this.portMap) this.portMap = await loadPortMap(this.portMapPath())
    const apps = this.appTargets()
    const { map, changed } = assignPorts(this.portMap, apps.map((app) => app.key))
    if (changed) {
      await savePortMap(this.portMapPath(), map)
      this.portMap = map
    }
    this.targets = apps.map((app) => Object.assign({}, app, { listen: map[app.key] }))
  }
  async desiredServeConfig(status) {
    const dnsName = this.dnsNameFrom(status)
    if (!dnsName) return null
    await this.refreshTargets()
    return buildServeConfig({
      dnsName,
      serverPort: this.serverPort(),
      targets: this.targets.map((t) => ({ listen: t.listen, target: t.local, origin: t.origin })),
    })
  }
  // true when `host` (a Host header) is this node's own Tailscale name
  isNodeHost(host) {
    const dnsName = this.lastStatus ? this.dnsNameFrom(this.lastStatus) : null
    if (!dnsName || !this.config || !this.config.enabled) return false
    return String(host || '').toLowerCase().replace(/:443$/, '') === dnsName.toLowerCase()
  }
  // Rewrites one menu link for a visitor arriving through the Tailscale
  // address. Only a loopback link with a port is touched, and only when the
  // request's Host header is this node's name; any other request gets the
  // href back unchanged.
  rewriteHref(host, href) {
    if (!this.isNodeHost(host)) return href
    return rewriteHref(href, describeServeConfig(this.lastServe, this.dnsNameFrom(this.lastStatus)))
  }
  async rewriteMenu(host, menu) {
    if (!Array.isArray(menu) || !this.isNodeHost(host)) return menu
    // Confirm new or changed routes on first render; refresh checks unchanged ones.
    const apps = this.appTargets()
    const targetsChanged = apps.length !== this.targets.length ||
      apps.some((app, i) => app.key !== this.targets[i].key || app.local !== this.targets[i].local || app.origin !== this.targets[i].origin)
    if (this.syncing || this.lastServe === undefined || this.lastServeError || targetsChanged) {
      await this.sync({ recheck: targetsChanged })
    }
    const rewrite = (items) => {
      for (const item of items) {
        if (!item || typeof item !== 'object') continue
        if (typeof item.href === 'string') {
          const next = this.rewriteHref(host, item.href)
          if (next !== item.href) {
            if (item.src === item.href) item.src = next
            if (item.target_full === item.href) item.target_full = next
            item.href = next
          }
        }
        if (Array.isArray(item.menu)) rewrite(item.menu)
      }
    }
    rewrite(menu)
    return menu
  }
  // Regenerates the Serve config from the apps' published URLs. Called from
  // kernel.refresh() (same trigger as router.update()) and after start.
  async sync({ recheck = true } = {}) {
    // Reads join the pending work; only changed targets request another pass.
    if (this.syncing) {
      if (recheck) this.syncAgain = true
      return this.syncing
    }
    this.syncing = (async () => {
      let changed = false
      do {
        this.syncAgain = false
        changed = await this.pushServeConfig() || changed
      } while (this.syncAgain)
      return changed
    })().finally(() => { this.syncing = null })
    return this.syncing
  }
  async pushServeConfig() {
    if (this.stopping || !this.config || !this.config.enabled) return false
    if (!this.api || this.starting) return false
    if (!(await this.assertOwnership()) || this.stopping) return false
    const status = await this.refreshStatus(false)
    if (!status || status.BackendState !== 'Running') return false
    const feature = await this.httpsFeature(status)
    if (!feature || !feature.Complete) return false
    try {
      const desired = await this.desiredServeConfig(status)
      if (this.stopping || !this.config.enabled) return false
      if (!desired) throw new Error('Tailscale did not report this node\'s DNS name.')
      const current = await this.client().serveConfig()
      const changed = !sameServeConfig(desired, current)
      const applied = changed ? await this.client().setServeConfig(desired, current) : current
      if (!sameServeConfig(desired, applied)) throw new Error('Tailscale Serve configuration does not match the required routes. Try again.')
      this.lastServe = applied
      this.lastServeError = null
      return changed
    } catch (e) {
      this.lastServe = undefined
      this.lastServeError = e && e.message ? e.message : String(e)
      console.log('[anywhere] serve config update failed', this.lastServeError)
      return false
    }
  }

  // ---------- snapshot for the UI ----------
  async snapshot() {
    await this.loadConfig()
    const installed = await this.installed()
    const enabled = !!this.config.enabled
    const info = this.kernel.sysinfo || {}
    const base = {
      installed,
      enabled,
      // Display metadata only; the existing Tailscale identity/address stays intact.
      machineName: os.hostname(),
      system: {
        platform: this.platform,
        arch: this.kernel.arch || os.arch(),
        os: info.osInfo?.distro,
        cpu: info.cpu?.brand,
        gpu: info.gpu_model,
        ram: info.ram,
        vram: info.vram,
      },
      error: this.error,
      serveError: this.lastServeError,
    }
    const inactive = () => Object.assign(base, { enabled: !!this.config.enabled, running: false,
      phase: this.error ? 'error' : this.config.enabled ? 'starting' : 'off', error: this.error })
    if (!installed) {
      return Object.assign(base, { phase: 'setup', running: false })
    }
    if (this.error) return Object.assign(base, { phase: 'error', running: false })
    if (!enabled) {
      return Object.assign(base, { phase: 'off', running: false })
    }
    if (this.starting || !this.api) {
      return Object.assign(base, { phase: 'starting', running: false })
    }
    const owned = await this.assertOwnership()
    if (!owned || this.stopping || !this.config.enabled) return inactive()
    const status = await this.refreshStatus(false)
    if (this.stopping || !this.config.enabled) return inactive()
    if (!status) {
      return Object.assign(base, {
        phase: this.error || this.statusError ? 'error' : 'starting',
        error: this.error || this.statusError,
        running: false,
      })
    }
    const backendState = status.BackendState
    const dnsName = this.dnsNameFrom(status)
    const address = dnsName ? `https://${dnsName}` : null
    const account = this.accountFrom(status)
    const peers = this.peersFrom(status)
    const out = Object.assign(base, {
      running: true,
      version: status.Version,
      dnsName,
      address,
      ips: Array.isArray(status.TailscaleIPs) ? status.TailscaleIPs : [],
      account,
      keyExpiry: this.keyExpiryFrom(status),
      keyExpired: !!(status.Self && status.Self.Expired),
      peers,
      mobilePeerPresent: peers.some((p) => p.mobile),
      mobilePeerOnline: peers.some((p) => p.mobile && p.online),
      connectUrl: this.connectUrl(address, account ? account.email : ''),
      loginUrl: null,
      approval: null,
      serve: [],
    })
    if (backendState === 'NeedsLogin') {
      out.phase = 'login'
      this.requestLogin()
      out.loginUrl = this.login ? this.login.url : null
      if (!out.loginUrl) {
        out.phase = 'starting'
      }
      return out
    }
    if (backendState === 'NeedsMachineAuth') {
      out.phase = 'machine_auth'
      return out
    }
    if (backendState === 'Stopped') {
      this.requestLogin()
      out.phase = 'starting'
      return out
    }
    if (backendState !== 'Running') {
      out.phase = this.login && !this.login.done ? 'starting' : 'error'
      if (out.phase === 'error') out.error = `Unexpected Tailscale state: ${backendState}`
      return out
    }
    const feature = await this.httpsFeature(status)
    if (this.stopping || !this.config.enabled) return inactive()
    if (!feature) {
      out.phase = 'error'
      out.error = this.error || this.featureError || 'Could not query HTTPS approval.'
      return out
    }
    if (!feature.Complete) {
      out.phase = 'https'
      out.approval = {
        url: feature.URL || null,
        text: feature.Text || 'Enable HTTPS certificates for your tailnet to continue.',
      }
      return out
    }
    await this.sync({ recheck: false })
    if (this.stopping || !this.config.enabled) return inactive()
    out.phase = this.error || this.statusError || this.featureError || this.lastServeError || this.lastServe === undefined || !this.lastStatus || this.lastStatus.BackendState !== 'Running' ? 'error' : 'ready'
    if (out.phase === 'error') out.error = this.error || this.statusError || this.featureError || this.lastServeError || 'Routes are not confirmed'
    out.serveError = this.lastServeError
    out.serve = describeServeConfig(this.lastServe, dnsName, Object.fromEntries(this.targets.map(target => [target.listen, target.name])))
    return out
  }
}


module.exports = Anywhere

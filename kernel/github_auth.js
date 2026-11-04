// GitHub login for Pinokio.
//
// Uses GitHub's OAuth device flow (no client secret, no redirect URL, works from
// any device) and stores the token where the GitHub CLI keeps it:
// <home>/config/gh/hosts.yml. Git reads it through "gh auth git-credential",
// which the Pinokio gitconfig points at, and gh itself is signed in with it.
// Replaces the Git Credential Manager (.NET) dependency.
const fs = require("fs")
const path = require("path")
const YAML = require("yaml")
const fetch = require("cross-fetch")

const CLIENT_ID = "Ov23cthkE6o0xkxngT2r"
const SCOPE = "repo workflow"
const HOST = "github.com"
const DEVICE_CODE_URL = "https://github.com/login/device/code"
const ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token"
const USER_URL = "https://api.github.com/user"
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
const USER_AGENT = "pinokio"
const REQUEST_TIMEOUT = 30000

// Changes to hosts.yml run one at a time, across every instance (the kernel makes a new one when
// it re-initializes), so a login finishing during a logout cannot resurrect the token.
const writes = { queue: Promise.resolve() }

const postForm = async (fetchImpl, url, params) => {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Accept": "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": USER_AGENT,
    },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  })
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch (_) {
    throw new Error(`GitHub returned an unexpected response (${response.status}).`)
  }
}

class GithubAuth {
  constructor(kernel, options = {}) {
    this.kernel = kernel
    // Captured at construction (it may still be unset on a first run, before setup picks a home):
    // the kernel changes its homedir when it re-initializes, and a login still finishing then
    // must keep writing to the home it started in, not the new one.
    this.home = kernel.homedir
    this.session = null
    this.fetch = options.fetch || fetch
    // GitHub requires at least 5 seconds between polls; tests lower this.
    this.minInterval = Number.isFinite(options.minInterval) ? options.minInterval : 5
    // Bumped by cancelLogin, so a device-code request still in flight at logout is discarded.
    this.generation = 0
    this.starting = null
  }
  hostsPath() {
    return path.resolve(this.home, "config", "gh", "hosts.yml")
  }
  serialize(fn) {
    const run = writes.queue.then(fn, fn)
    writes.queue = run.catch(() => {})
    return run
  }
  // Parsed hosts.yml; {} when the file does not exist. Throws when it exists but is not valid YAML.
  async readHosts() {
    let text
    try {
      text = await fs.promises.readFile(this.hostsPath(), "utf8")
    } catch (error) {
      if (error.code === "ENOENT") return {}
      throw error
    }
    const hosts = YAML.parse(text)
    return hosts && typeof hosts === "object" ? hosts : {}
  }
  // Writes a 0600 temp file, then renames it over hosts.yml, so readers never see a partial file.
  async writeHosts(hosts) {
    const target = this.hostsPath()
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`
    await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    try {
      await fs.promises.writeFile(temp, YAML.stringify(hosts), { mode: 0o600, flag: "wx" })
      await fs.promises.rename(temp, target)
    } finally {
      await fs.promises.rm(temp, { force: true }) // only still there when the rename failed
    }
  }
  // Adds or replaces the github.com entry and keeps every other host and account.
  async save(token, login) {
    const hosts = await this.readHosts()
    const entry = hosts[HOST] && typeof hosts[HOST] === "object" ? hosts[HOST] : {}
    const users = entry.users && typeof entry.users === "object" ? entry.users : {}
    users[login] = { oauth_token: token }
    hosts[HOST] = { ...entry, users, oauth_token: token, user: login, git_protocol: "https" }
    await this.writeHosts(hosts)
  }
  // { token, login } for the active github.com account, or null.
  async read() {
    try {
      const entry = (await this.readHosts())[HOST]
      if (!entry || typeof entry !== "object") return null
      const login = entry.user ? String(entry.user) : ""
      const account = entry.users && entry.users[login]
      const token = entry.oauth_token || (account && account.oauth_token)
      return token ? { token: String(token), login } : null
    } catch (_) {
      return null
    }
  }
  // What the GitHub pages show. gh also honours a GH_TOKEN in the environment and the OS keyring
  // of a gh installed outside Pinokio, so this reports what git will actually use (connected,
  // source "pinokio" or "system") next to whether Pinokio has a login saved (saved, login).
  async connection(options = {}) {
    const auth = await this.read()
    const credential = this.kernel.git
      ? await this.kernel.git.getCredentialForUrl("https://github.com", { timeout: options.timeout })
      : null
    const saved = Boolean(auth)
    const login = auth ? auth.login || null : null
    if (auth && (!credential || credential.password === auth.token)) {
      return { connected: true, saved, login, display: `github.com: ${login || "connected"}`, source: "pinokio" }
    }
    if (credential) {
      const display = auth
        ? `github.com: a GH_TOKEN in your environment overrides the Pinokio login (${login || "saved"})`
        : "github.com: login from outside Pinokio (gh keyring or GH_TOKEN)"
      return { connected: true, saved, login, display, source: "system" }
    }
    return { connected: false, saved, login, display: "", source: null }
  }
  serializeSession(session) {
    if (!session) return null
    return {
      status: session.status,
      user_code: session.user_code,
      verification_uri: session.verification_uri,
      error: session.error || null,
    }
  }
  async status() {
    return { ...(await this.connection()), session: this.serializeSession(this.session) }
  }
  async startLogin() {
    if (this.session && this.session.status === "pending" && Date.now() < this.session.expires_at) {
      return this.serializeSession(this.session)
    }
    if (!this.starting) {
      // one device-code request at a time, shared by concurrent callers
      const starting = this.requestDeviceCode().finally(() => {
        if (this.starting === starting) this.starting = null
      })
      this.starting = starting
    }
    return this.starting
  }
  async requestDeviceCode() {
    const generation = this.generation
    const response = await postForm(this.fetch, DEVICE_CODE_URL, { client_id: CLIENT_ID, scope: SCOPE })
    if (this.generation !== generation) {
      throw new Error("The GitHub login was cancelled.")
    }
    if (!response.device_code || !response.user_code) {
      throw new Error(response.error_description || response.error || "GitHub did not return a device code.")
    }
    const session = {
      status: "pending",
      device_code: response.device_code,
      user_code: response.user_code,
      verification_uri: response.verification_uri || "https://github.com/login/device",
      interval: Math.max(Number(response.interval) || this.minInterval, this.minInterval),
      expires_at: Date.now() + (Number(response.expires_in) || 900) * 1000,
      timer: null,
    }
    this.session = session
    this.schedulePoll(session)
    return this.serializeSession(session)
  }
  schedulePoll(session) {
    session.timer = setTimeout(() => {
      this.poll(session).catch((error) => {
        this.fail(session, error && error.message ? error.message : String(error))
      })
    }, session.interval * 1000)
    if (session.timer && typeof session.timer.unref === "function") {
      session.timer.unref()
    }
  }
  fail(session, message) {
    if (this.session !== session) return
    session.status = "error"
    session.error = message
  }
  async poll(session) {
    if (this.session !== session || session.status !== "pending") return
    if (Date.now() >= session.expires_at) {
      this.fail(session, "The GitHub device code expired before it was approved.")
      return
    }
    const response = await postForm(this.fetch, ACCESS_TOKEN_URL, {
      client_id: CLIENT_ID,
      device_code: session.device_code,
      grant_type: DEVICE_GRANT,
    })
    if (this.session !== session) return
    if (response.access_token) {
      // The account name must be known before anything is saved: gh keys the token by it.
      const login = await this.fetchLogin(response.access_token)
      await this.serialize(async () => {
        if (this.session !== session) return // logged out while this login was finishing
        await this.save(response.access_token, login)
        session.status = "connected"
      })
      return
    }
    switch (response.error) {
      case "authorization_pending":
        break
      case "slow_down":
        session.interval += 5
        break
      case "expired_token":
        this.fail(session, "The GitHub device code expired before it was approved.")
        return
      case "access_denied":
        this.fail(session, "The GitHub login was cancelled.")
        return
      default:
        this.fail(session, response.error_description || response.error || "GitHub login failed.")
        return
    }
    this.schedulePoll(session)
  }
  async fetchLogin(token) {
    const response = await this.fetch(USER_URL, {
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`,
        "User-Agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    })
    const user = await response.json().catch(() => null)
    if (!user || !user.login) {
      throw new Error("GitHub did not return the account name for the new token.")
    }
    return String(user.login)
  }
  cancelLogin() {
    this.generation += 1
    this.starting = null // a start still in flight is discarded; the next start makes a new request
    if (this.session && this.session.timer) {
      clearTimeout(this.session.timer)
    }
    this.session = null
  }
  // Removes the github.com entry (other hosts stay). Throws when the token could not be removed,
  // including when hosts.yml cannot be read: it is left untouched rather than deleted.
  async logout() {
    this.cancelLogin()
    await this.serialize(async () => {
      const hosts = await this.readHosts()
      delete hosts[HOST]
      if (Object.keys(hosts).length === 0) {
        await fs.promises.rm(this.hostsPath(), { force: true })
      } else {
        await this.writeHosts(hosts)
      }
    })
  }
}

module.exports = GithubAuth

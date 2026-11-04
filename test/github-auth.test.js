const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const YAML = require('yaml')

const GithubAuth = require('../kernel/github_auth')
const KernelGit = require('../kernel/git')

async function withTempHome(fn) {
  const homedir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-github-auth-'))
  try {
    await fn(homedir)
  } finally {
    await fs.rm(homedir, { recursive: true, force: true })
  }
}

function createKernel(homedir) {
  return {
    homedir,
    platform: process.platform,
    path: (...parts) => path.resolve(homedir, ...parts),
  }
}

function jsonResponse(body, status = 200) {
  return { status, text: async () => JSON.stringify(body), json: async () => body }
}

// A fake GitHub: hands out a device code, stays pending for `pendingPolls` polls, then approves.
// `userGate` lets a test hold the /user lookup open until it decides to release it.
function fakeGithub({ pendingPolls = 1, login = 'octocat', token = 'gho_test_token', finalError = null, userGate = null, deviceGate = null } = {}) {
  const calls = []
  let polls = 0
  const fetch = async (url, init = {}) => {
    calls.push({ url, body: String(init.body || ''), headers: init.headers || {} })
    if (url === 'https://github.com/login/device/code') {
      if (deviceGate) await deviceGate.opened
      return jsonResponse({
        device_code: 'device-code-1',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 0,
      })
    }
    if (url === 'https://github.com/login/oauth/access_token') {
      polls += 1
      if (polls <= pendingPolls) {
        return jsonResponse({ error: 'authorization_pending' })
      }
      if (finalError) {
        return jsonResponse({ error: finalError })
      }
      return jsonResponse({ access_token: token, token_type: 'bearer', scope: 'repo,workflow' })
    }
    if (url === 'https://api.github.com/user') {
      if (userGate) await userGate.opened
      return login ? jsonResponse({ login }) : jsonResponse({ message: 'Bad credentials' }, 401)
    }
    throw new Error(`unexpected fetch ${url}`)
  }
  return { fetch, calls }
}

function gate() {
  const g = { reached: null, opened: null }
  g.reachedPromise = new Promise((resolve) => { g.reached = resolve })
  g.opened = new Promise((resolve) => { g.open = resolve })
  return g
}

async function waitFor(predicate, timeout = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timed out waiting for condition')
}

const hostsPath = (homedir) => path.join(homedir, 'config/gh/hosts.yml')
const readHosts = async (homedir) => YAML.parse(await fs.readFile(hostsPath(homedir), 'utf8'))

test('GitHub device login stores the token in the gh hosts file and keeps other hosts and accounts', async () => {
  await withTempHome(async (homedir) => {
    await fs.mkdir(path.dirname(hostsPath(homedir)), { recursive: true })
    await fs.writeFile(hostsPath(homedir), YAML.stringify({
      'ghe.example.com': { oauth_token: 'ghe_token', user: 'enterprise-user', git_protocol: 'ssh' },
      'github.com': { users: { 'other-user': { oauth_token: 'gho_other' } }, oauth_token: 'gho_other', user: 'other-user' },
    }))
    const github = fakeGithub({ pendingPolls: 2 })
    const auth = new GithubAuth(createKernel(homedir), { fetch: github.fetch, minInterval: 0 })

    // the pre-existing gh login already counts as connected
    assert.deepEqual(await auth.status(), { connected: true, saved: true, login: 'other-user', display: 'github.com: other-user', source: 'pinokio', session: null })

    const session = await auth.startLogin()
    assert.equal(session.status, 'pending')
    assert.equal(session.user_code, 'ABCD-1234')
    assert.equal(session.verification_uri, 'https://github.com/login/device')
    assert.match(github.calls[0].body, /client_id=Ov23cthkE6o0xkxngT2r/)
    assert.match(github.calls[0].body, /scope=repo\+workflow/)

    // a second start while pending reuses the same code instead of asking GitHub again
    const again = await auth.startLogin()
    assert.equal(again.user_code, 'ABCD-1234')
    assert.equal(github.calls.filter((call) => call.url.endsWith('/device/code')).length, 1)

    await waitFor(async () => (await auth.status()).login === 'octocat')

    const status = await auth.status()
    assert.equal(status.connected, true)
    assert.equal(status.session.status, 'connected')
    assert.deepEqual(await auth.connection(), { connected: true, saved: true, login: 'octocat', display: 'github.com: octocat', source: 'pinokio' })

    const tokenCall = github.calls.find((call) => call.url.endsWith('/access_token'))
    assert.match(tokenCall.body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code/)
    assert.match(tokenCall.body, /device_code=device-code-1/)

    const hosts = await readHosts(homedir)
    assert.deepEqual(hosts['ghe.example.com'], { oauth_token: 'ghe_token', user: 'enterprise-user', git_protocol: 'ssh' })
    assert.equal(hosts['github.com'].oauth_token, 'gho_test_token')
    assert.equal(hosts['github.com'].user, 'octocat')
    assert.equal(hosts['github.com'].git_protocol, 'https')
    assert.deepEqual(hosts['github.com'].users, {
      'other-user': { oauth_token: 'gho_other' },
      octocat: { oauth_token: 'gho_test_token' },
    })
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(hostsPath(homedir))).mode & 0o777, 0o600)
    }
    assert.deepEqual(await fs.readdir(path.dirname(hostsPath(homedir))), ['hosts.yml'])
  })
})

test('GitHub device login reports denial and expiry as session errors', async () => {
  await withTempHome(async (homedir) => {
    for (const [finalError, message] of [
      ['access_denied', /cancelled/],
      ['expired_token', /expired/],
    ]) {
      const github = fakeGithub({ pendingPolls: 0, finalError })
      const auth = new GithubAuth(createKernel(homedir), { fetch: github.fetch, minInterval: 0 })
      await auth.startLogin()
      await waitFor(async () => (await auth.status()).session.status === 'error')
      const status = await auth.status()
      assert.equal(status.connected, false)
      assert.match(status.session.error, message)
    }
  })
})

test('GitHub device login saves nothing when the account lookup fails', async () => {
  await withTempHome(async (homedir) => {
    const github = fakeGithub({ pendingPolls: 0, login: '' })
    const auth = new GithubAuth(createKernel(homedir), { fetch: github.fetch, minInterval: 0 })
    await auth.startLogin()
    await waitFor(async () => (await auth.status()).session.status === 'error')
    const status = await auth.status()
    assert.equal(status.connected, false)
    assert.match(status.session.error, /account name/)
    await assert.rejects(() => fs.stat(hostsPath(homedir)), { code: 'ENOENT' })
  })
})

test('GitHub logout removes only the github.com entry, and the file once it is empty', async () => {
  await withTempHome(async (homedir) => {
    await fs.mkdir(path.dirname(hostsPath(homedir)), { recursive: true })
    await fs.writeFile(hostsPath(homedir), YAML.stringify({ 'ghe.example.com': { oauth_token: 'ghe_token', user: 'enterprise-user' } }))
    const github = fakeGithub({ pendingPolls: 0 })
    const auth = new GithubAuth(createKernel(homedir), { fetch: github.fetch, minInterval: 0 })
    await auth.startLogin()
    await waitFor(async () => (await auth.status()).connected)

    await auth.logout()
    assert.deepEqual(await auth.status(), { connected: false, saved: false, login: null, display: '', source: null, session: null })
    assert.deepEqual(await readHosts(homedir), { 'ghe.example.com': { oauth_token: 'ghe_token', user: 'enterprise-user' } })

    await fs.writeFile(hostsPath(homedir), YAML.stringify({ 'github.com': { oauth_token: 'x', user: 'octocat' } }))
    await auth.logout()
    await assert.rejects(() => fs.stat(hostsPath(homedir)), { code: 'ENOENT' })
    assert.deepEqual(await auth.connection(), { connected: false, saved: false, login: null, display: '', source: null })
  })
})

test('GitHub logout during a finishing login leaves no token behind', async () => {
  await withTempHome(async (homedir) => {
    // logout while the account lookup is still in flight
    const userGate = gate()
    const github = fakeGithub({ pendingPolls: 0, userGate })
    const auth = new GithubAuth(createKernel(homedir), { fetch: github.fetch, minInterval: 0 })
    await auth.startLogin()
    await waitFor(async () => github.calls.some((call) => call.url.endsWith('/user')))
    await auth.logout()
    userGate.open()
    await auth.queue
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(await auth.read(), null)
    await assert.rejects(() => fs.stat(hostsPath(homedir)), { code: 'ENOENT' })

    // logout while the hosts file write itself is still in flight
    const slow = fakeGithub({ pendingPolls: 0 })
    const auth2 = new GithubAuth(createKernel(homedir), { fetch: slow.fetch, minInterval: 0 })
    let writing
    const writeHosts = auth2.writeHosts.bind(auth2)
    auth2.writeHosts = (hosts) => {
      writing = new Promise((resolve) => setTimeout(resolve, 100)).then(() => writeHosts(hosts))
      return writing
    }
    await auth2.startLogin()
    await waitFor(async () => Boolean(writing))
    await auth2.logout()
    assert.equal(await auth2.read(), null)
    await assert.rejects(() => fs.stat(hostsPath(homedir)), { code: 'ENOENT' })
  })
})

test('GitHub logout refuses to touch a hosts file it cannot parse', async () => {
  await withTempHome(async (homedir) => {
    await fs.mkdir(path.dirname(hostsPath(homedir)), { recursive: true })
    const broken = 'ghe.example.com: {oauth_token: ghe_token\n  user: [unterminated\n'
    await fs.writeFile(hostsPath(homedir), broken)
    const auth = new GithubAuth(createKernel(homedir), { fetch: fakeGithub().fetch, minInterval: 0 })
    await assert.rejects(() => auth.logout())
    assert.equal(await fs.readFile(hostsPath(homedir), 'utf8'), broken)
    assert.deepEqual(await auth.status(), { connected: false, saved: false, login: null, display: '', source: null, session: null })
  })
})

test('GitHub login start is shared between concurrent callers and discarded by a logout during it', async () => {
  await withTempHome(async (homedir) => {
    const deviceGate = gate()
    const github = fakeGithub({ pendingPolls: 0, deviceGate })
    const auth = new GithubAuth(createKernel(homedir), { fetch: github.fetch, minInterval: 0 })

    const first = auth.startLogin()
    const second = auth.startLogin()
    await waitFor(async () => github.calls.length === 1)
    await auth.logout()
    deviceGate.open()
    await assert.rejects(first, /cancelled/)
    await assert.rejects(second, /cancelled/)
    assert.equal(github.calls.filter((call) => call.url.endsWith('/device/code')).length, 1)

    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(await auth.status(), { connected: false, saved: false, login: null, display: '', source: null, session: null })
    assert.equal(github.calls.some((call) => call.url.endsWith('/access_token')), false)
    await assert.rejects(() => fs.stat(hostsPath(homedir)), { code: 'ENOENT' })

    // a fresh start afterwards works normally
    const session = await auth.startLogin()
    assert.equal(session.status, 'pending')
    await waitFor(async () => (await auth.status()).connected)
  })
})

test('GitHub login started right after a logout does not reuse the cancelled request', async () => {
  await withTempHome(async (homedir) => {
    const deviceGate = gate()
    const github = fakeGithub({ pendingPolls: 0, deviceGate })
    const auth = new GithubAuth(createKernel(homedir), { fetch: github.fetch, minInterval: 0 })

    const first = auth.startLogin()
    await waitFor(async () => github.calls.length === 1)
    await auth.logout()
    const second = auth.startLogin() // a new request, not the cancelled one
    await waitFor(async () => github.calls.filter((call) => call.url.endsWith('/device/code')).length === 2)
    deviceGate.open()
    await assert.rejects(first, /cancelled/)
    const session = await second
    assert.equal(session.status, 'pending')
    assert.equal(auth.session.status, 'pending')
    await waitFor(async () => (await auth.status()).connected)
  })
})

test('GitHub auth can be constructed before a home exists and reports not connected', async () => {
  const auth = new GithubAuth({ homedir: undefined, platform: process.platform }, { fetch: fakeGithub().fetch })
  assert.deepEqual(await auth.status(), { connected: false, saved: false, login: null, display: '', source: null, session: null })
  assert.deepEqual(await auth.connection(), { connected: false, saved: false, login: null, display: '', source: null })
})

test('GitHub login finishing after a home switch writes to the home it started in', async () => {
  await withTempHome(async (homedir) => {
    const oldHome = path.join(homedir, 'old')
    const newHome = path.join(homedir, 'new')
    await fs.mkdir(path.dirname(hostsPath(newHome)), { recursive: true })
    const enterprise = { 'ghe.example.com': { oauth_token: 'ghe_token', user: 'enterprise-user' } }
    await fs.writeFile(hostsPath(newHome), YAML.stringify(enterprise))

    const kernel = createKernel(oldHome)
    const old = new GithubAuth(kernel, { fetch: fakeGithub({ pendingPolls: 0 }).fetch, minInterval: 0 })
    let writing
    const writeHosts = old.writeHosts.bind(old)
    old.writeHosts = (hosts) => {
      writing = new Promise((resolve) => setTimeout(resolve, 100)).then(() => writeHosts(hosts))
      return writing
    }
    await old.startLogin()
    await waitFor(async () => Boolean(writing))

    // the kernel re-initializes with another home while that write is pending
    kernel.homedir = newHome
    old.cancelLogin()
    const fresh = new GithubAuth(kernel, { fetch: fakeGithub().fetch, minInterval: 0 })
    await writing

    assert.deepEqual(await readHosts(newHome), enterprise)
    assert.equal((await readHosts(oldHome))['github.com'].user, 'octocat')
    assert.deepEqual(await fresh.connection(), { connected: false, saved: false, login: null, display: '', source: null })
  })
})

test('GitHub logout on a new instance waits for a write still running on the old one', async () => {
  await withTempHome(async (homedir) => {
    const kernel = createKernel(homedir)
    const old = new GithubAuth(kernel, { fetch: fakeGithub({ pendingPolls: 0 }).fetch, minInterval: 0 })
    let writing
    const writeHosts = old.writeHosts.bind(old)
    old.writeHosts = (hosts) => {
      writing = new Promise((resolve) => setTimeout(resolve, 100)).then(() => writeHosts(hosts))
      return writing
    }
    await old.startLogin()
    await waitFor(async () => Boolean(writing))

    // what the kernel does on re-initialization, then a logout through the new instance
    old.cancelLogin()
    const fresh = new GithubAuth(kernel, { fetch: fakeGithub().fetch, minInterval: 0 })
    await fresh.logout()
    await writing
    assert.equal(await fresh.read(), null)
    await assert.rejects(() => fs.stat(hostsPath(homedir)), { code: 'ENOENT' })
  })
})

test('GitHub hosts file write leaves no temp file behind when the rename fails', async () => {
  await withTempHome(async (homedir) => {
    // a non-empty directory in the way makes the rename fail
    await fs.mkdir(path.join(hostsPath(homedir), 'blocker'), { recursive: true })
    await fs.writeFile(path.join(hostsPath(homedir), 'blocker', 'x'), 'x')
    const auth = new GithubAuth(createKernel(homedir), { fetch: fakeGithub().fetch, minInterval: 0 })
    await assert.rejects(() => auth.save('gho_secret', 'octocat'))
    assert.deepEqual(await fs.readdir(path.dirname(hostsPath(homedir))), ['hosts.yml'])
  })
})

test('GitHub connection reports a login git found outside Pinokio, and an environment override', async () => {
  await withTempHome(async (homedir) => {
    const kernel = createKernel(homedir)
    let credential = null
    let lookupOptions
    kernel.git = { getCredentialForUrl: async (url, options) => { lookupOptions = options; return credential } }
    const auth = new GithubAuth(kernel, { fetch: fakeGithub().fetch, minInterval: 0 })

    assert.deepEqual(await auth.connection({ timeout: 2500 }), { connected: false, saved: false, login: null, display: '', source: null })
    assert.equal(lookupOptions.timeout, 2500)

    credential = { username: 'x-access-token', password: 'gho_from_keyring' }
    const outside = await auth.connection()
    assert.equal(outside.connected, true)
    assert.equal(outside.saved, false)
    assert.equal(outside.source, 'system')
    assert.match(outside.display, /outside Pinokio/)

    await auth.save('gho_pinokio', 'octocat')
    credential = { username: 'octocat', password: 'gho_pinokio' }
    assert.deepEqual(await auth.connection(), { connected: true, saved: true, login: 'octocat', display: 'github.com: octocat', source: 'pinokio' })

    credential = { username: 'x-access-token', password: 'gho_env' }
    const overridden = await auth.connection()
    assert.equal(overridden.source, 'system')
    assert.equal(overridden.saved, true)
    assert.equal(overridden.login, 'octocat')
    assert.match(overridden.display, /GH_TOKEN/)
    const status = await auth.status()
    assert.equal(status.saved, true)
    assert.equal(status.source, 'system')
  })
})

const hasGh = () => new Promise((resolve) => execFile('gh', ['--version'], (error) => resolve(!error)))

test('git credential fill gets the stored token through gh with the Pinokio gitconfig', async (t) => {
  if (!(await hasGh())) {
    t.skip('gh is not installed')
    return
  }
  await withTempHome(async (homedir) => {
    const kernel = createKernel(homedir)
    await new KernelGit(kernel).ensureDefaults()
    await new GithubAuth(kernel).save('gho_fill_token', 'octocat')

    // gh also honours GH_TOKEN / GITHUB_TOKEN from the environment; keep the test to the hosts file
    const env = {
      ...process.env,
      GH_TOKEN: '',
      GITHUB_TOKEN: '',
      GH_ENTERPRISE_TOKEN: '',
      GITHUB_ENTERPRISE_TOKEN: '',
      GIT_CONFIG_GLOBAL: path.join(homedir, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      GH_CONFIG_DIR: path.join(homedir, 'config/gh'),
    }
    const fill = async (input) => new Promise((resolve) => {
      const child = execFile('git', ['credential', 'fill'], { env, cwd: homedir }, (error, stdout, stderr) => {
        resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') })
      })
      child.stdin.end(input)
    })

    const github = await fill('protocol=https\nhost=github.com\n\n')
    assert.match(github.stdout, /^username=octocat$/m)
    assert.match(github.stdout, /^password=gho_fill_token$/m)

    // other hosts never see the token; git has no other helper and no terminal, so fill fails
    const other = await fill('protocol=https\nhost=gitlab.com\n\n')
    assert.doesNotMatch(other.stdout, /gho_fill_token/)

    // after logout the Pinokio token is gone (gh may still fall back to a token in the OS keyring)
    await new GithubAuth(kernel).logout()
    const anonymous = await fill('protocol=https\nhost=github.com\n\n')
    assert.doesNotMatch(anonymous.stdout, /gho_fill_token|username=octocat/)
  })
})

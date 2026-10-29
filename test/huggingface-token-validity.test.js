const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const HF = require('../kernel/api/hf')
const Connect = require('../kernel/connect')
const HuggingfaceConnect = require('../kernel/connect/providers/huggingface')
const Shell = require('../kernel/shell')
const Shells = require('../kernel/shells')

function createKernel(root) {
  return {
    homedir: root,
    platform: process.platform,
    path: (...parts) => path.join(root, ...parts),
    exists: async (target) => fs.access(target).then(() => true, () => false)
  }
}

const connectionFailures = [
  { name: 'revoked token', invalid: true, stderr: 'Error: Invalid user token. The token stored is invalid.\n' },
  { name: 'missing token', invalid: true, stderr: 'Error: Not logged in\r\n' },
  { name: 'colored authentication error', invalid: true, stderr: '\x1b[31mError: Invalid user token.\x1b[0m\r\n' },
  { name: 'unusable CLI path', invalid: false, code: 'ENOTDIR', syscall: 'spawn' },
  { name: 'timeout', invalid: false, code: null, killed: true },
  { name: 'timeout after authentication output', invalid: false, killed: true, stderr: 'Error: Invalid user token.\n' },
  { name: 'network error', invalid: false, stderr: 'Error: Connection refused\n' },
  { name: 'rate limit', invalid: false, stderr: "Error: You've hit the rate limit for the /whoami-v2 endpoint.\n" },
  { name: 'server error', invalid: false, stderr: 'Error: 500 Server Error\n' },
  { name: 'permission error', invalid: false, stderr: 'Error: 403 Forbidden\n' },
  { name: 'missing CLI', invalid: false, code: 'ENOENT' },
  { name: 'unrecognized CLI error', invalid: false, stderr: 'Error: Unexpected failure\n' },
  { name: 'incidental authentication text', invalid: false, stderr: 'Warning: Previous output: Error: Invalid user token.\n' }
]

function connectionError(fixture, tokenPath) {
  return Object.assign(new Error(fixture.name), {
    code: 1,
    stderr: '',
    ...fixture,
    tokenPath
  })
}

test('hf.login does not accept an invalid saved token', async () => {
  const context = {
    parentPath: '/pinokio/api/test/login.js',
    cwd: '/pinokio/api/test',
    env: { HF_TOKEN_PATH: './token' }
  }
  const kernel = {
    connect: {
      keys: async () => ({ access_token: 'invalid' }),
      async connected(provider, options, receivedContext) {
        assert.equal(provider, 'huggingface')
        assert.deepEqual(options, { timeout: 5000 })
        assert.deepEqual(receivedContext, context)
        return false
      },
      login: async () => ({ status: 'error', error: 'login started' })
    }
  }

  const result = await new HF().login({
    parent: { path: context.parentPath },
    cwd: context.cwd,
    params: { env: context.env }
  }, () => {}, kernel)

  assert.deepEqual(result, { status: 'error', error: 'login started' })
})

test('whoami updates only the managed shared token path', async () => {
  const root = path.join(os.tmpdir(), 'pinokio-hf-state')
  const tokenPath = path.join(root, 'cache', 'HF_AUTH', 'token')
  const anonymousPath = path.join(root, 'cache', 'HF_AUTH', 'anonymous')
  const kernel = createKernel(root)
  kernel.envs = { HF_TOKEN_PATH: anonymousPath }
  const provider = new HuggingfaceConnect(kernel, {})
  const customContext = { env: { HF_TOKEN_PATH: '/tmp/custom-hf-token' } }

  provider.runHf = async (_args, _options, receivedContext) => {
    assert.equal(receivedContext, customContext)
    return { env: { HF_TOKEN_PATH: customContext.env.HF_TOKEN_PATH } }
  }
  assert.equal(await provider.connected({}, customContext), true)
  assert.equal(kernel.envs.HF_TOKEN_PATH, anonymousPath)

  provider.runHf = async () => ({ env: { HF_TOKEN_PATH: tokenPath } })
  assert.equal(await provider.connected(), true)
  assert.equal(kernel.envs.HF_TOKEN_PATH, tokenPath)

  provider.runHf = async () => {
    const error = new Error('invalid token')
    error.code = 1
    error.stderr = 'Error: Invalid user token. The token stored is invalid.\n'
    error.tokenPath = tokenPath
    throw error
  }
  assert.equal(await provider.connected(), false)
  assert.equal(kernel.envs.HF_TOKEN_PATH, anonymousPath)

  provider.runHf = async () => {
    throw connectionError(connectionFailures[0], customContext.env.HF_TOKEN_PATH)
  }
  kernel.envs.HF_TOKEN_PATH = tokenPath
  assert.equal(await provider.connected({}, customContext), false)
  assert.equal(kernel.envs.HF_TOKEN_PATH, tokenPath)

  provider.runHf = async () => ({ env: { HF_TOKEN_PATH: tokenPath } })
  kernel.envs.HF_TOKEN_PATH = anonymousPath
  assert.deepEqual(await provider.connected({ details: true }), { connected: true, invalid: false })
  assert.equal(kernel.envs.HF_TOKEN_PATH, tokenPath)
})

test('only confirmed authentication failures change shared credential selection', async (t) => {
  const root = path.join(os.tmpdir(), 'pinokio-hf-failure-states')
  const tokenPath = path.join(root, 'cache', 'HF_AUTH', 'token')
  const anonymousPath = path.join(root, 'cache', 'HF_AUTH', 'anonymous')
  for (const fixture of connectionFailures) {
    await t.test(fixture.name, async () => {
      for (const initialPath of [tokenPath, anonymousPath]) {
        const kernel = createKernel(root)
        kernel.envs = { HF_TOKEN_PATH: initialPath }
        const provider = new HuggingfaceConnect(kernel, {})
        provider.runHf = async () => { throw connectionError(fixture, tokenPath) }

        assert.deepEqual(await provider.connected({ details: true }), {
          connected: false,
          invalid: fixture.invalid
        })
        assert.equal(kernel.envs.HF_TOKEN_PATH, fixture.invalid ? anonymousPath : initialPath)
        assert.equal(await provider.connected(), false)
        assert.equal(kernel.envs.HF_TOKEN_PATH, fixture.invalid ? anonymousPath : initialPath)
      }
    })
  }
})

test('startup propagates only confirmed shared authentication failures to app shells', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-hf-startup-'))
  const tokenPath = path.join(root, 'cache', 'HF_AUTH', 'token')
  const anonymousPath = path.join(root, 'cache', 'HF_AUTH', 'anonymous')
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), 'TEST_FIXTURE=1\n')
  await fs.mkdir(path.dirname(tokenPath), { recursive: true })
  await fs.writeFile(tokenPath, 'synthetic-token')
  await fs.writeFile(path.join(path.dirname(tokenPath), 'stored_tokens'), 'synthetic-refresh-state')
  try {
    for (const fixture of [{ name: 'valid token', connected: true }, ...connectionFailures]) {
      await t.test(fixture.name, async () => {
        const kernel = createKernel(root)
        kernel.bin = { envs: () => ({}) }
        kernel.bracketedPasteSupport = {}
        kernel.which = () => null
        kernel.connect = new Connect(kernel)
        let checks = 0
        kernel.connect.clients.huggingface.runHf = async () => {
          checks++
          if (fixture.connected) return { env: { HF_TOKEN_PATH: tokenPath } }
          throw connectionError(fixture, tokenPath)
        }
        const shells = new Shells(kernel)
        shells.ensureBracketedPasteSupport = async () => {}
        await shells.init()
        const expectedPath = fixture.invalid ? anonymousPath : tokenPath
        assert.equal(kernel.envs.HF_TOKEN_PATH, expectedPath)
        await shells.init()
        assert.equal(checks, 1)
        assert.equal(kernel.envs.HF_TOKEN_PATH, expectedPath)

        const appShell = new Shell(kernel)
        await appShell.init_env({ env: {} })
        assert.equal(appShell.env.HF_TOKEN_PATH, expectedPath)
        assert.equal(await fs.readFile(tokenPath, 'utf8'), 'synthetic-token')
        assert.equal(await fs.readFile(path.join(path.dirname(tokenPath), 'stored_tokens'), 'utf8'), 'synthetic-refresh-state')
      })
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a broken CLI executable path does not disable saved credentials at startup', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-hf-cli-path-'))
  const tokenPath = path.join(root, 'cache', 'HF_AUTH', 'token')
  try {
    await fs.writeFile(path.join(root, 'ENVIRONMENT'), 'TEST_FIXTURE=1\n')
    await fs.mkdir(path.dirname(tokenPath), { recursive: true })
    await fs.writeFile(tokenPath, 'synthetic-token')
    const brokenCliParent = path.join(root, 'cli-parent')
    await fs.writeFile(brokenCliParent, 'file instead of directory')
    const kernel = createKernel(root)
    kernel.bin = { envs: () => ({}) }
    kernel.bracketedPasteSupport = {}
    kernel.which = () => null
    kernel.connect = new Connect(kernel)
    const provider = kernel.connect.clients.huggingface
    provider.hfPath = () => path.join(brokenCliParent, 'hf')
    assert.deepEqual(await provider.connected({ details: true, timeout: 1000 }), {
      connected: false,
      invalid: false
    })
    const shells = new Shells(kernel)
    shells.ensureBracketedPasteSupport = async () => {}
    await shells.init()
    assert.equal(kernel.envs.HF_TOKEN_PATH, tokenPath)
    assert.equal(await fs.readFile(tokenPath, 'utf8'), 'synthetic-token')
    assert.equal(await fs.readFile(brokenCliParent, 'utf8'), 'file instead of directory')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('provider login always uses the managed token path, including after anonymous fallback', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-hf-context-'))
  const appDir = path.join(root, 'api', 'demo')
  const scriptPath = path.join(appDir, 'start.js')
  await fs.mkdir(appDir, { recursive: true })
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), '')
  await fs.writeFile(path.join(appDir, 'ENVIRONMENT'), '')
  await fs.writeFile(scriptPath, '')
  try {
    const kernel = createKernel(root)
    kernel.envs = { HF_TOKEN_PATH: path.join(root, 'cache', 'HF_AUTH', 'anonymous') }
    const provider = new HuggingfaceConnect(kernel, {})
    const context = { parentPath: scriptPath, cwd: appDir }

    assert.equal((await provider.authEnv(context)).HF_TOKEN_PATH, provider.defaultTokenPath())
    assert.equal(
      (await provider.authEnv({ ...context, env: { HF_TOKEN_PATH: './custom-token' } })).HF_TOKEN_PATH,
      provider.defaultTokenPath()
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('invalid managed tokens select anonymous credentials even with app overrides', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-hf-shells-'))
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), '')
  let checks = 0
  const kernel = createKernel(root)
  kernel.bin = { envs: () => ({}) }
  kernel.bracketedPasteSupport = {}
  kernel.which = () => null
  kernel.connect = {
    connected: async (provider, options) => {
      assert.equal(provider, 'huggingface')
      assert.deepEqual(options, { timeout: 5000, details: true })
      checks++
      return { connected: false, invalid: true }
    }
  }
  const shells = new Shells(kernel)
  shells.ensureBracketedPasteSupport = async () => {}
  try {
    await shells.init()
    const anonymousPath = path.join(root, 'cache', 'HF_AUTH', 'anonymous')
    assert.equal(kernel.envs.HF_TOKEN_PATH, anonymousPath)
    await shells.init()
    assert.equal(checks, 1)

    const inheritedShell = new Shell(kernel)
    await inheritedShell.init_env({ env: {} })
    assert.equal(inheritedShell.env.HF_TOKEN_PATH, anonymousPath)

    const appShell = new Shell(kernel)
    await appShell.init_env({ env: { HF_TOKEN_PATH: '/tmp/app-hf-token' } })
    assert.equal(appShell.env.HF_TOKEN_PATH, anonymousPath)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

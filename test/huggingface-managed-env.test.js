const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const Environment = require('../kernel/environment')
const Huggingface = require('../kernel/connect/providers/huggingface')
const Shell = require('../kernel/shell')
const Exec = require('../kernel/api/exec')
const dotenv = require('dotenv')

async function withHome(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-hf-managed-'))
  const kernel = {
    homedir: root,
    platform: process.platform,
    path: (...parts) => path.join(root, ...parts),
    exists: target => fs.access(target).then(() => true, () => false),
    which: () => null,
    envs: {},
  }
  try {
    await fn(kernel)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

test('app generation excludes token paths without changing global configuration', async (t) => {
  for (const eol of ['\n', '\r\n']) {
    await t.test(JSON.stringify(eol), () => withHome(async kernel => {
      const content = [
        '\uFEFF# HF_TOKEN_PATH and all original content stay in the global file',
        'HF_TOKEN_PATH=./cache/HF_AUTH/token',
        '  export HF_TOKEN_PATH = "/custom/token" # duplicate',
        'Hf_Token_Path=another-token',
        'CUSTOM=keep',
        'HF_TOKEN_PATH_EXTRA=keep',
        'HF_HOME=./cache/HF_HOME',
        'FREEFORM="line one',
        'line two"',
      ].join(eol)
      const envPath = kernel.path('ENVIRONMENT')
      await fs.writeFile(envPath, content)
      const generated = await Environment.ENV('app', kernel.homedir, kernel)
      const appEnv = dotenv.parse(generated)
      assert.equal(appEnv.HF_TOKEN_PATH, undefined)
      assert.equal(appEnv.Hf_Token_Path, undefined)
      assert.equal(appEnv.CUSTOM, 'keep')
      assert.equal(appEnv.HF_TOKEN_PATH_EXTRA, 'keep')
      assert.equal(appEnv.HF_HOME, './cache/HF_HOME')
      assert.equal(await fs.readFile(envPath, 'utf8'), content)
      // Exclusion is limited to inheritance; ordinary global reads are unchanged.
      assert.equal((await Environment.get(kernel.homedir, kernel)).HF_TOKEN_PATH, '/custom/token')
    }))
  }
})

test('stale global/app/command paths cannot separate downloads from managed login', () => withHome(async kernel => {
  const stale = 'HF_TOKEN_PATH=./cache/HF_AUTH/token\n'
  const app = kernel.path('api', 'minijam.git')
  const scriptPath = path.join(app, 'install.js')
  await fs.mkdir(app, { recursive: true })
  await fs.writeFile(kernel.path('ENVIRONMENT'), stale)
  await fs.writeFile(path.join(app, 'ENVIRONMENT'), `HF_HOME=./cache/HF_HOME\n${stale}`)
  await fs.writeFile(scriptPath, '')
  assert.equal(dotenv.parse(await Environment.ENV('app', kernel.homedir, kernel)).HF_TOKEN_PATH, undefined)
  const provider = new Huggingface(kernel, {})
  const tokenPath = provider.defaultTokenPath()
  const anonymousPath = kernel.path('cache', 'HF_AUTH', 'anonymous')
  // A connection check succeeds after login; the existing fallback is then cleared.
  kernel.envs.HF_TOKEN_PATH = anonymousPath
  const existingShell = new Shell(kernel)
  await existingShell.init_env({ $parent: { path: scriptPath }, '-env': ['HF_TOKEN_PATH'] })
  assert.equal(existingShell.env.HF_TOKEN_PATH, anonymousPath)

  provider.hfPath = () => process.execPath
  const context = {
    parentPath: scriptPath,
    cwd: app,
    env: { HF_TOKEN_PATH: './command-token', Hf_Token_Path: './mixed-case-token' },
  }
  await provider.runHf(['-e', 'require("node:fs").writeFileSync(process.env.HF_TOKEN_PATH, "synthetic-login-token")'], {}, context)
  assert.equal(await fs.readFile(tokenPath, 'utf8'), 'synthetic-login-token')
  assert.equal(await kernel.exists(path.join(app, 'command-token')), false)
  assert.equal(await kernel.exists(path.join(app, 'mixed-case-token')), false)

  for (const platform of ['win32', 'linux', 'darwin']) {
    kernel.platform = platform
    // Simulate a successful whoami command without contacting Hugging Face.
    const originalRunHf = provider.runHf
    provider.runHf = async () => ({ env: await provider.authEnv(context) })
    assert.equal(await provider.connected(), true)
    provider.runHf = originalRunHf
    assert.equal(kernel.envs.HF_TOKEN_PATH, tokenPath)

    const shell = new Shell(kernel)
    shell.platform = platform
    await shell.init_env({ $parent: { path: scriptPath }, env: context.env, '-env': ['HF_TOKEN_PATH'] })
    assert.equal(shell.env.HF_TOKEN_PATH, tokenPath)
    assert.equal(shell.env.Hf_Token_Path, undefined)
    assert.equal(shell.env.HF_HOME, path.join(app, 'cache', 'HF_HOME'))
    const authEnv = await provider.authEnv(context)
    assert.equal(authEnv.HF_TOKEN_PATH, tokenPath)
    assert.equal(authEnv.Hf_Token_Path, undefined)
  }
  assert.equal(existingShell.env.HF_TOKEN_PATH, anonymousPath)
  assert.equal(await fs.readFile(kernel.path('ENVIRONMENT'), 'utf8'), stale)
  assert.equal(await fs.readFile(path.join(app, 'ENVIRONMENT'), 'utf8'), `HF_HOME=./cache/HF_HOME\n${stale}`)
  assert.equal(await kernel.exists(path.join(app, 'cache', 'HF_AUTH', 'token')), false)
}))

test('exec children receive the managed path despite command overrides', () => withHome(async kernel => {
  for (const state of ['token', 'anonymous']) {
    const tokenPath = kernel.path('cache', 'HF_AUTH', state)
    kernel.envs.HF_TOKEN_PATH = tokenPath
    const result = await Exec({ params: {
      message: `"${process.execPath}" -p "process.env.HF_TOKEN_PATH"`,
      env: { HF_TOKEN_PATH: '/wrong/token', Hf_Token_Path: '/another/wrong/token' },
    } }, () => {}, kernel)
    assert.equal(result.error, null)
    assert.equal(result.stdout.trim(), tokenPath)
  }
}))

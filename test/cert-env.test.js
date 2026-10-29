const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  managedCertPaths,
  applyManagedCertEnv,
  pipVendoredBundles,
  repairPipVendoredBundle,
} = require('../kernel/cert_env')
const Shell = require('../kernel/shell')

const MANAGED = '# managed bundle\n-----BEGIN CERTIFICATE-----\nnew\n-----END CERTIFICATE-----\n'
const STALE = '# stale bundle\n-----BEGIN CERTIFICATE-----\nold\n-----END CERTIFICATE-----\n'

async function tempRoot(t, prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}))
  return root
}

async function managedBundle(t, platform) {
  const root = await tempRoot(t, 'pinokio-cert-env-')
  const paths = managedCertPaths(root, platform)
  await fs.mkdir(paths.dir, { recursive: true })
  await fs.writeFile(paths.file, MANAGED)
  return { root, ...paths }
}

function createKernel(root) {
  return {
    homedir: root,
    bracketedPasteSupport: {},
    connect: { keys: async () => null },
    envs: {},
    exists: async filepath => fs.access(filepath).then(() => true).catch(() => false),
    which: () => null,
    path: (...parts) => path.join(root, ...parts),
    bin: { path: (...parts) => path.join(root, 'bin', ...parts) },
  }
}

test('managedCertPaths follows the Miniforge layout per platform', () => {
  assert.equal(managedCertPaths('/home/u/pinokio', 'darwin').file, path.resolve('/home/u/pinokio/bin/miniforge/ssl/cacert.pem'))
  assert.equal(managedCertPaths('/home/u/pinokio', 'linux').file, path.resolve('/home/u/pinokio/bin/miniforge/ssl/cacert.pem'))
  assert.equal(managedCertPaths('C:\\pinokio', 'win32').file, path.resolve('C:\\pinokio', 'bin', 'miniforge', 'Library', 'ssl', 'cacert.pem'))
})

test('applyManagedCertEnv points httpx, requests and pip at the managed bundle', () => {
  const env = applyManagedCertEnv({}, { file: '/m/cacert.pem', dir: '/m', platform: 'darwin' })
  assert.equal(env.SSL_CERT_FILE, '/m/cacert.pem')
  assert.equal(env.REQUESTS_CA_BUNDLE, '/m/cacert.pem')
  assert.equal(env.PIP_CERT, '/m/cacert.pem')
  assert.equal(env.SSL_CERT_DIR, undefined, 'SSL_CERT_DIR stays a Windows-only uv workaround')
  assert.equal(env.CURL_CA_BUNDLE, undefined, 'curl keeps its own trust source')
})

test('applyManagedCertEnv also gives Windows uv a certificate directory', () => {
  const env = applyManagedCertEnv({}, { file: 'C:\\m\\cacert.pem', dir: 'C:\\m', platform: 'win32' })
  assert.equal(env.SSL_CERT_FILE, 'C:\\m\\cacert.pem')
  assert.equal(env.SSL_CERT_DIR, 'C:\\m')
  assert.equal(env.REQUESTS_CA_BUNDLE, 'C:\\m\\cacert.pem')
  assert.equal(env.PIP_CERT, 'C:\\m\\cacert.pem')
})

test('applyManagedCertEnv never overrides a custom trust setting or its higher-priority sibling', () => {
  const managed = { file: '/m/cacert.pem', dir: '/m', platform: 'darwin' }

  // httpx prefers SSL_CERT_FILE over SSL_CERT_DIR: a custom directory must not be masked.
  const dirOnly = applyManagedCertEnv({ SSL_CERT_DIR: '/corp/certs' }, managed)
  assert.equal(dirOnly.SSL_CERT_FILE, undefined)
  assert.equal(dirOnly.SSL_CERT_DIR, '/corp/certs')
  assert.equal(dirOnly.REQUESTS_CA_BUNDLE, '/m/cacert.pem')

  // requests prefers REQUESTS_CA_BUNDLE over CURL_CA_BUNDLE: a custom curl bundle must not be masked.
  const curlOnly = applyManagedCertEnv({ CURL_CA_BUNDLE: '/corp/curl.pem' }, managed)
  assert.equal(curlOnly.REQUESTS_CA_BUNDLE, undefined)
  assert.equal(curlOnly.CURL_CA_BUNDLE, '/corp/curl.pem')
  assert.equal(curlOnly.SSL_CERT_FILE, '/m/cacert.pem')

  const custom = applyManagedCertEnv({ SSL_CERT_FILE: '/corp/a.pem', REQUESTS_CA_BUNDLE: '/corp/b.pem', PIP_CERT: '/corp/c.pem' }, managed)
  assert.equal(custom.SSL_CERT_FILE, '/corp/a.pem')
  assert.equal(custom.REQUESTS_CA_BUNDLE, '/corp/b.pem')
  assert.equal(custom.PIP_CERT, '/corp/c.pem')

  // Empty values count as unset, and the existing key casing is reused (Windows env is case-insensitive).
  const empty = applyManagedCertEnv({ ssl_cert_file: '', Pip_Cert: '  ' }, { ...managed, platform: 'win32' })
  assert.equal(empty.ssl_cert_file, '/m/cacert.pem')
  assert.equal(empty.SSL_CERT_FILE, undefined)
  assert.equal(empty.Pip_Cert, '/m/cacert.pem')
  assert.equal(empty.PIP_CERT, undefined)
})

test('pipVendoredBundles finds pip inside venv and conda prefixes on every platform', async t => {
  const root = await tempRoot(t, 'pinokio-pip-bundles-')
  const posix = path.join(root, 'env')
  await fs.mkdir(path.join(posix, 'lib', 'python3.10', 'site-packages'), { recursive: true })
  await fs.mkdir(path.join(posix, 'lib', 'python3.12', 'site-packages'), { recursive: true })
  await fs.mkdir(path.join(posix, 'lib', 'pkgconfig'), { recursive: true })
  assert.deepEqual(await pipVendoredBundles(posix, 'linux'), [
    path.join(posix, 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi', 'cacert.pem'),
    path.join(posix, 'lib', 'python3.12', 'site-packages', 'pip', '_vendor', 'certifi', 'cacert.pem'),
  ])
  assert.deepEqual(await pipVendoredBundles(path.join(root, 'win'), 'win32'), [
    path.join(root, 'win', 'Lib', 'site-packages', 'pip', '_vendor', 'certifi', 'cacert.pem'),
  ])
  assert.deepEqual(await pipVendoredBundles(path.join(root, 'missing'), 'linux'), [])
})

test('repairPipVendoredBundle replaces a stale pip bundle once and leaves everything else alone', async t => {
  const managed = await managedBundle(t, 'linux')
  const prefix = path.join(managed.root, 'api', 'app', 'env')
  const certifiDir = path.join(prefix, 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi')
  const target = path.join(certifiDir, 'cacert.pem')
  const sibling = path.join(certifiDir, 'core.py')
  await fs.mkdir(certifiDir, { recursive: true })
  await fs.writeFile(target, STALE, { mode: 0o600 })
  await fs.writeFile(sibling, 'print("untouched")\n')

  assert.deepEqual(await repairPipVendoredBundle(prefix, managed.file, 'linux'), [target])
  assert.equal(await fs.readFile(target, 'utf8'), MANAGED)
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(target)).mode & 0o777, 0o600, 'file mode is preserved')
  }
  assert.equal(await fs.readFile(sibling, 'utf8'), 'print("untouched")\n')
  assert.deepEqual(await fs.readdir(certifiDir), ['cacert.pem', 'core.py'], 'no temporary files are left behind')

  // Second activation: the bundle matches, nothing is written.
  const before = await fs.stat(target)
  assert.deepEqual(await repairPipVendoredBundle(prefix, managed.file, 'linux'), [])
  assert.equal((await fs.stat(target)).mtimeMs, before.mtimeMs)
})

test('repairPipVendoredBundle is a no-op without pip or without a managed bundle', async t => {
  const managed = await managedBundle(t, 'linux')
  const uvVenv = path.join(managed.root, 'uv-env')
  await fs.mkdir(path.join(uvVenv, 'lib', 'python3.11', 'site-packages'), { recursive: true })
  assert.deepEqual(await repairPipVendoredBundle(uvVenv, managed.file, 'linux'), [])

  const prefix = path.join(managed.root, 'env')
  const target = path.join(prefix, 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi', 'cacert.pem')
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, STALE)
  assert.deepEqual(await repairPipVendoredBundle(prefix, path.join(managed.root, 'nope.pem'), 'linux'), [])
  assert.equal(await fs.readFile(target, 'utf8'), STALE)
})

test('Shell.init_env applies the managed certificate defaults on every platform when the bundle exists', async t => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const managed = await managedBundle(t, platform)
    await fs.mkdir(path.join(managed.root, 'api'), { recursive: true })
    const shell = new Shell(createKernel(managed.root))
    shell.platform = platform
    await shell.init_env({ path: process.cwd(), env: {} })
    assert.equal(shell.env.SSL_CERT_FILE, managed.file, platform)
    assert.equal(shell.env.REQUESTS_CA_BUNDLE, managed.file, platform)
    assert.equal(shell.env.PIP_CERT, managed.file, platform)
    assert.equal(shell.env.SSL_CERT_DIR, platform === 'win32' ? managed.dir : undefined, platform)

    const custom = new Shell(createKernel(managed.root))
    custom.platform = platform
    await custom.init_env({ path: process.cwd(), env: { CURL_CA_BUNDLE: '/corp/curl.pem', SSL_CERT_DIR: '/corp/certs' } })
    assert.equal(custom.env.SSL_CERT_FILE, undefined, platform)
    assert.equal(custom.env.REQUESTS_CA_BUNDLE, undefined, platform)
    assert.equal(custom.env.PIP_CERT, managed.file, platform)
  }
})

test('Shell.init_env sets nothing when the managed bundle is absent', async t => {
  const root = await tempRoot(t, 'pinokio-cert-env-missing-')
  await fs.mkdir(path.join(root, 'api'), { recursive: true })
  const shell = new Shell(createKernel(root))
  shell.platform = 'darwin'
  await shell.init_env({ path: process.cwd(), env: {} })
  assert.equal(shell.env.SSL_CERT_FILE, undefined)
  assert.equal(shell.env.REQUESTS_CA_BUNDLE, undefined)
  assert.equal(shell.env.PIP_CERT, undefined)
})

test('Shell.activate repairs pip in the venv and custom conda env being activated, never in base', async t => {
  const managed = await managedBundle(t, 'linux')
  const kernel = createKernel(managed.root)
  const app = path.join(managed.root, 'api', 'app')
  const stalePip = async prefix => {
    const target = path.join(prefix, 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi', 'cacert.pem')
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, STALE)
    return target
  }
  const venv = await stalePip(path.join(app, 'env'))
  const condaByPath = await stalePip(path.join(app, 'conda-env'))
  const condaByName = await stalePip(kernel.bin.path('miniforge', 'envs', 'custom'))
  const base = await stalePip(kernel.bin.path('miniforge'))
  await fs.mkdir(path.join(app, 'env', 'bin'), { recursive: true })

  const shell = new Shell(kernel)
  shell.platform = 'linux'
  shell.shell = 'bash'
  shell.env = {}
  shell.conda_hook = () => 'conda hook'
  shell.condaRuntimeGuard = null

  await shell.activate({ path: app, venv: 'env', message: ['true'] })
  assert.equal(await fs.readFile(venv, 'utf8'), MANAGED)
  assert.equal(await fs.readFile(base, 'utf8'), STALE, 'base is managed by the runtime seed, not by activation')

  await shell.activate({ path: app, conda: { path: 'conda-env' }, message: ['true'] })
  assert.equal(await fs.readFile(condaByPath, 'utf8'), MANAGED)

  await shell.activate({ path: app, conda: { name: 'custom' }, message: ['true'] })
  assert.equal(await fs.readFile(condaByName, 'utf8'), MANAGED)
  assert.equal(await fs.readFile(base, 'utf8'), STALE)
})

const { explorerHref } = require('../kernel/cert_env')

test('explorerHref links into the app file explorer under api/ and the home listing elsewhere', () => {
  const home = path.resolve('/home/u/pinokio')
  assert.equal(explorerHref(home, path.join(home, 'api', 'my app.git', 'app', 'env', 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi')),
    '/api/my%20app.git/app/env/lib/python3.10/site-packages/pip/_vendor/certifi')
  assert.equal(explorerHref(home, path.join(home, 'bin', 'miniforge', 'envs', 'custom', 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi')),
    '/files/bin/miniforge/envs/custom/lib/python3.10/site-packages/pip/_vendor/certifi')
  assert.equal(explorerHref(home, '/elsewhere/env'), null)
})

const canTestPermissions = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0

test('a pip bundle that cannot be replaced blocks the launch, names the file, and notifies the app page', { skip: !canTestPermissions && 'needs a non-root POSIX user' }, async t => {
  const managed = await managedBundle(t, 'linux')
  const kernel = createKernel(managed.root)
  const app = path.join(managed.root, 'api', 'demo.git')
  const prefix = path.join(app, 'app', 'env')
  const certifiDir = path.join(prefix, 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi')
  const target = path.join(certifiDir, 'cacert.pem')
  await fs.mkdir(certifiDir, { recursive: true })
  await fs.writeFile(target, STALE)
  await fs.chmod(certifiDir, 0o500)
  t.after(() => fs.chmod(certifiDir, 0o700).catch(() => {}))

  const shell = new Shell(kernel)
  shell.platform = 'linux'
  const packets = []
  shell.ondata = (stream, type) => packets.push({ stream, type })

  await assert.rejects(() => shell.repairPipCertBundle(prefix), error => {
    assert.match(error.message, /could not replace pip's certificate file/)
    assert.match(error.message, /Delete this file, then launch the app again/)
    assert.ok(error.message.includes(target), 'the message names the file to delete')
    assert.equal(error.path, target)
    return true
  })
  assert.equal(await fs.readFile(target, 'utf8'), STALE, 'the original file is left untouched')
  assert.deepEqual(await fs.readdir(certifiDir), ['cacert.pem'], 'no temporary file is left behind')

  assert.equal(packets.length, 1)
  assert.equal(packets[0].type, 'notify')
  const notice = packets[0].stream
  assert.equal(notice.type, 'error')
  assert.equal(notice.target, 'self')
  assert.equal(notice.href, '/api/demo.git/app/env/lib/python3.10/site-packages/pip/_vendor/certifi')
  assert.ok(notice.html.includes('Delete this file, then launch the app again'))
  assert.ok(notice.html.includes(escapeForHtml(target)))

  // The user deletes the file and launches again: the fresh bundle is written and the launch proceeds.
  await fs.chmod(certifiDir, 0o700)
  await fs.rm(target)
  assert.deepEqual(await shell.repairPipCertBundle(prefix), [target])
  assert.equal(await fs.readFile(target, 'utf8'), MANAGED)
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(target)).mode & 0o777, 0o644, 'a recreated file gets a normal mode')
  }
})

test('repairPipVendoredBundle recreates a deleted bundle when pip is present, and ignores an absent pip', async t => {
  const managed = await managedBundle(t, 'linux')
  const prefix = path.join(managed.root, 'env')
  const certifiDir = path.join(prefix, 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi')
  const target = path.join(certifiDir, 'cacert.pem')
  await fs.mkdir(certifiDir, { recursive: true })
  assert.deepEqual(await repairPipVendoredBundle(prefix, managed.file, 'linux'), [target])
  assert.equal(await fs.readFile(target, 'utf8'), MANAGED)

  const noPip = path.join(managed.root, 'nopip')
  await fs.mkdir(path.join(noPip, 'lib', 'python3.10', 'site-packages'), { recursive: true })
  assert.deepEqual(await repairPipVendoredBundle(noPip, managed.file, 'linux'), [])
  assert.equal(await fs.stat(path.join(noPip, 'lib', 'python3.10', 'site-packages', 'pip')).catch(() => null), null, 'nothing is created where pip is absent')
})

test('Shell.activate stops the step when the pip bundle cannot be replaced', { skip: !canTestPermissions && 'needs a non-root POSIX user' }, async t => {
  const managed = await managedBundle(t, 'linux')
  const kernel = createKernel(managed.root)
  const app = path.join(managed.root, 'api', 'demo.git')
  const certifiDir = path.join(app, 'env', 'lib', 'python3.10', 'site-packages', 'pip', '_vendor', 'certifi')
  await fs.mkdir(certifiDir, { recursive: true })
  await fs.mkdir(path.join(app, 'env', 'bin'), { recursive: true })
  await fs.writeFile(path.join(certifiDir, 'cacert.pem'), STALE)
  await fs.chmod(certifiDir, 0o500)
  t.after(() => fs.chmod(certifiDir, 0o700).catch(() => {}))

  const shell = new Shell(kernel)
  shell.platform = 'linux'
  shell.shell = 'bash'
  shell.env = {}
  shell.ondata = () => {}
  shell.conda_hook = () => 'conda hook'
  shell.condaRuntimeGuard = null
  await assert.rejects(() => shell.activate({ path: app, venv: 'env', message: ['true'] }), /could not replace pip's certificate file/)
  await fs.chmod(certifiDir, 0o700)
})

test('init_folders never turns a certificate file path into a directory', async t => {
  const Environment = require('../kernel/environment')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cert-env-folders-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}))
  const app = path.join(root, 'api', 'demo.git')
  await fs.mkdir(app, { recursive: true })
  const lines = [
    `SSL_CERT_FILE=${path.join(root, 'custom', 'ssl.pem')}`,
    `REQUESTS_CA_BUNDLE=${path.join(root, 'custom', 'requests.pem')}`,
    `CURL_CA_BUNDLE=${path.join(root, 'custom', 'curl.pem')}`,
    `PIP_CERT=${path.join(root, 'custom', 'pip.pem')}`,
    `HF_HOME=${path.join(root, 'custom', 'hf')}`,
  ]
  await fs.writeFile(path.join(app, 'ENVIRONMENT'), lines.join('\n') + '\n')

  await Environment.init_folders(app, createKernel(root))

  for (const name of ['ssl.pem', 'requests.pem', 'curl.pem', 'pip.pem']) {
    assert.equal(await fs.stat(path.join(root, 'custom', name)).catch(() => null), null, `${name} must not be created as a folder`)
  }
  assert.ok((await fs.stat(path.join(root, 'custom', 'hf'))).isDirectory(), 'ordinary path values are still created as folders')
})

test('init_folders handles Windows certificate key casing without changing POSIX key semantics', async t => {
  const Environment = require('../kernel/environment')
  for (const platform of ['win32', 'linux']) {
    for (const casing of ['upper', 'lower', 'mixed']) {
      await t.test(`${platform} ${casing}`, async t => {
        const root = await tempRoot(t, 'cert-env-case-')
        const app = path.join(root, 'api', 'demo.git')
        await fs.mkdir(app, { recursive: true })
        const keys = ['SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'PIP_CERT']
        const lines = keys.map((key, index) => {
          if (casing === 'lower') key = key.toLowerCase()
          if (casing === 'mixed') key = key[0] + key.slice(1).toLowerCase()
          return `${key}=${path.join(root, 'custom', `${index}.pem`)}`
        })
        lines.push(`HF_HOME=${path.join(root, 'custom', 'hf')}`)
        await fs.writeFile(path.join(app, 'ENVIRONMENT'), lines.join('\n') + '\n')
        const kernel = createKernel(root)
        kernel.platform = platform
        await Environment.init_folders(app, kernel)
        for (let index = 0; index < keys.length; index++) {
          const stat = await fs.stat(path.join(root, 'custom', `${index}.pem`)).catch(() => null)
          if (platform === 'win32' || casing === 'upper') {
            assert.equal(stat, null, 'recognized certificate files must not become folders')
          } else {
            assert.ok(stat.isDirectory(), 'nonstandard POSIX keys retain ordinary folder handling')
          }
        }
        assert.ok((await fs.stat(path.join(root, 'custom', 'hf'))).isDirectory())
      })
    }
  }
})

function escapeForHtml(value) {
  return require('escape-html')(value)
}

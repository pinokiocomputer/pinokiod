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
  t.after(() => fs.rm(root, { recursive: true, force: true }))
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

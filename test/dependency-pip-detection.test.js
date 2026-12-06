const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const Bin = require('../kernel/bin')

const pythonCommand = process.platform === 'win32' ? 'python' : 'python3'
const hasPython = spawnSync(pythonCommand, ['--version'], { stdio: 'ignore' }).status === 0
const needsPython = { skip: !hasPython && 'Python is required for the isolated managed-runtime fixture' }

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-pip-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const runtime = path.join(root, 'bin', 'miniforge')
  execFileSync(pythonCommand, ['-m', 'venv', runtime], { stdio: 'pipe', timeout: 60000 })
  // Conda exposes python.exe at the runtime root on Windows, unlike venv.
  // Use the venv executable in place rather than copying its launcher: the
  // launcher discovers its environment from its path next to pyvenv.cfg.
  const python = process.platform === 'win32'
    ? path.join(runtime, 'Scripts', 'python.exe')
    : path.join(runtime, 'bin', 'python')
  const sitePackages = execFileSync(python, ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).trim()
  const distInfo = path.join(sitePackages, 'example_package-1.2.3.dist-info')
  const meta = path.join(runtime, 'conda-meta')
  await fs.mkdir(meta, { recursive: true })
  await fs.writeFile(path.join(meta, 'base.json'), JSON.stringify({ name: 'base', version: '1', build: 'fixture' }))
  const installFixturePackage = async () => {
    await fs.mkdir(distInfo, { recursive: true })
    await fs.writeFile(path.join(distInfo, 'METADATA'), 'Metadata-Version: 2.1\nName: Example_Package\nVersion: 1.2.3\n')
  }
  const events = []
  const kernel = {
    homedir: root,
    path: (...parts) => {
      const resolved = path.resolve(root, ...parts)
      if (process.platform === 'win32' && resolved === path.join(runtime, 'python.exe')) return python
      return resolved
    },
    proto: { init: async () => events.push('init') },
    shell: { reset: () => events.push('reset') },
  }
  const bin = new Bin(kernel)
  kernel.bin = bin
  bin.installed = {}
  bin.mod = { registry: { installed: async () => true } }
  return { root, runtime, python, sitePackages, meta, distInfo, installFixturePackage, bin, events }
}

test('real refresh and check detect managed pip names, pins, and removals', needsPython, async (t) => {
  const { bin, distInfo, installFixturePackage } = await fixture(t)
  await installFixturePackage()
  await bin.refreshInstalled()
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package' }), true)
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package[extra]' }), false)
  assert.equal(await bin.check_installed({ type: 'pip', name: 'EXAMPLE.PACKAGE==1.2.3' }), true)
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package==9.0' }), false)
  assert.equal(await bin.check_installed({ type: 'pip', name: ['example-package>=1.2', 'EXAMPLE.PACKAGE==1.2.3'] }), true)
  assert.equal(await bin.check_installed({ type: 'pip', name: ['example-package', 'absent-package'] }), false)
  assert.equal(await bin.check_installed({ type: 'pip', name: 'absent-package; sys_platform == \"pinokio-impossible\"' }), true)
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package @ https://example.invalid/example.whl' }), false)
  await fs.writeFile(path.join(distInfo, 'direct_url.json'), JSON.stringify({ url: 'https://example.invalid/example.whl', archive_info: {} }))
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package @ https://example.invalid/example.whl' }), true)
  assert.equal(await bin.check_installed({ type: 'pip', name: 'git+https://example.invalid/repo.git' }), false)
  await fs.rm(distInfo, { recursive: true })
  await bin.refreshInstalled()
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package' }), false)
})

test('real installer checks pip after success and continues to the next requirement', needsPython, async (t) => {
  const { bin, meta, events, installFixturePackage } = await fixture(t)
  const quote = process.platform === 'win32' ? '"' : "'"
  const pipInstall = `pip install ${quote}example-package>=1.2${quote} `
  bin.exec = async ({ message }) => {
    events.push(message)
    if (message === pipInstall) {
      await installFixturePackage()
    } else if (message === 'conda install later -y ') {
      await fs.writeFile(path.join(meta, 'later.json'), JSON.stringify({ name: 'later', version: '1', build: 'fixture' }))
    } else {
      throw new Error(`unexpected command: ${message}`)
    }
    return { response: '', error: '' }
  }
  await bin.refreshInstalled()
  await bin.install({ id: 'fixture', params: [
    { type: 'pip', name: 'example-package>=1.2' },
    { type: 'conda', name: 'later' },
  ] }, () => {})
  assert.deepEqual(events, [pipInstall, 'conda install later -y ', 'init', 'reset'])
})


test('an interpreter error leaves the requirement unresolved', { skip: !hasPython || (process.platform === 'win32' && 'fixture uses a shell-based fake Python') }, async (t) => {
  const { bin, runtime } = await fixture(t)
  const python = path.join(runtime, 'bin', 'python')
  await fs.unlink(python)
  await fs.writeFile(python, '#!/bin/sh\necho simulated Python failure >&2\nexit 1\n', { mode: 0o755 })
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package' }), false)
})


test('a managed Python missing pip leaves the requirement unresolved', needsPython, async (t) => {
  const { bin, sitePackages } = await fixture(t)
  await fs.rm(path.join(sitePackages, 'pip'), { recursive: true, force: true })
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package' }), false)
})

test('an absent managed Python reports a missing requirement before bootstrap', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-no-python-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bin = new Bin({ path: (...parts) => path.resolve(root, ...parts) })
  assert.equal(await bin.check_installed({ type: 'pip', name: 'example-package' }), false)
})


test('local wheel installs once in managed Python and allows a later requirement', needsPython, async (t) => {
  const { root, runtime, python, meta, bin, events } = await fixture(t)
  const wheelDir = path.join(root, 'local wheels')
  await fs.mkdir(wheelDir)
  const wheelScript = `
import os, sys, zipfile
filename = os.path.join(sys.argv[1], 'pinokio_fixture_pkg-1.2.3-py3-none-any.whl')
files = {
  'pinokio_fixture_pkg/__init__.py': '',
  'pinokio_fixture_pkg-1.2.3.dist-info/METADATA': 'Metadata-Version: 2.1\\nName: pinokio-fixture-pkg\\nVersion: 1.2.3\\n',
  'pinokio_fixture_pkg-1.2.3.dist-info/WHEEL': 'Wheel-Version: 1.0\\nGenerator: Pinokio-test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n',
}
record = 'pinokio_fixture_pkg-1.2.3.dist-info/RECORD'
files[record] = ''.join(name + ',,\\n' for name in list(files) + [record])
with zipfile.ZipFile(filename, 'w') as archive:
  for name, content in files.items():
    archive.writestr(name, content)
`
  execFileSync(python, ['-I', '-c', wheelScript, wheelDir], { stdio: 'pipe' })
  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
  const venvBin = path.join(runtime, process.platform === 'win32' ? 'Scripts' : 'bin')
  const env = {
    ...process.env,
    PATH: `${venvBin}${path.delimiter}${process.env.PATH || ''}`,
    PIP_NO_INDEX: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PIP_NO_INPUT: '1',
  }
  bin.exec = async ({ message }) => {
    events.push(message)
    if (message.startsWith('pip install ')) {
      // cmd /s /c needs a raw, wrapped command line; Node's normal argv
      // escaping would otherwise pass the inner quotes to pip literally.
      const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', `"${message}"`] : ['-c', message]
      execFileSync(shell, shellArgs, {
        cwd: root, env, stdio: 'pipe', timeout: 30000,
        windowsVerbatimArguments: process.platform === 'win32',
      })
    } else if (message === 'conda install later -y ') {
      await fs.writeFile(path.join(meta, 'later.json'), JSON.stringify({ name: 'later', version: '1', build: 'fixture' }))
    } else {
      throw new Error(`unexpected command: ${message}`)
    }
    return { response: '', error: '' }
  }
  const quote = process.platform === 'win32' ? '"' : "'"
  await bin.refreshInstalled()
  await bin.install({ id: 'local-wheel', params: [
    { type: 'pip', name: 'pinokio-fixture-pkg>=1.2', args: `--no-index --no-deps --find-links ${quote}${wheelDir}${quote}` },
    { type: 'conda', name: 'later' },
  ] }, () => {})
  assert.equal(events.filter((event) => event.startsWith('pip install ')).length, 1)
  assert.equal(await bin.check_installed({ type: 'pip', name: 'pinokio-fixture-pkg==1.2.3' }), true)
  assert.ok(events.includes('conda install later -y '))
})


test('typed Conda requirements work with no dependency list and grouped names', async () => {
  const bin = new Bin({})
  bin.installed = { conda: new Set(['alpha', 'beta']) }
  assert.equal(await bin.check_installed({ type: 'conda', name: 'alpha' }), true)
  assert.equal(await bin.check_installed({ type: 'conda', name: ['alpha', 'beta'] }), true)
  assert.equal(await bin.check_installed({ type: 'conda', name: ['alpha', 'missing'] }), false)
  assert.equal(await bin.check_installed({ type: 'conda', name: 'alpha' }, ['missing']), false)
})


test('default pip commands quote only simple requirement specifiers for each platform', async () => {
  for (const platform of ['darwin', 'win32']) {
    const bin = new Bin({})
    bin.platform = platform
    const messages = []
    bin.exec = async ({ message }) => { messages.push(message) }
    const run = (requirement) => bin.tryInstall('test', requirement, 0, 1, 1, () => {})
    const quote = platform === 'win32' ? '"' : "'"
    await run({ type: 'pip', name: 'example>=1.2,<2' })
    await run({ type: 'pip', name: ['first>=1', 'second==2'] })
    await run({ type: 'pip', name: 'package --no-deps' })
    await run({ type: 'pip', name: 'git+https://example.invalid/repo.git' })
    await run({ type: 'pip', name: 'example>=1', install: 'custom installer' })
    assert.deepEqual(messages, [
      `pip install ${quote}example>=1.2,<2${quote} `,
      `pip install ${quote}first>=1${quote} ${quote}second==2${quote} `,
      'pip install package --no-deps ',
      'pip install git+https://example.invalid/repo.git ',
      'custom installer',
    ])
  }
})

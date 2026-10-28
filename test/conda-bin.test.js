const assert = require('node:assert/strict')
const childProcess = require('node:child_process')
const fsModule = require('node:fs')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

let Bin
let Conda
const {
  CONDA_PIN_VERSION,
  PYTHON_INSTALL_SPEC,
  WINDOWS_PYTHON_SSL_FIX_SPEC,
  isExpectedCondaPinned,
  isExpectedPythonPinned,
  TLS_PACKAGE_SPECS,
  PIP_MIN_VERSION,
  PIP_WHEEL,
  PIP_SEED_SCRIPT,
} = require('../kernel/bin/conda-pins')

test.beforeEach(t => {
  const realExecFile = childProcess.execFile.bind(childProcess)
  t.mock.method(childProcess, 'execFile', (binary, args, options, done) => {
    if (args[0] !== '-I') return realExecFile(binary, args, options, done)
    const prefix = path.basename(binary) === 'python.exe' ? path.dirname(binary) : path.dirname(path.dirname(binary))
    if (args.includes(PIP_SEED_SCRIPT)) {
      const marker = path.join(prefix, 'test-pip-seed')
      const operation = args.includes('--check') ? fs.readFile(marker, 'utf8') : fs.writeFile(marker, 'ready')
      operation.then(() => done(null, ''), error => done(error, '', error.message))
      return
    }
    assert.deepEqual(args, ['-I', '-m', 'pip', '--version'])
    fs.readFile(path.join(prefix, 'test-pip-version'), 'utf8').then(
      version => done(null, `pip ${version.trim()} from ${prefix} (python 3.10)`), error => done(error, '')
    )
  })
  for (const file of ['../kernel/bin/conda-meta', '../kernel/bin/conda', '../kernel/bin']) {
    delete require.cache[require.resolve(file)]
  }
  Bin = require('../kernel/bin')
  Conda = require('../kernel/bin/conda')
})

async function pathExists(target) {
  return fs.access(target).then(() => true).catch(() => false)
}

function createKernel(root, platform = 'win32') {
  return {
    arch: 'x64',
    homedir: root,
    platform,
    path: (...parts) => path.join(root, ...parts),
    exists: async (...parts) => pathExists(path.join(root, ...parts)),
    bin: {
      correct_conda: true,
      installed: {},
      path: (...parts) => path.join(root, 'bin', ...parts),
      exists: async (target) => pathExists(path.join(root, 'bin', target)),
    },
  }
}

async function writeCondaMeta(root, name, version, build = 'py_0') {
  const metaDir = path.join(root, 'bin', 'miniforge', 'conda-meta')
  await fs.mkdir(metaDir, { recursive: true })
  await fs.writeFile(
    path.join(metaDir, `${name}-${version}.json`),
    JSON.stringify({ name, version, build_string: build, channel: 'conda-forge' })
  )
}

async function writeHealthyCondaMeta(root, platform = 'win32', condaVersion = CONDA_PIN_VERSION) {
  await writeCondaMeta(root, 'conda', condaVersion, 'py310')
  await writeCondaMeta(root, 'conda-libmamba-solver', '25.4.0', 'pyhd3eb1b0_0')
  await writeCondaMeta(root, 'python', '3.10.20', platform === 'win32' ? 'h4de0772_1_cpython' : 'cpython')
  for (const name of ['ca-certificates', 'certifi']) {
    await writeCondaMeta(root, name, '2026.10.19')
  }
  await fs.writeFile(path.join(root, 'bin/miniforge/test-pip-version'), PIP_MIN_VERSION)
  await fs.writeFile(path.join(root, 'bin/miniforge/test-pip-seed'), 'ready')
}

async function writeFakeManagedConda(root, platform = 'win32') {
  const condaPath = platform === 'win32'
    ? path.join(root, 'bin', 'miniforge', 'Scripts', 'conda.exe')
    : path.join(root, 'bin', 'miniforge', 'bin', 'conda')
  await fs.mkdir(path.dirname(condaPath), { recursive: true })
  await fs.copyFile(process.execPath, condaPath)
  await fs.chmod(condaPath, 0o755)
  return condaPath
}

async function createCondaRoot(root, name) {
  const condaRoot = path.join(root, 'bin', name)
  await fs.mkdir(path.join(condaRoot, 'Scripts'), { recursive: true })
  await fs.writeFile(path.join(condaRoot, 'Scripts', 'conda.exe'), 'fake conda\n')
  return condaRoot
}

async function createMiniforge(root) {
  return createCondaRoot(root, 'miniforge')
}

async function createLegacyMiniconda(root) {
  return createCondaRoot(root, 'miniconda')
}

function restoreEnv(name, value) {
  if (typeof value === 'undefined') {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

function createConda(kernel) {
  const conda = new Conda()
  conda.kernel = kernel
  conda.verifyInstaller = async () => {} // Installer lifecycle tests mock the download.
  conda.cachePipWheel = async () => kernel.bin.path(PIP_WHEEL.filename)
  return conda
}

function createBin(root, platform = 'win32') {
  const kernel = {
    homedir: root,
    platform,
    path: (...parts) => path.join(root, ...parts),
  }
  const bin = new Bin(kernel)
  bin.platform = platform
  bin.installed = {}
  kernel.bin = bin
  return bin
}

test('managed Conda subprocesses ignore external Python packages', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-python-env-'))
  const platform = process.platform === 'win32' ? 'win32' : process.platform
  const miniforge = path.join(root, 'bin', 'miniforge')
  const versionCapture = path.join(root, 'version-env.json')
  const listCapture = path.join(root, 'list-env.json')
  const oldCapturePath = process.env.PINOKIO_TEST_ENV_CAPTURE
  const oldNoUserSite = process.env.PYTHONNOUSERSITE
  const oldPythonPath = process.env.PYTHONPATH

  await writeFakeManagedConda(root, platform)
  const condaMetaPath = require.resolve('../kernel/bin/conda-meta')
  const realExecFile = childProcess.execFile.bind(childProcess)
  delete require.cache[condaMetaPath]
  t.mock.method(childProcess, 'execFile', (_binary, _args, options, done) => {
    return realExecFile(process.execPath, [
      '-e',
      `require('node:fs').writeFileSync(process.env.PINOKIO_TEST_ENV_CAPTURE, JSON.stringify({
        pythonNoUserSite: process.env.PYTHONNOUSERSITE,
        pythonPath: process.env.PYTHONPATH || null
      }))`,
    ], options, done)
  })
  t.after(() => {
    delete require.cache[condaMetaPath]
  })
  const { buildCondaListFromMeta, managedCondaRuns } = require('../kernel/bin/conda-meta')

  process.env.PYTHONNOUSERSITE = '0'
  process.env.PYTHONPATH = 'external-packages'
  try {
    process.env.PINOKIO_TEST_ENV_CAPTURE = versionCapture
    assert.equal(await managedCondaRuns(miniforge, platform), true)
    assert.deepEqual(JSON.parse(await fs.readFile(versionCapture, 'utf8')), {
      pythonNoUserSite: '1',
      pythonPath: null,
    })

    process.env.PINOKIO_TEST_ENV_CAPTURE = listCapture
    await buildCondaListFromMeta(miniforge, true)
    assert.deepEqual(JSON.parse(await fs.readFile(listCapture, 'utf8')), {
      pythonNoUserSite: '1',
      pythonPath: null,
    })
  } finally {
    restoreEnv('PINOKIO_TEST_ENV_CAPTURE', oldCapturePath)
    restoreEnv('PYTHONNOUSERSITE', oldNoUserSite)
    restoreEnv('PYTHONPATH', oldPythonPath)
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Conda uses Miniforge assets and writes conda-forge-only config', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-miniforge-config-'))
  const conda = createConda(createKernel(root))

  assert.equal(
    conda.urls.win32.x64,
    'https://github.com/conda-forge/miniforge/releases/download/26.3.2-3/Miniforge3-Windows-x86_64.exe'
  )

  await conda.init()
  const condarc = await fs.readFile(path.join(root, 'condarc'), 'utf8')

  assert.match(condarc, /^channels:\n  - conda-forge\n/m)
  assert.match(condarc, /  - python=3\.10\.20\n/)
  assert.match(condarc, /bin\/miniforge\/envs/)
  assert.doesNotMatch(condarc, /bin\/miniconda\/envs/)
  assert.doesNotMatch(condarc, /\bdefaults\b/)
  assert.doesNotMatch(condarc, /auto_accept_tos/)
  assert.equal(await pathExists(path.join(root, 'bin', 'miniforge')), false)
})

test('Conda pins the managed Conda and Python versions consistently', async () => {
  assert.equal(CONDA_PIN_VERSION, '26.7.0')
  assert.equal(PYTHON_INSTALL_SPEC, 'python=3.10.20')
  assert.equal(WINDOWS_PYTHON_SSL_FIX_SPEC, 'python=3.10.20=*_1_cpython')

  assert.equal(isExpectedCondaPinned('26.7.0'), true)
  assert.equal(isExpectedCondaPinned('26.5.3'), false)
  assert.equal(isExpectedCondaPinned('26.3.2'), false)

  assert.equal(isExpectedPythonPinned('darwin', '3.10.20', 'cpython'), true)
  assert.equal(isExpectedPythonPinned('linux', '3.10.20', 'cpython'), true)
  assert.equal(isExpectedPythonPinned('darwin', '3.10.21', 'cpython'), false)
  assert.equal(isExpectedPythonPinned('darwin', '3.11.0', 'cpython'), false)
  assert.equal(isExpectedPythonPinned('win32', '3.10.20', 'h4de0772_0_cpython'), false)
  assert.equal(isExpectedPythonPinned('win32', '3.10.20', 'h4de0772_1_cpython'), true)
})

test('Conda init writes the current Conda pin into an existing runtime', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-pin-init-'))
  await createMiniforge(root)
  await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })

  await createConda(createKernel(root, 'darwin')).init()

  assert.equal(
    await fs.readFile(path.join(root, 'bin', 'miniforge', 'conda-meta', 'pinned'), 'utf8'),
    ['conda ==26.7.0', ...TLS_PACKAGE_SPECS].join('\n')
  )
})

test('Conda init leaves Windows OpenSSL activation hooks untouched', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-hooks-untouched-'))
  const hookRoot = path.join(root, 'bin', 'miniforge', 'etc', 'conda')
  const hookFiles = [
    path.join('activate.d', 'openssl_activate-win.bat'),
    path.join('activate.d', 'openssl_activate-win.ps1'),
    path.join('activate.d', 'openssl_activate-win.sh'),
    path.join('deactivate.d', 'openssl_deactivate-win.bat'),
    path.join('deactivate.d', 'openssl_deactivate-win.ps1'),
    path.join('deactivate.d', 'openssl_deactivate-win.sh'),
  ]
  await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })
  for (const relativePath of hookFiles) {
    const hookPath = path.join(hookRoot, relativePath)
    await fs.mkdir(path.dirname(hookPath), { recursive: true })
    await fs.writeFile(hookPath, `upstream ${relativePath}\n`)
  }

  await createConda(createKernel(root, 'win32')).init()

  for (const relativePath of hookFiles) {
    assert.equal(
      await fs.readFile(path.join(hookRoot, relativePath), 'utf8'),
      `upstream ${relativePath}\n`
    )
  }
})

test('Conda install requests the Python 3.10.20 pin on macOS/Linux', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-python-pin-darwin-'))
  const kernel = createKernel(root, 'darwin')
  const calls = []

  kernel.bin.mods = []
  kernel.bin.download = async () => {}
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async (payload) => {
    calls.push(payload)
    if (payload && payload.conda && payload.conda.skip) {
      await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })
    }
  }

  await createConda(kernel)._install({ dependencies: [] }, () => {})

  assert.equal(await pathExists(path.join(root, 'bin', 'miniconda')), true)
  const condaInstall = calls.find((call) => Array.isArray(call.message))
  assert.ok(condaInstall)
  assert.deepEqual(condaInstall.message[2], { _: ['python', '-I', '-m', 'pip', '--isolated', 'install', '--no-index', PIP_WHEEL.filename] })
  assert.equal(
    condaInstall.message[1],
    'conda install -y --override-channels -c conda-forge "conda=26.7.0" "python=3.10.20" "conda-libmamba-solver>=25.4.0" "ca-certificates>=2026.10.19" "certifi>=2026.10.19"'
  )
  assert.equal(
    await fs.readFile(path.join(root, 'bin', 'miniforge', 'conda-meta', 'pinned'), 'utf8'),
    ['conda ==26.7.0', ...TLS_PACKAGE_SPECS].join('\n')
  )
})

test('Conda install keeps the Windows Python 3.10.20 SSL-fixed build pin', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-python-pin-win32-'))
  const kernel = createKernel(root, 'win32')
  const calls = []

  kernel.bin.mods = []
  kernel.bin.download = async () => {}
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async (payload) => {
    calls.push(payload)
    if (payload && payload.conda && payload.conda.skip) {
      const miniforge = path.join(root, 'bin', 'miniforge')
      await fs.mkdir(path.join(miniforge, 'conda-meta'), { recursive: true })
      await fs.writeFile(path.join(miniforge, 'python.exe'), 'fake python\n')
    }
  }

  await createConda(kernel)._install({ dependencies: [] }, () => {})

  assert.equal(await pathExists(path.join(root, 'bin', 'miniconda')), true)
  const condaInstall = calls.find((call) => Array.isArray(call.message))
  assert.ok(condaInstall)
  assert.equal(
    condaInstall.message[1],
    'conda install -y --override-channels -c conda-forge "conda=26.7.0" "python=3.10.20=*_1_cpython" "conda-libmamba-solver>=25.4.0" "ca-certificates>=2026.10.19" "certifi>=2026.10.19"'
  )
})

test('Conda install replaces the stale runtime and rebuilds declared Conda modules', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-full-reset-'))
  const staleRoot = await createMiniforge(root)
  const staleMarker = path.join(staleRoot, 'stale-runtime.txt')
  await fs.writeFile(staleMarker, 'remove me\n')
  const kernel = createKernel(root, 'darwin')
  const calls = []

  kernel.bin.mods = [
    { name: 'uv', mod: { cmd: () => 'uv=0.11.23' } },
    { name: 'node', mod: { cmd: () => 'nodejs=22.21.1 pnpm' } },
  ]
  kernel.bin.download = async () => {}
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async (payload) => {
    calls.push(payload)
    if (payload && payload.conda && payload.conda.skip) {
      await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })
    }
  }

  await createConda(kernel)._install({ dependencies: ['uv', 'node'] }, () => {})

  assert.equal(await pathExists(staleMarker), false)
  const condaInstall = calls.find((call) => Array.isArray(call.message))
  assert.ok(condaInstall)
  assert.equal(
    condaInstall.message[1],
    'conda install -y --override-channels -c conda-forge "conda=26.7.0" "python=3.10.20" "conda-libmamba-solver>=25.4.0" "ca-certificates>=2026.10.19" "certifi>=2026.10.19" uv=0.11.23 nodejs=22.21.1 pnpm'
  )
})

test('Conda 26.5.3 triggers replacement even when certificates and pip are current', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-version-update-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const securityReady of [false, true]) {
      const dir = path.join(root, platform, String(securityReady))
      await writeHealthyCondaMeta(dir, platform, '26.5.3')
      await writeFakeManagedConda(dir, platform)
      if (!securityReady) {
        for (const name of ['ca-certificates', 'certifi']) {
          await fs.rm(path.join(dir, 'bin/miniforge/conda-meta', `${name}-2026.10.19.json`))
          await writeCondaMeta(dir, name, '2026.7.22')
        }
        await fs.writeFile(path.join(dir, 'bin/miniforge/test-pip-version'), '26.2.1')
        await fs.rm(path.join(dir, 'bin/miniforge/test-pip-seed'))
      }
      const trash = path.join(dir, 'bin/miniforge/Library/bin/libcrypto-3-x64.dll.c~.conda_trash')
      await fs.mkdir(path.dirname(trash), { recursive: true })
      await fs.writeFile(trash, 'stale trash')
      const appFile = path.join(dir, 'api/demo/env/keep.txt')
      await fs.mkdir(path.dirname(appFile), { recursive: true })
      await fs.writeFile(appFile, 'existing app venv')
      const bin = createBin(dir, platform)
      await bin.tryList()
      assert.equal(bin.correct_conda, false)

      const kernel = createKernel(dir, platform)
      kernel.bin.mods = []
      let downloads = 0
      kernel.bin.download = async () => { downloads++ }
      kernel.bin.rm = async () => {}
      const calls = []
      kernel.bin.exec = async payload => {
        calls.push(payload)
        if (payload.conda?.skip) {
          assert.equal(await pathExists(trash), false, 'replacement removes old runtime and trash')
          assert.equal(await pathExists(path.join(dir, 'bin/miniforge/conda-meta')), false)
          await fs.mkdir(path.join(dir, 'bin/miniforge/conda-meta'), { recursive: true })
          await writeFakeManagedConda(dir, platform)
          if (platform === 'win32') await fs.writeFile(path.join(dir, 'bin/miniforge/python.exe'), 'fake python\n')
        } else {
          assert.match(payload.message[1], /"conda=26\.7\.0"/)
          assert.deepEqual(payload.message[2], { _: ['python', '-I', '-m', 'pip', '--isolated', 'install', '--no-index', PIP_WHEEL.filename] })
          await writeHealthyCondaMeta(dir, platform)
        }
        return {}
      }
      const conda = createConda(kernel)
      await conda.install({ dependencies: [] }, () => {})
      assert.equal(await conda.check(), true)
      await bin.tryList()
      assert.equal(bin.correct_conda, true)
      assert.equal(await fs.readFile(appFile, 'utf8'), 'existing app venv')
      assert.equal(await pathExists(trash), false)
      assert.equal(downloads, 1)
      assert.equal(calls.length, 2, 'installer and bootstrap run once')
      await conda.install({ dependencies: [] }, () => {})
      assert.equal(downloads, 1, 'the updated runtime is not reinstalled on a retry')
      assert.equal(calls.length, 2)
    }
  }
})

test('Conda replacement stops a running managed Caddy without restoring it', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-caddy-lifecycle-'))
  await createMiniforge(root)
  const kernel = createKernel(root, 'win32')
  const events = []
  let caddyRunning = true
  let condaInstall

  const caddy = {
    cmd: () => 'caddy=2.9.1',
    running: async () => caddyRunning,
    stop: async () => {
      events.push('caddy-stop')
      caddyRunning = false
    },
  }
  kernel.bin.installed.conda = new Set(['caddy'])
  kernel.bin.mod = { caddy }
  kernel.bin.mods = [{ name: 'caddy', mod: caddy }]
  kernel.bin.download = async () => events.push('download')
  kernel.bin.rm = async () => events.push('installer-cleanup')
  kernel.bin.exec = async (payload) => {
    if (payload && payload.conda && payload.conda.skip) {
      events.push('bootstrap')
      const miniforge = path.join(root, 'bin', 'miniforge')
      await fs.mkdir(path.join(miniforge, 'conda-meta'), { recursive: true })
      await fs.writeFile(path.join(miniforge, 'python.exe'), 'fake python\n')
      return
    }
    events.push('conda-install')
    condaInstall = payload
  }

  const conda = createConda(kernel)
  const removeInstallPath = conda.removeInstallPath.bind(conda)
  conda.removeInstallPath = async (target) => {
    assert.equal(caddyRunning, false)
    events.push('remove-miniforge')
    await removeInstallPath(target)
  }

  await conda._install({ dependencies: [] }, () => {})

  assert.ok(events.indexOf('caddy-stop') < events.indexOf('remove-miniforge'))
  assert.ok(events.indexOf('remove-miniforge') < events.indexOf('bootstrap'))
  assert.doesNotMatch(condaInstall.message[1], /caddy=/)
  assert.equal(caddyRunning, false)
})

test('Conda replacement waits for Anywhere shutdown before deleting either runtime', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-anywhere-stop-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const miniforge = await createMiniforge(root)
  const miniconda = await createLegacyMiniconda(root)
  const kernel = createKernel(root, 'win32')
  let finishStop
  let enteredStop
  const stopping = new Promise(resolve => { enteredStop = resolve })
  const stopped = new Promise(resolve => { finishStop = resolve })
  kernel.anywhere = { stop: async () => { enteredStop(); await stopped } }
  kernel.bin.mods = []
  kernel.bin.download = async () => {}
  kernel.bin.rm = async () => {}
  let bootstrapped = false
  kernel.bin.exec = async payload => {
    if (payload.conda?.skip) {
      bootstrapped = true
      assert.equal(await pathExists(miniforge), false)
      assert.equal(await pathExists(miniconda), false)
      await fs.mkdir(path.join(miniforge, 'conda-meta'), { recursive: true })
      await fs.writeFile(path.join(miniforge, 'python.exe'), 'fake python\n')
    }
  }

  const conda = createConda(kernel)
  const installing = conda._install({ dependencies: [] }, () => {})
  try {
    await stopping
    await new Promise(setImmediate)
    assert.equal(await pathExists(path.join(miniforge, 'Scripts/conda.exe')), true)
    assert.equal(await pathExists(path.join(miniconda, 'Scripts/conda.exe')), true)
    assert.equal(bootstrapped, false)
  } finally {
    finishStop()
    await installing
  }
  assert.equal(bootstrapped, true)
})

test('Conda replacement preserves both runtimes when Anywhere shutdown fails', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-anywhere-failure-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const miniforge = await createMiniforge(root)
  const miniconda = await createLegacyMiniconda(root)
  const kernel = createKernel(root, 'win32')
  const failure = new Error('tailscaled did not stop')
  kernel.anywhere = { stop: async () => { throw failure } }
  kernel.bin.download = async () => {}
  kernel.bin.exec = async () => assert.fail('installer must not run after shutdown failure')
  const conda = createConda(kernel)
  conda.removeInstallPath = async () => assert.fail('runtime deletion must not start after shutdown failure')

  await assert.rejects(conda._install({ dependencies: [] }, () => {}), error => error === failure)

  assert.equal(await fs.readFile(path.join(miniforge, 'Scripts/conda.exe'), 'utf8'), 'fake conda\n')
  assert.equal(await fs.readFile(path.join(miniconda, 'Scripts/conda.exe'), 'utf8'), 'fake conda\n')
})

test('Conda install replaces legacy miniconda with a compatibility alias to miniforge', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-miniforge-alias-'))
  const legacy = await createLegacyMiniconda(root)
  await fs.writeFile(path.join(legacy, 'legacy.txt'), 'old runtime\n')
  const kernel = createKernel(root, 'darwin')

  kernel.bin.mods = []
  kernel.bin.download = async () => {}
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async (payload) => {
    if (payload && payload.conda && payload.conda.skip) {
      await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })
    }
  }

  await createConda(kernel)._install({ dependencies: [] }, () => {})

  const miniforge = path.join(root, 'bin', 'miniforge')
  const miniconda = path.join(root, 'bin', 'miniconda')
  assert.equal(await pathExists(path.join(miniconda, 'legacy.txt')), false)
  assert.equal(await fs.realpath(miniconda), await fs.realpath(miniforge))
})

test('Conda install removes legacy miniconda symlinks without deleting their target', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-legacy-symlink-'))
  const external = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-external-'))
  await fs.writeFile(path.join(external, 'keep.txt'), 'do not delete\n')
  await fs.mkdir(path.join(root, 'bin'), { recursive: true })
  await fs.symlink(external, path.join(root, 'bin', 'miniconda'), 'dir')
  const kernel = createKernel(root, 'darwin')

  kernel.bin.mods = []
  kernel.bin.download = async () => {}
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async (payload) => {
    if (payload && payload.conda && payload.conda.skip) {
      await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })
    }
  }

  await createConda(kernel)._install({ dependencies: [] }, () => {})

  assert.equal(await pathExists(path.join(external, 'keep.txt')), true)
  assert.equal(await fs.realpath(path.join(root, 'bin', 'miniconda')), await fs.realpath(path.join(root, 'bin', 'miniforge')))
})

test('Conda installed stays false when metadata check already marked Conda invalid', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-metadata-invalid-'))
  await createMiniforge(root)
  const kernel = createKernel(root)
  kernel.bin.correct_conda = false

  assert.equal(await createConda(kernel).installed(), false)
})

test('Conda check rejects metadata-only Windows installs', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-smoke-missing-'))
  await writeHealthyCondaMeta(root, 'win32')

  assert.equal(await createConda(createKernel(root, 'win32')).check(), false)
})

test('Conda check rejects a runnable runtime with the previous Conda version', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-version-stale-'))
  await writeHealthyCondaMeta(root, 'win32', '26.3.2')
  await writeFakeManagedConda(root, 'win32')

  assert.equal(await createConda(createKernel(root, 'win32')).check(), false)
})

test('Conda check accepts a runnable managed Windows conda executable', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-smoke-runnable-'))
  await writeHealthyCondaMeta(root, 'win32')
  await writeFakeManagedConda(root, 'win32')

  assert.equal(await createConda(createKernel(root, 'win32')).check(), true)
})

test('Bin readiness rejects the previous Conda version and accepts the pinned version', async () => {
  const staleRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-bin-conda-version-stale-'))
  await writeHealthyCondaMeta(staleRoot, 'win32', '26.3.2')
  await writeFakeManagedConda(staleRoot, 'win32')
  const staleBin = createBin(staleRoot, 'win32')

  await staleBin.tryList()
  assert.equal(staleBin.correct_conda, false)

  const currentRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-bin-conda-version-current-'))
  await writeHealthyCondaMeta(currentRoot, 'win32')
  await writeFakeManagedConda(currentRoot, 'win32')
  const currentBin = createBin(currentRoot, 'win32')

  await currentBin.tryList()
  assert.equal(currentBin.correct_conda, true)
})

test('Conda install keeps the old runtime when the replacement installer download fails', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-download-fails-'))
  const miniforge = await createMiniforge(root)
  const oldRuntimeFile = path.join(miniforge, 'old-runtime.txt')
  await fs.writeFile(oldRuntimeFile, 'keep me\n')
  const kernel = createKernel(root)

  kernel.bin.download = async () => {
    throw new Error('download failed')
  }

  await assert.rejects(
    createConda(kernel)._install({ dependencies: [] }, () => {}),
    /download failed/
  )
  assert.equal(await pathExists(oldRuntimeFile), true)
})

test('Conda waits for runtime removal before starting the installer', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-removal-order-'))
  await createMiniforge(root)
  const kernel = createKernel(root, 'win32')
  const events = []
  const output = []
  let releaseRemoval
  let removalStarted
  const removalGate = new Promise((resolve) => { releaseRemoval = resolve })
  const removalStartedPromise = new Promise((resolve) => { removalStarted = resolve })

  kernel.bin.mods = []
  kernel.bin.download = async () => events.push('download')
  kernel.bin.rm = async () => events.push('installer-cleanup')
  kernel.bin.exec = async (payload) => {
    events.push(payload && payload.conda && payload.conda.skip ? 'installer' : 'conda-install')
    if (payload && payload.conda && payload.conda.skip) {
      await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })
      await fs.writeFile(path.join(root, 'bin', 'miniforge', 'python.exe'), 'fake python\n')
    }
  }

  const conda = createConda(kernel)
  const removeInstallPath = conda.removeInstallPath.bind(conda)
  conda.removeInstallPath = async (...args) => {
    events.push('remove-start')
    removalStarted()
    await removalGate
    await removeInstallPath(...args)
    events.push('remove-complete')
  }

  const installation = conda._install({ dependencies: [] }, (data) => {
    if (data && data.raw) output.push(data.raw)
  })
  await removalStartedPromise

  assert.deepEqual(events, ['download', 'remove-start'])
  assert.match(output.join(''), /removing existing Miniforge installation/)

  releaseRemoval()
  await installation

  assert.ok(events.indexOf('remove-complete') < events.indexOf('installer'))
  assert.match(output.join(''), /existing Miniforge installation removed/)
})

test('Conda install propagates bootstrap failure after replacing the runtime', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-bootstrap-fails-'))
  await createMiniforge(root)
  const kernel = createKernel(root, 'darwin')

  kernel.bin.mods = []
  kernel.bin.download = async () => {}
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async (payload) => {
    if (payload && payload.conda && payload.conda.skip) {
      await fs.mkdir(path.join(root, 'bin', 'miniforge', 'conda-meta'), { recursive: true })
      return
    }
    throw new Error('bootstrap failed')
  }

  await assert.rejects(
    createConda(kernel)._install({ dependencies: [] }, () => {}),
    /bootstrap failed/
  )
})

test('Conda install reports recovery details when the old runtime cannot be removed', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-runtime-locked-'))
  await createLegacyMiniconda(root)
  const kernel = createKernel(root)
  kernel.bin.download = async () => {}
  const conda = createConda(kernel)
  const originalRm = fsModule.promises.rm

  fsModule.promises.rm = async () => {
    const error = new Error('resource busy')
    error.code = 'EBUSY'
    throw error
  }

  try {
    const packets = []
    await assert.rejects(
      conda._install({ dependencies: [] }, (data, type) => packets.push({ data, type })),
      process.platform === 'win32' ? /__PINOKIO_BLOCKER__/ : /delete that folder manually/
    )
    if (process.platform === 'win32') {
      const blocked = packets.find((packet) => packet.type === 'path.remove.blocked')
      assert.equal(blocked && blocked.data && blocked.data.code, 'PINOKIO_PATH_REMOVE_BLOCKED')
    }
  } finally {
    fsModule.promises.rm = originalRm
  }
})


test('stale certificate packages trigger the existing Conda setup checks', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-certs-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeHealthyCondaMeta(root, 'darwin')
  await writeFakeManagedConda(root, 'darwin')
  for (const name of ['ca-certificates', 'certifi']) {
    await fs.rm(path.join(root, 'bin/miniforge/conda-meta', `${name}-2026.10.19.json`))
    await writeCondaMeta(root, name, '2026.4.22')
  }
  assert.equal(await createConda(createKernel(root, 'darwin')).check(), false)
  const bin = createBin(root, 'darwin')
  await bin.tryList()
  assert.equal(bin.correct_conda, false)
})

test('tampered Miniforge installers stop immediately and leave the runtime untouched', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-conda-hash-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await createMiniforge(root)
  const kernel = createKernel(root, 'darwin')
  let downloads = 0
  kernel.bin.download = async () => {
    downloads++
    await fs.writeFile(path.join(root, 'bin/installer.sh'), 'tampered')
  }
  kernel.bin.mod = { caddy: { running: () => assert.fail('must verify before stopping services') } }
  const conda = new Conda()
  conda.kernel = kernel
  conda.cachePipWheel = async () => kernel.bin.path(PIP_WHEEL.filename)
  await assert.rejects(conda.install({}, () => {}), /SHA-256 verification failed/)
  assert.equal(downloads, 1)
  assert.equal(await pathExists(path.join(root, 'bin/miniforge/Scripts/conda.exe')), true)
})

test('old or missing pip cannot pass readiness even with current CA packages', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-pip-ready-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeHealthyCondaMeta(root, 'darwin')
  await writeFakeManagedConda(root, 'darwin')
  for (const version of ['26.2.1', null]) {
    const pip = path.join(root, 'bin/miniforge/test-pip-version')
    if (version) await fs.writeFile(pip, version)
    else await fs.rm(pip)
    assert.equal(await createConda(createKernel(root, 'darwin')).check(), false)
    const bin = createBin(root, 'darwin')
    await bin.tryList()
    assert.equal(bin.correct_conda, false)
  }
})

test('certificate refresh preserves named environments and existing configuration', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-ca-refresh-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const platform of ['win32', 'darwin', 'linux']) {
    const dir = path.join(root, platform)
    await writeHealthyCondaMeta(dir, platform)
    await writeFakeManagedConda(dir, platform)
    for (const name of ['ca-certificates', 'certifi']) {
      await fs.rm(path.join(dir, 'bin/miniforge/conda-meta', `${name}-2026.10.19.json`))
    }
    await fs.writeFile(path.join(dir, 'bin/miniforge/test-pip-version'), '23.0.1')
    const marker = path.join(dir, 'bin/miniforge/envs/app/keep')
    await fs.mkdir(path.dirname(marker), { recursive: true })
    await fs.writeFile(marker, 'existing app')
    const config = 'CONDA_SSL_VERIFY=private CA.pem\nPIP_CONFIG_FILE=pip.conf\n'
    await fs.writeFile(path.join(dir, 'ENVIRONMENT'), config)
    const kernel = createKernel(dir, platform)
    const calls = []
    kernel.bin.download = async () => assert.fail('must not replace a working runtime')
    kernel.bin.exec = async payload => {
      calls.push(payload)
      await writeHealthyCondaMeta(dir, platform)
      return {}
    }
    await createConda(kernel).install({}, () => {})
    assert.equal(await fs.readFile(marker, 'utf8'), 'existing app')
    assert.equal(await fs.readFile(path.join(dir, 'ENVIRONMENT'), 'utf8'), config)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].env, undefined)
    assert.equal(calls[0]['-env'], undefined)
    const python = platform === 'win32' ? WINDOWS_PYTHON_SSL_FIX_SPEC : PYTHON_INSTALL_SPEC
    assert.deepEqual(calls[0].message, [
      `conda install -y --override-channels -c conda-forge "${python}" "conda-libmamba-solver>=25.4.0" ${TLS_PACKAGE_SPECS.map(spec => `"${spec}"`).join(' ')}`,
    ])
  }
})

test('a missing or old solver is repaired in place when TLS and pip are already current', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-solver-repair-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const version of [null, '24.9.0', '25.3.0']) {
      const dir = path.join(root, platform, String(version))
      await writeHealthyCondaMeta(dir, platform)
      await writeFakeManagedConda(dir, platform)
      await fs.rm(path.join(dir, 'bin/miniforge/conda-meta/conda-libmamba-solver-25.4.0.json'))
      if (version) await writeCondaMeta(dir, 'conda-libmamba-solver', version)
      const marker = path.join(dir, 'bin/miniforge/envs/app/keep')
      await fs.mkdir(path.dirname(marker), { recursive: true })
      await fs.writeFile(marker, 'existing app')
      const kernel = createKernel(dir, platform)
      let installs = 0
      kernel.bin.download = async () => assert.fail('must not replace the runtime')
      kernel.bin.exec = async ({ message }) => {
        installs++
        assert.match(message[0], /conda install -y --solver classic /)
        assert.match(message[0], /"conda-libmamba-solver>=25\.4\.0"/)
        if (version) await fs.rm(path.join(dir, `bin/miniforge/conda-meta/conda-libmamba-solver-${version}.json`))
        await writeHealthyCondaMeta(dir, platform)
        return {}
      }
      const conda = createConda(kernel)
      assert.equal(await conda.check(), false)
      await conda.install({}, () => {})
      assert.equal(await conda.check(), true)
      await conda.install({}, () => {})
      assert.equal(installs, 1, 'a retry uses the repaired solver')
      assert.equal(await fs.readFile(marker, 'utf8'), 'existing app')
    }
  }
})

test('in-place repair checks pip after Conda changes it and never downgrades newer pip', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-pip-refresh-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const [before, after] of [['27.0', '27.0'], ['27.0', '23.0.1'], ['23.0.1', '23.0.1'], ['23.0.1', '27.0']]) {
      const dir = path.join(root, platform, before, after)
      await writeHealthyCondaMeta(dir, platform)
      await writeFakeManagedConda(dir, platform)
      // Force a repair independently of the starting pip version.
      await fs.rm(path.join(dir, 'bin/miniforge/conda-meta/conda-libmamba-solver-25.4.0.json'))
      const version = path.join(dir, 'bin/miniforge/test-pip-version')
      await fs.writeFile(version, before)
      const marker = path.join(dir, 'bin/miniforge/envs/app/keep')
      await fs.mkdir(path.dirname(marker), { recursive: true })
      await fs.writeFile(marker, 'existing app')
      const kernel = createKernel(dir, platform)
      let pipInstalls = 0
      kernel.bin.download = async () => assert.fail('must not replace the runtime')
      kernel.bin.exec = async ({ message }) => {
        if (Array.isArray(message)) {
          assert.equal(message.length, 1, 'Conda repair must not include an unconditional pip install')
          await writeHealthyCondaMeta(dir, platform)
          await fs.writeFile(version, after)
        } else {
          pipInstalls++
          assert.deepEqual(message, { _: ['python', '-I', '-m', 'pip', '--isolated', 'install', '--no-index', PIP_WHEEL.filename] })
          await fs.writeFile(version, PIP_MIN_VERSION)
        }
        return {}
      }
      await createConda(kernel).install({}, () => {})
      assert.equal(pipInstalls, after === '27.0' ? 0 : 1)
      assert.equal(await fs.readFile(version, 'utf8'), after === '27.0' ? '27.0' : PIP_MIN_VERSION)
      assert.equal(await fs.readFile(marker, 'utf8'), 'existing app')
    }
  }
})

test('old or missing pip is repaired without a Conda transaction when solver and certificates are current', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-pip-only-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const version of ['23.0.1', null]) {
      const dir = path.join(root, platform, String(version))
      await writeHealthyCondaMeta(dir, platform)
      await writeFakeManagedConda(dir, platform)
      const pip = path.join(dir, 'bin/miniforge/test-pip-version')
      if (version) await fs.writeFile(pip, version)
      else await fs.rm(pip)
      const seed = path.join(dir, 'bin/miniforge/test-pip-seed')
      await fs.rm(seed)
      const marker = path.join(dir, 'bin/miniforge/envs/app/keep')
      await fs.mkdir(path.dirname(marker), { recursive: true })
      await fs.writeFile(marker, 'existing app')
      const kernel = createKernel(dir, platform)
      let installs = 0
      kernel.bin.download = async () => assert.fail('must not replace the runtime')
      kernel.bin.exec = async ({ message }) => {
        installs++
        assert.deepEqual(message, { _: ['python', '-I', '-m', 'pip', '--isolated', 'install', '--no-index', PIP_WHEEL.filename] })
        await fs.writeFile(pip, PIP_MIN_VERSION)
        return {}
      }
      const conda = createConda(kernel)
      conda._install = async () => assert.fail('must not reinstall the runtime')
      await conda.install({}, () => {})
      assert.equal(installs, 1, 'only the verified pip wheel is installed')
      assert.equal(await conda.check(), true)
      assert.equal(await fs.readFile(seed, 'utf8'), 'ready')
      assert.equal(await fs.readFile(marker, 'utf8'), 'existing app')
    }
  }
})

test('failed in-place pip repair preserves app environments and does not proceed to seed repair', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-pip-refresh-fail-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeHealthyCondaMeta(root, 'darwin')
  await writeFakeManagedConda(root, 'darwin')
  const version = path.join(root, 'bin/miniforge/test-pip-version')
  await fs.writeFile(version, '23.0.1')
  const marker = path.join(root, 'bin/miniforge/envs/app/keep')
  await fs.mkdir(path.dirname(marker), { recursive: true })
  await fs.writeFile(marker, 'existing app')
  const kernel = createKernel(root, 'darwin')
  let calls = 0
  kernel.bin.exec = async ({ message }) => {
    calls++
    assert.equal(Array.isArray(message), false, 'pip-only failure must not run Conda')
    return { error: ['pip failed'] }
  }
  const conda = createConda(kernel)
  conda.preparePipSeed = async () => assert.fail('a failed pip repair must stop setup')
  conda._install = async () => assert.fail('must not replace the runtime')
  await assert.rejects(conda.install({}, () => {}), /existing environments were preserved/)
  assert.equal(calls, 1)
  assert.equal(await fs.readFile(marker, 'utf8'), 'existing app')
})

test('failed refresh reports an error without falling back to runtime replacement', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-ca-failed-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeHealthyCondaMeta(root, 'darwin')
  await writeFakeManagedConda(root, 'darwin')
  await fs.rm(path.join(root, 'bin/miniforge/conda-meta/certifi-2026.10.19.json'))
  const marker = path.join(root, 'bin/miniforge/envs/app/keep')
  await fs.mkdir(path.dirname(marker), { recursive: true })
  await fs.writeFile(marker, 'preserve')
  const kernel = createKernel(root, 'darwin')
  kernel.bin.download = async () => assert.fail('must preserve the runtime')
  for (const response of [{ error: ['ERROR: download failed'] }, {}]) {
    await fs.rm(path.join(root, 'bin/miniforge/test-pip-version'), { force: true })
    kernel.bin.exec = async () => response
    await assert.rejects(createConda(kernel).install({}, () => {}), /certificate update failed; existing environments were preserved/)
    assert.equal(await fs.readFile(marker, 'utf8'), 'preserve')
  }
})

test('fresh installation retains readiness-based retries after package or pip errors', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-install-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'bin'), { recursive: true })
  const kernel = createKernel(root, 'darwin')
  let attempts = 0
  kernel.bin.mods = []
  kernel.bin.download = async () => { attempts++ }
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async payload => {
    if (payload.conda?.skip) {
      await writeHealthyCondaMeta(root, 'darwin')
      await writeFakeManagedConda(root, 'darwin')
      await fs.writeFile(path.join(root, 'bin/miniforge/test-pip-version'), '23.0.1')
      return {}
    }
    assert.deepEqual(payload.env, { PIP_REQUIRE_VIRTUALENV: 'false' })
    assert.deepEqual(payload.message[2], { _: ['python', '-I', '-m', 'pip', '--isolated', 'install', '--no-index', PIP_WHEEL.filename] })
    if (attempts === 1) return { error: ['ERROR: pip download failed'] }
    await fs.writeFile(path.join(root, 'bin/miniforge/test-pip-version'), PIP_MIN_VERSION)
    return {}
  }
  const conda = createConda(kernel)
  await conda.install({}, () => {})
  assert.equal(attempts, 2)
  assert.equal(await conda.check(), true)
})

test('post-install seed verification failure preserves the runtime and retries repair in place', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-post-install-seed-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'bin'), { recursive: true })
  const kernel = createKernel(root, 'darwin')
  let downloads = 0
  kernel.bin.mods = []
  kernel.bin.download = async () => { downloads++ }
  kernel.bin.rm = async () => {}
  kernel.bin.exec = async payload => {
    if (payload.conda?.skip) {
      await writeHealthyCondaMeta(root, 'darwin')
      await writeFakeManagedConda(root, 'darwin')
    }
    return {}
  }
  const conda = createConda(kernel)
  const prepare = conda.preparePipSeed.bind(conda)
  const marker = path.join(root, 'bin/miniforge/envs/app/keep')
  let damaged = false
  conda.preparePipSeed = async ondata => {
    await prepare(ondata)
    if (!damaged) {
      damaged = true
      await fs.mkdir(path.dirname(marker), { recursive: true })
      await fs.writeFile(marker, 'preserve')
      // Lose the seed after preparation, before the final readiness check.
      await fs.rm(path.join(root, 'bin/miniforge/test-pip-seed'))
    }
  }
  await assert.rejects(conda.install({}, () => {}), /pip seed verification failed; the runtime was preserved/)
  assert.equal(downloads, 1)
  assert.equal(await fs.readFile(marker, 'utf8'), 'preserve')
  assert.equal(await conda.check(), false)
  kernel.bin.exec = async () => assert.fail('retry must repair the seed without reinstalling the runtime')
  await conda.install({}, () => {})
  assert.equal(downloads, 1)
  assert.equal(await fs.readFile(marker, 'utf8'), 'preserve')
  assert.equal(await conda.check(), true)
})

test('pip readiness accepts two-part release versions through the actual pip CLI', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-pip-release-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeHealthyCondaMeta(root, 'darwin')
  await writeFakeManagedConda(root, 'darwin')
  for (const version of ['26.3', '27.0']) {
    await fs.writeFile(path.join(root, 'bin/miniforge/test-pip-version'), version)
    assert.equal(await createConda(createKernel(root, 'darwin')).check(), true)
    const bin = createBin(root, 'darwin')
    await bin.tryList()
    assert.equal(bin.correct_conda, true)
  }
})

test('pip wheel cache verifies downloads, reuses valid data and cleans failed attempts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-pip-cache-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'bin'))
  const kernel = createKernel(root, 'darwin')
  const conda = new Conda()
  conda.kernel = kernel
  const bytes = Buffer.from('test wheel')
  const originalHash = PIP_WHEEL.sha256
  PIP_WHEEL.sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex')
  t.after(() => { PIP_WHEEL.sha256 = originalHash })
  const destination = kernel.bin.path(PIP_WHEEL.filename)
  let downloads = 0
  kernel.bin.download = async (url, name) => {
    assert.equal(url, PIP_WHEEL.url)
    downloads++
    await fs.writeFile(kernel.bin.path(name), downloads === 1 ? 'bad download' : bytes)
  }
  await assert.rejects(conda.cachePipWheel(() => {}), /SHA-256 verification failed/)
  assert.deepEqual(await fs.readdir(kernel.bin.path()), [])
  assert.equal(await conda.cachePipWheel(() => {}), destination)
  assert.equal(await conda.cachePipWheel(() => {}), destination)
  assert.equal(downloads, 2)
  await fs.writeFile(destination, 'damaged cache')
  await Promise.all([conda.cachePipWheel(() => {}), conda.cachePipWheel(() => {})])
  assert.deepEqual(await fs.readFile(destination), bytes)
  assert.deepEqual(await fs.readdir(kernel.bin.path()), [PIP_WHEEL.filename])
})

test('seed-only damage and repair failure never reinstall Conda or delete app environments', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-seed-only-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const platform of ['darwin', 'win32', 'linux']) {
    const dir = path.join(root, platform)
    await writeHealthyCondaMeta(dir, platform)
    await writeFakeManagedConda(dir, platform)
    await fs.rm(path.join(dir, 'bin/miniforge/test-pip-seed'))
    const marker = path.join(dir, 'bin/miniforge/envs/app/keep')
    await fs.mkdir(path.dirname(marker), { recursive: true })
    await fs.writeFile(marker, 'preserve')
    const kernel = createKernel(dir, platform)
    kernel.bin.exec = async () => assert.fail('seed repair must not run Conda install')
    kernel.bin.download = async () => assert.fail('seed repair must not download a runtime installer')
    const conda = createConda(kernel)
    const repair = conda.preparePipSeed.bind(conda)
    assert.equal(await conda.check(), false)
    const bin = createBin(dir, platform)
    await bin.tryList()
    assert.equal(bin.correct_conda, false)
    conda.preparePipSeed = async () => { throw new Error('simulated seed repair failure') }
    await assert.rejects(conda.install({}, () => {}), /simulated seed repair failure/)
    assert.equal(await fs.readFile(marker, 'utf8'), 'preserve')
    conda.preparePipSeed = repair
    await conda.install({}, () => {})
    assert.equal(await conda.check(), true)
    assert.equal(await pathExists(path.join(dir, 'bin/miniconda')), true)
    await bin.tryList()
    assert.equal(bin.correct_conda, true)
    assert.equal(await fs.readFile(marker, 'utf8'), 'preserve')
  }
})

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { spawnSync } = require('node:child_process')

const ShellRunTemplate = require('../kernel/api/shell_run_template')
const Shell = require('../kernel/shell')
const { PIP_SEED_SCRIPT, PIP_WHEEL } = require('../kernel/bin/conda-pins')

function createKernel(root = process.cwd()) {
  return {
    homedir: root,
    bracketedPasteSupport: {},
    connect: {
      keys: async () => null
    },
    envs: process.env,
    exists: async (filepath) => {
      try {
        await fs.access(filepath)
        return true
      } catch (_) {
        return false
      }
    },
    path: (type, ...parts) => path.join(root, type, ...parts)
  }
}

function createShell(kernel = createKernel()) {
  return new Shell(kernel)
}

test('renderEnvArgs protects multiline structured shell.run argv values', () => {
  const rpc = {
    method: 'shell.run',
    params: {
      shell: 'bash',
      message: {
        _: ['python', '-c', 'print("a")\nprint("b")']
      },
      env: {
        EXISTING: '1'
      }
    }
  }

  const rendered = ShellRunTemplate.renderEnvArgs({ platform: 'darwin' }, rpc, {})

  assert.notStrictEqual(rendered, rpc)
  assert.deepEqual(rendered.params.message, {
    _: ['python', '-c', '__PINOKIO_ENVARG_0__']
  })
  assert.equal(rendered.params.env.EXISTING, '1')
  assert.equal(rendered.params.env.PINOKIO_ARG_0, 'print("a")\nprint("b")')
  assert.deepEqual(rendered.params._pinokio_env_args, [
    {
      name: 'PINOKIO_ARG_0',
      value: 'print("a")\nprint("b")'
    }
  ])
  assert.equal(rendered.params._pinokio_cmd_delayed_expansion, false)
})

test('renderEnvArgs is a no-op for non-multiline or raw string shell.run messages', () => {
  const structured = {
    method: 'shell.run',
    params: {
      message: {
        _: ['echo', 'hello']
      }
    }
  }
  const rawString = {
    method: 'shell.run',
    params: {
      message: 'echo one\necho two'
    }
  }
  const differentMethod = {
    method: 'fs.write',
    params: {
      message: {
        _: ['echo', 'one\ntwo']
      }
    }
  }

  assert.strictEqual(ShellRunTemplate.renderEnvArgs({ platform: 'darwin' }, structured, {}), structured)
  assert.strictEqual(ShellRunTemplate.renderEnvArgs({ platform: 'darwin' }, rawString, {}), rawString)
  assert.strictEqual(ShellRunTemplate.renderEnvArgs({ platform: 'darwin' }, differentMethod, {}), differentMethod)
})

test('renderEnvArgs marks cmd shell runs for delayed expansion', () => {
  const rpc = {
    method: 'shell.run',
    params: {
      shell: 'cmd.exe',
      message: {
        _: ['node', '-e', 'console.log("a")\nconsole.log("b")']
      }
    }
  }

  const rendered = ShellRunTemplate.renderEnvArgs({ platform: 'win32' }, rpc, {})

  assert.equal(rendered.params._pinokio_cmd_delayed_expansion, true)
  assert.equal(rendered.params.env.PINOKIO_ARG_0, 'console.log("a")\nconsole.log("b")')
})

test('Shell.buildStructuredMessage expands env arg markers with shell-specific quoting', () => {
  const shell = createShell()
  const message = {
    _: ['python', '-c', '__PINOKIO_ENVARG_0__']
  }

  assert.equal(
    shell.buildStructuredMessage(message, 'bash'),
    '\'python\' \'-c\' "$PINOKIO_ARG_0"'
  )
  assert.equal(
    shell.buildStructuredMessage(message, 'powershell'),
    '& \'python\' \'-c\' "${env:PINOKIO_ARG_0}"'
  )
  assert.equal(
    shell.buildStructuredMessage(message, 'cmd.exe'),
    '"python" "-c" "!PINOKIO_ARG_0!"'
  )
})

test('Shell.init_env preserves multiline Pinokio argv env values only', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-envarg-'))
  await fs.mkdir(path.join(root, 'api'), { recursive: true })
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), 'PINOKIO_TEST_ENV=1\n')
  const shell = createShell(createKernel(root))

  await shell.init_env({
    path: process.cwd(),
    env: {
      PINOKIO_ARG_0: 'line one\nline two',
      OTHER_MULTILINE: 'line one\nline two'
    }
  })

  assert.equal(shell.env.PINOKIO_ARG_0, 'line one\nline two')
  assert.equal(shell.env.OTHER_MULTILINE, 'line one line two')
})

test('Shell.activate keeps managed Python downloads automatic on every platform', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-uv-python-'))
  const kernel = createKernel(root)
  kernel.bin = {
    activationCommands: () => [],
    path: (...parts) => path.join(root, 'bin', ...parts)
  }

  for (const [platform, shellName] of [
    ['linux', 'bash'],
    ['darwin', 'bash'],
    ['win32', 'cmd.exe']
  ]) {
    const shell = createShell(kernel)
    shell.platform = platform
    shell.shell = shellName
    shell.env = { UV_PYTHON_DOWNLOADS: 'manual' }

    await shell.activate({
      path: root,
      message: ['true']
    })

    assert.equal(shell.env.UV_PYTHON_PREFERENCE, 'only-managed')
    assert.equal(shell.env.UV_PYTHON_DOWNLOADS, 'automatic')
  }
})

test('Shell.activate restores Conda and CUDA library paths after Windows compiler activation', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-windows-lib-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const activateRoot = path.join(root, 'bin', 'miniforge', 'etc', 'conda', 'activate.d', 'pinokio')
  const compilerScript = path.join(activateRoot, 'vs2019_compiler_vars.bat')
  const cudaScript = path.join(activateRoot, '~cuda-nvcc_activate.bat')
  await fs.mkdir(activateRoot, { recursive: true })
  await fs.writeFile(compilerScript, '@set "CONDA_PREFIX=C:\\active conda"\r\n@set "LIB=C:\\Visual Studio (x86)\\lib"\r\n')
  await fs.writeFile(cudaScript, '@set "CUDA_HOME=C:\\active cuda"\r\n')

  const kernel = createKernel(root)
  kernel.bin = {
    activationCommands: () => [],
    path: (...parts) => path.join(root, 'bin', ...parts),
    vs_path_env: {},
  }
  const shell = createShell(kernel)
  shell.platform = 'win32'
  shell.shell = 'cmd.exe'
  shell.env = {}

  const params = await shell.activate({
    build: true,
    conda: { skip: true },
    path: root,
    message: ['uv pip install cupy'],
  })

  const activation = params.message[0]
  const compilerIndex = activation.indexOf(`CALL "${compilerScript}"`)
  const cudaIndex = activation.indexOf(`CALL "${cudaScript}"`)
  const libraryCommand = 'CALL set ^"LIB=%^CONDA_PREFIX%\\Library\\lib;%^CUDA_HOME%\\lib;%^LIB%^"'
  const libraryIndex = activation.indexOf(libraryCommand)

  assert.notEqual(compilerIndex, -1)
  assert.notEqual(cudaIndex, -1)
  assert.notEqual(libraryIndex, -1)
  assert.ok(compilerIndex < cudaIndex)
  assert.ok(cudaIndex < libraryIndex)
  assert.equal(params.message[1], 'uv pip install cupy')

  await t.test('reads activated values in interactive cmd.exe', {
    skip: process.platform !== 'win32' && 'requires Windows cmd.exe',
  }, () => {
    for (const mode of ['OFF', 'ON']) {
      const result = spawnSync('cmd.exe', ['/D', '/Q', `/V:${mode}`], {
        env: { ...process.env, CONDA_PREFIX: 'stale-conda', CUDA_HOME: 'stale-cuda', LIB: 'stale-lib' },
        input: `${activation} & echo. & set LIB\r\nexit\r\n`,
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
      })
      assert.ifError(result.error)
      assert.equal(result.status, 0, result.stdout + result.stderr)
      assert.match(result.stdout, /^LIB=C:\\active conda\\Library\\lib;C:\\active cuda\\lib;C:\\Visual Studio \(x86\)\\lib\r?$/m)
    }
  })
})

test('Shell.init_env defaults the uv HTTP timeout without overriding apps', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-uv-timeout-'))
  await fs.mkdir(path.join(root, 'api'), { recursive: true })
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), 'PINOKIO_TEST_ENV=1\n')

  const defaultShell = createShell(createKernel(root))
  await defaultShell.init_env({
    path: process.cwd(),
    env: {}
  })
  assert.equal(defaultShell.env.UV_HTTP_TIMEOUT, '60')

  const overrideShell = createShell(createKernel(root))
  await overrideShell.init_env({
    path: process.cwd(),
    env: {
      UV_HTTP_TIMEOUT: '120'
    }
  })
  assert.equal(overrideShell.env.UV_HTTP_TIMEOUT, '120')
})

test('Shell.init_env disables Hugging Face hub update checks by default without overriding apps', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-hf-env-'))
  await fs.mkdir(path.join(root, 'api'), { recursive: true })
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), 'PINOKIO_TEST_ENV=1\n')

  const defaultShell = createShell(createKernel(root))
  await defaultShell.init_env({
    path: process.cwd(),
    env: {}
  })
  assert.equal(defaultShell.env.HF_HUB_DISABLE_UPDATE_CHECK, '1')
  assert.equal(defaultShell.env.HF_TOKEN_PATH, path.join(root, 'cache', 'HF_AUTH', 'token'))
  assert.equal(defaultShell.env.HF_TOKEN, undefined)

  const overrideShell = createShell(createKernel(root))
  await overrideShell.init_env({
    path: process.cwd(),
    env: {
      HF_HUB_DISABLE_UPDATE_CHECK: '0',
      HF_TOKEN_PATH: path.join(root, 'custom', 'hf-token')
    }
  })
  assert.equal(overrideShell.env.HF_HUB_DISABLE_UPDATE_CHECK, '0')
  assert.equal(overrideShell.env.HF_TOKEN_PATH, path.join(root, 'cache', 'HF_AUTH', 'token'))
})

test('Shell.init_env preserves app HF_HOME while ignoring app token paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-hf-app-env-'))
  const appDir = path.join(root, 'api', 'demo')
  const scriptPath = path.join(appDir, 'start.js')
  await fs.mkdir(appDir, { recursive: true })
  await fs.writeFile(scriptPath, '')
  await fs.writeFile(path.join(appDir, 'ENVIRONMENT'), 'HF_HOME=./cache/huggingface\n')

  const shell = createShell(createKernel(root))
  await shell.init_env({
    path: appDir,
    $parent: { path: scriptPath },
    env: {}
  })

  assert.equal(shell.env.HF_HOME, path.join(appDir, 'cache', 'huggingface'))
  assert.equal(shell.env.HF_TOKEN_PATH, path.join(root, 'cache', 'HF_AUTH', 'token'))

  await fs.writeFile(
    path.join(appDir, 'ENVIRONMENT'),
    'HF_HOME=./cache/huggingface\nHF_TOKEN_PATH=./auth/token\n'
  )
  const overrideShell = createShell(createKernel(root))
  await overrideShell.init_env({
    path: appDir,
    $parent: { path: scriptPath },
    env: {}
  })

  assert.equal(overrideShell.env.HF_HOME, path.join(appDir, 'cache', 'huggingface'))
  assert.equal(overrideShell.env.HF_TOKEN_PATH, path.join(root, 'cache', 'HF_AUTH', 'token'))
})

test('Shell.init_env keeps Windows Hugging Face symlink defaults scoped to win32', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-hf-win-'))
  await fs.mkdir(path.join(root, 'api'), { recursive: true })
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), 'PINOKIO_TEST_ENV=1\n')

  const darwinShell = createShell(createKernel(root))
  darwinShell.platform = 'darwin'
  await darwinShell.init_env({
    path: process.cwd(),
    env: {}
  })
  assert.equal(darwinShell.env.HF_HUB_DISABLE_UPDATE_CHECK, '1')
  assert.equal(darwinShell.env.HF_HUB_DISABLE_SYMLINKS, undefined)

  const winShell = createShell(createKernel(root))
  winShell.platform = 'win32'
  await winShell.init_env({
    path: process.cwd(),
    env: {}
  })
  assert.equal(winShell.env.HF_HUB_DISABLE_UPDATE_CHECK, '1')
  assert.equal(winShell.env.HF_HUB_DISABLE_SYMLINKS, '1')
  assert.equal(winShell.env.HF_HUB_DISABLE_SYMLINKS_WARNING, '1')
})

test('Shell.init_env gives Windows uv a valid managed certificate directory without overriding apps', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-shell-ssl-win-'))
  const managedSslDir = path.join(root, 'bin', 'miniforge', 'Library', 'ssl')
  const managedCertFile = path.join(managedSslDir, 'cacert.pem')
  await fs.mkdir(path.join(root, 'api'), { recursive: true })
  await fs.mkdir(managedSslDir, { recursive: true })
  await fs.writeFile(path.join(root, 'ENVIRONMENT'), 'PINOKIO_TEST_ENV=1\n')
  await fs.writeFile(managedCertFile, 'test certificate bundle\n')

  const defaultShell = createShell(createKernel(root))
  defaultShell.platform = 'win32'
  await defaultShell.init_env({
    path: process.cwd(),
    env: {}
  })
  assert.equal(defaultShell.env.SSL_CERT_FILE, managedCertFile)
  assert.equal(defaultShell.env.SSL_CERT_DIR, managedSslDir)

  const customCertFile = path.join(root, 'custom', 'certs.pem')
  const customCertDir = path.join(root, 'custom', 'certs')
  const overrideShell = createShell(createKernel(root))
  overrideShell.platform = 'win32'
  await overrideShell.init_env({
    path: process.cwd(),
    env: {
      SSL_CERT_FILE: customCertFile,
      SSL_CERT_DIR: customCertDir
    }
  })
  assert.equal(overrideShell.env.SSL_CERT_FILE, customCertFile)
  assert.equal(overrideShell.env.SSL_CERT_DIR, customCertDir)

  const darwinShell = createShell(createKernel(root))
  darwinShell.platform = 'darwin'
  await darwinShell.init_env({
    path: process.cwd(),
    env: {}
  })
  assert.equal(darwinShell.env.SSL_CERT_FILE, undefined)
  assert.equal(darwinShell.env.SSL_CERT_DIR, undefined)
})

test('redactEnvArgs summarizes protected argv env values', () => {
  const redacted = ShellRunTemplate.redactEnvArgs({
    PINOKIO_ARG_0: 'line one\nline two',
    REGULAR_VALUE: 'visible'
  })

  assert.equal(redacted.REGULAR_VALUE, 'visible')
  assert.deepEqual(redacted.PINOKIO_ARG_0, {
    type: 'pinokio env arg',
    lines: 2,
    preview: 'line one\nline two',
    truncated: false
  })
})


test('venv selection preserves legacy activation without a per-venv pip install', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-venv-selection-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const cases = [
    { venv: 'default-env' },
    { venv: { path: 'object-default-env' } },
    { venv: 'explicit-env', venv_python: '3.10', version: '3.10' },
    { venv: { path: 'object-env', python: '3.11' }, version: '3.11' },
    { venv: 'existing-env', existing: true },
    { venv: 'existing-env', venv_python: '3.10', version: '3.10', existing: true },
    {},
  ]
  await fs.mkdir(path.join(root, 'existing-env'))
  for (const [platform, shellName] of [
    ['linux', 'bash'], ['darwin', 'bash'], ['win32', 'cmd.exe'],
    ['win32', 'powershell'], ['win32', 'bash'],
  ]) {
    for (const scenario of cases) {
      const shell = createShell(createKernel(root))
      shell.platform = platform
      shell.shell = shellName
      const params = await shell.activate({
        path: root, conda: { skip: true }, venv: scenario.venv,
        venv_python: scenario.venv_python, message: 'echo PINOKIO_REQUIREMENTS_RAN',
      })
      const command = shell.build(params)
      assert.match(command, /echo PINOKIO_REQUIREMENTS_RAN/)
      assert.doesNotMatch(command, /--seed|--no-config|--python-preference|uv pip install|-m pip|https:|sha256|repair_pip_seed|\bCALL\s|\bexit\s/)
      if (!scenario.venv || scenario.existing) {
        assert.doesNotMatch(command, /python -m venv|uv venv/)
      } else if (scenario.version) {
        assert.ok(command.includes(` --python ${scenario.version}`), command)
        assert.doesNotMatch(command, /python -m venv/)
      } else {
        assert.match(command, /python -m venv /)
      }
      if (scenario.venv) {
        const envPath = path.resolve(root, typeof scenario.venv === 'string' ? scenario.venv : scenario.venv.path)
        const script = path.resolve(envPath, platform === 'win32' ? 'Scripts' : 'bin', 'activate')
        const windowsBash = platform === 'win32' && /bash/i.test(shellName)
        const scriptPath = windowsBash ? `"${require('../kernel/util').p2u(script)}"` : script
        const target = windowsBash ? `"${require('../kernel/util').p2u(envPath)}"` : envPath
        const activation = `${platform !== 'win32' || windowsBash ? 'source ' : ''}${scriptPath} ${target}`
        assert.ok(command.includes(activation), command)
        assert.equal(command.split(scriptPath).length - 1, scenario.version && !scenario.existing ? 2 : 1, command)
        if (!scenario.version) assert.doesNotMatch(command, /\bdeactivate\b/i)
        assert.equal(params.message[1], 'echo PINOKIO_REQUIREMENTS_RAN')
      }
      assert.equal(shell.env.UV_PYTHON_PREFERENCE, 'only-managed')
    }
  }
})







test('only new stdlib venvs under custom Conda prefixes run the local seed repair', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-custom-seed-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'existing-env'))
  for (const [platform, shellName] of [['darwin', 'bash'], ['linux', 'bash'], ['win32', 'cmd.exe'], ['win32', 'powershell'], ['win32', 'bash']]) {
    for (const [conda, expected] of [[undefined, false], [{ name: 'base' }, false],
      ['bin/miniforge', false], [{ skip: true }, false], [{ name: 'custom' }, true],
      [{ path: "custom O'Brien & (test)" }, true], ['custom', true],
      [{ name: 'custom', activate: 'minimal' }, false], [{ name: 'custom', activate: ['custom activation'] }, false]]) {
      for (const kind of ['new', 'existing', 'uv']) {
        const kernel = createKernel(root)
        kernel.bin = { path: (...parts) => path.join(root, 'bin', ...parts) }
        const shell = createShell(kernel)
        shell.platform = platform
        shell.shell = shellName
        const params = await shell.activate({ path: root, conda,
          venv: kind === 'existing' ? 'existing-env' : 'env',
          ...(kind === 'uv' ? { venv_python: '3.11' } : {}), message: 'echo PINOKIO_APPLICATION_RAN' })
        const command = shell.build(params)
        const repair = expected && kind === 'new'
        assert.equal(command.includes('repair_pip_seed.py'), repair, command)
        assert.doesNotMatch(command, /https:|sha256|-m pip/)
        if (repair) {
          assert.ok(command.indexOf('repair_pip_seed.py') < command.indexOf('python -m venv'), command)
          assert.ok(command.includes(PIP_WHEEL.filename), command)
          if (shell.isCmdShell()) assert.doesNotMatch(command.slice(command.indexOf('python -I -B')), /\^/)
          assert.equal((command.match(/\bexit 1\b/g) || []).length, shell.isCmdShell() || shell.isPowerShell() ? 1 : 0, command)
        }
      }
    }
  }
})

test('custom Conda repair failure is retried after the Conda prefix already exists', async t => {
  if (process.platform === 'win32') return t.skip('executes bash command chains')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-custom-seed-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bin = path.join(root, 'bin')
  await fs.mkdir(bin)
  const trace = path.join(root, 'trace')
  const prefix = path.join(root, "custom O'Brien & (test)")
  await fs.writeFile(path.join(bin, 'python'), `#!/bin/sh
if [ "$1" = "-I" ]; then
  [ "$#" = "5" ] && [ "$5" = "$PINOKIO_TEST_PREFIX" ] || exit 9
  echo repair >> "$PINOKIO_TEST_TRACE"
  exit "$PINOKIO_TEST_REPAIR_EXIT"
elif [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
  echo create >> "$PINOKIO_TEST_TRACE"
  mkdir -p "$3/bin"
  echo 'deactivate() { :; }' > "$3/bin/activate"
else
  exit 9
fi
`, { mode: 0o755 })
  for (const failure of [true, false]) {
    const kernel = createKernel(root)
    kernel.bin = { path: (...parts) => path.join(bin, ...parts) }
    const shell = createShell(kernel)
    shell.shell = 'bash'
    shell.conda_hook = () => ''
    const params = await shell.activate({ path: root, conda: { path: path.basename(prefix) }, venv: 'env',
      chain: '*', message: 'echo PINOKIO_APPLICATION_RAN' })
    assert.equal(shell.build(params).includes('conda create'), failure)
    const result = spawnSync('/bin/bash', ['-c', `conda() { if [ "$1" = create ]; then mkdir -p "$4"; fi; }\n${shell.build(params)}`], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        PINOKIO_TEST_REPAIR_EXIT: failure ? '7' : '0', PINOKIO_TEST_TRACE: trace, PINOKIO_TEST_PREFIX: prefix },
    })
    assert.equal(result.status, failure ? 7 : 0, result.stdout + result.stderr)
    assert.equal(result.stdout.includes('PINOKIO_APPLICATION_RAN'), !failure)
    assert.equal(await fs.access(path.join(root, 'env')).then(() => true, () => false), !failure)
  }
  assert.equal(await fs.readFile(trace, 'utf8'), 'repair\nrepair\ncreate\n')
})





test('uv retains its existing creation and deactivation failure behavior', async t => {
  if (process.platform === 'win32') return t.skip('executes bash commands')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-setup-uv-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'bin'))
  await fs.writeFile(path.join(root, 'bin', 'uv'), `#!/bin/sh
mkdir -p "$2/bin"
echo 'deactivate() { return 7; }' > "$2/bin/activate"
exit 7
`, { mode: 0o755 })
  const shell = createShell(createKernel(root))
  shell.shell = 'bash'
  const params = await shell.activate({ path: root, conda: { skip: true }, venv: 'env', venv_python: '3.11',
    message: 'echo APP' })
  const result = spawnSync('/bin/bash', ['-c', shell.build(params)], {
    encoding: 'utf8', env: { ...process.env, PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}` },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'APP\n')
})

test('failed custom seed repair stops venv creation and all app commands', async t => {
  const powershell = process.env.PINOKIO_TEST_PWSH || (process.platform === 'win32' ? 'powershell.exe' : null)
  for (const [name, executable] of [
    ['bash', process.platform !== 'win32' ? '/bin/bash' : null],
    ['CMD', process.platform === 'win32' ? 'cmd.exe' : null],
    ['PowerShell', powershell],
  ]) {
    await t.test(name, { skip: !executable && `requires ${name}` }, async t => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-seed-stop-'))
      t.after(() => fs.rm(root, { recursive: true, force: true }))
      const bin = path.join(root, 'bin')
      const trace = path.join(root, 'trace')
      await fs.mkdir(bin)
      await fs.mkdir(path.join(root, 'custom'))
      await fs.writeFile(path.join(bin, process.platform === 'win32' ? 'python.bat' : 'python'),
        process.platform === 'win32'
          ? '@echo %1>>"%PINOKIO_TEST_TRACE%"\r\n@exit /b 7\r\n'
          : '#!/bin/sh\nprintf "%s\\n" "$1" >> "$PINOKIO_TEST_TRACE"\nexit 7\n', { mode: 0o755 })
      if (name === 'CMD') await fs.writeFile(path.join(bin, 'conda.bat'), '@exit /b 0\r\n')
      const chains = name === 'PowerShell' ? ['*'] : [undefined, '&', '|', '*']
      for (const chain of chains) {
        const kernel = createKernel(root)
        kernel.bin = { path: (...parts) => path.join(bin, ...parts) }
        const shell = createShell(kernel)
        shell.shell = executable
        shell.conda_hook = () => ''
        const message = name === 'PowerShell' ? 'Write-Output FIRST; Write-Output SECOND'
          : name === 'CMD' ? 'echo FIRST & echo SECOND' : 'echo FIRST; echo SECOND'
        const params = await shell.activate({ path: root, conda: { path: 'custom' }, venv: 'env', chain, message })
        const command = (name === 'bash' ? 'conda() { :; }\n' : name === 'PowerShell' ? 'function conda {}\n' : '') + shell.build(params)
        const result = spawnSync(executable, name === 'CMD' ? ['/D', '/Q']
          : name === 'PowerShell' ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command], {
          ...(name === 'CMD' ? { input: `${command}\r\nexit\r\n` } : {}),
          cwd: root, encoding: 'utf8', timeout: 15000,
          env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, PINOKIO_TEST_TRACE: trace },
        })
        assert.ifError(result.error)
        assert.equal(result.status, name === 'bash' ? 7 : 1, result.stdout + result.stderr)
        assert.doesNotMatch(result.stdout, /FIRST|SECOND/)
        assert.equal(await fs.access(path.join(root, 'env')).then(() => true, () => false), false)
      }
      assert.deepEqual((await fs.readFile(trace, 'utf8')).trim().split(/\r?\n/), chains.map(() => '-I'))
    })
  }
})

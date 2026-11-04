const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { spawnSync } = require('node:child_process')

const Cuda = require('../kernel/bin/cuda')
const Shell = require('../kernel/shell')
const Guard = require('../kernel/shell_conda_runtime_guard')

async function createCuda(t, platform = 'win32', gpu = 'nvidia') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio cuda & hooks-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const cuda = new Cuda()
  cuda.kernel = {
    homedir: root,
    platform,
    gpu,
    path: (...parts) => path.join(root, ...parts),
    bin: {
      path: (...parts) => path.join(root, 'bin', ...parts),
      activationCommands: () => [],
    },
  }
  const folder = cuda.kernel.bin.path('miniforge/etc/conda/activate.d')
  await fs.mkdir(folder, { recursive: true })
  return { cuda, folder }
}

async function exists(file) {
  return fs.access(file).then(() => true, () => false)
}

test('Windows CUDA install avoids activation and stashes new hooks between transactions and on reinstall', async (t) => {
  const { cuda, folder } = await createCuda(t)
  const prefix = cuda.kernel.bin.path('miniforge')
  const executable = '.\\Scripts\\conda.exe'
  const scripts = ['vs2022_compiler_vars.bat', '~cuda-nvcc_activate.bat']
  const calls = []
  const ondata = () => {}
  const shell = new Shell(cuda.kernel)
  shell.platform = 'win32'
  shell.shell = 'cmd.exe'
  shell.env = {}
  shell.condaRuntimeGuard = true

  cuda.kernel.bin.exec = async (params, callback) => {
    const step = calls.length % 2
    calls.push(structuredClone(params))
    assert.equal(callback, ondata)
    assert.equal(params.path, prefix)
    assert.deepEqual(params.conda, { skip: true })
    assert.deepEqual(params.message[0], { _: [executable, 'clean', '-y', '--all'] })
    assert.deepEqual(params.message[1]._.slice(0, 5), [executable, 'install', '-y', '--prefix', '.'])
    assert.deepEqual(params.message[1]._.slice(5), step === 0
      ? ['cudnn', 'libzlib-wapi', '-c', 'conda-forge']
      : ['nvidia/label/cuda-12.8.1::cuda', 'conda-forge::cuda-cccl'])

    // Exercise the real shell activation and command rendering used by bin.exec.
    const activated = await shell.activate(structuredClone(params))
    assert.deepEqual(activated.message, params.message)
    const command = shell.build(activated)
    assert.doesNotMatch(command, /conda_hook|conda (?:activate|deactivate)|compiler_vars|vcvars/i)
    assert.ok(command.includes(`"${executable}"`))
    assert.ok(command.includes('"--prefix" "."'))
    assert.equal(command.includes(prefix), false)

    for (const script of scripts) assert.equal(await exists(path.join(folder, script)), false)
    if (step === 1) assert.equal(await exists(path.join(folder, 'pinokio', scripts[0])), true)
    await fs.writeFile(path.join(folder, scripts[step]), `@rem transaction ${calls.length}\r\n`)
    return {}
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    await cuda.install({}, ondata)
    for (const script of scripts) {
      assert.equal(await exists(path.join(folder, script)), false)
      assert.equal(await exists(path.join(folder, 'pinokio', script)), true)
    }
  }
  assert.equal(calls.length, 4)
  assert.match(await fs.readFile(path.join(folder, 'pinokio', scripts[0]), 'utf8'), /transaction 3/)
  assert.match(await fs.readFile(path.join(folder, 'pinokio', scripts[1]), 'utf8'), /transaction 4/)
})

test('failed CUDA transactions still stash hooks and do not continue installing', async (t) => {
  for (const failedStep of [1, 2]) {
    for (const failure of ['result', 'exception']) {
      await t.test(`${failure} at transaction ${failedStep}`, async (t) => {
        const { cuda, folder } = await createCuda(t)
        let calls = 0
        cuda.kernel.bin.exec = async () => {
          calls++
          await fs.writeFile(path.join(folder, 'vs2022_compiler_vars.bat'), '@rem compiler\r\n')
          if (calls === failedStep) {
            if (failure === 'exception') throw new Error('transaction rejected')
            return { error: ['ERROR: package installation failed'] }
          }
          return {}
        }
        await assert.rejects(cuda.install({}, () => {}), failure === 'exception'
          ? /transaction rejected/ : /CUDA dependency installation failed/)
        assert.equal(calls, failedStep)
        assert.equal(await exists(path.join(folder, 'vs2022_compiler_vars.bat')), false)
        assert.equal(await exists(path.join(folder, 'pinokio/vs2022_compiler_vars.bat')), true)
      })
    }
  }
})

test('CUDA installation stops if a compiler hook cannot be stashed', async (t) => {
  const { cuda, folder } = await createCuda(t)
  const script = path.join(folder, 'vs2022_compiler_vars.bat')
  const rename = fs.rename.bind(fs)
  t.mock.method(fs, 'rename', async (source, destination) => {
    if (source === script) throw Object.assign(new Error('compiler hook is locked'), { code: 'EACCES' })
    return rename(source, destination)
  })
  let calls = 0
  cuda.kernel.bin.exec = async () => {
    calls++
    await fs.writeFile(script, '@rem compiler\r\n')
    return {}
  }
  await assert.rejects(cuda.install({}, () => {}), /compiler hook is locked/)
  assert.equal(calls, 1)
  assert.equal(await exists(script), true)
})

test('CUDA install reports stash directory failures and leaves compiler hooks intact', async (t) => {
  const { cuda, folder } = await createCuda(t)
  const mkdir = fs.mkdir.bind(fs)
  t.mock.method(fs, 'mkdir', async (target, options) => {
    if (target === path.join(folder, 'pinokio')) {
      throw Object.assign(new Error('stash directory is inaccessible'), { code: 'EACCES' })
    }
    return mkdir(target, options)
  })
  let calls = 0
  cuda.kernel.bin.exec = async () => {
    calls++
    await fs.writeFile(path.join(folder, 'vs2022_compiler_vars.bat'), '@rem compiler\r\n')
    return {}
  }
  await assert.rejects(cuda.install({}, () => {}), /stash directory is inaccessible/)
  assert.equal(calls, 1)
  assert.equal(await exists(path.join(folder, 'vs2022_compiler_vars.bat')), true)
})

test('Windows CUDA install migrates legacy disabled hooks and keeps the CUDA activation patch', async (t) => {
  const { cuda, folder } = await createCuda(t)
  await fs.writeFile(path.join(folder, 'vs2019_compiler_vars.bat.disabled'), '@rem legacy compiler\r\n')
  const cudaScript = '~cuda-nvcc_activate.bat'
  await fs.writeFile(path.join(folder, cudaScript), [
    '@set CUDA_PATH=preserved',
    'if not defined CUDAARCHS (',
    '  set CUDAARCHS=old-default',
    ')',
    '@set TORCH_CUDA_ARCH_LIST=old-default',
    '',
  ].join('\r\n'))
  cuda.kernel.bin.exec = async () => ({})
  await cuda.install({}, () => {})
  assert.equal(await exists(path.join(folder, 'vs2019_compiler_vars.bat.disabled')), false)
  assert.equal(await exists(path.join(folder, 'pinokio/vs2019_compiler_vars.bat')), true)
  assert.equal(await fs.readFile(path.join(folder, 'pinokio', cudaScript), 'utf8'), '@set CUDA_PATH=preserved\r\n')
})

test('explicit CUDA target retains managed Conda runtime protections', () => {
  const prefix = 'C:\\pinokio\\bin\\miniforge'
  const executable = `${prefix}\\Scripts\\conda.exe`
  const context = { platform: 'win32', shellName: 'cmd.exe', managedBasePrefix: prefix, cwd: 'C:\\pinokio\\bin' }
  for (const [pkg, skipped] of [['cudnn', 0], ['python=3.12', 1], ['conda=25.5.1', 1]]) {
    for (const [binary, target, cwd] of [[executable, prefix, context.cwd], ['.\\Scripts\\conda.exe', '.', prefix]]) {
      const params = { conda: { skip: true }, message: { _: [binary, 'install', '-y', '--prefix', target, pkg] } }
      assert.equal(Guard.applyCondaRuntimeGuard(params, { ...context, cwd }).skipped.length, skipped)
    }
  }
})

test('CUDA commands execute from a Windows home containing spaces and ampersands', {
  skip: process.platform !== 'win32' && 'requires Windows cmd.exe',
}, async (t) => {
  const { cuda, folder } = await createCuda(t)
  const prefix = cuda.kernel.bin.path('miniforge')
  await fs.mkdir(path.join(prefix, 'Scripts'), { recursive: true })
  // Use a real executable that records argv instead of downloading CUDA.
  await fs.copyFile(process.execPath, path.join(prefix, 'Scripts/conda.exe'))
  const recorder = `require('node:fs').appendFileSync('commands.jsonl', JSON.stringify(process.argv.slice(1)) + '\\n')`
  for (const command of ['clean', 'install']) await fs.writeFile(path.join(prefix, command), recorder)
  const shell = new Shell(cuda.kernel)
  shell.platform = 'win32'
  shell.shell = 'cmd.exe'
  shell.env = {}
  cuda.kernel.bin.exec = async params => {
    const activated = await shell.activate(structuredClone(params))
    const command = shell.build(activated)
    const result = spawnSync('cmd.exe', ['/D', '/Q'], {
      cwd: params.path,
      input: `${command}\r\nexit\r\n`,
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    await fs.writeFile(path.join(folder, 'vs2022_compiler_vars.bat'), '@exit /b 1\r\n')
    return {}
  }
  await cuda.install({}, () => {})
  const commands = (await fs.readFile(path.join(prefix, 'commands.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(commands.length, 4)
  for (const index of [1, 3]) {
    assert.equal(path.basename(commands[index][0]), 'install')
    assert.deepEqual(commands[index].slice(1, 4), ['-y', '--prefix', '.'])
  }
  assert.equal(await exists(path.join(folder, 'vs2022_compiler_vars.bat')), false)
})

test('CUDA installation preserves other platforms and skips non-NVIDIA GPUs', async (t) => {
  for (const platform of ['darwin', 'linux']) {
    const { cuda } = await createCuda(t, platform)
    const calls = []
    cuda.kernel.bin.exec = async (params) => { calls.push(params) }
    await cuda.install({}, () => {})
    const expected = [
      { message: ['conda clean -y --all', 'conda install -y cudnn -c conda-forge'] },
      { message: ['conda clean -y --all', 'conda install -y nvidia/label/cuda-12.8.1::cuda'] },
    ]
    if (platform === 'linux') expected.push({ message: ['conda install -y -c conda-forge nccl'] })
    assert.deepEqual(calls, expected)
  }
  for (const platform of ['win32', 'darwin', 'linux']) {
    const { cuda } = await createCuda(t, platform, 'amd')
    cuda.kernel.bin.exec = async () => { assert.fail('non-NVIDIA CUDA install must be skipped') }
    await cuda.install({}, () => {})
  }
})

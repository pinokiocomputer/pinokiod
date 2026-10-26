const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

function windowsPrompt(root, exitCode = 0) {
  const scripts = []
  const module = { exports: {} }
  const processStub = { platform: 'win32', env: process.env, cwd: () => root, title: 'Pinokio' }
  const child = {
    exec(command, options, callback) {
      const directory = path.join(root, fs.readdirSync(root)[0])
      if (command.startsWith('rmdir ')) {
        assert.equal(command, `rmdir /s /q "${directory}"`)
        fs.rmSync(directory, { recursive: true })
        queueMicrotask(() => callback(null, '', ''))
        return
      }
      scripts.push(fs.readFileSync(path.join(directory, 'command.bat'), 'utf8'))
      fs.writeFileSync(path.join(directory, 'stdout'), 'fixture output')
      fs.writeFileSync(path.join(directory, 'stderr'), exitCode ? 'fixture failure' : '')
      fs.writeFileSync(path.join(directory, 'status'), exitCode + '\r\n')
      queueMicrotask(() => callback(null, '', ''))
      return { stdin: { end() {} } }
    }
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('sudo-prompt-programfiles-x86'), 'utf8'), {
    module, process: processStub, setTimeout, console: { log() {} },
    require(name) {
      if (name === 'util') return {} // Node 24 no longer provides util.isObject/isFunction.
      if (name === 'os') return { tmpdir: () => root }
      if (name === 'child_process') return child
      return require(name)
    }
  })
  return { exec: module.exports.exec, scripts }
}

test('elevation accepts both callback signatures without removed Node utilities', () => {
  const sudo = require('sudo-prompt-programfiles-x86')
  for (const options of [null, { name: 'Pinokio' }]) {
    let called = false
    const callback = error => {
      called = true
      assert.match(error.message, /should not be prefixed/)
    }
    // Validation must finish before any platform elevation or prompt is attempted.
    if (options) sudo.exec('sudo echo fixture', options, callback)
    else sudo.exec('sudo echo fixture', callback)
    assert.equal(called, true)
  }
})

test('Windows elevation backend writes requested environment and reports success or failure', async t => {
  for (const code of [0, 7]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-sudo-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const prompt = windowsPrompt(root, code)
    const result = await new Promise(resolve => prompt.exec('echo fixture', {
      name: 'Pinokio', env: { PATH: 'fixture-path', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }
    }, (error, stdout, stderr) => resolve({ error, stdout, stderr })))
    assert.equal(prompt.scripts.length, 1)
    assert.match(prompt.scripts[0], /set PATH=fixture-path/)
    assert.ok(prompt.scripts[0].includes('set ProgramFiles(x86)=C:^\\Program Files (x86)'))
    assert.match(prompt.scripts[0], /echo fixture/)
    assert.equal(result.stdout, 'fixture output')
    assert.equal(result.stderr, code ? 'fixture failure' : '')
    if (code) {
      assert.equal(result.error.code, code)
      assert.match(result.error.message, /fixture failure/)
    } else {
      assert.equal(result.error, undefined)
      assert.equal(result.stdout, 'fixture output')
    }
  }
})

test('Shell restores its process environment and preserves elevation error output', async t => {
  const Shell = require('../kernel/shell')
  const sudo = require('sudo-prompt-programfiles-x86')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-sudo-shell-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const synchronous of [true, false]) {
    const originalEnv = process.env
    const error = new Error('fixture elevation failure')
    const shell = new Shell({ shell: { add() {} } })
    shell.init_env = async () => { shell.env = { ...process.env, TEMP: root, 'ProgramFiles(x86)': 'fixture programs' } }
    const mock = t.mock.method(sudo, 'exec', (command, options, callback) => {
      assert.equal(process.env['ProgramFiles(x86)'], 'fixture programs')
      if (synchronous) throw error
      callback(error, 'fixture output', 'fixture stderr')
    })
    try {
      const run = () => shell.start({ path: root, message: 'echo fixture', sudo: true }, () => {})
      if (synchronous) await assert.rejects(run(), failure => failure === error)
      else assert.equal(await run(), 'fixture output')
      assert.equal(process.env, originalEnv)
    } finally {
      mock.mock.restore()
      if (shell.vt) shell.vt.dispose()
    }
  }
})

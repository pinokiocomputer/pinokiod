const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const test = require('node:test')

function isolated(source) {
  execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const os = require('node:os')
    const path = require('node:path')
    const root = process.argv[1]
    const from = require('node:module').createRequire(root + '/kernel/bin/index.js')
    const Loader = from(root + '/kernel/loader.js')
    const loader = new Loader()
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-reload-'))
    ;(async () => {
      try { ${source} }
      finally { fs.rmSync(fixture, { recursive: true, force: true }) }
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `, path.resolve(__dirname, '..')], { timeout: 30000, stdio: 'pipe' })
}

test('managed module reloads preserve compiler, Python and venv discovery', () => {
  isolated(`
    from(root + '/kernel/bin/index.js')
    const compiler = '2019/BuildTools/VC/Tools/MSVC'
    fs.mkdirSync(path.join(fixture, compiler), { recursive: true })
    const bin = process.platform === 'win32' ? 'Scripts' : 'bin'
    const python = process.platform === 'win32' ? 'python.exe' : 'python'
    fs.mkdirSync(path.join(fixture, 'env', bin), { recursive: true })
    fs.writeFileSync(path.join(fixture, 'env', bin, python), '')
    const files = fs.readdirSync(root + '/kernel/bin').filter(file =>
      file.endsWith('.js') && file !== 'index.js' && file !== 'cmake.js')
    for (let round = 0; round < 2; round++) {
      for (const file of files) {
        await loader.load(root + '/kernel/bin/' + file)
        assert.equal((await from('glob').glob('**/VC/Tools/MSVC', { cwd: fixture })).length, 1, file)
        const util = from(root + '/kernel/util.js')
        assert.equal((await util.find_python(fixture)).length, 1, file)
        assert.deepEqual(await util.find_venv(fixture), [path.join(fixture, 'env')], file)
      }
      // Exercise the delayed path resolver before the next reload cycle.
      await from(root + '/kernel/bin/conda-meta.js')
        .runPipSeedRepair(path.join(fixture, 'missing-python'), 'unused').catch(() => {})
    }
    for (const api of ['push', 'fs', 'shell', 'load', 'json', 'set', 'rm']) {
      for (let round = 0; round < 2; round++) {
        await loader.load(root + '/kernel/api/' + api)
        assert.equal((await from('glob').glob('**/VC/Tools/MSVC', { cwd: fixture })).length, 1, api)
        assert.equal((await from(root + '/kernel/util.js').find_python(fixture)).length, 1, api)
      }
    }
  `)
})

test('browser push delivery and listener disposal survive API reloads', () => {
  isolated(`
    const Socket = from(root + '/server/socket.js')
    const socket = Object.create(Socket.prototype)
    const messages = []
    const client = { readyState: 1, send: frame => messages.push(JSON.parse(frame)) }
    socket.notificationChannel = 'kernel.notifications'
    socket.subscriptions = new Map([[socket.notificationChannel, new Set([client])]])
    socket.ensureNotificationBridge()
    try {
      for (let round = 0; round < 3; round++) {
        const push = (await loader.load(root + '/kernel/api/push')).resolved
        await push({ cwd: fixture, params: { title: 'Fixture', message: String(round), host: false, sound: false } })
      }
      assert.deepEqual(messages.map(message => message.data.message), ['0', '1', '2'])
      socket.subscriptions.clear()
      socket.checkNotificationBridge()
      const util = from(root + '/kernel/util.js')
      util.push({ host: false, sound: false, message: 'disposed' })
      assert.equal(messages.length, 3)

      let delivered = 0
      const listener = () => delivered++
      const dispose = util.registerPushListener(listener)
      const reloaded = (await loader.load(root + '/kernel/util.js')).resolved
      const disposeAgain = reloaded.registerPushListener(listener)
      reloaded.emitPushEvent({ fixture: true })
      assert.equal(delivered, 1, 'duplicate registration remains deduplicated')
      dispose()
      reloaded.emitPushEvent({ fixture: true })
      assert.equal(delivered, 1, 'old disposer removes a listener after reload')
      disposeAgain()
    } finally {
      if (socket.notificationBridgeDispose) socket.notificationBridgeDispose()
    }
  `)
})

test('launcher loading and validation reload sibling helpers and app-owned packages', () => {
  isolated(`
    const app = path.join(fixture, 'app')
    const vendor = path.join(app, 'node_modules/fixture-lib/index.js')
    fs.mkdirSync(path.dirname(vendor), { recursive: true })
    const helper = path.join(fixture, 'helper.js')
    const launcher = path.join(app, 'pinokio.js')
    const glob = from('glob')
    fs.writeFileSync(launcher, "require(" + JSON.stringify(from.resolve('glob')) + "); module.exports = { title: require('../helper').title + require('./node_modules/fixture-lib').version }")
    fs.writeFileSync(helper, "module.exports = { title: 'before' }")
    fs.writeFileSync(vendor, "module.exports = { version: '1' }")
    assert.equal((await loader.load(launcher)).resolved.title, 'before1')
    fs.writeFileSync(helper, "module.exports = { title: 'after' }")
    fs.writeFileSync(vendor, "module.exports = { version: '2' }")
    assert.equal((await loader.load(launcher)).resolved.title, 'after2')
    const kernel = { path: () => app, api: { launcher_path: async () => app } }
    const validation = from(root + '/server/lib/content_validation.js').createContentValidationService({ kernel })
    fs.writeFileSync(helper, "module.exports = { title: 'validated' }")
    assert.equal((await validation.validateAppByName('fixture')).subjectTitle, 'validated2')
    assert.notEqual(from('glob'), glob, 'shared dependencies retain recursive reload behavior')
  `)
})

test('recursive clearing reloads dependencies beyond the caller stack limit', () => {
  isolated(`
    Error.stackTraceLimit = 10
    for (let index = 0; index < 25; index++) {
      fs.writeFileSync(path.join(fixture, index + '.js'), index === 24
        ? 'module.exports = 1'
        : "module.exports = require('./" + (index + 1) + ".js')")
    }
    const entry = path.join(fixture, '0.js')
    assert.equal((await loader.load(entry)).resolved, 1)
    fs.writeFileSync(path.join(fixture, '24.js'), 'module.exports = 2')
    assert.equal((await loader.load(entry)).resolved, 2)
  `)
})

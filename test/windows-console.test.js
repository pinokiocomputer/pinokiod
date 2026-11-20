// Which Windows console layer a shell starts on (kernel/windows_console.js):
// the option it hands the pty library. No shell is started here, and none of
// it runs the shipped console layer itself: that exists only on Windows.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const WindowsConsole = require('../kernel/windows_console')

const present = () => true
const missing = () => false
// os.release() on each
const WIN10 = '10.0.19045'
const WIN11 = '10.0.22000'
const WIN11_25H2 = '10.0.26200'

test('Windows 10 is every build before the first Windows 11 one', () => {
  assert.equal(WindowsConsole.isWindows10('10.0.18363'), true)
  assert.equal(WindowsConsole.isWindows10(WIN10), true)
  assert.equal(WindowsConsole.isWindows10('10.0.21999'), true)
  assert.equal(WindowsConsole.isWindows10(WIN11), false)
  assert.equal(WindowsConsole.isWindows10('10.0.22631'), false)
  assert.equal(WindowsConsole.isWindows10(WIN11_25H2), false)
  // a version that cannot be read stays on what Windows has
  assert.equal(WindowsConsole.isWindows10(''), false)
  assert.equal(WindowsConsole.isWindows10('nonsense'), false)
  // and on the machine running this, whatever it is, it has an answer
  assert.equal(typeof WindowsConsole.isWindows10(), 'boolean')
})

test('a shell gets the shipped layer only on Windows 10, and only when its files are there', () => {
  const on = { useConptyDll: true }
  assert.deepEqual(WindowsConsole.ptyOptions({ platform: 'win32' }, present, WIN10), on)
  assert.deepEqual(WindowsConsole.ptyOptions({ platform: 'win32' }, present, WIN11), {})
  assert.deepEqual(WindowsConsole.ptyOptions({ platform: 'win32' }, present, WIN11_25H2), {})
  // never off Windows, whatever the version string looks like
  assert.deepEqual(WindowsConsole.ptyOptions({ platform: 'darwin' }, present, WIN10), {})
  assert.deepEqual(WindowsConsole.ptyOptions({ platform: 'linux' }, present, WIN10), {})
  assert.deepEqual(WindowsConsole.ptyOptions(null, present, WIN10), {})
  // the install has no copy: the shell starts on the one built into Windows
  assert.deepEqual(WindowsConsole.ptyOptions({ platform: 'win32' }, missing, WIN10), {})
})

test('the shipped layer counts as there only when both of its files are', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-conpty-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const files = ['conpty.dll', 'OpenConsole.exe'].map((name) => path.join(dir, name))
  assert.equal(WindowsConsole.bundledAvailable(files), false)
  fs.writeFileSync(files[0], '')
  assert.equal(WindowsConsole.bundledAvailable(files), false)
  fs.writeFileSync(files[1], '')
  assert.equal(WindowsConsole.bundledAvailable(files), true)

  // looked for where the pty library loads them from
  const expected = WindowsConsole.bundledFiles().map((file) => file.split(path.sep).slice(-4).join('/'))
  assert.deepEqual(expected, ['build/Release/conpty/conpty.dll', 'build/Release/conpty/OpenConsole.exe'])
})

test('inside the desktop app the files are looked for beside the app archive', () => {
  const win = 'C:\\Pinokio\\resources\\app.asar\\node_modules\\@homebridge\\node-pty-prebuilt-multiarch'
  assert.equal(
    WindowsConsole.outsideArchive(win, '\\'),
    'C:\\Pinokio\\resources\\app.asar.unpacked\\node_modules\\@homebridge\\node-pty-prebuilt-multiarch'
  )
  // already the real folder, or not in the desktop app at all: unchanged
  const unpacked = 'C:\\Pinokio\\resources\\app.asar.unpacked\\node_modules\\x'
  assert.equal(WindowsConsole.outsideArchive(unpacked, '\\'), unpacked)
  assert.equal(WindowsConsole.outsideArchive('C:\\src\\pinokiod\\node_modules\\x', '\\'), 'C:\\src\\pinokiod\\node_modules\\x')
  assert.equal(WindowsConsole.outsideArchive('/opt/app.asar/node_modules/x', '/'), '/opt/app.asar.unpacked/node_modules/x')
})

test('the pty library still takes the option this hands it', () => {
  // The option is passed straight to the library. If an upgrade renames or
  // drops it, Windows 10 would silently stay on the copy built into Windows.
  const root = path.dirname(require.resolve('@homebridge/node-pty-prebuilt-multiarch/package.json'))
  const source = fs.readFileSync(path.join(root, 'lib', 'windowsTerminal.js'), 'utf8')
  assert.match(source, /opt\.useConptyDll/)
})

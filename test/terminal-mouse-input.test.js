// Mouse input from a terminal page to the program, in both formats a program
// can ask for, and across reopening a running session.
//
//   SGR format (?1006h / ?1016h)   text, sent on the terminal's data channel
//   old format (no ?1006h)         bytes, sent on the terminal's binary channel
//
// A reopened session's terminal is rebuilt from ShellStateSync's serialized
// state. The serializer restores which mouse events were asked for but not the
// format (xtermjs/xterm.js#6174, open), so ShellStateSync adds the format back.
// It reads it from the headless terminal's mouse service, which is not public
// API: the first tests here fail if a library upgrade moves it.
//
// A finger drag in a full-screen program is replayed by the page as wheel steps.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const { Terminal } = require('@xterm/headless')
const { SerializeAddon } = require('xterm-addon-serialize')
const pty = require('@homebridge/node-pty-prebuilt-multiarch')

const Shell = require('../kernel/shell')
const Shells = require('../kernel/shells')
const ShellStateSync = require('../kernel/shell_state_sync')

function terminal() {
  const vt = new Terminal({ allowProposedApi: true, cols: 80, rows: 24 })
  const vts = new SerializeAddon()
  vt.loadAddon(vts)
  return { vt, vts }
}

function write(vt, data) {
  return new Promise((resolve) => vt.write(data, resolve))
}

// What a page that reopens the session ends up with: the program's output goes
// into the server-side terminal, its serialized state into a fresh terminal.
async function reopened(programOutput) {
  const server = terminal()
  const sync = new ShellStateSync({
    vt: server.vt,
    vts: server.vts,
    stripAnsi: Shell.prototype.stripAnsi,
    ready: true
  })
  await write(server.vt, programOutput)
  const { buf, cleaned } = sync.refresh(true)
  const page = terminal()
  await write(page.vt, buf)
  return {
    tracking: page.vt.modes.mouseTrackingMode,
    format: page.vt._core.coreMouseService.activeEncoding,
    cleaned: cleaned.trim()
  }
}

test('the headless terminal still exposes the mouse format where ShellStateSync reads it', async () => {
  const { vt } = terminal()
  assert.equal(vt._core.coreMouseService.activeEncoding, 'DEFAULT')
  await write(vt, '\x1b[?1006h')
  assert.equal(vt._core.coreMouseService.activeEncoding, 'SGR')
})

test('a reopened session keeps the SGR mouse format an agent TUI asked for', async () => {
  const state = await reopened('\x1b[?1049h\x1b[?1003h\x1b[?1006hhello')
  assert.deepEqual(state, { tracking: 'any', format: 'SGR', cleaned: 'hello' })
})

test('a reopened session keeps the SGR pixel mouse format', async () => {
  const state = await reopened('\x1b[?1000h\x1b[?1016hhello')
  assert.deepEqual(state, { tracking: 'vt200', format: 'SGR_PIXELS', cleaned: 'hello' })
})

test('a reopened session is not given a mouse format the program did not ask for', async () => {
  assert.deepEqual(await reopened('\x1b[?1000hhello'), { tracking: 'vt200', format: 'DEFAULT', cleaned: 'hello' })
  assert.deepEqual(await reopened('hello'), { tracking: 'none', format: 'DEFAULT', cleaned: 'hello' })
  assert.deepEqual(
    await reopened('\x1b[?1003h\x1b[?1006hhello\x1b[?1006l\x1b[?1003l'),
    { tracking: 'none', format: 'DEFAULT', cleaned: 'hello' }
  )
})

// wheel up at column 150, row 10 in the old format: ESC [ M, then one byte each
// for button (0x60), column (32 + 150 = 0xb6) and row (32 + 10 = 0x2a)
const OLD_FORMAT_REPORT = '\x1b[M\x60\xb6\x2a'
const OLD_FORMAT_BYTES = [0x1b, 0x5b, 0x4d, 0x60, 0xb6, 0x2a]

// The page side: server/public/terminal-input.js, called by every terminal page.
// The terminal here is a stand-in with the parts of the library's API it uses.
function page(t, { screen = 'normal', mouse = 'none' } = {}) {
  const dom = new JSDOM('<div class="xterm"><div class="xterm-screen"></div></div>', { runScripts: 'outside-only' })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(fs.readFileSync(path.resolve(__dirname, '../server/public/terminal-input.js'), 'utf8'))
  const element = window.document.querySelector('.xterm')
  // 10 rows of 20px; a hidden terminal measures 0
  const screenSize = { height: 200, measured: 0 }
  Object.defineProperty(element.querySelector('.xterm-screen'), 'clientHeight', {
    get() {
      screenSize.measured += 1
      return screenSize.height
    }
  })
  const term = {
    element,
    rows: 10,
    buffer: { active: { type: screen } },
    modes: { mouseTrackingMode: mouse },
    onBinary(handler) { term.binary = handler }
  }
  const wheel = []
  element.addEventListener('wheel', (event) => wheel.push(event.deltaY))
  const touch = (type, ...ys) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true })
    event.touches = ys.map((clientY) => ({ clientX: 50, clientY }))
    element.dispatchEvent(event)
    return event
  }
  // a page with a shell and an open connection
  const connection = { ws: { readyState: window.WebSocket.OPEN }, shell: 'shell-1' }
  const attach = () => window.PinokioTerminalInput.attach(term, () => connection, () => connection.shell)
  return { window, term, wheel, touch, attach, connection, screenSize }
}

test('a terminal page sends the binary channel to its shell, marked binary', (t) => {
  const { window, term } = page(t)
  const sentMessages = []
  const state = { socket: null, shellId: null }
  window.PinokioTerminalInput.attach(term, () => state.socket, () => state.shellId)

  // before the page has a connection or a shell: nothing is sent, nothing opened
  term.binary(OLD_FORMAT_REPORT)
  // copied, because the message object is made inside the page's own context
  state.socket = { ws: null, emit: (message) => sentMessages.push({ ...message }) }
  state.shellId = 'shell-1'
  term.binary(OLD_FORMAT_REPORT)
  assert.deepEqual(sentMessages, [])

  // still connecting (a reconnect): sending now would throw
  state.socket.ws = { readyState: window.WebSocket.CONNECTING }
  term.binary(OLD_FORMAT_REPORT)
  assert.deepEqual(sentMessages, [])

  state.socket.ws = { readyState: window.WebSocket.OPEN }
  term.binary(OLD_FORMAT_REPORT)
  assert.deepEqual(sentMessages, [{ key: OLD_FORMAT_REPORT, id: 'shell-1', binary: true }])
})

test('a finger drag in a full-screen program is replayed as one wheel step per row', (t) => {
  const { wheel, touch, attach } = page(t, { screen: 'alternate' })
  attach()
  touch('touchstart', 300)
  // 5px: not a row yet, but already taken from the browser, which would pan the page
  assert.equal(touch('touchmove', 295).defaultPrevented, true)
  assert.deepEqual(wheel, [])
  // 65px up in all: three rows down the program's content, 5px carried over
  touch('touchmove', 235)
  assert.deepEqual(wheel, [1, 1, 1])
  // back down past the start
  touch('touchmove', 280)
  assert.deepEqual(wheel, [1, 1, 1, -1, -1])
})

test('a finger drag scrolls a program that tracks the mouse on the normal screen', (t) => {
  const { wheel, touch, attach } = page(t, { mouse: 'vt200' })
  attach()
  touch('touchstart', 300)
  touch('touchmove', 260)
  assert.deepEqual(wheel, [1, 1])
})

test('scrolling before a paste keeps mouse reports and arrow keys out of the tab preview', (t) => {
  const { window } = page(t)
  for (const script of ['terminal_input_utils.js', 'terminal_input_tracker.js']) {
    window.eval(fs.readFileSync(path.resolve(__dirname, '../server/public', script), 'utf8'))
  }
  const tracker = new window.TerminalInputTracker()
  const previews = []
  tracker.submit = (line) => previews.push(line)
  const handlers = { capture: (text) => tracker.capture(text) }
  for (const chunk of ['echo ', '\x1b[<64;12;5M', '\x1b[<0;12;5m', '\x1b[A\x1b[B', '\x1bOA\x1bOB', '[A\r']) {
    window.processTerminalInputData(chunk, handlers)
  }
  assert.deepEqual(previews, ['echo [A'])
})

test('bracketed paste markers stay out of the pasted and following tab previews', () => {
  const { processTerminalInputData } = require('../server/public/terminal_input_utils')
  const { TerminalInputTracker } = require('../server/public/terminal_input_tracker')
  const tracker = new TerminalInputTracker()
  const previews = []
  tracker.submit = (line) => previews.push(line)
  const handlers = { capture: (text) => tracker.capture(text) }
  processTerminalInputData('\x1b[200~echo hello\r\x1b[201~', handlers)
  processTerminalInputData('next\r', handlers)
  assert.deepEqual(previews, ['echo hello', 'next'])
})

test('at a shell prompt a finger drag is left to the terminal and sends nothing', (t) => {
  const { wheel, touch, attach, screenSize } = page(t)
  attach()
  touch('touchstart', 300)
  assert.equal(touch('touchmove', 200).defaultPrevented, false)
  // and costs nothing: the terminal is not measured while its scrollback scrolls
  assert.equal(screenSize.measured, 0)
  assert.deepEqual(wheel, [])
})

test('two fingers (a pinch) are not a scroll', (t) => {
  const { wheel, touch, attach } = page(t, { screen: 'alternate' })
  attach()
  touch('touchstart', 300, 400)
  touch('touchmove', 200, 400)
  touch('touchstart', 300)
  touch('touchmove', 250, 400)
  touch('touchmove', 200)
  assert.deepEqual(wheel, [])
})

// What can change while the finger is still down.
test('a drag stops being replayed when the program exits under the finger', (t) => {
  const { term, wheel, touch, attach } = page(t, { screen: 'alternate' })
  attach()
  touch('touchstart', 300)
  touch('touchmove', 260)
  assert.deepEqual(wheel, [1, 1])
  // back at the shell prompt: wheel steps here could reach the shell as arrow keys
  term.buffer.active.type = 'normal'
  assert.equal(touch('touchmove', 100).defaultPrevented, false)
  term.buffer.active.type = 'alternate'
  touch('touchmove', 40)
  assert.deepEqual(wheel, [1, 1])
})

test('a drag that began at a shell prompt does not reach a program that opens under it', (t) => {
  const { term, wheel, touch, attach } = page(t)
  attach()
  touch('touchstart', 300)
  term.buffer.active.type = 'alternate'
  assert.equal(touch('touchmove', 200).defaultPrevented, false)
  assert.deepEqual(wheel, [])
})

test('a drag does not reach a shell that replaced the one it began on', (t) => {
  const { wheel, touch, attach, connection } = page(t, { screen: 'alternate' })
  attach()
  touch('touchstart', 300)
  touch('touchmove', 280)
  assert.deepEqual(wheel, [1])
  connection.shell = 'shell-2'
  touch('touchmove', 200)
  assert.deepEqual(wheel, [1])
})

test('a drag over a terminal that has been hidden is dropped', (t) => {
  const { wheel, touch, attach, screenSize } = page(t, { screen: 'alternate' })
  attach()
  touch('touchstart', 300)
  // no row height: the distance cannot be turned into rows
  screenSize.height = 0
  touch('touchmove', 200)
  assert.deepEqual(wheel, [])
})

test('nothing is replayed while the connection is not open', (t) => {
  const { window, wheel, touch, attach, connection } = page(t, { screen: 'alternate' })
  attach()
  connection.ws.readyState = window.WebSocket.CONNECTING
  touch('touchstart', 300)
  touch('touchmove', 200)
  assert.deepEqual(wheel, [])

  // lost while the finger is down: the rest of the drag is dropped too
  connection.ws.readyState = window.WebSocket.OPEN
  touch('touchstart', 300)
  touch('touchmove', 280)
  connection.ws.readyState = window.WebSocket.CONNECTING
  touch('touchmove', 200)
  assert.deepEqual(wheel, [1])
})

function shellsWith(session, platform = process.platform) {
  const shells = new Shells({ platform })
  shells.get = () => session
  return shells
}

test('Unix shells receive the original legacy mouse bytes even at wide columns', () => {
  for (const platform of ['darwin', 'linux']) {
    const received = []
    const shells = shellsWith({ emit: (message) => received.push(message) }, platform)
    shells.emit({ id: 'a', emit: OLD_FORMAT_REPORT, binary: true })
    assert.deepEqual(received, [Buffer.from(OLD_FORMAT_BYTES)])
  }
})

test('Windows drops only legacy mouse reports beyond column or row 95', () => {
  const received = []
  const shells = shellsWith({ emit: (message) => received.push(message) }, 'win32')
  const lastValid = '\x1b[M\x60\x7f\x7f'
  const otherBinary = '\x1b[X\x60\x80\x80'
  for (const emit of [lastValid, '\x1b[M\x60\x80\x7f', '\x1b[M\x60\x7f\x80', otherBinary]) {
    assert.equal(shells.emit({ id: 'a', emit, binary: true }), true)
  }
  const sgr = '\x1b[<64;164;5M'
  shells.emit({ id: 'a', emit: sgr })
  assert.deepEqual(received, [Buffer.from(lastValid, 'binary'), Buffer.from(otherBinary, 'binary'), sgr])
})

test('typed text and pastes are still passed on as text', () => {
  const received = []
  const shells = shellsWith({ emit: (message) => received.push(message) })
  shells.emit({ id: 'a', emit: 'ls\r' })
  shells.emit({ id: 'a', emit: 'pasted', paste: true })
  assert.deepEqual(received, ['ls\r', '\x1b[200~pasted\x1b[201~'])
})

test('the shell writes bytes to the program unchanged', () => {
  const written = []
  const shell = Object.create(Shell.prototype)
  shell.input = true
  shell.ptyProcess = { write: (data) => written.push(data) }
  shell.stateSync = { noteInput() {} }
  shell.emit(Buffer.from(OLD_FORMAT_REPORT, 'binary'))
  assert.equal(written.length, 1)
  assert.deepEqual([...written[0]], OLD_FORMAT_BYTES)
})

// The pty library documents text input only. This is the check that bytes
// written to it arrive at the program one for one (as text, 0xb6 would arrive
// as the two bytes c2 b6).
test('a program receives an old-format mouse report byte for byte', { skip: process.platform === 'win32' }, async () => {
  const output = await new Promise((resolve, reject) => {
    // "ready" is printed once stty has put the terminal in raw mode
    const child = pty.spawn('/bin/sh', ['-c', 'stty raw -echo; printf ready; head -c 6 | od -An -tx1'], {
      name: 'xterm-color',
      cols: 200,
      rows: 30
    })
    let out = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`timed out, output so far: ${JSON.stringify(out)}`))
    }, 10000)
    let written = false
    child.onData((data) => {
      out += data
      if (!written && out.includes('ready')) {
        written = true
        child.write(Buffer.from(OLD_FORMAT_REPORT, 'binary'))
      }
    })
    child.onExit(() => {
      clearTimeout(timer)
      resolve(out)
    })
  })
  assert.equal(output.replace('ready', '').trim().split(/\s+/).join(' '), '1b 5b 4d 60 b6 2a')
})

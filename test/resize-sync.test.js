// The size a terminal page sends to its shell (server/public/resizeSync.js),
// driven with the packets a script's page gets, in the order it gets them.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(path.resolve(__dirname, '../server/public/resizeSync.js'), 'utf8')

// A page: its terminal, the id of the shell it believes it is on, and what it
// has sent. `connect` and `stream` do what the page does on those packets.
const page = (cols, rows) => {
  const window = {}
  vm.runInNewContext(source, { window })
  const sent = []
  const term = { cols, rows }
  let shellId = null
  const sync = window.PinokioResizeSync.create({
    term,
    socket: { run: (message) => sent.push({ id: message.id, cols: message.resize.cols, rows: message.resize.rows }) },
    getShellId: () => shellId,
  })
  return {
    term, sent, sync,
    launch() { sync.reset() },
    connect(shell) {
      if (shell) shellId = shell
      if (shellId) sync.sendInitial()
    },
    stream(id) {
      if (id) shellId = id
      sync.shellSeen(shellId)
    },
  }
}

test('the first shell of a first run is sent the page size', () => {
  const p = page(120, 40)
  p.launch()
  p.connect(null) // nothing has run under this script before
  p.stream('shell-1')
  assert.deepEqual(p.sent, [{ id: 'shell-1', cols: 120, rows: 40 }])
})

test('a run started again sends its size to the new shell, not only to the finished one it was handed', () => {
  const p = page(260, 61)
  p.launch()
  // the page is one column wider by the time the server answers
  p.term.cols = 261
  // the server hands over the last shell of the earlier run, which is finished
  p.connect('old-run-last-shell')
  assert.deepEqual(p.sent, [{ id: 'old-run-last-shell', cols: 261, rows: 61 }])
  // output arrives from the new run's first shell, started at the launch size
  p.stream('new-run-shell-1')
  assert.deepEqual(p.sent[1], { id: 'new-run-shell-1', cols: 261, rows: 61 })
  assert.equal(p.sent.length, 2)
})

test('every step of a run is a new shell and each is sent the size once', () => {
  const p = page(100, 30)
  p.launch()
  p.connect(null)
  p.stream('step-1')
  p.stream('step-1')
  p.stream('step-1')
  // resized while step 1 runs: goes to step 1 as before
  p.term.cols = 140
  p.sync.sendResize(p.term.cols, p.term.rows)
  p.stream('step-2')
  p.stream('step-2')
  p.stream('step-3')
  assert.deepEqual(p.sent, [
    { id: 'step-1', cols: 100, rows: 30 },
    { id: 'step-1', cols: 140, rows: 30 },
    { id: 'step-2', cols: 140, rows: 30 },
    { id: 'step-3', cols: 140, rows: 30 },
  ])
})

test('output with no shell id sends nothing', () => {
  const p = page(100, 30)
  p.launch()
  p.stream(null)
  assert.deepEqual(p.sent, [])
})

test('every page that shows a shell reports each shell it gets output from', () => {
  // Each page's own handling of a stream packet is inline in its view. If the
  // call goes from one, a shell started again under that page is back to
  // having its size sent only to a finished shell.
  for (const name of ['terminal.ejs', 'shell.ejs', 'pro.ejs']) {
    const view = fs.readFileSync(path.resolve(__dirname, '../server/views', name), 'utf8')
    const stream = view.slice(view.indexOf('packet.type === "stream"'))
    const handler = stream.slice(0, stream.indexOf("packet.type === 'disconnect'"))
    assert.ok(handler.length > 0, name)
    assert.match(handler, /shell_id = packet\.data\.id[\s\S]*resizeSync\.shellSeen\(shell_id\)/, name)
    assert.doesNotMatch(handler, /sendInitial/, name)
  }
})

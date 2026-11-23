// The strip a terminal page shows when a plugin's tool was started without the
// request (server/public/request-strip.js). The real script runs in a page that
// has only the terminal's place, with a stand-in for the terminal that writes
// down what it is given.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const source = fs.readFileSync(path.resolve(__dirname, '../server/public/request-strip.js'), 'utf8')
const LINE = 'My message is in sessions/s1/request.md. Read it and respond as if I had typed it here.'
const ADDRESS = `http://127.0.0.1:42000/run/plugin/tool/pinokio.js?cwd=%2Fw&session=s1&prompt=${encodeURIComponent(LINE)}`

function page(t, address = ADDRESS, storage) {
  const dom = new JSDOM('<!doctype html><body><div class="wrap"><div id="terminal"></div></div></body>', {
    url: address,
    runScripts: 'outside-only',
  })
  t.after(() => dom.window.close())
  const { window } = dom
  if (storage) for (const [key, value] of Object.entries(storage)) window.sessionStorage.setItem(key, value)
  const pasted = []
  const keys = []
  const term = { paste: (text) => pasted.push(text), input: (data) => keys.push(data), focus() {} }
  window.eval(source)
  if (!storage || !storage.late) window.PinokioRequestStrip.attach(term)
  const strip = () => window.document.querySelector('.request-strip')
  const start = (method, params) => window.PinokioRequestStrip.step({ type: 'start', data: { method, params } })
  return { window, strip, start, pasted, keys, term }
}
const TOOL = { message: 'freebuff', path: '/w', input: true }

test('a tool started by a command without the request: the strip, above the terminal', (t) => {
  const p = page(t)
  assert.equal(p.strip(), null)
  p.start('shell.run', TOOL)
  assert.ok(p.strip())
  assert.equal(p.strip().nextElementSibling.id, 'terminal')
  assert.equal(p.strip().querySelector('.request-strip__title').textContent, 'This tool started without your message')
})

test('Send pastes the request line into the terminal, presses Enter a moment later, and the strip goes for good', async (t) => {
  const p = page(t)
  p.start('shell.run', TOOL)
  assert.equal(p.strip().querySelector('.request-strip__send').textContent, 'Send message')
  p.strip().querySelector('.request-strip__send').click()
  assert.deepEqual(p.pasted, [LINE])
  assert.deepEqual(p.keys, [], 'Enter does not come with the paste')
  assert.equal(p.strip(), null)
  for (let i = 0; i < 100 && p.keys.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(p.keys, ['\r'])
  p.start('shell.run', TOOL)
  assert.equal(p.strip(), null)
})

test('dismissed, it stays away', (t) => {
  const p = page(t)
  p.start('shell.run', TOOL)
  p.strip().querySelector('.request-strip__close').click()
  assert.equal(p.strip(), null)
  assert.deepEqual(p.pasted, [])
  p.start('shell.run', TOOL)
  assert.equal(p.strip(), null)
})

test('a command that holds the request shows nothing, however it is written', (t) => {
  for (const message of [`codex '${LINE}'`, { _: ['claude', LINE] }, { _: ['opencode'], prompt: LINE }]) {
    const p = page(t)
    p.start('shell.run', { message, path: '/w', input: true })
    assert.equal(p.strip(), null)
  }
})

test('the request held by an earlier step counts for the steps after it', (t) => {
  const p = page(t)
  p.start('fs.write', { path: 'ask.txt', text: LINE })
  p.start('shell.run', TOOL)
  assert.equal(p.strip(), null)
})

test('nothing shows for a step that takes no typing, a launch without a request, or other packets', (t) => {
  const p = page(t)
  p.start('shell.run', { message: 'npm install -g freebuff' })
  p.start('exec', { message: 'cursor .' })
  p.window.PinokioRequestStrip.step({ type: 'stream', data: { raw: 'hello' } })
  p.window.PinokioRequestStrip.step({ type: 'start', data: { title: 'Started' } })
  assert.equal(p.strip(), null)

  const bare = page(t, 'http://127.0.0.1:42000/run/plugin/tool/pinokio.js?cwd=%2Fw&session=s2')
  bare.start('shell.run', TOOL)
  assert.equal(bare.strip(), null)
})

test('the page loaded again: a strip that was showing comes back with the terminal, one that was answered does not', (t) => {
  const showing = page(t, ADDRESS, { 'pinokio:request-strip:s1': 'shown', late: 'yes' })
  assert.equal(showing.strip(), null, 'not before the page has its terminal')
  showing.window.PinokioRequestStrip.attach(showing.term)
  assert.ok(showing.strip())
  const answered = page(t, ADDRESS, { 'pinokio:request-strip:s1': 'done' })
  assert.equal(answered.strip(), null)
  answered.start('shell.run', TOOL)
  assert.equal(answered.strip(), null)
})

test('a packet the strip cannot read does not stop the page', (t) => {
  const p = page(t)
  const odd = { type: 'start', data: { method: 'shell.run', get params() { throw new Error('no') } } }
  assert.doesNotThrow(() => p.window.PinokioRequestStrip.step(odd))
})

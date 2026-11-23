// The card for a plugin that opens a desktop app (server/public/agent-bar-launch.js).
//
// The real script runs here with the bar's real helpers. The plugin's page is a
// stand-in that has only what the card looks for (the page's Stop, the folder
// question), and what that page would tell its parent is sent by the test.
// Layout and the look of the card are not covered: this page lays nothing out.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM, ResourceLoader } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')

class PluginPage extends ResourceLoader {
  fetch() {
    const page = Promise.resolve(Buffer.from('<!doctype html><div class="run"><button class="stop"></button></div><div id="terminal"></div>'))
    // a page still on its way when the test's window closes
    page.abort = () => {}
    return page
  }
}

const MENU = {
  menu: [
    { href: '/pinokio/run/plugin/codex/pinokio.js', title: 'Codex', category: 'cli', default: true },
    { href: '/pinokio/run/plugin/codex-desktop/pinokio.js', title: 'Codex Desktop', category: 'ide', link: 'https://openai.com/codex', image: '/codex.png' },
    { href: '/pinokio/run/plugin/cursor/pinokio.js', title: 'Cursor', category: 'ide', link: 'https://cursor.com' },
  ],
}
const DESKTOP = '/pinokio/run/plugin/codex-desktop/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo&session=s1&ask_ai=1'
const pause = (window, ms) => new Promise((resolve) => window.setTimeout(resolve, ms))

async function page(t, options = {}) {
  const dom = new JSDOM('<!doctype html><body class="main-sidebar-page"><header class="navheader"><h1><div class="flexible"></div></h1></header></body>', {
    url: 'http://127.0.0.1:42000/home',
    resources: new PluginPage(),
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  window.innerWidth = 1760
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.Element.prototype.getBoundingClientRect = () => ({ left: 300, top: 8, right: 900, bottom: 40, width: 600, height: 32 })
  window.fetch = async (url) => {
    if (url === '/info/shells') return { ok: true, json: async () => [] }
    return { ok: true, json: async () => MENU }
  }
  const visited = []
  window.open = (...args) => { visited.push(args) }
  const names = ['agent-bar.js', 'agent-bar-launch.js'].concat(options.dock ? ['agent-bar-panel.js'] : [])
  for (const name of names) window.eval(script(name))
  await window.PinokioAgentBar.ready
  const launch = window.PinokioAgentBarLaunch
  Object.assign(launch.times, { close: 60, start: 400, run: 400, answer: 80, poll: 10 }, options.times)

  const H = window.PinokioAgentBar.helpers
  const tools = MENU.menu.map((plugin) => Object.assign(H.mapPluginMenuToTools([plugin])[0], { href: plugin.href }))
  const calls = []
  const dock = {
    tools,
    open: (session, settings) => calls.push(['open', session.key, settings]),
    show: (session) => calls.push(['show', session.key]),
  }
  const session = { key: '/plugin/codex-desktop/pinokio.js|/home/api/demo|s1', kind: 'agent', label: 'Codex Desktop', placeName: 'demo' }
  const card = () => document.querySelector('.agent-launch__card')
  const frame = () => document.querySelector('.agent-launch__frame')
  // the plugin's page, once it is there, with its Stop presses counted
  const loaded = async () => {
    const target = frame()
    for (let i = 0; i < 100 && !(target.contentDocument && target.contentDocument.querySelector('.stop')); i += 1) await pause(window, 10)
    const doc = target.contentDocument
    const pressed = { stop: 0 }
    doc.querySelector('.stop').addEventListener('click', () => { pressed.stop += 1 })
    return { doc, pressed }
  }
  // what the plugin's page tells the page it is shown in
  const tell = (data, source) => window.dispatchEvent(new window.MessageEvent('message', { data, source: source || frame().contentWindow }))
  const step = (name, data) => tell({ type: 'pinokio:session-step', step: name, data })
  const text = (selector) => {
    const node = card() && card().querySelector(selector)
    return node && !node.hidden ? node.textContent : ''
  }
  const buttons = () => Array.from(card().querySelectorAll('.agent-launch__actions button')).map((button) => button.textContent)
  const press = (label) => Array.from(card().querySelectorAll('.agent-launch__actions button')).find((button) => button.textContent === label).click()
  return { window, document, launch, dock, calls, session, card, frame, loaded, tell, step, text, buttons, press, visited }
}

test('a plugin that runs in a terminal is left to the dock', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  const taken = p.launch.take({ key: 'k', kind: 'agent' }, '/pinokio/run/plugin/codex/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo', p.dock)
  assert.equal(taken, false)
  assert.equal(p.card(), null)
  // so is a shell, and a plugin the list does not know
  assert.equal(p.launch.take({ key: 's', kind: 'shell' }, DESKTOP, p.dock), false)
  assert.equal(p.launch.take({ key: 'u', kind: 'agent' }, '/pinokio/run/plugin/unknown/pinokio.js', p.dock), false)
})

test('a desktop app: opening, then opened, then the card closes by itself', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  assert.equal(p.launch.take(p.session, DESKTOP, p.dock), true)
  assert.equal(p.card().dataset.open, 'true')
  assert.equal(p.text('.agent-launch__title'), 'Opening Codex Desktop…')
  assert.equal(p.text('.agent-launch__sub'), 'demo')
  assert.ok(p.card().querySelector('.agent-launch__spinner'))
  assert.equal(p.card().querySelector('.agent-launch__close').hidden, true)
  // the plugin is started by loading its own page, with what was asked
  assert.equal(new URL(p.frame().src).pathname + new URL(p.frame().src).search, DESKTOP)
  assert.ok(p.frame().hasAttribute('data-skip-startup-focus'))

  const { pressed } = await p.loaded()
  p.tell({ type: 'start', data: { current: 0, total: 2 } })
  assert.equal(p.text('.agent-launch__title'), 'Opening Codex Desktop…')
  // the plugin has reached its step that waits for Stop: the app is open
  p.step('process.wait.start', { title: 'Launched', description: 'Click the stop button to stop watching file changes' })
  assert.equal(p.text('.agent-launch__title'), 'Opened in Codex Desktop')
  assert.ok(p.card().querySelector('.agent-launch__check'))
  assert.equal(pressed.stop, 1, 'the page\'s own Stop ends the waiting plugin')
  assert.equal(p.card().querySelector('.agent-launch__timer').hidden, false)

  await pause(p.window, 150)
  assert.equal(p.card().dataset.open, 'false')
  await pause(p.window, 300)
  assert.equal(p.card(), null, 'the card, and the page in it, are gone')
  assert.deepEqual(p.calls, [], 'the dock is asked for no window')
})

test('pointing at the card holds it open', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(p.session, DESKTOP, p.dock)
  await p.loaded()
  p.tell({ type: 'start' })
  p.step('process.wait.start', {})
  p.card().dispatchEvent(new p.window.MouseEvent('mouseenter'))
  await pause(p.window, 200)
  assert.equal(p.card().dataset.open, 'true')
  p.card().dispatchEvent(new p.window.MouseEvent('mouseleave'))
  await pause(p.window, 150)
  assert.equal(p.card().dataset.open, 'false')
})

test('a plugin whose steps simply end has opened the app too, and nothing is stopped', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(Object.assign({}, p.session, { key: 'cursor' }), '/pinokio/run/plugin/cursor/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo', p.dock)
  const { pressed } = await p.loaded()
  // an end before any start is not this plugin's end
  p.tell({ type: 'disconnect' })
  assert.equal(p.text('.agent-launch__title'), 'Opening Cursor…')
  p.tell({ type: 'start' })
  p.tell({ type: 'disconnect' })
  assert.equal(p.text('.agent-launch__title'), 'Opened in Cursor')
  assert.equal(pressed.stop, 0)
})

test('a step that waits for something else is not "opened"', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(p.session, DESKTOP, p.dock)
  await p.loaded()
  p.tell({ type: 'start' })
  p.step('process.wait.start', { title: 'Warming up', sec: 5 })
  p.step('process.wait.start', { title: 'Waiting for the server', url: 'http://localhost:1234' })
  assert.equal(p.text('.agent-launch__title'), 'Opening Codex Desktop…')
})

test('an error keeps the card, with the reason, the plugin\'s homepage and a way to try again', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(p.session, DESKTOP, p.dock)
  await p.loaded()
  const first = p.frame()
  p.tell({ type: 'start' })
  p.step('error', 'Error: Nothing on this computer could open the codex: link. The app for it may not be installed.\nopen exited with code 1\n    at URI.open (/kernel/api/uri/index.js:50:13)')
  // the end that follows an error changes nothing
  p.tell({ type: 'disconnect' })
  await pause(p.window, 20)
  assert.equal(p.text('.agent-launch__title'), 'Couldn\'t open Codex Desktop')
  assert.equal(p.text('.agent-launch__sub'), 'Nothing on this computer could open the codex: link. The app for it may not be installed.')
  assert.ok(p.card().querySelector('.agent-launch__warn'))
  assert.deepEqual(p.buttons(), ['Get Codex Desktop', 'Try again', 'Show details'])
  assert.equal(p.card().querySelector('.agent-launch__close').hidden, false)

  const details = p.card().querySelector('.agent-launch__details')
  assert.equal(details.hidden, true)
  p.press('Show details')
  assert.equal(details.hidden, false)
  assert.equal(details.textContent, 'Nothing on this computer could open the codex: link. The app for it may not be installed.\nopen exited with code 1')
  assert.deepEqual(p.buttons(), ['Get Codex Desktop', 'Try again', 'Hide details'])

  p.press('Get Codex Desktop')
  assert.deepEqual(p.visited, [['https://openai.com/codex', '_blank', 'noopener']])

  // it stays until it is dismissed
  await pause(p.window, 500)
  assert.equal(p.card().dataset.open, 'true')
  assert.deepEqual(p.calls, [])

  p.press('Try again')
  assert.equal(p.text('.agent-launch__title'), 'Opening Codex Desktop…')
  assert.notEqual(p.frame(), first, 'the plugin\'s page is loaded again')
  assert.equal(p.document.querySelectorAll('.agent-launch__frame').length, 1)
  assert.deepEqual(p.buttons(), [])

  p.tell({ type: 'start' })
  p.step('error', 'Error: again')
  await pause(p.window, 20)
  // one line of error: nothing more to show
  assert.deepEqual(p.buttons(), ['Get Codex Desktop', 'Try again'])
  p.card().querySelector('.agent-launch__close').click()
  assert.equal(p.card().dataset.open, 'false')
})

test('a plugin that says something instead keeps the card, with its words and its link', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(Object.assign({}, p.session, { key: 'cursor' }), '/pinokio/run/plugin/cursor/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo', p.dock)
  await p.loaded()
  p.tell({ type: 'start' })
  p.step('notify', { html: 'Cursor is <b>not installed</b>. Click to visit the Cursor homepage to download', href: 'https://www.cursor.com', target: '_blank' })
  p.tell({ type: 'disconnect' })
  assert.equal(p.text('.agent-launch__title'), 'Cursor')
  assert.equal(p.text('.agent-launch__sub'), 'Cursor is not installed. Click to visit the Cursor homepage to download')
  assert.deepEqual(p.buttons(), ['Open cursor.com', 'Try again'])
  p.press('Open cursor.com')
  assert.deepEqual(p.visited, [['https://www.cursor.com/', '_blank', 'noopener']])
  await pause(p.window, 500)
  assert.equal(p.card().dataset.open, 'true')

  // a link that is not a web address gets no button
  p.press('Try again')
  p.tell({ type: 'start' })
  p.step('notify', { html: 'Hello', href: 'javascript:alert(1)' })
  assert.deepEqual(p.buttons(), ['Try again'])
})

test('Pinokio\'s question about the folder is shown in the card', { timeout: 5000 }, async (t) => {
  const p = await page(t, { times: { start: 150 } })
  p.launch.take(p.session, DESKTOP, p.dock)
  const { doc } = await p.loaded()
  assert.equal(p.card().dataset.stage, 'false')
  const question = doc.createElement('div')
  question.className = 'ai-consent-overlay is-visible'
  doc.body.appendChild(question)
  await pause(p.window, 40)
  assert.equal(p.card().dataset.stage, 'true')
  assert.equal(p.text('.agent-launch__title'), 'Codex Desktop needs your OK')
  assert.equal(p.card().querySelector('.agent-launch__close').hidden, false)
  // however long the answer takes, the card waits
  await pause(p.window, 300)
  assert.equal(p.card().dataset.open, 'true')
  assert.deepEqual(p.calls, [])

  // allowed: the plugin starts and the card carries on
  question.remove()
  await pause(p.window, 40)
  assert.equal(p.card().dataset.stage, 'false')
  assert.equal(p.text('.agent-launch__title'), 'Opening Codex Desktop…')
  p.tell({ type: 'start' })
  p.step('process.wait.start', {})
  assert.equal(p.text('.agent-launch__title'), 'Opened in Codex Desktop')
})

test('the folder question answered and the plugin started before the card looked again: the page is put away', { timeout: 5000 }, async (t) => {
  // the card looks for the question less often than the plugin takes to start
  const p = await page(t, { times: { poll: 60 } })
  p.launch.take(p.session, DESKTOP, p.dock)
  const { doc } = await p.loaded()
  const question = doc.createElement('div')
  question.className = 'ai-consent-overlay is-visible'
  doc.body.appendChild(question)
  await pause(p.window, 120)
  assert.equal(p.card().dataset.stage, 'true')
  question.remove()
  p.tell({ type: 'start' })
  assert.equal(p.card().dataset.stage, 'false')
  assert.equal(p.text('.agent-launch__title'), 'Opening Codex Desktop…')
  p.step('process.wait.start', {})
  assert.equal(p.card().dataset.stage, 'false')
  assert.equal(p.text('.agent-launch__title'), 'Opened in Codex Desktop')
})

test('the folder question cancelled: nothing starts and the card goes', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(p.session, DESKTOP, p.dock)
  const { doc } = await p.loaded()
  const question = doc.createElement('div')
  question.className = 'ai-consent-overlay is-visible'
  doc.body.appendChild(question)
  await pause(p.window, 40)
  question.remove()
  await pause(p.window, 200)
  assert.equal(p.card().dataset.open, 'false')
  assert.deepEqual(p.calls, [])
})

test('a page that never starts the plugin is handed to the dock, to load in a window', { timeout: 5000 }, async (t) => {
  const p = await page(t, { times: { start: 80 } })
  p.launch.take(p.session, DESKTOP, p.dock)
  await pause(p.window, 200)
  assert.equal(p.card(), null)
  // (the settings object is made in the page, so it is compared as text)
  assert.equal(JSON.stringify(p.calls), JSON.stringify([['open', p.session.key, { launchUrl: DESKTOP, window: true }]]))
})

test('a plugin that starts and gets nowhere is handed to the dock, to show if it still runs', { timeout: 5000 }, async (t) => {
  const p = await page(t, { times: { run: 80 } })
  p.launch.take(p.session, DESKTOP, p.dock)
  await p.loaded()
  p.tell({ type: 'start' })
  // every step says it starts; only the first one counts
  await pause(p.window, 50)
  p.tell({ type: 'start' })
  await pause(p.window, 60)
  assert.equal(p.card(), null)
  assert.deepEqual(p.calls, [['show', p.session.key]])
})

test('only the card\'s own page is listened to', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(p.session, DESKTOP, p.dock)
  await p.loaded()
  p.tell({ type: 'start' }, p.window)
  p.tell({ type: 'pinokio:session-step', step: 'error', data: 'Error: from another page' }, p.window)
  p.tell({ type: 'disconnect' }, null)
  assert.equal(p.text('.agent-launch__title'), 'Opening Codex Desktop…')
})

test('the same launch sent again replaces its card', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(p.session, DESKTOP, p.dock)
  p.launch.take(p.session, DESKTOP, p.dock)
  assert.equal(p.document.querySelectorAll('.agent-launch__card').length, 1)
  p.launch.take(Object.assign({}, p.session, { key: 'other' }), DESKTOP, p.dock)
  assert.equal(p.document.querySelectorAll('.agent-launch__card').length, 2)
})

test('the dock: a desktop app gets the card and no window or tab; a terminal agent gets its window', { timeout: 5000 }, async (t) => {
  const p = await page(t, { dock: true })
  const { document, window } = p
  for (let i = 0; i < 50 && typeof window.PinokioAgentBar.deliver !== 'function'; i += 1) await pause(window, 10)
  // the dock knows the plugins before a send
  await pause(window, 50)

  assert.equal(window.PinokioAgentBar.deliver({
    type: 'ask', cwd: '/home/api/demo', prompt: 'hello', tool: { label: 'Codex Desktop' },
    url: '/pinokio/run/plugin/codex-desktop/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo&session=s1&ask_ai=1&prompt=hello',
  }), true)
  assert.equal(document.querySelectorAll('.agent-launch__card').length, 1)
  assert.equal(document.querySelectorAll('.agent-bar-panel').length, 0)
  assert.equal(document.querySelectorAll('.agent-dock__tab').length, 0)
  assert.equal(new URL(p.frame().src).searchParams.get('prompt'), 'hello')

  assert.equal(window.PinokioAgentBar.deliver({
    type: 'ask', cwd: '/home/api/demo', prompt: 'hello', tool: { label: 'Codex' },
    url: '/pinokio/run/plugin/codex/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo&session=s2&ask_ai=1&prompt=hello',
  }), true)
  assert.equal(document.querySelectorAll('.agent-launch__card').length, 1)
  assert.equal(document.querySelectorAll('.agent-bar-panel').length, 1)
})

test('the dock: a launch the card hands back opens in a window', { timeout: 5000 }, async (t) => {
  const p = await page(t, { dock: true, times: { start: 60 } })
  const { document, window } = p
  for (let i = 0; i < 50 && typeof window.PinokioAgentBar.deliver !== 'function'; i += 1) await pause(window, 10)
  await pause(window, 50)
  window.PinokioAgentBar.deliver({
    type: 'ask', cwd: '/home/api/demo', tool: { label: 'Codex Desktop' },
    url: '/pinokio/run/plugin/codex-desktop/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo&session=s1&ask_ai=1',
  })
  assert.equal(document.querySelectorAll('.agent-bar-panel').length, 0)
  await pause(window, 150)
  assert.equal(document.querySelectorAll('.agent-launch__card').length, 0)
  const frame = document.querySelector('.agent-bar-panel .agent-bar-panel__frame')
  assert.ok(frame, 'the session\'s page is in a dock window')
  assert.equal(new URL(frame.src).pathname, '/pinokio/run/plugin/codex-desktop/pinokio.js')
})

// ---- a launch with a request ----
const LINE = 'My message is in .pinokio-sessions/s1/request.md. Read it and respond as if I had typed it here.'
const withRequest = (address) => `${address}&prompt=${encodeURIComponent(LINE)}`

test('a desktop app opened with a request: the card stays, with the request to copy, whatever the plugin did with it', { timeout: 5000 }, async (t) => {
  // a plugin that hands the request to the app, and one that leaves it out
  const launches = [
    [DESKTOP, 'Codex Desktop', { method: 'uri.open', params: { uri: 'codex://new', params: { prompt: LINE } } }],
    ['/pinokio/run/plugin/cursor/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo', 'Cursor', { method: 'exec', params: { message: 'cursor .' } }],
  ]
  for (const [address, name, step] of launches) {
    const p = await page(t)
    const copied = []
    Object.defineProperty(p.window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { copied.push(text) } } })
    p.launch.take(Object.assign({}, p.session, { key: name }), withRequest(address), p.dock)
    await p.loaded()
    p.tell({ type: 'start', data: step })
    p.tell({ type: 'disconnect' })
    assert.equal(p.text('.agent-launch__title'), `Opened in ${name}`)
    assert.equal(p.text('.agent-launch__sub'), 'If your message isn\'t in the chat, copy it and paste it.')
    assert.deepEqual(p.buttons(), ['Copy message'])
    assert.equal(p.card().querySelector('.agent-launch__close').hidden, false)
    assert.equal(p.card().querySelector('.agent-launch__timer').hidden, true)
    // it does not close by itself
    await pause(p.window, 450)
    assert.equal(p.card().dataset.open, 'true')

    p.press('Copy message')
    await pause(p.window, 10)
    assert.deepEqual(copied, [LINE])
    assert.deepEqual(p.buttons(), ['Copied'])

    p.card().querySelector('.agent-launch__close').click()
    assert.equal(p.card().dataset.open, 'false')
  }
})

test('a launch without a request is not asked to copy anything', { timeout: 5000 }, async (t) => {
  const p = await page(t)
  p.launch.take(Object.assign({}, p.session, { key: 'cursor' }), '/pinokio/run/plugin/cursor/pinokio.js?cwd=%2Fhome%2Fapi%2Fdemo', p.dock)
  await p.loaded()
  p.tell({ type: 'start', data: { method: 'exec', params: { message: 'cursor .' } } })
  p.tell({ type: 'disconnect' })
  assert.equal(p.text('.agent-launch__sub'), 'Carry on there.')
  assert.deepEqual(p.buttons(), [])
})

// The key that takes you to the agent bar (server/public/agent-bar-shortcut.js):
// which keys, where they are left alone, and what they do to the bar.
//
// The real agent-bar.js, agent-bar-app.js, agent-bar-compose.js,
// agent-bar-search.js and agent-bar-shortcut.js run here.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const publicDir = path.resolve(__dirname, '../server/public')
const script = (name) => fs.readFileSync(path.join(publicDir, name), 'utf8')

const TOP = '<header class="navheader"><h1><div class="flexible"></div></h1></header>'
const EXTRAS = '<input id="field"><div class="xterm"><textarea id="term"></textarea></div><div class="ace_editor"><textarea id="code"></textarea></div><button id="button">x</button>'
const OTHER = `<!doctype html><body>${TOP}<main id="page">${EXTRAS}</main></body>`
const HOME = `<!doctype html><body class="is-home">${TOP}<main id="page">`
  + `<form class="search home-search-form"><input type="search" class="flexible"></form>${EXTRAS}</main></body>`
const APP = '<!doctype html><body class="app-page"><header class="navheader"><h1>'
  + '<div class="app-header-identity"><span class="app-header-identity-title">Demo App</span></div>'
  + '<button id="ask-ai-tab" data-workspace-cwd="/home/api/demo"></button><div class="flexible"></div></h1></header>'
  + `<div class="appcanvas"><aside id="app-sidebar"><div class="menu-scroller"></div></aside><main id="page">${EXTRAS}</main>`
  + '<div class="mobile-bottom-nav"><div class="mobile-bottom-nav__identity"></div></div></div></body>'

async function settle(window) {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

async function page(t, options = {}) {
  const dom = new JSDOM(options.app ? APP : options.home ? HOME : OTHER, {
    url: `http://127.0.0.1:42000/${options.app ? 'p/demo' : options.home ? 'home' : 'plugins'}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'platform', { configurable: true, get: () => (options.mac === false ? 'Win32' : 'MacIntel') })
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      window.Element.prototype.getBoundingClientRect = function () {
        return { left: 300, top: 8, right: 900, bottom: 608, width: 600, height: 600, x: 300, y: 8 }
      }
      // this page lays nothing out: everything counts as on screen
      window.Element.prototype.getClientRects = function () { return [{}] }
      window.fetch = async (url) => {
        if (String(url) === '/info/shells') return { ok: true, json: async () => [] }
        if (String(url) === '/info/apps') return { ok: true, json: async () => ({ apps: [] }) }
        if (String(url).split('?')[0] === '/api/plugin/menu') {
          return { ok: true, json: async () => ({ menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }] }) }
        }
        return { ok: false, json: async () => ({ ok: false }) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(script('agent-bar.js'))
  if (options.app) window.eval(script('agent-bar-app.js'))
  window.eval(script('agent-bar-compose.js'))
  if (!options.app) window.eval(script('agent-bar-search.js'))
  window.eval(script('agent-bar-shortcut.js'))
  await window.PinokioAgentBar.ready
  await settle(window)
  const { document } = window
  const root = document.querySelector('.agent-bar')
  const input = root.querySelector('.agent-bar__input')
  return {
    window,
    document,
    root,
    input,
    shape: () => root.dataset.compose || '',
    // a key pressed with the cursor in `target` (the page itself when none is given)
    async key(init, target) {
      const at = typeof target === 'string' ? document.getElementById(target) : (target || document.body)
      if (at !== document.body) at.focus()
      const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      at.dispatchEvent(event)
      await settle(window)
      return event
    },
  }
}

const CMD_K = { key: 'k', metaKey: true }
const CTRL_K = { key: 'k', ctrlKey: true }

test('Cmd+K goes to the bar and opens its box', async (t) => {
  const p = await page(t)
  const event = await p.key(CMD_K)
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.shape(), 'place')
  assert.equal(event.defaultPrevented, true)
})

test('it works from another field and from a button', async (t) => {
  const p = await page(t)
  await p.key(CMD_K, 'field')
  assert.equal(p.document.activeElement, p.input)
  await p.key({ key: 'Escape' }, p.input)
  await p.key(CMD_K, 'button')
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.shape(), 'place')
})

test('pressed again from inside the bar, it leaves the bar and keeps what was typed', async (t) => {
  const p = await page(t)
  await p.key(CMD_K)
  p.input.value = 'a draft'
  await p.key(CMD_K, p.input)
  assert.equal(p.shape(), '')
  assert.notEqual(p.document.activeElement, p.input)
  assert.equal(p.input.value, 'a draft')
})

test('on macOS it is Cmd+K and Ctrl+K is left alone; elsewhere the other way round', async (t) => {
  const mac = await page(t)
  const ctrl = await mac.key(CTRL_K, 'field')
  assert.equal(ctrl.defaultPrevented, false)
  assert.equal(mac.shape(), '')
  const pc = await page(t, { mac: false })
  const cmd = await pc.key(CMD_K)
  assert.equal(cmd.defaultPrevented, false)
  assert.equal(pc.shape(), '')
  await pc.key(CTRL_K)
  assert.equal(pc.document.activeElement, pc.input)
  assert.equal(pc.shape(), 'place')
})

test('with Shift or Alt it is another key', async (t) => {
  const p = await page(t)
  const event = await p.key({ key: 'K', metaKey: true, shiftKey: true })
  assert.equal(event.defaultPrevented, false)
  assert.equal(p.shape(), '')
})

test('a terminal and a code editor keep the key', async (t) => {
  const p = await page(t, { mac: false })
  for (const id of ['term', 'code']) {
    const event = await p.key(CTRL_K, id)
    assert.equal(event.defaultPrevented, false, id)
    assert.equal(p.document.activeElement.id, id)
    assert.equal(p.shape(), '')
  }
})

test('a slash goes to the bar when no field has the cursor, and is not typed into it', async (t) => {
  const p = await page(t)
  const event = await p.key({ key: '/' }, 'button')
  assert.equal(event.defaultPrevented, true)
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.shape(), 'place')
})

test('a slash in a field, a terminal or the bar itself is a slash', async (t) => {
  const p = await page(t)
  for (const id of ['field', 'term']) {
    const event = await p.key({ key: '/' }, id)
    assert.equal(event.defaultPrevented, false, id)
    assert.equal(p.document.activeElement.id, id)
  }
  await p.key(CMD_K)
  const event = await p.key({ key: '/' }, p.input)
  assert.equal(event.defaultPrevented, false)
  assert.equal(p.shape(), 'place')
})

test('home: the cursor is already in the bar, and the key opens its box', async (t) => {
  const p = await page(t, { home: true })
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.shape(), '')
  await p.key(CMD_K, p.input)
  assert.equal(p.shape(), 'place')
  assert.equal(p.document.activeElement, p.input)
})

test('an app\'s page: the key goes to that page\'s bar', async (t) => {
  const p = await page(t, { app: true })
  assert.equal(p.root.dataset.item, 'ask_app')
  await p.key(CMD_K, 'field')
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.shape(), 'place')
  await p.key(CMD_K, p.input)
  assert.equal(p.shape(), '')
})

test('while a send is under way the key does nothing', async (t) => {
  const p = await page(t)
  p.input.disabled = true
  const event = await p.key(CMD_K)
  assert.equal(event.defaultPrevented, false)
})

test('the empty bar shows the key after its text, named for the platform', async (t) => {
  const mac = await page(t)
  const hint = mac.root.querySelector('.agent-bar-shortcut__hint')
  assert.equal(hint.textContent, '⌘K')
  assert.equal(hint.getAttribute('aria-hidden'), 'true')
  assert.equal(hint.hidden, false)
  assert.equal(hint.parentNode, mac.input.parentNode)
  assert.ok(mac.input.compareDocumentPosition(hint) & mac.window.Node.DOCUMENT_POSITION_FOLLOWING)
  const pc = await page(t, { mac: false })
  assert.equal(pc.root.querySelector('.agent-bar-shortcut__hint').textContent, 'Ctrl K')
  const app = await page(t, { app: true })
  assert.equal(app.root.querySelectorAll('.agent-bar-shortcut__hint').length, 1)
})

test('the key is not shown where the bar is too narrow for it', async (t) => {
  const p = await page(t)
  const hint = p.root.querySelector('.agent-bar-shortcut__hint')
  Object.defineProperty(p.input, 'clientWidth', { configurable: true, get: () => 180 })
  p.window.dispatchEvent(new p.window.Event('resize'))
  assert.equal(hint.hidden, true)
  Object.defineProperty(p.input, 'clientWidth', { configurable: true, get: () => 400 })
  p.window.dispatchEvent(new p.window.Event('resize'))
  assert.equal(hint.hidden, false)
})

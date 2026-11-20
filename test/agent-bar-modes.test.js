// The agent bar's row of modes (server/public/agent-bar-modes.js): in the open
// view on a desktop every mode is named along the top of the box, the one in use
// is marked, and a click on another switches to it.
//
// The real agent-bar.js, agent-bar-compose.js and agent-bar-modes.js run here in
// a page that has only a top bar. This page lays nothing out, so widths are
// given by the test where a case is about room.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const publicDir = path.resolve(__dirname, '../server/public')
const read = (name) => fs.readFileSync(path.join(publicDir, name), 'utf8')
const barScript = read('agent-bar.js')
const appScript = read('agent-bar-app.js')
const composeScript = read('agent-bar-compose.js')
const modesScript = read('agent-bar-modes.js')

const PHONE = '(max-width: 768px)'
const HOME_PAGE = '<!doctype html><body><header class="navheader"><h1><div class="flexible"></div></h1></header><main id="page"></main></body>'
const APP_PAGE = '<!doctype html><body class="app-page"><header class="navheader"><h1>'
  + '<div class="app-header-identity"><span class="app-header-identity-title">Demo App</span></div>'
  + '<button id="ask-ai-tab" data-workspace-cwd="/home/api/demo"></button><div class="flexible"></div></h1></header>'
  + '<div class="appcanvas"><aside id="app-sidebar"><div class="menu-scroller"></div></aside><main id="page"></main>'
  + '<div class="mobile-bottom-nav"><div class="mobile-bottom-nav__identity"></div></div></div></body>'

async function settle(window) {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

async function page(t, options = {}) {
  const media = new Set(options.media || [])
  const dom = new JSDOM(options.app ? APP_PAGE : HOME_PAGE, {
    url: `http://127.0.0.1:42000/${options.app ? 'p/demo' : 'home'}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.matchMedia = (query) => ({ matches: media.has(query), addEventListener() {}, removeEventListener() {} })
      window.Element.prototype.getBoundingClientRect = function () {
        return { left: 300, top: 8, right: 900, bottom: 608, width: 600, height: 600, x: 300, y: 8 }
      }
      window.fetch = async (url) => {
        if (String(url) === '/info/shells') return { ok: true, json: async () => [] }
        if (String(url).split('?')[0] === '/api/plugin/menu') {
          return { ok: true, json: async () => ({ menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }] }) }
        }
        if (String(url) === '/pinokio/install/exists') return { ok: true, json: async () => ({ exists: false }) }
        return { ok: false, json: async () => ({ ok: false, error: 'not sent in this test' }) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(barScript)
  if (options.app) window.eval(appScript)
  window.eval(composeScript)
  window.eval(modesScript)
  await window.PinokioAgentBar.ready
  await settle(window)
  const { document } = window
  const root = document.querySelector('.agent-bar')
  const input = root.querySelector('.agent-bar__input')
  const items = () => Array.from(root.querySelectorAll('.agent-bar-modes__item'))
  // nothing is laid out here, so every width reads 0: the box is given one
  const field = root.querySelector('.agent-bar__field')
  const box = { width: 600 }
  Object.defineProperty(field, 'clientWidth', { configurable: true, get: () => box.width })
  return {
    window,
    root,
    input,
    items,
    field,
    box,
    checked: () => items().filter((item) => item.getAttribute('aria-checked') === 'true').map((item) => item.textContent),
    async focus() {
      input.focus()
      await settle(window)
    },
    async click(label) {
      items().find((item) => item.textContent === label).click()
      await settle(window)
    }
  }
}

test('the open view names every mode and marks the one in use', async (t) => {
  const p = await page(t)
  await p.focus()
  assert.equal(p.root.dataset.compose, 'place')
  assert.deepEqual(p.items().map((item) => item.textContent), ['Ask', 'Create app', 'Create plugin', 'Download'])
  assert.deepEqual(p.checked(), ['Ask'])
  assert.equal(p.root.dataset.modes, 'row')
  // the row is the first row of the box, before the text
  const row = p.root.querySelector('.agent-bar-modes')
  assert.equal(row.parentNode, p.field)
  assert.ok(row.compareDocumentPosition(p.root.querySelector('.agent-bar__top')) & p.window.Node.DOCUMENT_POSITION_FOLLOWING)
  assert.equal(p.root.querySelector('.agent-compose__controls .agent-bar-modes'), null, 'it is not among the controls')
})

test('a click on another mode switches to it and keeps the cursor in the text', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.click('Create app')
  assert.equal(p.root.dataset.item, 'create_app')
  assert.deepEqual(p.checked(), ['Create app'])
  assert.equal(p.input.placeholder, 'What should this app do?')
  assert.equal(p.root.querySelector('.agent-bar__footer').hidden, false, 'the folder row is shown')
  assert.equal(p.window.document.activeElement, p.input)
  assert.equal(p.root.dataset.compose, 'place', 'the view stays open')

  await p.click('Download')
  assert.equal(p.root.dataset.item, 'download')
  assert.deepEqual(p.checked(), ['Download'])
})

test('what was typed is kept when the mode changes', async (t) => {
  const p = await page(t)
  await p.focus()
  p.input.value = 'a draft'
  p.input.dispatchEvent(new p.window.Event('input', { bubbles: true }))
  await settle(p.window)
  await p.click('Create app')
  assert.equal(p.input.value, 'a draft')
  await p.click('Ask')
  assert.equal(p.input.value, 'a draft')
})

test('a mode chosen from the chip\'s menu marks the row too', async (t) => {
  const p = await page(t)
  p.root.querySelector('.agent-bar__scope').click()
  await settle(p.window)
  p.root.querySelectorAll('.agent-bar__menu .agent-bar__row')[2].click()
  await settle(p.window)
  assert.deepEqual(p.checked(), ['Create plugin'])
})

test('send keeps the mode\'s full name', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.click('Create plugin')
  assert.equal(p.root.querySelector('.agent-bar__go-label').textContent, 'Create plugin')
})

test('a press on a name does not take the cursor out of the text', async (t) => {
  const p = await page(t)
  await p.focus()
  const press = new p.window.Event('pointerdown', { bubbles: true, cancelable: true })
  p.items()[1].dispatchEvent(press)
  assert.equal(press.defaultPrevented, true)
})

test('a box too narrow for the four names keeps the chip, whatever the mode', async (t) => {
  const p = await page(t)
  // each name is 80 wide: the four need 320
  Object.defineProperty(p.window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() { return this.classList.contains('agent-bar-modes__item') ? 80 : 0 }
  })
  p.box.width = 300
  await p.focus()
  assert.equal(p.root.dataset.modes, 'menu')
  p.root.querySelector('.agent-bar__scope').click()
  await settle(p.window)
  p.root.querySelectorAll('.agent-bar__menu .agent-bar__row')[1].click()
  await settle(p.window)
  assert.equal(p.root.dataset.modes, 'menu')

  // the window is made wider
  p.box.width = 400
  p.window.dispatchEvent(new p.window.Event('resize'))
  await settle(p.window)
  assert.equal(p.root.dataset.modes, 'row')
})

test('a phone keeps the chip and its menu', async (t) => {
  const p = await page(t, { media: [PHONE] })
  await p.focus()
  assert.equal(p.root.dataset.compose, 'screen')
  // the stylesheet shows the row only in the two desktop shapes
  assert.notEqual(p.root.dataset.compose, 'place')
  assert.ok(p.root.querySelector('.agent-bar__scope').closest('.agent-compose__controls'), 'the chip is in the controls row')
})

test('an app page\'s bar, which only asks, has no row', async (t) => {
  const p = await page(t, { app: true })
  assert.equal(p.items().length, 0)
  assert.equal(p.root.classList.contains('agent-bar--modes'), false)
})

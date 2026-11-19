// The agent bar's compose view (server/public/agent-bar-compose.js): when it
// opens and closes,
// which shape it takes, what the keys do, and that the text area is never moved.
//
// The real agent-bar.js and agent-bar-compose.js run here in a page that has
// only a top bar. Sizes and motion are not covered: this page has no layout.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const publicDir = path.resolve(__dirname, '../server/public')
const barScript = fs.readFileSync(path.join(publicDir, 'agent-bar.js'), 'utf8')
const appScript = fs.readFileSync(path.join(publicDir, 'agent-bar-app.js'), 'utf8')
const composeScript = fs.readFileSync(path.join(publicDir, 'agent-bar-compose.js'), 'utf8')

const PHONE = '(max-width: 768px)'
const TOUCH = '(pointer: coarse)'
// an app page's own phone layout starts wider than the home bar's
const APP_PHONE = '(max-width: 980px)'

const HOME_PAGE = '<!doctype html><body><header class="navheader"><h1><div class="flexible"></div></h1></header><main id="page"></main></body>'
// what agent-bar-app.js needs of an app's page: the app's name in the top bar,
// the sidebar its card moves to, the Ask AI button (Run mode, the app's folder)
// and the strip that holds the bar in the phone layout
const APP_PAGE = '<!doctype html><body class="app-page"><header class="navheader"><h1>'
  + '<div class="app-header-identity"><span class="app-header-identity-title">Demo App</span></div>'
  + '<button id="ask-ai-tab" data-workspace-cwd="/home/api/demo"></button><div class="flexible"></div></h1></header>'
  + '<div class="appcanvas"><aside id="app-sidebar"><div class="menu-scroller"></div></aside><main id="page"></main>'
  + '<div class="mobile-bottom-nav"><div class="mobile-bottom-nav__identity"></div></div></div></body>'

async function page(t, options = {}) {
  const media = new Set(options.media || [])
  const posts = []
  const dom = new JSDOM(options.app ? APP_PAGE : HOME_PAGE, {
    url: `http://127.0.0.1:42000/${options.app ? 'p/demo' : 'home'}${options.search || ''}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.matchMedia = (query) => ({ matches: media.has(query), addEventListener() {}, removeEventListener() {} })
      // This page lays nothing out. The bar only checks that it is on screen; the
      // compose view reads how tall the text's row is (a phone's free space).
      const height = options.rowHeight || 600
      window.Element.prototype.getBoundingClientRect = function () {
        return { left: 300, top: 8, right: 900, bottom: 8 + height, width: 600, height, x: 300, y: 8 }
      }
      window.fetch = async (url, init) => {
        if (init && init.method === 'POST') posts.push(String(url))
        if (String(url) === '/info/shells') return { ok: true, json: async () => (options.shells ? options.shells() : []) }
        if (String(url).split('?')[0] === '/api/plugin/menu') {
          return { ok: true, json: async () => ({ menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }] }) }
        }
        if (String(url) === '/pinokio/install/exists') return { ok: true, json: async () => ({ exists: false }) }
        // a send that goes through hands its session to whatever shows sessions
        if (options.sends) return { ok: true, json: async () => ({ ok: true, url: '/run/plugin/codex/pinokio.js?cwd=/x', prompt: 'My message is in a file.' }) }
        // otherwise a send is answered with an error, so nothing leaves the page
        return { ok: false, json: async () => ({ ok: false, error: 'not sent in this test' }) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(barScript)
  if (options.app) window.eval(appScript)
  window.eval(composeScript)
  // the dock takes a session that was started (agent-bar-panel.js)
  window.PinokioAgentBar.deliver = () => true
  window.PinokioAgentDock = { openWithAgent: () => true, openWithUrl: () => true, isOpen: () => false, openUrls: () => [] }
  await window.PinokioAgentBar.ready
  await settle(window)
  const { document } = window
  const root = document.querySelector('.agent-bar')
  const input = root.querySelector('.agent-bar__input')
  const key = (target, init) => {
    const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  }
  return {
    window,
    document,
    root,
    input,
    posts,
    media,
    top: root.querySelector('.agent-bar__top'),
    controls: root.querySelector('.agent-compose__controls'),
    face: root.querySelector('.agent-compose__face'),
    shape: () => root.dataset.compose || '',
    key,
    async focus(target = input) {
      target.focus()
      await settle(window)
    },
    async type(text) {
      input.value = text
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await settle(window)
    },
    async mode(index) {
      root.querySelector('.agent-bar__scope').click()
      await settle(window)
      root.querySelectorAll('.agent-bar__menu .agent-bar__row')[index].click()
      await settle(window)
    },
    async escape() {
      key(input, { key: 'Escape' })
      await settle(window)
    }
  }
}

// the bar draws itself, then the compose view follows in a microtask
async function settle(window) {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

const classes = (parent) => Array.from(parent.children).map((node) => node.className.split(' ')[0])

test('at rest the bar is as before, with the face in the mode chip', async (t) => {
  const p = await page(t)
  assert.equal(p.shape(), '')
  assert.ok(p.root.classList.contains('agent-compose'))
  assert.ok(p.face.closest('.agent-bar__scope'), 'the face is in the mode chip')
  assert.deepEqual(classes(p.top).filter((name) => name.startsWith('agent-bar__')), ['agent-bar__scope', 'agent-bar__input', 'agent-bar__agent', 'agent-bar__go'])
  assert.equal(p.input.placeholder, 'Ask Pinokio anything…')
})

test('going to the input opens the box in place and never moves the text area', async (t) => {
  const p = await page(t)
  const parentBefore = p.input.parentNode
  await p.focus()
  assert.equal(p.shape(), 'place')
  assert.equal(p.input.parentNode, parentBefore, 'the text area stays where it is in the page')
  assert.equal(p.document.activeElement, p.input)
  // mode at the left of the controls row; agent and send at its right
  assert.deepEqual(classes(p.controls), ['agent-bar__scope', 'agent-compose__grow', 'agent-bar__agent', 'agent-bar__go'])
  assert.ok(p.face.closest('.agent-compose__slot--side'), 'the face sits beside the text')
  // the greeting is the placeholder while the face is small
  assert.equal(p.input.placeholder, 'What should we do?')
  assert.equal(p.root.querySelector('.agent-compose__agent-name').textContent, 'Codex')
})

test('Escape closes it, keeps what was typed and puts the buttons back in order', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('a draft')
  await p.escape()
  assert.equal(p.shape(), '')
  assert.equal(p.input.value, 'a draft')
  assert.deepEqual(classes(p.top).filter((name) => name.startsWith('agent-bar__')), ['agent-bar__scope', 'agent-bar__input', 'agent-bar__agent', 'agent-bar__go'])
  assert.ok(p.face.closest('.agent-bar__scope'))
  assert.equal(p.input.placeholder, 'Ask Pinokio anything…')
})

test('a click outside closes it', async (t) => {
  const p = await page(t)
  await p.focus()
  p.document.getElementById('page').dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }))
  await settle(p.window)
  assert.equal(p.shape(), '')
})

test('a press on the text puts an open menu away and keeps the view; a press in the menu does not', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  await p.focus()
  const menu = p.root.querySelector('.agent-bar__menu:not(.agent-bar__menu--running)')
  const press = (target) => target.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }))
  p.root.querySelector('.agent-bar__agent').click()
  await settle(p.window)
  assert.equal(menu.hidden, false)
  press(menu.querySelector('.agent-bar__row'))
  await settle(p.window)
  assert.equal(menu.hidden, false, 'a press on a row leaves the menu for the click that picks it')
  press(p.input)
  await settle(p.window)
  assert.equal(menu.hidden, true)
  assert.equal(p.shape(), 'screen', 'the view stays open')
})

test('each mode has its greeting; Download keeps its example link', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.mode(1)
  assert.equal(p.input.placeholder, 'What should this app do?')
  await p.mode(2)
  assert.equal(p.input.placeholder, 'What should this plugin do?')
  assert.equal(p.input.value, 'A Pinokio plugin for: ')
  await p.mode(3)
  assert.equal(p.input.placeholder, 'https://github.com/owner/repo')
  assert.equal(p.shape(), 'place')
})

test('a pre-filled link opens the centred box; a button on the page opens it in place', async (t) => {
  const p = await page(t, { search: '?universal&type=ask&prompt=hello' })
  // what common.js does with the link
  assert.equal(p.window.PinokioAgentBar.open({ type: 'ask', prompt: 'hello there' }), true)
  await settle(p.window)
  assert.equal(p.shape(), 'centre')
  assert.equal(p.input.value, 'hello there')
  assert.equal(p.posts.filter((url) => url !== '/pinokio/install/exists').length, 0, 'nothing is sent by arriving')
  assert.ok(p.face.closest('.agent-compose__slot--hero'))
  assert.equal(p.root.querySelector('.agent-compose__greet').textContent, 'Ready when you are')
  assert.equal(p.input.placeholder, '')

  await p.escape()
  assert.equal(p.shape(), '')
  // a Create button on the page
  assert.equal(p.window.PinokioAgentBar.open({ type: 'create_app' }), true)
  await settle(p.window)
  assert.equal(p.shape(), 'place')
  assert.equal(p.root.dataset.item, 'create_app')
})

test('on a phone it is the full screen, with a close button and the back gesture', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  await p.focus()
  assert.equal(p.shape(), 'screen')
  assert.ok(p.document.documentElement.classList.contains('agent-compose-screen'))
  assert.equal(p.window.history.state.agentCompose, true)
  // nothing typed: the large face says the greeting; with text it is in the top row
  assert.ok(p.face.closest('.agent-compose__slot--hero'))
  assert.equal(p.input.placeholder, '')
  assert.equal(p.root.querySelector('.agent-compose__greet').textContent, 'What should we do?')
  await p.type('hi')
  assert.ok(p.face.closest('.agent-compose__slot--top'))

  p.root.querySelector('.agent-compose__x').click()
  await settle(p.window)
  assert.equal(p.shape(), '')
  assert.equal(p.input.value, 'hi')
  assert.ok(!p.document.documentElement.classList.contains('agent-compose-screen'))

  // the back gesture
  await p.focus()
  assert.equal(p.shape(), 'screen')
  p.window.dispatchEvent(new p.window.PopStateEvent('popstate', { state: null }))
  await settle(p.window)
  assert.equal(p.shape(), '')
})

test('with the large face and no cursor in the text, the empty text says where to type', async (t) => {
  const p = await page(t, { search: '?universal&type=ask' })
  assert.equal(p.window.PinokioAgentBar.open({ type: 'ask' }), true)
  await settle(p.window)
  assert.equal(p.shape(), 'centre')
  assert.equal(p.input.placeholder, '', 'the cursor is there')
  p.input.blur()
  await settle(p.window)
  assert.equal(p.shape(), 'centre')
  assert.equal(p.input.placeholder, 'Ask Pinokio anything…')
  await p.focus()
  assert.equal(p.input.placeholder, '')
})

test('on a phone the cursor counts only with the keyboard up', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  // the keyboard takes part of the screen, or none of it
  const vv = { height: 400, offsetTop: 0, addEventListener() {} }
  p.window.visualViewport = vv
  p.window.innerHeight = 800
  await p.focus()
  assert.equal(p.shape(), 'screen')
  assert.equal(p.input.placeholder, '')
  // put away: the cursor is still in the text as far as the page knows
  vv.height = 800
  p.window.dispatchEvent(new p.window.Event('resize'))
  await settle(p.window)
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.input.placeholder, 'Ask Pinokio anything…')
  // a mode whose line at rest is its greeting does not say it twice
  await p.mode(1)
  assert.equal(p.root.querySelector('.agent-compose__greet').textContent, 'What should this app do?')
  assert.equal(p.input.placeholder, 'Type here…')
})

test('in a layout pane the keyboard is measured on the layout\'s window', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  // the pane is cut to what the keyboard leaves: its own sizes show no keyboard
  p.window.visualViewport = { height: 400, offsetTop: 0, addEventListener() {} }
  p.window.innerHeight = 400
  const layout = { innerHeight: 800, visualViewport: { height: 400 } }
  Object.defineProperty(p.window, 'frameElement', { value: {}, configurable: true })
  Object.defineProperty(p.window, 'parent', { value: layout, configurable: true })
  await p.focus()
  assert.equal(p.shape(), 'screen')
  assert.equal(p.input.placeholder, '', 'the cursor is there')
  layout.visualViewport.height = 800
  p.window.dispatchEvent(new p.window.Event('resize'))
  await settle(p.window)
  assert.equal(p.input.placeholder, 'Ask Pinokio anything…')
})

test('on a phone the agent menu opens upward when the keyboard covers the room below', async (t) => {
  // the window is 1000 tall; the agent button's lower edge is at 608
  const hung = async (seen) => {
    const p = await page(t, { media: [PHONE, TOUCH] })
    p.window.visualViewport = { height: seen, offsetTop: 0, addEventListener() {} }
    p.window.innerHeight = 1000
    await p.focus()
    assert.equal(p.shape(), 'screen')
    p.root.querySelector('.agent-bar__agent').click()
    await settle(p.window)
    const menu = p.root.querySelector('.agent-bar__menu[data-menu="agent"]')
    assert.equal(menu.hidden, false)
    return menu.style
  }
  // no keyboard: there is room below the button
  const down = await hung(1000)
  assert.match(down.top, /px$/)
  assert.equal(down.bottom, '')
  // the keyboard covers everything under the button
  const up = await hung(560)
  assert.match(up.bottom, /px$/, 'it hangs above the button')
  assert.equal(up.top, '', 'and not down under the keyboard')
})

test('a press on the box, off its buttons, puts the cursor in the text', async (t) => {
  const p = await page(t, { search: '?universal&type=ask' })
  p.window.PinokioAgentBar.open({ type: 'ask' })
  await settle(p.window)
  p.input.blur()
  await settle(p.window)
  assert.notEqual(p.document.activeElement, p.input)
  const greet = p.root.querySelector('.agent-compose__greet')
  const down = new p.window.Event('pointerdown', { bubbles: true, cancelable: true })
  greet.dispatchEvent(down)
  assert.equal(down.defaultPrevented, true, 'the press does not take the cursor away')
  greet.click()
  await settle(p.window)
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.shape(), 'centre')
  // a message keeps its own press too: its words can be selected
  const onNote = new p.window.Event('pointerdown', { bubbles: true, cancelable: true })
  p.root.querySelector('.agent-bar__note').dispatchEvent(onNote)
  assert.equal(onNote.defaultPrevented, false)
  // a button of the box keeps its own press
  p.input.blur()
  p.root.querySelector('.agent-bar__scope').click()
  await settle(p.window)
  assert.equal(p.root.querySelector('.agent-bar__menu').hidden, false)
})

test('on a phone the bar at rest is one button: the mark opens the view, not the mode menu', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  p.root.querySelector('.agent-bar__scope').click()
  await settle(p.window)
  assert.equal(p.shape(), 'screen')
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.root.querySelector('.agent-bar__menu').hidden, true)
  // in the view the mode chip opens its menu as usual
  p.root.querySelector('.agent-bar__scope').click()
  await settle(p.window)
  assert.equal(p.root.querySelector('.agent-bar__menu').hidden, false)
})

test('on desktop the mode chip at rest still opens its menu', async (t) => {
  const p = await page(t)
  p.root.querySelector('.agent-bar__scope').click()
  await settle(p.window)
  assert.equal(p.shape(), '')
  assert.equal(p.root.querySelector('.agent-bar__menu').hidden, false)
})

test('the bar knows when a draft is left in a mode other than Ask', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  const draft = () => p.root.dataset.composeDraft
  assert.equal(draft(), 'false')
  await p.focus()
  await p.type('just asking')
  assert.equal(draft(), 'false', 'Ask is never named')
  await p.mode(2)
  await p.type('A Pinokio plugin for: ')
  assert.equal(draft(), 'false', 'the starter text alone is not a draft')
  await p.type('A Pinokio plugin for: resizing images')
  assert.equal(draft(), 'true')
  await p.mode(1)
  await p.type('')
  assert.equal(draft(), 'false')
  const name = p.root.querySelector('#agent-bar-create-name')
  name.value = 'my-app'
  name.dispatchEvent(new p.window.Event('input', { bubbles: true }))
  await settle(p.window)
  assert.equal(draft(), 'true', 'a folder name alone is a draft')
  p.root.querySelector('.agent-compose__x').click()
  await settle(p.window)
  assert.equal(p.shape(), '')
  assert.equal(draft(), 'true')
})

test('on a phone with no room for the large face, it stays small and the greeting is the placeholder', async (t) => {
  // what the on-screen keyboard and the folder rows can leave
  const p = await page(t, { media: [PHONE, TOUCH], rowHeight: 120 })
  await p.focus()
  assert.equal(p.shape(), 'screen')
  assert.ok(p.face.closest('.agent-compose__slot--top'))
  assert.equal(p.input.placeholder, 'What should we do?')
  assert.equal(p.root.dataset.composeRoomy, 'false')
})

test('with a keyboard, Enter sends and Shift+Enter adds a line', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('ask this')
  assert.equal(p.key(p.input, { key: 'Enter', shiftKey: true }).defaultPrevented, false)
  assert.equal(p.input.enterKeyHint, 'send')
  assert.equal(p.key(p.input, { key: 'Enter' }).defaultPrevented, true)
  await settle(p.window)
  assert.ok(p.posts.includes('/brain/ask'))
  // the send failed: the view stays open with everything typed
  assert.equal(p.shape(), 'place')
  assert.equal(p.input.value, 'ask this')
})

test('on a touch screen Return adds a line and only the send button sends', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  await p.focus()
  await p.type('ask this')
  assert.equal(p.input.enterKeyHint, 'enter')
  assert.equal(p.key(p.input, { key: 'Enter' }).defaultPrevented, false, 'Return is left to add a line')
  await settle(p.window)
  assert.equal(p.posts.includes('/brain/ask'), false)
  // Cmd/Ctrl+Enter still sends, for an attached keyboard
  assert.equal(p.key(p.input, { key: 'Enter', metaKey: true }).defaultPrevented, true)
  await settle(p.window)
  assert.ok(p.posts.includes('/brain/ask'))
})

test('on a touch screen Return still sends from a link and from a folder name', async (t) => {
  const p = await page(t, { media: [PHONE, TOUCH] })
  await p.focus()
  await p.mode(3)
  assert.equal(p.input.enterKeyHint, 'go')
  await p.type('https://github.com/owner/repo')
  // handled by the bar: it sends, or goes to the folder name
  assert.equal(p.key(p.input, { key: 'Enter' }).defaultPrevented, true)
  const name = p.root.querySelector('#agent-bar-download-name')
  assert.equal(name.enterKeyHint, 'go')
  assert.equal(p.key(name, { key: 'Enter' }).defaultPrevented, true)
})

test('send on the bar at rest opens the view in a mode that has a folder name', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.mode(1)
  await p.type('an app')
  await p.escape()
  assert.equal(p.shape(), '')
  p.root.querySelector('.agent-bar__go').click()
  await settle(p.window)
  assert.equal(p.shape(), 'place')
  assert.equal(p.document.activeElement, p.root.querySelector('#agent-bar-create-name'), 'the empty folder name is next')
})

test('send on the bar at rest in Ask does not open the view', async (t) => {
  const p = await page(t, { sends: true })
  p.root.querySelector('.agent-bar__go').click()
  await settle(p.window)
  assert.ok(p.posts.includes('/brain/ask'))
  assert.equal(p.shape(), '')
})

test('a send that goes through closes the view and empties the bar', async (t) => {
  const p = await page(t, { sends: true })
  await p.focus()
  await p.type('ask this')
  p.key(p.input, { key: 'Enter' })
  await settle(p.window)
  assert.equal(p.shape(), '')
  assert.equal(p.input.value, '')
})

test('opening a session from the running list closes the view and keeps the text', async (t) => {
  const p = await page(t)
  // the list agent-bar-panel.js adds
  const list = p.document.createElement('div')
  list.className = 'agent-bar__menu agent-bar__menu--running'
  list.innerHTML = '<button type="button" class="agent-bar__row">a session</button>'
  p.root.querySelector('.agent-bar__inner').appendChild(list)
  await p.focus()
  await p.type('still here')
  list.querySelector('.agent-bar__row').click()
  await settle(p.window)
  assert.equal(p.shape(), '')
  assert.equal(p.input.value, 'still here')
})

// ---- the bar on an app's page: Ask only, the same view ----

test('app page: going to the input opens the box in place, with no mode chip', async (t) => {
  const p = await page(t, { app: true })
  assert.equal(p.root.dataset.item, 'ask_app')
  assert.ok(p.root.classList.contains('agent-compose'))
  assert.ok(p.face.closest('.agent-bar__top'), 'at rest the face stands where the bar had its mark')
  const parentBefore = p.input.parentNode
  await p.focus()
  assert.equal(p.shape(), 'place')
  assert.equal(p.input.parentNode, parentBefore)
  assert.deepEqual(classes(p.controls), ['agent-compose__grow', 'agent-bar__agent', 'agent-bar__go'])
  assert.equal(p.root.querySelector('.agent-bar__go-label').textContent, 'Ask')
  // the greeting is the bar's own line, which names the app
  assert.equal(p.input.placeholder, 'Ask Pinokio about Demo App…')
  await p.type('a question')
  await p.escape()
  assert.equal(p.shape(), '')
  assert.equal(p.input.value, 'a question')
  assert.deepEqual(classes(p.top).filter((name) => name.startsWith('agent-bar__') && name !== 'agent-bar__mark'), ['agent-bar__input', 'agent-bar__running', 'agent-bar__agent', 'agent-bar__go'])
})

test('app page: its own phone layout gets the full screen and the slim bar', async (t) => {
  // wider than the home bar's phone width, narrower than the app page's
  const p = await page(t, { app: true, media: [APP_PHONE, TOUCH] })
  assert.ok(p.root.closest('.mobile-bottom-nav'), 'the bar is in the page\'s strip')
  assert.equal(p.root.dataset.composePhone, 'true')
  await p.focus()
  assert.equal(p.shape(), 'screen')
  assert.equal(p.root.querySelector('.agent-compose__greet').textContent, 'Ask Pinokio about Demo App')
  assert.equal(p.input.placeholder, '')
  // Return adds a line on a touch screen
  await p.type('ask this')
  assert.equal(p.key(p.input, { key: 'Enter' }).defaultPrevented, false)
  await settle(p.window)
  assert.equal(p.posts.includes('/brain/ask'), false)
  p.root.querySelector('.agent-compose__x').click()
  await settle(p.window)
  assert.equal(p.shape(), '')
  assert.equal(p.input.placeholder, 'Ask Pinokio about Demo App…')
  assert.equal(p.input.value, 'ask this')
})

test('app page: the home bar\'s phone width alone does not make it a phone', async (t) => {
  const p = await page(t, { app: true, media: [PHONE] })
  assert.equal(p.root.dataset.composePhone, 'false')
  await p.focus()
  assert.equal(p.shape(), 'place')
})

test('app page: a send that goes through closes the view and empties the bar', async (t) => {
  const p = await page(t, { app: true, sends: true })
  await p.focus()
  await p.type('ask this')
  p.key(p.input, { key: 'Enter' })
  await settle(p.window)
  await settle(p.window)
  assert.ok(p.posts.includes('/brain/ask'))
  assert.equal(p.shape(), '')
  assert.equal(p.input.value, '')
})

// what the dock says when what it sees running has changed: the list it just read
const sessionsChanged = (p, shells) => {
  p.window.dispatchEvent(new p.window.CustomEvent('pinokio:sessions-changed', { detail: { shells } }))
  return settle(p.window)
}
const OWN = { id: 'x', group: '/home/plugin/codex/pinokio.js?cwd=/home/api/demo&session=s1', start_time: 1 }
const ELSEWHERE = { id: 'y', group: '/home/plugin/codex/pinokio.js?cwd=/home/api/other&session=s2', start_time: 2 }

test('app page: the running count follows the dock when the running sessions change', async (t) => {
  const p = await page(t, { app: true, shells: () => [OWN] })
  const count = p.root.querySelector('.agent-bar__running')
  assert.equal(count.hidden, false)
  assert.match(count.textContent, /^1 running/)
  // stopped from the dock's window
  await sessionsChanged(p, [])
  assert.equal(count.hidden, true)
})

test('app page: a change to another app\'s sessions redraws nothing and reads nothing again', async (t) => {
  let reads = 0
  const p = await page(t, { app: true, shells: () => { reads += 1; return [OWN] } })
  p.root.querySelector('.agent-bar__running').click()
  await settle(p.window)
  // a Stop waiting for its second click is in this row: a redraw would reset it
  const row = p.root.querySelector('.agent-bar__menu .agent-bar__row')
  assert.ok(row)
  const readsBefore = reads
  await sessionsChanged(p, [OWN, ELSEWHERE])
  assert.equal(row.isConnected, true, 'the list was not drawn again')
  assert.equal(reads, readsBefore, 'the dock\'s list is used, not asked for again')
})

test('app page: send on the bar at rest does not open the view', async (t) => {
  const p = await page(t, { app: true, sends: true })
  p.root.querySelector('.agent-bar__go').click()
  await settle(p.window)
  await settle(p.window)
  assert.equal(p.shape(), '')
})

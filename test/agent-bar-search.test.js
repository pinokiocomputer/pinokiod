// The agent bar's app search (server/public/agent-bar-search.js): the apps
// listed inside the open box as you type, that Enter asks until the arrows have
// picked one, how an app is opened, and what differs on home.
//
// The real agent-bar.js, agent-bar-compose.js and agent-bar-search.js run here
// in a page with a top bar. The home page also has its hidden search box and
// its list of apps.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const publicDir = path.resolve(__dirname, '../server/public')
const script = (name) => fs.readFileSync(path.join(publicDir, name), 'utf8')
const barScript = script('agent-bar.js')
const composeScript = script('agent-bar-compose.js')
const searchScript = script('agent-bar-search.js')

const PHONE = '(max-width: 768px)'
const HINT = 'Search apps or ask Pinokio…'
// as /info/apps lists them: by folder
const APPS = [
  { name: 'automatic1111', title: 'Stable Diffusion WebUI', description: 'Make pictures from text', icon: '/asset/api/automatic1111/icon.png' },
  { name: 'comfy.git', title: 'ComfyUI', description: 'Node based image generation', icon: '' },
  { name: 'open-webui', title: 'Open WebUI', description: 'Chat with local models', icon: '/asset/api/open-webui/icon.png' },
  { name: 'webui-tools', title: 'webui-tools', description: 'Helpers', icon: '' },
]
const line = (app, index) => `<div class="line home-app-line" data-index="${index}" data-name="${app.title}" data-uri="${app.name}"></div>`
const TOP = '<header class="navheader"><h1><div class="flexible"></div></h1></header>'
const HOME = `<!doctype html><body class="is-home">${TOP}<main id="page">`
  + '<form class="search home-search-form"><input type="search" class="flexible"></form>'
  + `<div class="running-apps">${APPS.map(line).join('')}</div></main></body>`
const OTHER = `<!doctype html><body>${TOP}<main id="page"><button id="elsewhere">x</button></main></body>`

async function settle(window) {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

async function page(t, options = {}) {
  const media = new Set(options.media || [])
  const posts = []
  const reads = []
  const dom = new JSDOM(options.home ? HOME : OTHER, {
    url: `http://127.0.0.1:42000/${options.home ? 'home' : 'plugins'}${options.search || ''}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.matchMedia = (query) => ({ matches: media.has(query), addEventListener() {}, removeEventListener() {} })
      window.Element.prototype.getBoundingClientRect = function () {
        return { left: 300, top: 8, right: 900, bottom: 608, width: 600, height: 600, x: 300, y: 8 }
      }
      window.Element.prototype.scrollIntoView = function () {}
      window.fetch = async (url, init) => {
        if (init && init.method === 'POST') posts.push(String(url))
        if (String(url) === '/info/shells') return { ok: true, json: async () => [] }
        if (String(url) === '/info/apps') {
          reads.push(String(url))
          return options.noApps ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => ({ apps: APPS }) }
        }
        if (String(url).split('?')[0] === '/api/plugin/menu') {
          return { ok: true, json: async () => ({ menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }] }) }
        }
        return { ok: false, json: async () => ({ ok: false, error: 'not sent in this test' }) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  const clicked = []
  const pageKeys = []
  document.querySelectorAll('.line').forEach((node) => {
    node.addEventListener('click', () => clicked.push(node.dataset.uri))
  })
  document.addEventListener('keydown', (event) => pageKeys.push(event.key))
  window.eval(barScript)
  window.eval(composeScript)
  window.eval(searchScript)
  const went = []
  window.PinokioAgentBar.navigate = (url) => went.push(url)
  await window.PinokioAgentBar.ready
  await settle(window)
  const root = document.querySelector('.agent-bar')
  const input = root.querySelector('.agent-bar__input')
  const rows = () => Array.from(root.querySelectorAll('.agent-bar-search__rows:not([hidden]) .agent-bar__row'))
  return {
    window,
    document,
    root,
    input,
    posts,
    reads,
    clicked,
    went,
    pageKeys,
    rows,
    shape: () => root.dataset.compose || '',
    titles: () => rows().map((row) => row.querySelector('.agent-bar__row-label').textContent),
    picked: () => rows().filter((row) => row.classList.contains('is-current')).map((row) => row.querySelector('.agent-bar__row-label').textContent),
    async focus() {
      input.focus()
      await settle(window)
    },
    async type(text) {
      input.value = text
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await settle(window)
    },
    async key(init) {
      const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      input.dispatchEvent(event)
      await settle(window)
      return event
    },
  }
}

test('going to the bar opens its box as before, and the empty text says it searches too', async (t) => {
  const p = await page(t)
  assert.equal(p.input.placeholder, HINT)
  await p.focus()
  assert.equal(p.shape(), 'place')
  assert.equal(p.input.placeholder, 'Search apps or ask Pinokio')
  assert.deepEqual(p.titles(), [])
  assert.deepEqual(p.reads, ['/info/apps'])
})

test('typing lists the matching apps in the box, best match first, and picks none', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('webui')
  // title starts with it; a word of the title starts with it (in the order given); the title holds it
  assert.deepEqual(p.titles(), ['webui-tools', 'Stable Diffusion WebUI', 'Open WebUI'])
  assert.deepEqual(p.picked(), [])
  await p.type('fusion')
  assert.deepEqual(p.titles(), ['Stable Diffusion WebUI'], 'the middle of a title')
  await p.type('comfy.g')
  assert.deepEqual(p.titles(), ['ComfyUI'], 'the folder')
  await p.type('local models')
  assert.deepEqual(p.titles(), ['Open WebUI'], 'the description')
  await p.type('how do I make a video')
  assert.deepEqual(p.titles(), [])
  assert.equal(p.shape(), 'place')
})

test('a row shows the folder when it is not the title', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('webui')
  const folders = p.rows().map((row) => (row.querySelector('.agent-bar-search__folder') || {}).textContent || '')
  assert.deepEqual(folders, ['', 'automatic1111', 'open-webui'])
})

test('Enter asks, even when apps are listed', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('comfy')
  assert.deepEqual(p.titles(), ['ComfyUI'])
  await p.key({ key: 'Enter' })
  assert.deepEqual(p.went, [])
  assert.equal(p.posts.length, 1)
})

test('Down picks a row and Enter then opens that app and asks nothing', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('webui')
  await p.key({ key: 'ArrowDown' })
  assert.deepEqual(p.picked(), ['webui-tools'])
  assert.equal(p.rows()[0].querySelector('.agent-bar__row-note').textContent, 'Open ↵')
  await p.key({ key: 'ArrowDown' })
  await p.key({ key: 'ArrowDown' })
  await p.key({ key: 'ArrowDown' })
  assert.deepEqual(p.picked(), ['Open WebUI'], 'it stops at the last row')
  const event = await p.key({ key: 'Enter' })
  assert.equal(event.defaultPrevented, true)
  assert.deepEqual(p.went, ['/p/open-webui'])
  assert.deepEqual(p.posts, [])
})

test('Up from the first row, or typing, goes back to asking', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('webui')
  await p.key({ key: 'ArrowDown' })
  await p.key({ key: 'ArrowUp' })
  assert.deepEqual(p.picked(), [])
  await p.key({ key: 'ArrowDown' })
  await p.type('webu')
  assert.deepEqual(p.picked(), [])
  await p.key({ key: 'Enter' })
  assert.deepEqual(p.went, [])
  assert.equal(p.posts.length, 1)
})

test('Cmd+Enter asks even with a row picked', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('comfy')
  await p.key({ key: 'ArrowDown' })
  await p.key({ key: 'Enter', metaKey: true })
  assert.deepEqual(p.went, [])
  assert.equal(p.posts.length, 1)
})

test('a click on a row opens the app and keeps the cursor in the text', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('comfy')
  const press = new p.window.Event('pointerdown', { bubbles: true, cancelable: true })
  p.rows()[0].dispatchEvent(press)
  assert.equal(press.defaultPrevented, true)
  p.rows()[0].click()
  assert.deepEqual(p.went, ['/p/comfy.git'])
})

test('no rows in another mode, on a second line, or with the box closed', async (t) => {
  const p = await page(t)
  await p.focus()
  await p.type('comfy')
  assert.equal(p.titles().length, 1)
  p.window.PinokioAgentBar.choose('create_app')
  await settle(p.window)
  assert.deepEqual(p.titles(), [])
  p.window.PinokioAgentBar.choose('ask')
  await settle(p.window)
  assert.equal(p.titles().length, 1)
  await p.type('comfy\nmore')
  assert.deepEqual(p.titles(), [])
  await p.type('comfy')
  await p.key({ key: 'Escape' })
  assert.equal(p.shape(), '')
  assert.deepEqual(p.titles(), [])
})

test('a list that cannot be read leaves the plain ask box', async (t) => {
  const p = await page(t, { noApps: true })
  await p.focus()
  await p.type('comfy')
  assert.deepEqual(p.titles(), [])
  await p.key({ key: 'Enter' })
  assert.equal(p.posts.length, 1)
})

test('a phone has no rows and the bar says what it said', async (t) => {
  const p = await page(t, { media: [PHONE] })
  assert.equal(p.input.placeholder, 'Ask Pinokio anything…')
  await p.focus()
  assert.equal(p.shape(), 'screen')
  await p.type('comfy')
  assert.deepEqual(p.titles(), [])
})

test('home: the cursor starts in the bar, its box closed, and the search box is hidden', async (t) => {
  const p = await page(t, { home: true })
  assert.equal(p.document.activeElement, p.input)
  assert.equal(p.shape(), '')
  assert.equal(p.input.placeholder, HINT)
  assert.ok(p.document.documentElement.classList.contains('agent-bar-search-home'))
})

test('home: until the box opens, the arrows and Enter are the page\'s and nothing is sent', async (t) => {
  const p = await page(t, { home: true })
  await p.key({ key: 'ArrowDown' })
  const event = await p.key({ key: 'Enter' })
  assert.deepEqual(p.pageKeys, ['ArrowDown', 'Enter'])
  assert.equal(event.defaultPrevented, true)
  assert.deepEqual(p.posts, [])
  assert.equal(p.shape(), '')
})

test('home: the first key opens the box with what was typed, and the page\'s list is left alone', async (t) => {
  const p = await page(t, { home: true })
  await p.type('c')
  assert.equal(p.shape(), 'place')
  assert.equal(p.document.activeElement, p.input)
  await p.type('comfy')
  assert.deepEqual(p.titles(), ['ComfyUI'])
  assert.equal(p.document.querySelectorAll('.line.hidden, .line.selected').length, 0)
  // the keys are the box's now
  p.pageKeys.length = 0
  await p.key({ key: 'ArrowDown' })
  assert.deepEqual(p.pageKeys, [])
  assert.deepEqual(p.picked(), ['ComfyUI'])
})

test('home: a click on the bar opens the box', async (t) => {
  const p = await page(t, { home: true })
  p.input.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }))
  await settle(p.window)
  assert.equal(p.shape(), 'place')
})

test('home: an app is opened by the page\'s own row for it', async (t) => {
  const p = await page(t, { home: true })
  await p.type('comfy')
  await p.key({ key: 'ArrowDown' })
  await p.key({ key: 'Enter' })
  assert.deepEqual(p.clicked, ['comfy.git'])
  assert.deepEqual(p.went, [])
})

test('home on a phone keeps its search box and does not take the cursor', async (t) => {
  const p = await page(t, { home: true, media: [PHONE] })
  assert.equal(p.document.documentElement.classList.contains('agent-bar-search-home'), false)
  assert.notEqual(p.document.activeElement, p.input)
})

test('another page does not take the cursor', async (t) => {
  const p = await page(t)
  assert.notEqual(p.document.activeElement, p.input)
  assert.equal(p.shape(), '')
})

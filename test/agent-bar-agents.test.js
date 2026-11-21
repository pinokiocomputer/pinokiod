// The agent menu (server/public/agent-bar-agents.js): a search box, and two tabs
// (Terminal, Desktop) when both kinds of agent are installed.
//
// The real agent-bar.js (and agent-bar-app.js for the app page's bar) run here in
// a page that has only a top bar. This page lays nothing out, so nothing here is
// about sizes or scrolling.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const publicDir = path.resolve(__dirname, '../server/public')
const read = (name) => fs.readFileSync(path.join(publicDir, name), 'utf8')
const barScript = read('agent-bar.js')
const appScript = read('agent-bar-app.js')
const agentsScript = read('agent-bar-agents.js')

const TOOL_KEY = 'pinokio.universalLauncher.tool'
const HOME_PAGE = '<!doctype html><body><header class="navheader"><h1><div class="flexible"></div></h1></header><main id="page"></main></body>'
const APP_PAGE = '<!doctype html><body class="app-page"><header class="navheader"><h1>'
  + '<div class="app-header-identity"><span class="app-header-identity-title">Demo App</span></div>'
  + '<button id="ask-ai-tab" data-workspace-cwd="/home/api/demo"></button><div class="flexible"></div></h1></header>'
  + '<div class="appcanvas"><aside id="app-sidebar"><div class="menu-scroller"></div></aside><main id="page"></main>'
  + '<div class="mobile-bottom-nav"><div class="mobile-bottom-nav__identity"></div></div></div></body>'

const MENU = [
  { href: '/run/plugin/opencode/pinokio.js', title: 'Opencode' },
  { href: '/run/plugin/claude/pinokio.js', title: 'Claude Code', default: true },
  { href: '/run/plugin/claude-auto/pinokio.js', title: 'Claude Code Auto' },
  { href: '/run/plugin/Devin/pinokio.js', title: 'Devin CLI' },
  { href: '/run/plugin/Devin.git/pinokio.js', title: 'Devin CLI' },
  { href: '/run/plugin/vscode/pinokio.js', title: 'VS Code', category: 'ide' },
  { href: '/run/plugin/claude-desktop/pinokio.js', title: 'Claude Desktop', category: 'ide' },
]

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
      window.fetch = async (url) => {
        if (String(url) === '/info/shells') return { ok: true, json: async () => [] }
        if (String(url).split('?')[0] === '/api/plugin/menu') {
          return { ok: true, json: async () => ({ menu: options.menu || MENU }) }
        }
        return { ok: false, json: async () => ({ ok: false, error: 'not sent in this test' }) }
      }
      if (options.stored) window.localStorage.setItem(TOOL_KEY, options.stored)
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  window.eval(barScript)
  if (options.app) window.eval(appScript)
  window.eval(agentsScript)
  await window.PinokioAgentBar.ready
  await settle(window)
  const root = document.querySelector('.agent-bar')
  const menu = root.querySelector('.agent-bar__menu')
  const search = () => menu.querySelector('.agent-menu__input')
  const p = {
    window,
    document,
    root,
    menu,
    search,
    tabs: () => menu.querySelector('.agent-menu__tabs'),
    tab: (key) => menu.querySelector(`.agent-menu__tab[data-tab="${key}"]`),
    selectedTab: () => menu.querySelector('.agent-menu__tab[aria-selected="true"]').dataset.tab,
    count: (key) => p.tab(key).querySelector('.agent-menu__count').textContent,
    labels: () => Array.from(menu.querySelectorAll('.agent-menu__list .agent-bar__row-label')).map((node) => node.textContent),
    notes: () => Array.from(menu.querySelectorAll('.agent-menu__list .agent-bar__row'))
      .map((row) => (row.querySelector('.agent-bar__row-note') || {}).textContent || ''),
    titles: () => Array.from(menu.querySelectorAll('.agent-menu__list .agent-bar__menu-title')).map((node) => node.textContent),
    lit: () => {
      const row = menu.querySelector('.agent-menu__list .agent-bar__row.is-active')
      return row ? row.querySelector('.agent-bar__row-label').textContent : null
    },
    checked: () => Array.from(menu.querySelectorAll('.agent-menu__list .agent-bar__row'))
      .filter((row) => row.querySelector('.agent-bar__row-check'))
      .map((row) => row.querySelector('.agent-bar__row-label').textContent),
    async open() {
      root.querySelector('.agent-bar__agent').click()
      await settle(window)
    },
    async type(text) {
      search().value = text
      search().dispatchEvent(new window.Event('input', { bubbles: true }))
      await settle(window)
    },
    async key(key) {
      const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      document.activeElement.dispatchEvent(event)
      await settle(window)
    },
  }
  return p
}

test('the menu has a search box and two tabs with counts, and opens on Terminal', async (t) => {
  const p = await page(t)
  await p.open()
  assert.equal(p.menu.hidden, false)
  assert.equal(p.menu.dataset.menu, 'agent')
  assert.ok(p.search(), 'there is a search box')
  assert.equal(p.tabs().hidden, false)
  assert.equal(p.count('terminal'), '5')
  assert.equal(p.count('desktop'), '2')
  assert.equal(p.selectedTab(), 'terminal')
  assert.deepEqual(p.labels(), ['Claude Code', 'Claude Code Auto', 'Devin CLI', 'Devin CLI', 'Opencode'])
  assert.deepEqual(p.checked(), ['Claude Code'], 'the default agent is marked')
  assert.equal(p.document.activeElement, p.search(), 'the search box takes the cursor')
})

test('a tab shows its own agents', async (t) => {
  const p = await page(t)
  await p.open()
  p.tab('desktop').click()
  await settle(p.window)
  assert.equal(p.selectedTab(), 'desktop')
  assert.deepEqual(p.labels(), ['Claude Desktop', 'VS Code'])
  assert.equal(p.menu.hidden, false, 'the menu stays open')
})

test('the menu opens on the tab that holds the chosen agent', async (t) => {
  const p = await page(t, { stored: 'vscode' })
  await p.open()
  assert.equal(p.selectedTab(), 'desktop')
  assert.deepEqual(p.checked(), ['VS Code'])
})

test('agents with the same name show their folder names', async (t) => {
  const p = await page(t)
  await p.open()
  assert.deepEqual(p.notes(), ['', '', 'Devin', 'Devin.git', ''])
})

test('typing searches both tabs, by name and by folder name', async (t) => {
  const p = await page(t)
  await p.open()
  await p.type('claude')
  assert.equal(p.tabs().hidden, true, 'the tabs step aside')
  assert.deepEqual(p.titles(), ['Terminal', 'Desktop'])
  assert.deepEqual(p.labels(), ['Claude Code', 'Claude Code Auto', 'Claude Desktop'])
  assert.equal(p.lit(), 'Claude Code', 'the first match is lit')

  await p.type('devin.git')
  assert.deepEqual(p.labels(), ['Devin CLI'])
  assert.deepEqual(p.notes(), ['Devin.git'])

  await p.type('code auto')
  assert.deepEqual(p.labels(), ['Claude Code Auto'], 'every word has to match')

  await p.type('zzz')
  assert.deepEqual(p.labels(), [])
  assert.match(p.menu.querySelector('.agent-menu__list').textContent, /No agents match “zzz”/)

  await p.type('')
  assert.equal(p.tabs().hidden, false, 'the tabs come back')
  assert.equal(p.lit(), null)
})

test('Up and Down move the lit row and Enter picks it', async (t) => {
  const p = await page(t)
  await p.open()
  await p.type('claude')
  await p.key('ArrowDown')
  assert.equal(p.lit(), 'Claude Code Auto')
  await p.key('ArrowDown')
  await p.key('ArrowDown')
  assert.equal(p.lit(), 'Claude Desktop', 'it stops at the last row')
  await p.key('ArrowUp')
  assert.equal(p.lit(), 'Claude Code Auto')
  await p.key('Enter')
  assert.equal(p.menu.hidden, true, 'the menu closes')
  assert.equal(p.window.localStorage.getItem(TOOL_KEY), 'claude-auto', 'the pick is remembered')
  assert.equal(p.root.querySelector('.agent-bar__agent').title, 'Runs with Claude Code Auto')
})

test('a click on a row picks it', async (t) => {
  const p = await page(t)
  await p.open()
  p.tab('desktop').click()
  await settle(p.window)
  p.menu.querySelectorAll('.agent-menu__list .agent-bar__row')[1].click()
  await settle(p.window)
  assert.equal(p.menu.hidden, true)
  assert.equal(p.window.localStorage.getItem(TOOL_KEY), 'vscode')
})

test('Escape clears the text first, then closes the menu', async (t) => {
  const p = await page(t)
  await p.open()
  await p.type('open')
  await p.key('Escape')
  assert.equal(p.menu.hidden, false, 'the menu stays')
  assert.equal(p.search().value, '')
  assert.equal(p.tabs().hidden, false)
  await p.key('Escape')
  assert.equal(p.menu.hidden, true)
})

test('a redraw of the bar keeps what was typed, the tab and the cursor', async (t) => {
  const p = await page(t)
  await p.open()
  p.tab('desktop').click()
  await settle(p.window)
  p.search().focus()
  p.window.PinokioAgentBar.refresh()
  await settle(p.window)
  assert.equal(p.selectedTab(), 'desktop')
  assert.equal(p.document.activeElement, p.search())

  await p.type('vs')
  p.search().setSelectionRange(1, 1)
  p.search().dispatchEvent(new p.window.KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }))
  p.window.PinokioAgentBar.refresh()
  p.window.PinokioAgentBar.refresh()
  await settle(p.window)
  assert.equal(p.search().value, 'vs')
  assert.deepEqual(p.labels(), ['VS Code'])
  assert.equal(p.document.activeElement, p.search())
  assert.equal(p.search().selectionStart, 1, 'the cursor is where it was')
})

test('each opening starts over', async (t) => {
  const p = await page(t)
  await p.open()
  p.tab('desktop').click()
  await settle(p.window)
  await p.type('vs')
  await p.open()
  assert.equal(p.menu.hidden, true)
  await p.open()
  assert.equal(p.search().value, '')
  assert.equal(p.selectedTab(), 'terminal')
  assert.equal(p.tabs().hidden, false)
})

test('the bar\'s other menus, which use the same box, keep their own look', async (t) => {
  const p = await page(t)
  await p.open()
  assert.ok(p.menu.classList.contains('agent-menu'))
  p.root.querySelector('.agent-bar__scope').click()
  await settle(p.window)
  assert.equal(p.menu.dataset.menu, 'mode')
  assert.equal(p.menu.classList.contains('agent-menu'), false)
  assert.equal(p.menu.querySelector('.agent-menu__head'), null)
  assert.equal(p.menu.querySelectorAll('.agent-bar__row').length, 4, 'the four modes')
})

test('with only one kind of agent there are no tabs', async (t) => {
  const p = await page(t, { menu: MENU.filter((plugin) => plugin.category !== 'ide') })
  await p.open()
  assert.equal(p.tabs().hidden, true)
  assert.equal(p.labels().length, 5)
  await p.type('code')
  assert.deepEqual(p.titles(), [], 'no headings either')
  assert.deepEqual(p.labels(), ['Claude Code', 'Claude Code Auto', 'Opencode'])
})

test('on a touch screen the search box does not take the cursor', async (t) => {
  const p = await page(t, { media: ['(hover: none)'] })
  await p.open()
  assert.equal(p.menu.hidden, false)
  assert.notEqual(p.document.activeElement, p.search())
})

test('a press on a tab leaves the cursor where it is', async (t) => {
  const p = await page(t)
  await p.open()
  const press = new p.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true })
  p.tab('desktop').dispatchEvent(press)
  assert.equal(press.defaultPrevented, true)
})

test('the app page\'s bar has the same menu', async (t) => {
  const p = await page(t, { app: true })
  await p.open()
  assert.equal(p.menu.hidden, false)
  assert.equal(p.tabs().hidden, false)
  assert.equal(p.count('terminal'), '5')
  await p.type('desktop')
  assert.deepEqual(p.labels(), ['Claude Desktop'])
  await p.key('Enter')
  assert.equal(p.menu.hidden, true)
  assert.equal(p.window.localStorage.getItem(TOOL_KEY), 'claude-desktop')
})

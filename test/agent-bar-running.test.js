// "N running" in the agent bar is the same number on every page: every running
// agent session, wherever it runs, and every shell opened inside an app. On an
// app's page the list starts with that app's own sessions.
//
// The real agent-bar.js, agent-bar-app.js and agent-bar-panel.js run here in a
// page that has only what they look for.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')

const HOME_PAGE = '<!doctype html><body class="main-sidebar-page"><header class="navheader"><h1><div class="flexible"></div></h1></header><main id="page"></main></body>'
// an app's page in Run: the app's name, the Ask AI button and panel (which carry
// the app's folder) and the sidebar the app's card moves to
const APP_PAGE = '<!doctype html><body class="app-page"><header class="navheader"><h1>'
  + '<div class="app-header-identity"><span class="app-header-identity-title">Demo App</span></div>'
  + '<button id="ask-ai-tab" data-workspace-cwd="/home/api/demo"></button><div class="flexible"></div></h1></header>'
  + '<div class="appcanvas"><aside id="app-sidebar"><div class="menu-scroller"></div></aside><main id="page"></main></div>'
  + '<div id="ask-ai-drawer" data-workspace-cwd="/home/api/demo"></div></body>'

const agent = (id, cwd, session, start) => ({ id, group: `/home/plugin/codex/pinokio.js?cwd=${cwd}&session=${session}`, start_time: start })
const OWN = agent('a', '/home/api/demo', 's1', 1)
const OTHER_APP = agent('b', '/home/api/other', 's2', 2)
const WORKSPACE = agent('c', '/home/workspaces/notes', 's3', 3)
// a shell opened inside this app, and one of this app's own running scripts
const OWN_SHELL = { id: 'shell/demo_bash?session=s4', path: '/home/api/demo', start_time: 4 }
const OWN_SCRIPT = { id: '/home/api/demo/start.js', path: '/home/api/demo', start_time: 5 }

async function settle(window) {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

async function page(t, { app, shells }) {
  const running = { list: shells }
  const dom = new JSDOM(app ? APP_PAGE : HOME_PAGE, {
    url: `http://127.0.0.1:42000/${app ? 'p/demo' : 'home'}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      window.Element.prototype.getBoundingClientRect = function () {
        return { left: 300, top: 8, right: 900, bottom: 40, width: 600, height: 32, x: 300, y: 8 }
      }
      window.fetch = async (url) => {
        const address = String(url)
        if (address === '/info/shells') return { ok: true, json: async () => running.list }
        if (address.split('?')[0] === '/api/plugin/menu') {
          return {
            ok: true,
            json: async () => ({
              menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }],
              projectShell: { items: [{ href: '/shell/demo_bash', title: 'Bash' }] },
            }),
          }
        }
        if (address === '/info/apps') return { ok: true, json: async () => ({ apps: [{ name: 'other', title: 'Other App' }] }) }
        return { ok: false, json: async () => ({}) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(script('agent-bar.js'))
  if (app) window.eval(script('agent-bar-app.js'))
  window.eval(script('agent-bar-panel.js'))
  await window.PinokioAgentBar.ready
  await settle(window)
  const root = window.document.querySelector('.agent-bar')
  const chip = () => root.querySelector('.agent-bar__running')
  const list = () => root.querySelector(app ? '.agent-bar__menu[data-menu="running"]' : '.agent-bar__menu--running')
  return {
    window,
    root,
    chip,
    list,
    running,
    count: () => (chip() && !chip().hidden ? parseInt(chip().textContent, 10) : 0),
    titles: () => Array.from(list().querySelectorAll('.agent-bar__menu-title')).map((node) => node.textContent),
    async open() {
      chip().click()
      await settle(window)
    },
    // the dock looks at what is running again, as it does every few seconds
    async look() {
      if (app) await window.PinokioAgentDock.look()
      else window.document.dispatchEvent(new window.Event('visibilitychange'))
      await settle(window)
    },
  }
}

const EVERYTHING = [OWN, OTHER_APP, WORKSPACE, OWN_SHELL, OWN_SCRIPT]

test('the count is the same on the home page and on an app\'s page', async (t) => {
  const home = await page(t, { shells: EVERYTHING })
  const app = await page(t, { app: true, shells: EVERYTHING })
  // three agents and the shell; the app's own script is not a session
  assert.equal(home.count(), 4)
  assert.equal(app.count(), 4)
  assert.match(app.chip().textContent, /^4 running$/)
})

test('app page: sessions that run only in other places are counted and listed', async (t) => {
  const p = await page(t, { app: true, shells: [OTHER_APP, WORKSPACE] })
  assert.equal(p.count(), 2)
  await p.open()
  assert.deepEqual(p.titles(), ['Workspaces', 'Other App'])
})

test('app page: the list starts with this app\'s sessions, then the other places', async (t) => {
  const p = await page(t, { app: true, shells: EVERYTHING })
  await p.open()
  assert.deepEqual(p.titles(), ['This app', 'Workspaces', 'Other App'])
  const rows = Array.from(p.list().children)
  const firstOther = rows.findIndex((node) => node.textContent === 'Workspaces')
  // this app's shell and its agent, before any other place's heading
  assert.equal(rows.slice(1, firstOther).length, 2)
  assert.equal(p.list().querySelectorAll('.agent-dock__liststop').length, 4, 'every row has Stop')
})

test('home page: no "This app" heading, an app\'s sessions stay under the app', async (t) => {
  const p = await page(t, { shells: EVERYTHING })
  await p.open()
  assert.deepEqual(p.titles(), ['Workspaces', 'demo', 'Other App'])
})

test('app page: the count follows a session that ends in another place', async (t) => {
  const p = await page(t, { app: true, shells: [OWN, OTHER_APP] })
  assert.equal(p.count(), 2)
  p.running.list = [OWN]
  await p.look()
  assert.equal(p.count(), 1)
  p.running.list = []
  await p.look()
  assert.equal(p.chip().hidden, true)
})

test('app page: choosing a row closes the list', async (t) => {
  const p = await page(t, { app: true, shells: [OWN, OTHER_APP] })
  await p.open()
  assert.equal(p.list().hidden, false)
  p.list().querySelector('.agent-bar__row').click()
  await settle(p.window)
  assert.equal(p.root.querySelector('.agent-bar__menu').hidden, true)
})

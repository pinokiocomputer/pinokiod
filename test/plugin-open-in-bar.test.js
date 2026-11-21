// "Open in" on a plugin's page (server/public/plugin-detail.js): after a project
// is picked, the agent bar at the top of the same page opens on Ask about that
// project, with this plugin as the agent, the way a row's Ask button does on
// home. The page is not left and nothing starts until the Ask is sent.
//
// The real agent-bar.js, agent-bar-compose.js, agent-bar-about.js and
// plugin-detail.js run here in a page that has only what they look for.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM, VirtualConsole } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')

const PLUGIN = '/pinokio/run/plugin/opencode/pinokio.js'
const BOOTSTRAP = {
  plugin: { title: 'Opencode', cwd: '', pluginPath: PLUGIN, extraParams: [] },
  share: { manageable: false },
  apps: [{ name: 'demo', title: 'Demo App', cwd: '/home/api/demo', displayPath: '~/api/demo', icon: '/icon.png' }],
  stateUrl: '',
}

async function settle(window) {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

async function pluginPage(t, { bar = true } = {}) {
  const navigations = []
  const virtualConsole = new VirtualConsole()
  // jsdom cannot leave the page; it says so instead
  virtualConsole.on('jsdomError', (error) => {
    if (/navigation/i.test(String(error && error.message))) navigations.push(error.message)
  })
  const dom = new JSDOM('<!doctype html><body class="main-sidebar-page">'
    + '<header class="navheader"><h1><div class="flexible"></div></h1></header>'
    + '<button type="button" data-plugin-open>Open in</button>'
    + `<script id="plugin-detail-bootstrap" type="application/json">${JSON.stringify(BOOTSTRAP)}</script>`
    + '</body>', {
    url: 'http://127.0.0.1:42000/plugin?path=%2Fpinokio%2Frun%2Fplugin%2Fopencode%2Fpinokio.js',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      window.Element.prototype.animate = () => ({ cancel() {}, finished: Promise.resolve(), addEventListener() {} })
      window.requestAnimationFrame = (fn) => window.setTimeout(fn, 0)
      window.fetch = async (url) => {
        const address = String(url)
        if (address.split('?')[0] === '/api/plugin/menu') {
          return {
            ok: true,
            json: async () => ({
              menu: [
                { href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true },
                { href: PLUGIN, title: 'Opencode' },
              ],
              projectShell: { items: [] },
            }),
          }
        }
        return { ok: false, json: async () => ({}) }
      }
    },
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  const delivered = []
  if (bar) {
    window.eval(script('agent-bar.js'))
    window.eval(script('agent-bar-compose.js'))
    window.eval(script('agent-bar-about.js'))
    await window.PinokioAgentBar.ready
    window.PinokioAgentBar.deliver = (info) => { delivered.push(info); return true }
    await settle(window)
  }
  window.eval(script('plugin-detail.js'))
  await settle(window)
  const root = document.querySelector('.agent-bar')
  return {
    window,
    document,
    root,
    delivered,
    navigations,
    // Open in, then the project in the list
    async openIn() {
      document.querySelector('[data-plugin-open]').click()
      await settle(window)
      document.querySelector('[data-app-index="0"]').click()
      await settle(window)
    },
  }
}

test('Open in opens the bar on Ask about the picked app, with this plugin as the agent, and stays on the page', async (t) => {
  const p = await pluginPage(t)
  assert.equal(p.window.PinokioAgentBar.tool().value, 'codex', 'the remembered agent before')
  await p.openIn()
  assert.equal(p.root.dataset.item, 'ask')
  assert.equal(p.root.dataset.about, 'demo')
  const chip = p.root.querySelector('.agent-bar__about')
  assert.equal(chip.hidden, false)
  assert.equal(chip.querySelector('.agent-bar__about-name').textContent, 'Demo App')
  assert.equal(chip.querySelector('.agent-bar__about-icon').getAttribute('src'), '/icon.png')
  assert.equal(p.window.PinokioAgentBar.hint(), 'Ask Pinokio about Demo App…')
  // this plugin is the agent, and the one remembered from now on
  assert.equal(p.window.PinokioAgentBar.tool().value, 'pinokio/run/plugin/opencode')
  assert.match(p.root.querySelector('.agent-bar__agent').textContent, /Opencode/)
  assert.equal(p.window.localStorage.getItem('pinokio.universalLauncher.tool'), 'pinokio/run/plugin/opencode')
  // the cursor is in the text; nothing left the page, nothing started
  assert.equal(p.document.activeElement, p.root.querySelector('.agent-bar__input'))
  assert.deepEqual(p.navigations, [])
  assert.equal(p.window.location.pathname, '/plugin')
  assert.deepEqual(p.delivered, [])
})

test('sending with nothing typed starts this plugin in the app\'s folder, from this page', async (t) => {
  const p = await pluginPage(t)
  await p.openIn()
  p.root.querySelector('.agent-bar__go').click()
  await settle(p.window)
  await settle(p.window)
  assert.equal(p.delivered.length, 1)
  assert.equal(p.delivered[0].cwd, '/home/api/demo')
  const started = new URL(p.delivered[0].url, 'http://x')
  assert.equal(started.pathname, PLUGIN)
  assert.equal(started.searchParams.get('cwd'), '/home/api/demo')
  assert.deepEqual(p.navigations, [])
})

test('while the bar is sending, Open in changes nothing and does not leave the page', async (t) => {
  const p = await pluginPage(t)
  p.root.dataset.busy = 'true'
  await p.openIn()
  assert.deepEqual(p.navigations, [])
  assert.equal(p.root.dataset.about, '')
  assert.equal(p.window.PinokioAgentBar.tool().value, 'codex')
})

test('a page without the bar still opens the app\'s page, with the plugin in its address', async (t) => {
  const p = await pluginPage(t, { bar: false })
  await p.openIn()
  assert.equal(p.navigations.length, 1)
})

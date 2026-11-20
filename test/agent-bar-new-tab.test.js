// "Open in a new tab" in a session window's menu opens a top-level Pinokio
// window that shows the session's own page. In the desktop app only that
// top-level page has the strip a window is dragged by.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM, ResourceLoader } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')

class TerminalPage extends ResourceLoader {
  fetch() {
    return Promise.resolve(Buffer.from('<!doctype html><div id="terminal"><textarea></textarea></div>'))
  }
}

test('"Open in a new tab" opens the session\'s page inside a top-level window', { timeout: 3000 }, async (t) => {
  const dom = new JSDOM('<!doctype html><body class="main-sidebar-page"><header class="navheader"><h1><div class="flexible"></div></h1></header></body>', {
    url: 'http://127.0.0.1:42000/home',
    resources: new TerminalPage(),
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  window.innerWidth = 1760
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.Element.prototype.getBoundingClientRect = () => ({ left: 300, top: 8, right: 900, bottom: 40, width: 600, height: 32 })
  window.sessionStorage.setItem('pinokio.agentBar.dock.tabs', JSON.stringify([
    { key: '/plugin/codex/pinokio.js|/home/brain|s1', kind: 'agent', open: true, z: 1 },
  ]))
  window.fetch = async (url) => {
    if (url === '/info/shells') {
      return { ok: true, json: async () => [{ id: 'agent', group: '/home/plugin/codex/pinokio.js?cwd=/home/brain&session=s1' }] }
    }
    return { ok: true, json: async () => ({ menu: [{ href: '/pinokio/run/plugin/codex/pinokio.js', title: 'Codex', default: true }] }) }
  }
  const opened = new Promise((resolve) => { window.open = (...args) => resolve(args) })
  for (const name of ['agent-bar.js', 'agent-bar-panel.js']) window.eval(script(name))
  await window.PinokioAgentBar.ready
  let row = null
  for (let i = 0; i < 50 && !row; i += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 10))
    row = Array.from(document.querySelectorAll('.agent-dock__more-row')).find((item) => item.textContent === 'Open in a new tab')
  }
  assert.ok(row, 'the session window has the row')
  row.click()

  const [address, target] = await opened
  assert.equal(target, '_blank')
  const top = new URL(address, window.location.href)
  assert.equal(top.pathname, '/', 'the new window is the top-level page')
  const shown = new URL(top.searchParams.get('page'), window.location.href)
  assert.equal(shown.pathname, '/pinokio/run/plugin/codex/pinokio.js')
  assert.equal(shown.searchParams.get('cwd'), '/home/brain')
  assert.equal(shown.searchParams.get('session'), 's1')
  assert.equal(shown.searchParams.get('chrome'), 'full')
})

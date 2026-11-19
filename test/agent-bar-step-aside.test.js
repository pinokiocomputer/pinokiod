// On a phone a session's window covers the whole page. When the page changes,
// the window steps aside to its tab so the new page can be seen.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')
const TABS = 'pinokio.agentBar.dock.tabs'
const PAGE = 'pinokio.agentBar.dock.page'

// Loads `to` with one window left open on the page `from`; returns the saved tabs.
const arrive = (t, { from, to, width }) => {
  const dom = new JSDOM('<!doctype html><body class="app-page"></body>', {
    url: `https://pinokio.example${to}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.innerWidth = width
  window.innerHeight = 695
  window.fetch = () => new Promise(() => {})
  window.sessionStorage.setItem(TABS, JSON.stringify([
    { key: 'one', kind: 'agent', label: 'Agent', open: true, z: 2 },
    { key: 'two', kind: 'agent', label: 'Agent', open: false, z: 1 },
  ]))
  if (from) window.sessionStorage.setItem(PAGE, JSON.stringify(from))
  window.eval(script('agent-bar.js'))
  window.eval(script('agent-bar-panel.js'))
  return {
    window,
    tabs: JSON.parse(window.sessionStorage.getItem(TABS)),
    page: JSON.parse(window.sessionStorage.getItem(PAGE)),
  }
}

test('on a phone an open window steps aside to its tab when the page changes', (t) => {
  const { tabs, page } = arrive(t, { from: '/p/demo', to: '/p/demo/dev', width: 390 })
  assert.deepEqual(tabs.map((tab) => tab.key), ['one', 'two'], 'both tabs are kept')
  assert.deepEqual(tabs.map((tab) => tab.open), [false, false], 'no window covers the new page')
  assert.equal(page, '/p/demo/dev', 'the new page is remembered for the next change')
})

test('on a phone the window comes back when the same page loads again', (t) => {
  const { tabs } = arrive(t, { from: '/p/demo?tab=1', to: '/p/demo?tab=1', width: 390 })
  assert.deepEqual(tabs.map((tab) => tab.open), [true, false])
})

test('on a phone a different address on the same path is a page change', (t) => {
  const { tabs } = arrive(t, { from: '/p/demo?tab=1', to: '/p/demo?tab=2', width: 390 })
  assert.deepEqual(tabs.map((tab) => tab.open), [false, false])
})

test('on a wide screen the window follows you to the new page', (t) => {
  const { tabs } = arrive(t, { from: '/p/demo', to: '/p/demo/dev', width: 1280 })
  assert.deepEqual(tabs.map((tab) => tab.open), [true, false])
})

test('with no page remembered the windows are left as they were saved', (t) => {
  const { tabs, page } = arrive(t, { from: '', to: '/p/demo', width: 390 })
  assert.deepEqual(tabs.map((tab) => tab.open), [true, false])
  assert.equal(page, '/p/demo')
})

test('a page that rewrites its own address is remembered by the address it was left at', (t) => {
  const { window } = arrive(t, { from: '', to: '/home', width: 390 })
  window.history.replaceState(null, '', '/home?sort=most_used')
  window.dispatchEvent(new window.Event('pagehide'))
  assert.equal(JSON.parse(window.sessionStorage.getItem(PAGE)), '/home?sort=most_used')
})

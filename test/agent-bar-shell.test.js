// The shell button of an app page (server/public/agent-bar-shell.js): the
// button in the top bar and, for the page's phone layout, the "Open a shell" row
// at the end of the slide-in menu's list. Both show the same list and open a
// shell the same way.
//
// The real script runs here in a page that has only what it looks for. Layout
// is not covered: this page lays nothing out.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const script = fs.readFileSync(path.resolve(__dirname, '../server/public/agent-bar-shell.js'), 'utf8')

// Run mode has the Ask AI button (it carries the app's folder); Dev has the
// folder on the app card's disk figure.
const appPage = (run) => '<!doctype html><body class="app-page">'
  + '<header class="navheader"><h1>'
  + (run ? '<button id="ask-ai-tab" data-workspace-cwd="/home/api/demo"></button>' : '<span class="disk-usage" data-filepath="/home/api/demo"></span>')
  + '<div class="home-server-popover"></div></h1></header>'
  + '<div class="appcanvas"><aside id="app-sidebar"><div class="menu-container"><div class="menu-scroller">'
  + '<div class="workspace-mode-switch"></div><div class="m h menu"><a class="btn header-item frame-link" id="settings-tab"></a></div><div class="m s temp-menu"></div>'
  + '</div></div></aside></div>'
  + '<button class="mobile-menu-backdrop" data-mobile-menu-backdrop></button></body>'

const SHELLS = {
  projectShell: {
    items: [
      { title: 'Shell', subtitle: 'Open a plain Bash shell', href: '/shell/demo_dev.bash.plain?path=%2Fhome%2Fapi%2Fdemo&session=running-one' },
      { title: 'Python', href: '/shell/demo_dev.python?path=%2Fhome%2Fapi%2Fdemo' }
    ]
  }
}

async function page(t, options = {}) {
  const reads = []
  const opened = []
  const posted = []
  let failing = options.fail === true
  const dom = new JSDOM(appPage(options.dev !== true), {
    url: 'http://127.0.0.1:42000/p/demo',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = async (url) => {
        reads.push(String(url))
        if (failing) return { ok: false, json: async () => ({}) }
        return { ok: true, json: async () => SHELLS }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.PinokioAgentDock = { openShellTool: (shell) => { opened.push(shell) } }
  window.addEventListener('message', (event) => posted.push(event.data))
  window.eval(script)
  const { document } = window
  // the row is put in once the page has been read to its end
  if (document.readyState === 'loading') await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
  const row = document.querySelector('.agent-bar-shell-row')
  return {
    window,
    document,
    reads,
    opened,
    posted,
    row,
    toggle: row.querySelector('.agent-bar-shell-row__toggle'),
    list: row.querySelector('.agent-bar-shell-row__list'),
    items: () => Array.from(row.querySelectorAll('.agent-bar-shell-row__list .agent-bar-shell-row__item')),
    recover() { failing = false },
    settle: async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0)) }
  }
}

test('the row is the last thing in the menu\'s list, after the rows the page redraws', async (t) => {
  const p = await page(t)
  const scroller = p.document.querySelector('.menu-scroller')
  assert.equal(scroller.lastElementChild, p.row)
  assert.equal(p.row.closest('.menu'), null, 'not inside the part the page replaces')
  assert.equal(p.toggle.querySelector('.display').textContent, 'Open a shell')
  assert.equal(p.list.hidden, true)
  assert.equal(p.reads.length, 0, 'nothing is read until it is asked for')
})

test('a tap shows the app\'s shells under the row; another tap puts them away', async (t) => {
  const p = await page(t)
  p.toggle.click()
  await p.settle()
  assert.equal(p.list.hidden, false)
  assert.equal(p.toggle.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(p.items().map((item) => item.querySelector('.display').textContent), ['Shell', 'Python'])
  assert.equal(p.items()[0].querySelector('.agent-bar-shell-row__note').textContent, 'Open a plain Bash shell')
  p.toggle.click()
  assert.equal(p.list.hidden, true)
})

test('picking a shell closes the open menu and opens a new shell in the dock', async (t) => {
  const p = await page(t)
  let backdropPressed = 0
  p.document.querySelector('[data-mobile-menu-backdrop]').addEventListener('click', () => { backdropPressed += 1 })
  p.document.body.classList.add('mobile-menu-open')
  p.toggle.click()
  await p.settle()
  p.items()[0].click()
  await p.settle()
  assert.equal(p.opened.length, 1)
  assert.equal(p.opened[0].label, 'Shell')
  // a new shell, not the one that is already running
  assert.equal(p.opened[0].href, '/shell/demo_dev.bash.plain?path=%2Fhome%2Fapi%2Fdemo')
  assert.equal(backdropPressed, 1)
  assert.equal(p.list.hidden, true)
})

test('the row and the top bar\'s button read the list once between them', async (t) => {
  const p = await page(t)
  p.toggle.click()
  await p.settle()
  p.document.querySelector('.agent-bar-shell__trigger').click()
  await p.settle()
  assert.equal(p.reads.length, 1)
  assert.equal(p.document.querySelectorAll('.agent-bar-shell__menu .agent-bar-shell__row').length, 2)
})

test('a list that cannot be read says so, and is read again on the next tap', async (t) => {
  const p = await page(t, { fail: true })
  p.toggle.click()
  await p.settle()
  assert.equal(p.list.textContent, "Couldn't read this app's shells.")
  p.toggle.click()
  p.recover()
  p.toggle.click()
  await p.settle()
  assert.equal(p.items().length, 2)
  assert.equal(p.reads.length, 2)
})

test('in Dev the pick is sent to the page as the Plugins page sends it', async (t) => {
  const p = await page(t, { dev: true })
  p.toggle.click()
  await p.settle()
  p.items()[1].click()
  await p.settle()
  assert.equal(p.opened.length, 0)
  assert.equal(p.posted.length, 1)
  assert.equal(p.posted[0].launch.label, 'Python')
  assert.match(p.posted[0].launch.href, /^\/shell\/demo_dev\.python\?path=%2Fhome%2Fapi%2Fdemo&session=.+/)
})

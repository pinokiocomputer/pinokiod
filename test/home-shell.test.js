// "Open a shell" on home (server/public/home-shell.js): the terminal icon on
// each row of My Apps and in the top bar. A click shows the folder's shells;
// picking one opens a new shell in the docked window without loading the app's
// page, so the app is not started.
//
// The real scripts run here in a page that has only what they look for. Layout
// is not covered: this page lays nothing out.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const { JSDOM } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')
const BUTTON = path.resolve(__dirname, '../server/views/partials/home_shell_button.ejs')
const button = (data) => ejs.renderFile(BUTTON, data)

const SHELLS = {
  projectShell: {
    items: [
      { title: 'Shell', subtitle: 'Open a plain Bash shell', href: '/shell/demo_dev.bash.plain?path=%2Fhome%2Fapi%2Fdemo&session=running-one' },
      { title: 'Python Shell', href: '/shell/demo_dev.bash.venv.0?path=%2Fhome%2Fapi%2Fdemo' },
      { title: 'Not a shell', href: '/run/plugin/codex/pinokio.js' }
    ]
  }
}

async function settle(window) {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

// ---- the buttons ------------------------------------------------------------
test('the row button carries the app\'s folder and name', async () => {
  const html = await button({ folder: '/home/api/demo', name: 'Demo "App"' })
  const dom = new JSDOM(html)
  const node = dom.window.document.querySelector('button.home-shell-button')
  assert.ok(node)
  assert.equal(node.dataset.shellFolder, '/home/api/demo')
  assert.equal(node.getAttribute('aria-label'), 'Open a shell in Demo "App"')
  assert.ok(node.classList.contains('home-icon-btn'))
  assert.equal(node.type, 'button')
})

test('the top bar button is a top bar button', async () => {
  const html = await button({ folder: '/home', name: 'Pinokio home', navbar: true })
  const node = new JSDOM(html).window.document.querySelector('button.home-shell-button')
  assert.ok(node.classList.contains('btn2'))
  assert.equal(node.dataset.shellFolder, '/home')
  // plain shells only
  assert.equal(node.dataset.shellPlain, 'true')
})

test('no folder, no button', async () => {
  assert.equal((await button({ folder: undefined, name: 'Pinokio home', navbar: true })).trim(), '')
})

// ---- the menu ---------------------------------------------------------------
async function home(t, options = {}) {
  const reads = []
  const opened = []
  const left = []
  const rowClicks = []
  let failing = options.fail === true
  const dom = new JSDOM('<!doctype html><body class="is-home main-sidebar-page">'
    + '<header class="navheader"><h1>'
    + await button({ folder: '/home', name: 'Pinokio home', navbar: true })
    + '</h1></header>'
    + '<div class="home-app-line" id="demo" role="link" tabindex="0"><div class="menu-btns">'
    + await button({ folder: '/home/api/demo', name: 'Demo' })
    + '</div></div>'
    + '<div class="home-app-line" id="other" role="link" tabindex="0"><div class="menu-btns">'
    + await button({ folder: '/home/api/other', name: 'Other' })
    + '</div></div></body>', {
    url: 'http://127.0.0.1:42000/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = async (url) => {
        reads.push(String(url))
        if (failing) return { ok: false, json: async () => ({}) }
        return { ok: true, json: async () => options.shells || SHELLS }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  if (options.dock !== false) {
    window.PinokioAgentBar = { openShell: (shell, folder) => { opened.push({ shell, folder }); return options.taken !== false } }
  }
  window.PinokioHomeGuardNavigate = (href) => left.push(href)
  // the page's own handlers: a click or Enter anywhere on a row opens the app
  document.addEventListener('click', (event) => {
    if (event.target.closest('.home-app-line')) rowClicks.push('click')
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.closest('.home-app-line')) rowClicks.push('enter')
  })
  window.eval(script('home-shell.js'))
  const menu = () => document.querySelector('.home-shell-menu')
  return {
    window,
    document,
    reads,
    opened,
    left,
    rowClicks,
    menu,
    isOpen: () => Boolean(menu()) && !menu().hidden,
    rows: () => Array.from(document.querySelectorAll('.home-shell-menu__row')),
    text: () => (menu() ? menu().textContent : ''),
    rowButton: (id) => document.querySelector(`#${id} .home-shell-button`),
    barButton: () => document.querySelector('.navheader .home-shell-button'),
    recover() { failing = false },
    settle: () => settle(window),
    async click(node) {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
      await settle(window)
    }
  }
}

test('a click on a row\'s button shows that app\'s shells and does not open the app', async (t) => {
  const p = await home(t)
  await p.click(p.rowButton('demo'))
  assert.equal(p.isOpen(), true)
  assert.deepEqual(p.reads, ['/api/plugin/menu?workspace=%2Fhome%2Fapi%2Fdemo'])
  // only the shells are listed
  assert.deepEqual(p.rows().map((row) => row.querySelector('.home-shell-menu__row-label').textContent), ['Shell', 'Python Shell'])
  assert.equal(p.rows()[0].querySelector('.home-shell-menu__row-note').textContent, 'Open a plain Bash shell')
  assert.equal(p.rowButton('demo').getAttribute('aria-expanded'), 'true')
  assert.deepEqual(p.rowClicks, [])
  assert.deepEqual(p.opened, [])
})

test('picking a shell opens a new one in the docked window, in the app\'s folder', async (t) => {
  const p = await home(t)
  await p.click(p.rowButton('demo'))
  await p.click(p.rows()[0])
  assert.equal(p.opened.length, 1)
  assert.equal(p.opened[0].folder, '/home/api/demo')
  // a new shell: the running shell's session is not on the link
  assert.equal(p.opened[0].shell.href, '/shell/demo_dev.bash.plain?path=%2Fhome%2Fapi%2Fdemo')
  assert.equal(p.opened[0].shell.label, 'Shell')
  assert.equal(p.isOpen(), false)
  assert.equal(p.rowButton('demo').getAttribute('aria-expanded'), 'false')
  // nothing left the page, and the row was not opened
  assert.deepEqual(p.left, [])
  assert.deepEqual(p.rowClicks, [])
})

test('the top bar button opens the plain shell in Pinokio\'s own folder at once, with no menu', async (t) => {
  const p = await home(t)
  await p.click(p.barButton())
  assert.deepEqual(p.reads, ['/api/plugin/menu?workspace=%2Fhome'])
  assert.equal(p.isOpen(), false)
  assert.equal(p.opened.length, 1)
  assert.equal(p.opened[0].folder, '/home')
  assert.equal(p.opened[0].shell.href, '/shell/demo_dev.bash.plain?path=%2Fhome%2Fapi%2Fdemo')
  // each click is a new shell
  await p.click(p.barButton())
  assert.equal(p.opened.length, 2)
})

test('the top bar button with two plain shells (Cmd and Bash) lists those, and no environments', async (t) => {
  const p = await home(t, {
    shells: {
      projectShell: {
        items: [
          { title: 'Shell', subtitle: 'Open a plain Cmd shell', href: '/shell/home_dev.cmd.plain?path=%2Fhome' },
          { title: 'Conda Shell', href: '/shell/home_dev.cmd.conda.0?path=%2Fhome' },
          { title: 'Shell', subtitle: 'Open a plain Bash shell', href: '/shell/home_dev.bash.plain?path=%2Fhome' },
          { title: 'Python Shell', href: '/shell/home_dev.bash.venv.1?path=%2Fhome' }
        ]
      }
    }
  })
  await p.click(p.barButton())
  assert.deepEqual(p.opened, [])
  assert.equal(p.isOpen(), true)
  assert.deepEqual(p.rows().map((row) => row.querySelector('.home-shell-menu__row-note').textContent), ['Open a plain Cmd shell', 'Open a plain Bash shell'])
  await p.click(p.rows()[1])
  assert.equal(p.opened[0].shell.href, '/shell/home_dev.bash.plain?path=%2Fhome')
  assert.equal(p.opened[0].folder, '/home')
})

test('the top bar button says so when the shells cannot be read', async (t) => {
  const p = await home(t, { fail: true })
  await p.click(p.barButton())
  assert.deepEqual(p.opened, [])
  assert.match(p.text(), /Couldn't read this folder's shells\./)
})

test('the list is read on the way to a button', async (t) => {
  const p = await home(t)
  p.rowButton('demo').dispatchEvent(new p.window.Event('pointerover', { bubbles: true }))
  await p.settle()
  assert.deepEqual(p.reads, ['/api/plugin/menu?workspace=%2Fhome%2Fapi%2Fdemo'])
  await p.click(p.rowButton('demo'))
  assert.equal(p.reads.length, 1)
  assert.equal(p.rows().length, 2)
})

test('without a docked window the shell\'s own page is opened, as a new shell', async (t) => {
  for (const options of [{ dock: false }, { taken: false }]) {
    const p = await home(t, options)
    await p.click(p.rowButton('demo'))
    await p.click(p.rows()[0])
    assert.equal(p.left.length, 1)
    assert.match(p.left[0], /^\/shell\/demo_dev\.bash\.plain\?path=%2Fhome%2Fapi%2Fdemo&session=[^&]+$/)
    assert.doesNotMatch(p.left[0], /running-one/)
  }
})

test('one menu: another button moves it, the same button closes it', async (t) => {
  const p = await home(t)
  await p.click(p.rowButton('demo'))
  await p.click(p.rowButton('other'))
  assert.equal(p.document.querySelectorAll('.home-shell-menu').length, 1)
  assert.equal(p.isOpen(), true)
  assert.equal(p.rowButton('demo').getAttribute('aria-expanded'), 'false')
  assert.equal(p.rowButton('other').getAttribute('aria-expanded'), 'true')
  await p.click(p.rowButton('other'))
  assert.equal(p.isOpen(), false)
})

test('a folder\'s shells are read once; a failed read is tried again', async (t) => {
  const p = await home(t, { fail: true })
  await p.click(p.rowButton('demo'))
  assert.match(p.text(), /Couldn't read this folder's shells\./)
  await p.click(p.rowButton('demo'))
  p.recover()
  await p.click(p.rowButton('demo'))
  assert.equal(p.rows().length, 2)
  await p.click(p.rowButton('demo'))
  await p.click(p.rowButton('demo'))
  assert.equal(p.reads.length, 2)
})

test('Escape and a press elsewhere close the menu; Enter on the button is not the row\'s', async (t) => {
  const p = await home(t)
  const key = (node, name) => node.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
  await p.click(p.rowButton('demo'))
  key(p.rowButton('demo'), 'Escape')
  assert.equal(p.isOpen(), false)
  await p.click(p.rowButton('demo'))
  p.document.body.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }))
  assert.equal(p.isOpen(), false)
  key(p.rowButton('demo'), 'Enter')
  assert.deepEqual(p.rowClicks, [])
  // Enter elsewhere on the row is still the row's
  key(p.document.getElementById('demo'), 'Enter')
  assert.deepEqual(p.rowClicks, ['enter'])
})

test('the press that closes the menu does not also open the row under it', async (t) => {
  const p = await home(t)
  const row = p.document.getElementById('other')
  const press = () => row.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }))
  await p.click(p.rowButton('demo'))
  press()
  assert.equal(p.isOpen(), false)
  await p.click(row)
  assert.deepEqual(p.rowClicks, [])
  // the click after that is an ordinary one
  press()
  await p.click(row)
  assert.deepEqual(p.rowClicks, ['click'])
})

// ---- the docked window ------------------------------------------------------
// The real agent-bar.js and agent-bar-panel.js, on a page with the main sidebar.
async function dock(t, { shells, homeDir }) {
  const running = { list: shells }
  const dom = new JSDOM('<!doctype html><body class="main-sidebar-page"><header class="navheader"><h1><div class="flexible"></div></h1></header><main id="page"></main>'
    + `<script type="text/plain" data-agent-bar-panel="true"${homeDir ? ` data-pinokio-home="${homeDir}"` : ''}></script></body>`, {
    url: 'http://127.0.0.1:42000/home',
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
          return { ok: true, json: async () => ({ menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }], projectShell: { items: [] } }) }
        }
        if (address === '/info/apps') return { ok: true, json: async () => ({ apps: [{ name: 'demo', title: 'Demo App' }] }) }
        return { ok: false, json: async () => ({}) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(script('agent-bar.js'))
  window.eval(script('agent-bar-panel.js'))
  await window.PinokioAgentBar.ready
  await settle(window)
  const root = window.document.querySelector('.agent-bar')
  const chip = () => root.querySelector('.agent-bar__running')
  return {
    window,
    running,
    bar: window.PinokioAgentBar,
    count: () => (chip() && !chip().hidden ? parseInt(chip().textContent, 10) : 0),
    async titles() {
      chip().click()
      await settle(window)
      return Array.from(root.querySelectorAll('.agent-bar__menu--running .agent-bar__menu-title')).map((node) => node.textContent)
    },
    frames: () => Array.from(window.document.querySelectorAll('iframe')).map((frame) => frame.getAttribute('src') || ''),
    async look() {
      window.document.dispatchEvent(new window.Event('visibilitychange'))
      await settle(window)
    }
  }
}

const HOME_SHELL = { id: 'shell/home_dev.bash.plain?session=s1', path: '/home', start_time: 1 }
const APP_SHELL = { id: 'shell/demo_dev.bash.plain?session=s2', path: '/home/api/demo', start_time: 2 }
const ELSEWHERE_SHELL = { id: 'shell/tmp_dev.bash.plain?session=s3', path: '/somewhere/else', start_time: 3 }

test('a shell running in Pinokio\'s own folder is listed, under its own heading', async (t) => {
  const p = await dock(t, { shells: [HOME_SHELL, APP_SHELL, ELSEWHERE_SHELL], homeDir: '/home' })
  assert.equal(p.count(), 2)
  assert.deepEqual((await p.titles()).sort(), ['Demo App', 'Pinokio home'])
})

test('where Pinokio\'s own folder is not known, only shells inside apps are listed', async (t) => {
  const p = await dock(t, { shells: [HOME_SHELL, APP_SHELL, ELSEWHERE_SHELL] })
  assert.equal(p.count(), 1)
})

test('a shell picked on home opens in the docked window, with a session of its own', async (t) => {
  const p = await dock(t, { shells: [], homeDir: '/home' })
  assert.equal(typeof p.bar.openShell, 'function')
  assert.equal(p.bar.openShell({ href: '/shell/demo_dev.bash.plain?path=%2Fhome%2Fapi%2Fdemo', label: 'Shell' }, '/home/api/demo'), true)
  await settle(p.window)
  const shown = p.frames().filter((src) => src.startsWith('/shell/demo_dev.bash.plain?'))
  assert.equal(shown.length, 1)
  assert.match(shown[0], /[?&]session=[^&]+/)
  // nothing to open it in a folder that was not given
  assert.equal(p.bar.openShell({ href: '/shell/x' }, ''), false)
})

test('a shell opened in Pinokio\'s own folder stays on screen once it is running', async (t) => {
  const p = await dock(t, { shells: [], homeDir: '/home' })
  assert.equal(p.bar.openShell({ href: '/shell/home_dev.bash.plain?path=%2Fhome&session=s1', label: 'Shell' }, '/home'), true)
  await settle(p.window)
  p.running.list = [HOME_SHELL]
  await p.look()
  assert.equal(p.count(), 1)
  assert.equal(p.frames().filter((src) => src.startsWith('/shell/home_dev.bash.plain?')).length, 1)
})

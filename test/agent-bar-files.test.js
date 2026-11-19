// A session's window shows the files the session made: a switch in its header
// (Terminal and Files) once there is a file, and the output folder in place.
//
// The real agent-bar.js, agent-bar-files.js and agent-bar-panel.js run here in a
// page that has only what they look for.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')

const HOME_PAGE = '<!doctype html><body class="main-sidebar-page"><header class="navheader"><h1><div class="flexible"></div></h1></header><main id="page"></main></body>'
const ID = '20261118-211145-a46df201'
const ASK = { id: 'a', group: `/home/plugin/codex/pinokio.js?cwd=/home/brain&session=${ID}`, start_time: 2 }
// a session in a folder that keeps none (a workspace), and one with an id that is not a request's
const WORKSPACE = { id: 'b', group: '/home/plugin/codex/pinokio.js?cwd=/home/workspaces/notes&session=s3', start_time: 1 }
const file = (filePath, size = 2048) => ({ path: filePath, size, modified: 1 })
const REPORT = [file('report/README.md'), file('report/assets/b2.png'), file('report/assets/b10.png'), file('report/notes/prompt.txt', 40), file('summary.wav', 8000), file('scene.blend')]

async function settle(window) {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

// The home page with one window open on `shell`; `made.files` is what the session's folder holds.
async function page(t, { shell = ASK, files = [], pages = {}, texts = {} } = {}) {
  const made = { files, asked: [] }
  const dom = new JSDOM(HOME_PAGE, {
    url: 'http://127.0.0.1:42000/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      window.Element.prototype.getBoundingClientRect = function () {
        return { left: 300, top: 8, right: 900, bottom: 40, width: 600, height: 32, x: 300, y: 8 }
      }
      window.fetch = async (url) => {
        const address = new window.URL(String(url), 'http://127.0.0.1:42000')
        if (address.pathname === '/info/shells') return { ok: true, json: async () => [shell] }
        if (address.pathname === '/api/plugin/menu') {
          return { ok: true, json: async () => ({ menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }] }) }
        }
        if (address.pathname === '/pinokio/session-files') {
          made.asked.push({ cwd: address.searchParams.get('cwd'), session: address.searchParams.get('session') })
          return { ok: true, json: async () => ({ ok: true, files: made.files, more: false }) }
        }
        if (address.pathname.startsWith('/pinokio/session-files/markdown/')) {
          const name = decodeURIComponent(address.pathname.slice('/pinokio/session-files/markdown/'.length))
          return name in pages ? { ok: true, status: 200, json: async () => ({ ok: true, html: pages[name] }) } : { ok: false, status: 404, json: async () => ({ ok: false }) }
        }
        if (address.pathname.startsWith('/pinokio/session-files/file/')) {
          const name = decodeURIComponent(address.pathname.slice('/pinokio/session-files/file/'.length))
          return name in texts ? { ok: true, status: 200, text: async () => texts[name] } : { ok: false, status: 404, text: async () => '' }
        }
        return { ok: false, json: async () => ({}) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(script('agent-bar.js'))
  window.eval(script('agent-bar-files.js'))
  window.eval(script('agent-bar-panel.js'))
  await window.PinokioAgentBar.ready
  await settle(window)
  // open the running session from the bar's list, as a person does
  window.document.querySelector('.agent-bar__running').click()
  await settle(window)
  window.document.querySelector('.agent-bar__menu--running .agent-bar__row').click()
  await settle(window)
  const win = window.document.querySelector('.agent-bar-panel')
  const q = (selector) => win.querySelector(selector)
  const all = (selector) => Array.from(win.querySelectorAll(selector))
  const view = () => q('.agent-files')
  return {
    window,
    win,
    made,
    q,
    all,
    view,
    switcher: () => q('.agent-files__views'),
    buttons: () => all('.agent-files__view'),
    names: () => all('.agent-files__row .agent-files__name').map((node) => node.textContent),
    crumbs: () => all('.agent-files__crumb').map((node) => node.textContent).join(' / '),
    async press(node) {
      node.click()
      await settle(window)
    },
    async openRow(name) {
      all('.agent-files__row').find((row) => row.querySelector('.agent-files__name').textContent === name).querySelector('.agent-files__open').click()
      await settle(window)
    },
    // the window looks at the folder again, as it does every few seconds
    async look(next) {
      if (next) made.files = next
      const before = made.asked.length
      win.dataset.open = 'false'
      await settle(window)
      win.dataset.open = 'true'
      await settle(window)
      assert.ok(made.asked.length > before, 'the folder was read again')
    },
  }
}

test('a session that made nothing has a window exactly as before', async (t) => {
  const p = await page(t)
  assert.deepEqual(p.made.asked[0], { cwd: '/home/brain', session: ID }, 'the folder is found by where the session started and its id')
  assert.equal(p.switcher().hidden, true, 'no switch')
  assert.equal(p.win.dataset.files, 'false', 'so Stop keeps its word')
  assert.equal(p.view().hidden, true, 'no files view')
  assert.ok(p.q('.agent-bar-panel__frame'), 'the terminal is there')
})

test('a session in a folder that keeps no requests is never asked about', async (t) => {
  const p = await page(t, { shell: WORKSPACE, files: REPORT })
  assert.equal(p.made.asked.length, 0)
  assert.equal(p.switcher().hidden, true)
})

test('once there is a file the header has the switch with the number of files', async (t) => {
  const p = await page(t, { files: REPORT })
  assert.equal(p.switcher().hidden, false)
  assert.deepEqual(p.buttons().map((button) => button.querySelector('.agent-files__word').textContent), ['Terminal', 'Files'])
  assert.equal(p.q('.agent-files__count').textContent, '6')
  assert.deepEqual(p.buttons().map((button) => button.getAttribute('aria-pressed')), ['true', 'false'], 'it starts on the terminal')
  assert.equal(p.view().hidden, true)
  assert.equal(p.q('.agent-files__new').hidden, true, 'files that were already there are not new')
  const header = Array.from(p.q('.agent-bar-panel__header').children)
  assert.ok(header.indexOf(p.switcher()) < header.indexOf(p.q('.agent-dock__stop')), 'before Stop')
  assert.equal(p.win.dataset.files, 'true', 'the mark a narrow window shows Stop as its icon by')
})

test('Files lists the top of the output folder: folders first, each with how many files it holds', async (t) => {
  const p = await page(t, { files: REPORT })
  await p.press(p.buttons()[1])
  assert.equal(p.view().hidden, false)
  assert.equal(p.q('.agent-bar-panel__frame').hidden, false, 'the terminal stays underneath')
  assert.deepEqual(p.names(), ['report', 'scene.blend', 'summary.wav'])
  assert.deepEqual(p.all('.agent-files__row .agent-files__meta').map((node) => node.textContent), ['4 files', '2 KB', '8 KB'])
  assert.equal(p.crumbs(), 'Files')
  assert.equal(p.all('.agent-files__rowsave').length, 2, 'a file can be saved from the list; a folder cannot')
  const save = p.all('.agent-files__rowsave')[1]
  assert.equal(save.getAttribute('download'), 'summary.wav')
  const address = new p.window.URL(save.href)
  assert.equal(address.pathname, '/pinokio/session-files/file/summary.wav')
  assert.equal(address.searchParams.get('download'), '1')
  assert.equal(address.searchParams.get('session'), ID)
})

test('a folder opens in place and the path leads back up', async (t) => {
  const p = await page(t, { files: REPORT })
  await p.press(p.buttons()[1])
  await p.openRow('report')
  assert.deepEqual(p.names(), ['assets', 'notes', 'README.md'])
  assert.equal(p.crumbs(), 'Files / report')
  await p.openRow('assets')
  assert.deepEqual(p.names(), ['b2.png', 'b10.png'], 'by name, numbers in order')
  assert.equal(p.crumbs(), 'Files / report / assets')
  const thumb = p.q('.agent-files__icon img')
  assert.equal(new p.window.URL(thumb.src).pathname, '/pinokio/session-files/file/report/assets/b2.png', 'a picture is its own icon')
  await p.press(p.all('.agent-files__crumb')[1])
  assert.equal(p.crumbs(), 'Files / report')
  await p.press(p.all('.agent-files__crumb')[0])
  assert.deepEqual(p.names(), ['report', 'scene.blend', 'summary.wav'])
})

test('a file opens in place by its kind, with Save', async (t) => {
  const p = await page(t, { files: REPORT, texts: { 'report/notes/prompt.txt': 'a lighthouse <b>at dusk</b>' } })
  await p.press(p.buttons()[1])
  await p.openRow('summary.wav')
  assert.equal(p.crumbs(), 'Files / summary.wav')
  const audio = p.q('.agent-files__body audio')
  assert.ok(audio && audio.controls)
  assert.equal(new p.window.URL(audio.src).pathname, '/pinokio/session-files/file/summary.wav')
  const save = p.q('.agent-files__save')
  assert.equal(save.textContent, 'Save')
  assert.equal(save.getAttribute('download'), 'summary.wav')
  assert.equal(new p.window.URL(save.href).searchParams.get('download'), '1')

  await p.press(p.all('.agent-files__crumb')[0])
  await p.openRow('scene.blend')
  assert.match(p.q('.agent-files__none').textContent, /This kind of file can't be shown here\..*Save it to open it on this device\./)
  assert.ok(p.q('.agent-files__save'), 'it can still be saved')

  await p.press(p.all('.agent-files__crumb')[0])
  await p.openRow('report')
  await p.openRow('notes')
  await p.openRow('prompt.txt')
  assert.equal(p.q('.agent-files__plain pre').textContent, 'a lighthouse <b>at dusk</b>', 'text is shown as text')
  assert.equal(p.q('.agent-files__plain b'), null)

  await p.press(p.all('.agent-files__crumb')[2])
  await p.press(p.all('.agent-files__crumb')[1])
  await p.openRow('assets')
  await p.openRow('b2.png')
  assert.equal(new p.window.URL(p.q('.agent-files__picture img').src).pathname, '/pinokio/session-files/file/report/assets/b2.png')
})

test('markdown is shown as a page, and a link to another file of the session opens it here', async (t) => {
  const p = await page(t, {
    files: REPORT,
    pages: { 'report/README.md': '<h1>Lighthouse</h1><p><a href="#" data-session-file="report/assets/b10.png">other</a> <a href="#" data-session-file="report/gone.png">gone</a></p>' },
  })
  await p.press(p.buttons()[1])
  await p.openRow('report')
  await p.openRow('README.md')
  assert.equal(p.q('.agent-files__md h1').textContent, 'Lighthouse')
  await p.press(p.all('.agent-files__md a')[1])
  assert.equal(p.crumbs(), 'Files / report / README.md', 'a link to a file that is not there does nothing')
  await p.press(p.all('.agent-files__md a')[0])
  assert.equal(p.crumbs(), 'Files / report / assets / b10.png')
  assert.ok(p.q('.agent-files__picture img'))
})

test('a file that arrives while you are on the terminal raises the number and shows a dot until you look', async (t) => {
  const p = await page(t, { files: [file('a.png')] })
  assert.equal(p.q('.agent-files__count').textContent, '1')
  await p.look([file('a.png'), file('b.png')])
  assert.equal(p.q('.agent-files__count').textContent, '2')
  assert.equal(p.q('.agent-files__new').hidden, false)
  await p.press(p.buttons()[1])
  assert.equal(p.q('.agent-files__new').hidden, true)
  assert.deepEqual(p.names(), ['a.png', 'b.png'])
  await p.look([file('a.png'), file('b.png'), file('c.png')])
  assert.deepEqual(p.names(), ['a.png', 'b.png', 'c.png'], 'the list follows the folder while you look at it')
  await p.press(p.buttons()[0])
  assert.equal(p.q('.agent-files__new').hidden, true, 'what you saw is not new')
})

test('the first file brings the switch without a reload', async (t) => {
  const p = await page(t)
  assert.equal(p.switcher().hidden, true)
  await p.look([file('a.png')])
  assert.equal(p.switcher().hidden, false)
  assert.equal(p.q('.agent-files__new').hidden, false, 'made while you watched the terminal')
})

test('Files is where you left it when you come back from the terminal', async (t) => {
  const p = await page(t, { files: REPORT })
  await p.press(p.buttons()[1])
  await p.openRow('report')
  await p.openRow('assets')
  await p.press(p.buttons()[0])
  assert.equal(p.view().hidden, true)
  await p.press(p.buttons()[1])
  assert.equal(p.crumbs(), 'Files / report / assets')
})

test('a file on screen is left alone while the folder is read again', async (t) => {
  const p = await page(t, { files: REPORT })
  await p.press(p.buttons()[1])
  await p.openRow('summary.wav')
  const audio = p.q('.agent-files__body audio')
  await p.look(REPORT.concat(file('later.png')))
  assert.equal(p.q('.agent-files__body audio'), audio, 'the same player: it was not started over')
  assert.equal(p.q('.agent-files__count').textContent, '7')
})

test('what was open and is gone falls back to what is still there', async (t) => {
  const p = await page(t, { files: REPORT })
  await p.press(p.buttons()[1])
  await p.openRow('report')
  await p.openRow('assets')
  await p.openRow('b2.png')
  await p.look(REPORT.filter((item) => item.path !== 'report/assets/b2.png'))
  assert.equal(p.crumbs(), 'Files / report / assets', 'the file is gone: its folder')
  await p.look(REPORT.filter((item) => !item.path.startsWith('report/assets/')))
  assert.equal(p.crumbs(), 'Files / report', 'the folder is gone: the one above')
  await p.look([])
  assert.equal(p.switcher().hidden, true, 'nothing left: the terminal, with no switch')
  assert.equal(p.win.dataset.files, 'false')
  assert.equal(p.view().hidden, true)
})

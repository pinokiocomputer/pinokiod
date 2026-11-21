// An Ask pointed at one app, from home (server/public/agent-bar-about.js): the
// button on each row of My Apps points the bar at the top of the page at that
// app, and a send then starts the agent in the app's folder, without opening
// the app's page.
//
// The real agent-bar.js, agent-bar-compose.js and agent-bar-about.js run here
// in a page that has only what they look for. Layout is not covered.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const { JSDOM } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')
const BUTTON = path.resolve(__dirname, '../server/views/partials/home_ask_button.ejs')
const button = (data) => ejs.renderFile(BUTTON, data)

async function settle(window) {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0))
}

test('the row button carries the app\'s folder name, path, name and icon', async () => {
  const html = await button({ folder: '/home/api/demo.git', name: 'Demo "App"', icon: '/asset/api/demo.git/icon.png' })
  const node = new JSDOM(html).window.document.querySelector('button.home-ask-button')
  assert.ok(node)
  assert.equal(node.dataset.askApp, 'demo.git')
  assert.equal(node.dataset.askFolder, '/home/api/demo.git')
  assert.equal(node.dataset.askName, 'Demo "App"')
  assert.equal(node.dataset.askIcon, '/asset/api/demo.git/icon.png')
  assert.equal(node.getAttribute('aria-label'), 'Ask Pinokio about Demo "App"')
  assert.ok(node.classList.contains('home-icon-btn'))
  // a Windows path names the app the same way
  const win = new JSDOM(await button({ folder: 'C:\\pinokio\\api\\demo', name: 'Demo' })).window.document.querySelector('button')
  assert.equal(win.dataset.askApp, 'demo')
})

test('no folder, no button', async () => {
  assert.equal((await button({ folder: undefined, name: 'Demo' })).trim(), '')
})

async function home(t, options = {}) {
  const posts = []
  const delivered = []
  const rowClicks = []
  const dom = new JSDOM('<!doctype html><body class="is-home main-sidebar-page">'
    + '<header class="navheader"><h1><div class="flexible"></div></h1></header>'
    + '<div class="home-app-line" id="demo" role="link" tabindex="0"><div class="menu-btns">'
    + await button({ folder: '/home/api/demo', name: 'Demo App', icon: '/icon.png' })
    + '</div></div>'
    + '<div class="home-app-line" id="other" role="link" tabindex="0"><div class="menu-btns">'
    + await button({ folder: '/home/api/other', name: 'Other' })
    + '</div></div></body>', {
    url: 'http://127.0.0.1:42000/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      window.Element.prototype.animate = () => ({ cancel() {}, finished: Promise.resolve(), addEventListener() {} })
      window.fetch = async (url, init) => {
        const address = String(url)
        if (address.split('?')[0] === '/api/plugin/menu') {
          return { ok: true, json: async () => ({ menu: [{ href: '/run/plugin/codex/pinokio.js', title: 'Codex', default: true }], projectShell: { items: [] } }) }
        }
        if (address === '/brain/ask') {
          const body = JSON.parse(init.body)
          posts.push(body)
          if (options.refuse) return { ok: false, json: async () => ({ ok: false, error: 'App not found.' }) }
          const cwd = body.app ? `/home/api/${body.app}` : '/home/brain'
          return { ok: true, json: async () => ({ ok: true, id: 's1', cwd, url: `/run/plugin/codex/pinokio.js?cwd=${encodeURIComponent(cwd)}&chrome=full&session=s1&prompt=read` }) }
        }
        return { ok: false, json: async () => ({}) }
      }
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  document.addEventListener('click', (event) => {
    if (event.target.closest('.home-app-line')) rowClicks.push('click')
  })
  window.eval(script('agent-bar.js'))
  if (options.compose !== false) window.eval(script('agent-bar-compose.js'))
  window.eval(script('agent-bar-about.js'))
  const bar = window.PinokioAgentBar
  await bar.ready
  bar.deliver = (info) => { delivered.push(info); return true }
  bar.attachments.paths = async (appId) => (options.files ? options.files.map((name) => `/home/api/${appId}/.pinokio-temp/uploads/${name}`) : [])
  await settle(window)
  const root = document.querySelector('.agent-bar')
  const input = root.querySelector('.agent-bar__input')
  return {
    window,
    document,
    bar,
    root,
    input,
    posts,
    delivered,
    rowClicks,
    label: () => root.querySelector('.agent-bar__scope-label').textContent,
    chip: () => root.querySelector('.agent-bar__about'),
    settle: () => settle(window),
    async click(node) {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
      await settle(window)
    },
    askButton: (id) => document.querySelector(`#${id} .home-ask-button`),
    async send(text) {
      input.value = text
      root.querySelector('.agent-bar__go').click()
      await settle(window)
      await settle(window)
    }
  }
}

test('a click on a row\'s button points the bar at that app and does not open the app', async (t) => {
  const p = await home(t)
  assert.equal(p.root.dataset.about, '')
  assert.equal(p.label(), 'Ask')
  await p.click(p.askButton('demo'))
  assert.equal(p.root.dataset.about, 'demo')
  assert.equal(p.root.dataset.item, 'ask')
  assert.equal(p.label(), 'Ask · Demo App')
  assert.equal(p.bar.hint(), 'Ask Pinokio about Demo App…')
  assert.equal(p.bar.greeting(), 'Ask Pinokio about Demo App')
  // the cursor is in the text
  assert.equal(p.document.activeElement, p.input)
  assert.deepEqual(p.rowClicks, [])
  assert.deepEqual(p.posts, [])
})

test('pressing the same row button closes and reopens the bar with its draft', async (t) => {
  const p = await home(t)
  const button = p.askButton('demo')
  const icon = button.querySelector('i')
  const clickIcon = async () => {
    icon.dispatchEvent(new p.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    button.focus()
    await p.settle()
    await p.click(icon)
  }

  await clickIcon()
  assert.equal(p.root.dataset.compose, 'place')

  p.input.value = 'a draft'
  await clickIcon()
  assert.equal(p.root.dataset.compose, undefined)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.ok(!button.classList.contains('is-open'))
  assert.equal(p.document.activeElement, button)

  await clickIcon()
  assert.equal(p.root.dataset.compose, 'place')
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.ok(button.classList.contains('is-open'))
  assert.equal(p.root.dataset.about, 'demo')
  assert.equal(p.input.value, 'a draft')
  assert.deepEqual(p.rowClicks, [])
  assert.deepEqual(p.posts, [])

  p.document.body.dispatchEvent(new p.window.MouseEvent('pointerdown', { bubbles: true }))
  await p.settle()
  assert.equal(p.root.dataset.compose, undefined)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
})

test('the remembered agent is shown as soon as the page opens, before the bar is used', async (t) => {
  const p = await home(t)
  assert.equal(p.bar.tool().value, 'codex')
  assert.match(p.root.querySelector('.agent-bar__agent').textContent, /Codex/)
  assert.equal(p.root.dataset.engaged, 'false')
})

test('the click is the first thing done in the bar: the remembered agent is shown, not only used', async (t) => {
  const p = await home(t)
  await p.click(p.askButton('demo'))
  assert.equal(p.bar.tool().value, 'codex')
  assert.match(p.root.querySelector('.agent-bar__agent').textContent, /Codex/)
})

test('the open view has a chip with the app\'s name and icon; its x makes it an ordinary Ask', async (t) => {
  const p = await home(t)
  await p.click(p.askButton('demo'))
  const chip = p.chip()
  assert.ok(chip)
  assert.equal(chip.hidden, false)
  assert.equal(chip.querySelector('.agent-bar__about-name').textContent, 'Demo App')
  assert.equal(chip.querySelector('.agent-bar__about-icon').getAttribute('src'), '/icon.png')
  // at the left of the bottom row
  assert.ok(chip.nextSibling.classList.contains('agent-compose__grow'))
  await p.click(chip.querySelector('.agent-bar__about-x'))
  assert.equal(p.root.dataset.about, '')
  assert.equal(p.label(), 'Ask')
  assert.equal(p.bar.hint(), 'Ask Pinokio anything…')
  assert.equal(p.bar.greeting(), '')
  assert.equal(chip.hidden, true)
  assert.equal(p.document.activeElement, p.input)
})

test('another row\'s button points the bar at the other app', async (t) => {
  const p = await home(t)
  await p.click(p.askButton('demo'))
  await p.click(p.askButton('other'))
  assert.equal(p.root.dataset.about, 'other')
  assert.equal(p.askButton('demo').getAttribute('aria-expanded'), 'false')
  assert.equal(p.askButton('other').getAttribute('aria-expanded'), 'true')
  assert.equal(p.label(), 'Ask · Other')
  // no icon: the chip shows the name alone
  assert.equal(p.chip().querySelector('.agent-bar__about-icon').hidden, true)
})

test('a send asks about the app, in the app\'s folder, and the bar is an ordinary Ask again', async (t) => {
  const p = await home(t)
  await p.click(p.askButton('demo'))
  await p.send('why does it crash')
  assert.deepEqual(p.posts, [{ app: 'demo', prompt: 'why does it crash', tool: 'codex', files: [] }])
  assert.equal(p.delivered.length, 1)
  assert.equal(p.delivered[0].type, 'ask')
  assert.equal(p.delivered[0].cwd, '/home/api/demo')
  assert.match(p.delivered[0].url, /^\/run\/plugin\/codex\/pinokio\.js\?cwd=%2Fhome%2Fapi%2Fdemo&/)
  assert.equal(p.delivered[0].prompt, 'why does it crash')
  await p.settle()
  assert.equal(p.root.dataset.about, '')
  assert.equal(p.label(), 'Ask')
  assert.equal(p.chip().hidden, true)
  assert.equal(p.input.value, '')
  // the next send is the shared Ask
  await p.send('hello')
  assert.deepEqual(p.posts[1], { prompt: 'hello', tool: 'codex', uploadToken: '' })
})

test('attached files go to the app and are named in the request', async (t) => {
  const p = await home(t, { files: ['shot.png'] })
  await p.click(p.askButton('demo'))
  await p.send('')
  assert.deepEqual(p.posts, [{ app: 'demo', prompt: '', tool: 'codex', files: ['/home/api/demo/.pinokio-temp/uploads/shot.png'] }])
})

test('with nothing typed the agent just starts in the app\'s folder', async (t) => {
  const p = await home(t)
  await p.click(p.askButton('demo'))
  await p.send('')
  assert.deepEqual(p.posts, [])
  assert.equal(p.delivered.length, 1)
  assert.equal(p.delivered[0].cwd, '/home/api/demo')
  assert.match(p.delivered[0].url, /^\/run\/plugin\/codex\/pinokio\.js\?cwd=%2Fhome%2Fapi%2Fdemo&session=[^&]+$/)
  assert.equal(p.root.dataset.about, '')
})

test('a refused send says why and stays pointed at the app', async (t) => {
  const p = await home(t, { refuse: true })
  await p.click(p.askButton('demo'))
  await p.send('hello')
  assert.deepEqual(p.delivered, [])
  assert.match(p.root.querySelector('.agent-bar__note').textContent, /App not found\./)
  assert.equal(p.root.dataset.about, 'demo')
  assert.equal(p.input.value, 'hello')
})

test('another mode drops the app; coming back to Ask is an ordinary Ask', async (t) => {
  const p = await home(t)
  await p.click(p.askButton('demo'))
  p.bar.choose('create_app')
  await p.settle()
  assert.equal(p.root.dataset.about, '')
  assert.equal(p.chip().hidden, true)
  p.bar.choose('ask')
  await p.settle()
  assert.equal(p.root.dataset.about, '')
  assert.equal(p.label(), 'Ask')
})

test('an ordinary Ask is unchanged', async (t) => {
  const p = await home(t)
  await p.send('hello')
  assert.deepEqual(p.posts, [{ prompt: 'hello', tool: 'codex', uploadToken: '' }])
  assert.equal(p.delivered[0].cwd, '/home/brain')
})

test('without the compose view the bar still says which app and sends about it', async (t) => {
  const p = await home(t, { compose: false })
  await p.click(p.askButton('demo'))
  assert.equal(p.chip(), null)
  assert.equal(p.label(), 'Ask · Demo App')
  await p.send('hi')
  assert.equal(p.posts[0].app, 'demo')
})

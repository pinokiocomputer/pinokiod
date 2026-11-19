const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')

const { createPageUrl } = require('../server/lib/create_page_url')

const root = path.resolve(__dirname, '..')
const sidebarFile = path.join(root, 'server', 'views', 'partials', 'main_sidebar.ejs')
const exploreFile = path.join(root, 'server', 'views', 'explore.ejs')
const serverFile = path.join(root, 'server', 'index.js')

const renderSidebar = (selected) => ejs.renderFile(sidebarFile, { selected })
const createTag = (html) => html.match(/<a class='tab main-sidebar-create[^>]*>/)?.[0] || ''
const exploreTag = (html) => html.match(/<a class='tab main-sidebar-action[^>]*id='explore'[^>]*>/)?.[0] || ''

test('the Create address is the Explore address with the /create path', () => {
  assert.equal(
    createPageUrl('https://pinokio.co?embed=1&theme=dark'),
    'https://pinokio.co/create?embed=1&theme=dark',
  )
  assert.equal(
    createPageUrl('https://pinokio.co?embed=1&theme=light'),
    'https://pinokio.co/create?embed=1&theme=light',
  )
})

test('the Create address keeps a custom registry host, port and query', () => {
  assert.equal(
    createPageUrl('https://beta.pinokio.co/?embed=1&theme=dark'),
    'https://beta.pinokio.co/create?embed=1&theme=dark',
  )
  assert.equal(
    createPageUrl('http://localhost:3000/some/path?embed=1&theme=light#top'),
    'http://localhost:3000/create?embed=1&theme=light',
  )
})

test('the Create address is empty when there is no usable Explore address', () => {
  assert.equal(createPageUrl(undefined), '')
  assert.equal(createPageUrl(''), '')
  assert.equal(createPageUrl('not a url'), '')
  assert.equal(createPageUrl('javascript:alert(1)'), '')
})

test('the sidebar starts with Create, a link to the Create page', async () => {
  const source = await fs.readFile(sidebarFile, 'utf8')
  const createIndex = source.indexOf("<div class='caption'>Create</div>")
  const myAppsIndex = source.indexOf("<div class='caption'>My Apps</div>")

  assert.notEqual(createIndex, -1)
  assert.ok(createIndex < myAppsIndex)

  const html = await renderSidebar('home')
  assert.match(createTag(html), /href="\/home\?mode=create"/)
  assert.doesNotMatch(createTag(html), /selected|aria-current/)
  assert.match(html, /href="\/sidebar-create\.css"/)
})

test('the sidebar marks Create, and only Create, on the Create page', async () => {
  const html = await renderSidebar('create')

  assert.match(createTag(html), /class='tab main-sidebar-create selected'/)
  assert.match(createTag(html), /aria-current="page"/)
  assert.doesNotMatch(exploreTag(html), /selected|aria-current/)
})

test('the sidebar still marks Explore on the Explore page', async () => {
  const html = await renderSidebar('explore')

  assert.match(exploreTag(html), /selected/)
  assert.doesNotMatch(createTag(html), /selected|aria-current/)
})

test('the Create page is the Explore page with its own address and sidebar entry', async () => {
  const [server, explore] = await Promise.all([
    fs.readFile(serverFile, 'utf8'),
    fs.readFile(exploreFile, 'utf8'),
  ])

  assert.match(server, /req\.query\.mode === "explore" \|\| req\.query\.mode === "create"/)
  assert.match(server, /discover_dark: createPage \? createPageUrl\(this\.discover_dark\) : this\.discover_dark/)
  assert.match(server, /discover_light: createPage \? createPageUrl\(this\.discover_light\) : this\.discover_light/)
  assert.match(server, /sidebar_selected: createPage \? "create" : "explore"/)
  assert.match(explore, /selected: typeof sidebar_selected === 'string' \? sidebar_selected : 'explore'/)
})

// The registry page in the pane asks this Pinokio to open its bar.
const { JSDOM, VirtualConsole } = require('jsdom')
const handoffFile = path.join(root, 'server', 'public', 'explore-create-handoff.js')

async function handoffHarness(frameUrl = 'https://pinokio.co/create?embed=1&theme=dark') {
  const source = await fs.readFile(handoffFile, 'utf8')
  const navigations = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', (error) => {
    if (error && /Not implemented: navigation/.test(error.message || '')) {
      navigations.push(error)
      return
    }
    throw error
  })
  const built = []
  const dom = new JSDOM('<!doctype html><body><main><iframe name="pinokio-explore"></iframe><iframe name="other"></iframe></main></body>', {
    runScripts: 'dangerously',
    url: 'http://192.168.1.50:42000/home?mode=create',
    virtualConsole,
    beforeParse(window) {
      // The page cannot be watched leaving, so the addresses it builds are kept.
      const NativeURL = window.URL
      window.URL = class extends NativeURL {
        constructor(value, base) {
          super(value, base)
          built.push(this)
        }
      }
    },
  })
  const [frame, other] = dom.window.document.querySelectorAll('iframe')
  frame.setAttribute('src', frameUrl)
  const replies = []
  frame.contentWindow.postMessage = (message, origin) => replies.push({ message, origin })
  const script = dom.window.document.createElement('script')
  script.textContent = source
  dom.window.document.body.appendChild(script)
  const send = (data, options = {}) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
    data,
    origin: options.origin || 'https://pinokio.co',
    source: options.source || frame.contentWindow,
  }))
  // where the page was sent: the last address built on this Pinokio's own /home
  const target = () => built.map(url => url.href).filter(href => href.startsWith('http://192.168.1.50:42000/home?universal')).pop()
  return { dom, frame, other, replies, navigations, send, target }
}

test('the registry frame\'s create request is answered and this page goes to its own pre-filled bar', async (t) => {
  const { dom, replies, navigations, send, target } = await handoffHarness()
  t.after(() => dom.window.close())

  send({ e: 'pinokio:create', requestId: 'r1', type: 'create_app', prompt: '  A launcher for $& 雪  ', name: ' my-app ' })

  assert.deepEqual(JSON.parse(JSON.stringify(replies)), [{
    message: { e: 'pinokio:create:result', requestId: 'r1', handled: true },
    origin: 'https://pinokio.co',
  }])
  assert.equal(navigations.length, 1)
  // this Pinokio's own address, whatever one the visitor reached it at
  const url = new URL(target())
  assert.equal(url.origin, 'http://192.168.1.50:42000')
  assert.equal(url.pathname, '/home')
  assert.ok(url.searchParams.has('universal'))
  assert.equal(url.searchParams.get('type'), 'create_app')
  assert.equal(url.searchParams.get('prompt'), 'A launcher for $& 雪')
  assert.equal(url.searchParams.get('name'), 'my-app')
})

test('every mode is accepted, with or without a prompt', async (t) => {
  for (const type of ['create_app', 'create_plugin', 'ask']) {
    const { dom, navigations, send, target } = await handoffHarness()
    t.after(() => dom.window.close())
    send({ e: 'pinokio:create', requestId: type, type })
    assert.equal(navigations.length, 1)
    assert.equal(target(), `http://192.168.1.50:42000/home?universal=&type=${type}`)
  }
})

test('a prompt too long for a link is left unanswered, so the registry shows its panel', async (t) => {
  const { dom, replies, navigations, send } = await handoffHarness()
  t.after(() => dom.window.close())

  send({ e: 'pinokio:create', requestId: 'long', type: 'create_app', prompt: '雪'.repeat(2000) })

  assert.deepEqual(replies, [])
  assert.equal(navigations.length, 0)
})

test('a create request from another frame, origin or type is ignored', async (t) => {
  const { dom, other, replies, navigations, send } = await handoffHarness()
  t.after(() => dom.window.close())

  send({ e: 'pinokio:create', requestId: 'a', type: 'create_app', prompt: 'x' }, { source: other.contentWindow })
  send({ e: 'pinokio:create', requestId: 'b', type: 'create_app', prompt: 'x' }, { origin: 'https://evil.example' })
  send({ e: 'pinokio:create', requestId: 'c', type: 'download', prompt: 'x' })
  send({ e: 'pinokio:create', requestId: 'd', prompt: 'x' })
  send({ e: 'pinokio:navigate', url: '/home?universal&type=create_app' })

  assert.deepEqual(replies, [])
  assert.equal(navigations.length, 0)
})

test('a custom registry origin is the one trusted', async (t) => {
  const { dom, replies, navigations, send } = await handoffHarness('https://beta.pinokio.co/create?embed=1&theme=dark')
  t.after(() => dom.window.close())

  send({ e: 'pinokio:create', requestId: 'a', type: 'ask', prompt: 'hi' })
  assert.equal(navigations.length, 0)

  send({ e: 'pinokio:create', requestId: 'b', type: 'ask', prompt: 'hi' }, { origin: 'https://beta.pinokio.co' })
  assert.equal(replies.length, 1)
  assert.equal(navigations.length, 1)
})

test('the Explore page loads the create handoff', async () => {
  const explore = await fs.readFile(exploreFile, 'utf8')
  assert.match(explore, /<script src="\/explore-create-handoff\.js"><\/script>/)
})

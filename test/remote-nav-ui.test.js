const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const { JSDOM } = require('jsdom')

const root = path.resolve(__dirname, '..')
const script = fs.readFileSync(path.join(root, 'server/public/remote-nav.js'), 'utf8')
const render = (file, data = {}) => ejs.render(fs.readFileSync(file, 'utf8'), data, { filename: file })
const tick = () => new Promise(resolve => setImmediate(resolve))

async function harness(t, { remotePage = false, fetch } = {}) {
  const header = render(path.join(root, 'server/views/partials/app_navheader.ejs'), { agent: 'electron' })
  const sidebar = render(path.join(root, 'server/views/partials/main_sidebar.ejs'), { selected: 'home' })
  const dom = new JSDOM(`<!doctype html><body>${header}${sidebar}${remotePage ? '<div id="anywhere-root"></div>' : ''}</body>`, {
    url: 'http://localhost:42000/home', runScripts: 'outside-only', pretendToBeVisual: true
  })
  t.after(() => dom.window.close())
  const state = { payload: { phase: 'ready', enabled: true }, requests: [], intervals: [] }
  dom.window.fetch = async (...args) => {
    state.requests.push(args)
    return fetch ? fetch(...args) : { ok: true, json: async () => state.payload }
  }
  dom.window.setInterval = (callback, delay) => {
    state.intervals.push({ callback, delay })
    return state.intervals.length
  }
  await tick()
  dom.window.eval(script)
  await tick()
  const document = dom.window.document
  const trigger = document.querySelector('[data-remote-nav]')
  const badge = document.querySelector('[data-main-sidebar-anywhere-status]')
  const dispatch = (payload) => document.dispatchEvent(new dom.window.CustomEvent('pinokio:anywhere-status', { detail: { payload } }))
  return { dom, document, state, trigger, badge, dispatch }
}

test('Remote links to the current-view page beside Home Server and shares live status with the sidebar', async t => {
  const { document, state, trigger, badge, dispatch } = await harness(t)
  assert.equal(document.querySelector('[data-home-server-popover]').nextElementSibling, trigger)
  assert.equal(trigger.getAttribute('href'), '/anywhere')
  assert.equal(trigger.getAttribute('target'), null)
  assert.equal(trigger.dataset.remoteStatus, 'ready')
  assert.equal(badge.textContent, 'ON')
  assert.equal(state.requests.length, 1)
  assert.equal(state.requests[0][0], '/anywhere/status?light=1')
  assert.equal(state.requests[0][1].cache, 'no-store')

  let tooltip
  trigger._tippy = { setContent: value => { tooltip = value } }
  const phases = [
    ['off', 'off', 'Off', 'OFF'],
    ['starting', 'pending', 'Connecting', '…'],
    ['login', 'pending', 'Sign-in required', '…'],
    ['machine_auth', 'pending', 'Device approval required', '…'],
    ['https', 'pending', 'HTTPS approval required', '…'],
    ['setup', 'pending', 'Setup required', '…'],
    ['error', 'error', 'Connection error', 'OFF'],
    ['ready', 'ready', 'Connected', 'ON']
  ]
  for (const [phase, status, label, badgeLabel] of phases) {
    dispatch({ phase, enabled: true })
    assert.equal(trigger.dataset.remoteStatus, status)
    assert.equal(trigger.getAttribute('aria-label'), `Remote — ${label}`)
    assert.equal(tooltip, `Remote — ${label}`)
    assert.equal(badge.textContent, badgeLabel)
    assert.equal(badge.hidden, phase === 'setup')
    assert.equal(document.querySelector('[data-main-sidebar-anywhere-tab]').getAttribute('aria-label'), `Remote — ${label}`)
  }
})

test('Remote status refreshes off-page, pauses when hidden, and recovers from a failed request', async t => {
  let fail = false
  const { dom, document, state, trigger, badge } = await harness(t, {
    fetch: async () => {
      if (fail) throw new Error('network unavailable')
      return { ok: true, json: async () => ({ phase: 'off' }) }
    }
  })
  assert.equal(state.intervals.length, 1)
  assert.equal(state.intervals[0].delay, 5000)
  fail = true
  await state.intervals[0].callback()
  assert.equal(trigger.dataset.remoteStatus, 'unknown')
  assert.match(trigger.getAttribute('aria-label'), /status unavailable/)
  assert.equal(badge.hidden, true)
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  await state.intervals[0].callback()
  assert.equal(state.requests.length, 2)
  fail = false
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  document.dispatchEvent(new dom.window.Event('visibilitychange'))
  await tick()
  assert.equal(trigger.dataset.remoteStatus, 'off')
  assert.equal(badge.hidden, false)
  assert.equal(badge.textContent, 'OFF')
})

test('an older status request cannot overwrite a Remote page action; duplicate initialization does not add polling', async t => {
  let resolveResponse
  const response = new Promise(resolve => { resolveResponse = resolve })
  const { dom, state, trigger, dispatch } = await harness(t, { fetch: () => response })
  await state.intervals[0].callback()
  assert.equal(state.requests.length, 1)
  dispatch({ phase: 'off' })
  resolveResponse({ ok: true, json: async () => ({ phase: 'ready' }) })
  await tick()
  assert.equal(trigger.dataset.remoteStatus, 'off')
  dom.window.eval(script)
  assert.equal(state.intervals.length, 1)
})

test('the Remote page uses its existing status broadcasts without another poller', async t => {
  const { state, trigger, badge, dispatch } = await harness(t, { remotePage: true })
  assert.equal(state.requests.length, 0)
  assert.equal(state.intervals.length, 0)
  dispatch({ phase: 'ready' })
  assert.equal(trigger.dataset.remoteStatus, 'ready')
  assert.equal(badge.textContent, 'ON')
  dispatch({ phase: 'login', enabled: true })
  assert.equal(trigger.dataset.remoteStatus, 'pending')
  assert.equal(badge.textContent, '…')
})

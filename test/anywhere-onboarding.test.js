const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const { JSDOM, VirtualConsole } = require('jsdom')

// The Remote page's onboarding states (spec/requirements/pinokio-anywhere.md,
// Interface > Onboarding): what the ready state shows before and after a
// device joins, the key-expiry warning, and the approval that opens on its own.
const filename = path.resolve(__dirname, '../server/views/anywhere.ejs')
const template = fs.readFileSync(filename, 'utf8')
const address = 'https://pinokio.tail123.ts.net'
const connectUrl = 'https://pinokio.co/anywhere/connect#u=' + encodeURIComponent(address) + '&a=me%40example.com'
const days = (n) => new Date(Date.now() + n * 86400000).toISOString()

function render(t, status, agent = 'electron') {
  const state = { status: { enabled: true, address, connectUrl, dnsName: 'pinokio.tail123.ts.net', account: { email: 'me@example.com' }, peers: [], ...status }, timers: [], opened: [] }
  const html = ejs.render(template, { theme: 'light', agent, status: state.status }, { filename, includer: () => ({ template: ' ' }) })
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', (error) => { throw error })
  const dom = new JSDOM(html, {
    url: 'http://127.0.0.1:42000/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole,
    beforeParse(window) {
      window.setTimeout = (callback, delay) => state.timers.push({ callback, delay })
      window.fetch = async () => ({ ok: true, json: async () => ({ ...state.status }) })
      window.open = (...args) => state.opened.push(args)
    },
  })
  t.after(() => dom.window.close())
  const document = dom.window.document
  return { state, document, poll: () => state.timers.shift().callback(), text: (id) => document.getElementById(id).textContent }
}

test('the off card answers a Tailscale newcomer before Turn on', (t) => {
  const h = render(t, { phase: 'off' })
  const card = h.document.querySelector('[data-state=off] .anywhere-card')
  assert.match(card.textContent, /free for personal use.*personal account.*Google, Apple, GitHub or Microsoft.*What is Tailscale\?/s)
  assert.deepEqual([...card.querySelectorAll('a')].map(a => a.getAttribute('href')),
    ['https://tailscale.com/pricing', 'https://tailscale.com/kb/1151/what-is-tailscale'])
  assert.ok(card.querySelector('[data-action=start]'), 'Turn on follows the explanation')
})

test('before any device joins, the ready state is the connect card alone, with sign out', (t) => {
  const h = render(t, { phase: 'ready', peers: [] })
  const card = h.document.querySelector('[data-state=ready] .anywhere-card')
  assert.equal(h.document.getElementById('anywhere-details').hidden, true, 'apps, devices and details wait for a device')
  assert.ok(h.document.querySelector('.anywhere-account-line .anywhere-signout[data-action=logout]'), 'a wrong-account sign-in is fixable during onboarding')
  assert.ok(!h.document.querySelector('#anywhere-details [data-action=logout]'), 'sign out lives with the account, not in details')
  assert.equal(card.querySelectorAll('ol, h3').length, 0, 'no step lists on the desk: the phone page explains Tailscale after the scan')
  const connect = h.document.getElementById('anywhere-connect')
  const cards = connect.querySelectorAll('.anywhere-device-card')
  assert.equal(cards.length, 2, 'both ways in, side by side, nothing behind a toggle')
  for (const card of cards) {
    const icon = card.querySelector('.anywhere-device-icon')
    assert.ok(icon, 'each card leads with its own icon row')
    assert.strictEqual(icon.nextElementSibling.tagName, 'H2')
  }
  assert.match(cards[0].textContent, /Connect a phone or tablet.*Scan with your phone\./s)
  assert.ok(cards[0].querySelector('#anywhere-qr'))
  assert.match(cards[1].textContent, /Connect another computer.*installing Tailscale and signing in as me@example\.com/s)
  const link = cards[1].querySelector('#anywhere-address')
  assert.equal(link.getAttribute('href'), connectUrl, 'the same link the QR carries')
  assert.equal(link.textContent, 'pinokio.co/anywhere/connect#…')
  assert.equal(h.document.querySelector('.anywhere-segments'), null)
  assert.match(h.text('anywhere-waiting'), /Waiting for another device/)
  assert.equal(h.document.getElementById('anywhere-expiry-warning').hidden, true)
})

test('once a device has joined, the rest of the page appears, online or not', async (t) => {
  const h = render(t, { phase: 'ready', peers: [{ name: 'phone', os: 'iOS', online: false }] })
  assert.equal(h.document.getElementById('anywhere-details').hidden, false)
  assert.match(h.text('anywhere-waiting'), /No other devices are online/)
  h.state.status.peers = []
  h.poll(); await new Promise(setImmediate)
  assert.equal(h.document.getElementById('anywhere-details').hidden, true, 'the page follows the payload')
})

test('a key expiring within two weeks is warned about on the desk, with the admin console link', (t) => {
  const soon = render(t, { phase: 'ready', keyExpiry: days(10) })
  const warning = soon.document.getElementById('anywhere-expiry-warning')
  assert.equal(warning.hidden, false)
  assert.match(warning.textContent, /expires .*\(in 10 days\)/)
  assert.match(warning.textContent, /Disable key expiry for pinokio/)
  assert.equal(warning.querySelector('a').getAttribute('href'), 'https://login.tailscale.com/admin/machines')
  assert.equal(render(t, { phase: 'ready', keyExpiry: days(60) }).document.getElementById('anywhere-expiry-warning').hidden, true)
  assert.equal(render(t, { phase: 'ready' }).document.getElementById('anywhere-expiry-warning').hidden, true, 'no expiry reported, no warning')
})

test('the approval opens in the external browser once per URL, without a click, and the button stays', async (t) => {
  const approval = { url: 'https://login.tailscale.com/f/serve?node=1', text: 'Enable HTTPS certificates for your tailnet to continue.' }
  const h = render(t, { phase: 'https', approval })
  assert.deepEqual(h.state.opened, [[approval.url, '_blank', 'browser']])
  assert.equal(h.document.getElementById('anywhere-approval-link').getAttribute('href'), approval.url)
  assert.equal(h.text('anywhere-approval-text'), approval.text, "Tailscale's own text is the detail line")
  h.poll(); await new Promise(setImmediate)
  assert.equal(h.state.opened.length, 1, 'a poll with the same URL does not open it again')
  assert.equal(h.document.defaultView.sessionStorage.getItem('anywhere-approval-opened'), approval.url, 'remembered for the window, so a reload does not open it again')
  h.state.status.approval = { url: 'https://login.tailscale.com/f/serve?node=2', text: '' }
  h.poll(); await new Promise(setImmediate)
  assert.equal(h.state.opened.length, 2, 'a fresh approval URL opens once more')
  assert.equal(h.text('anywhere-approval-text'), '')
  const login = render(t, { phase: 'login', loginUrl: 'https://login.tailscale.com/a/1' })
  assert.match(login.document.querySelector('[data-state=login]').textContent, /may be asked to approve one thing/)
  assert.deepEqual(login.state.opened, [], 'sign-in itself still waits for the click')
})

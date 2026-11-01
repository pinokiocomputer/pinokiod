const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const { JSDOM, VirtualConsole } = require('jsdom')

const filename = path.resolve(__dirname, '../server/views/anywhere.ejs')
const template = fs.readFileSync(filename, 'utf8')
const address = 'https://pinokio-1.tail123.ts.net'
const link = 'https://pinokio.co/anywhere/connect#u=' + encodeURIComponent(address) + '&a=me%40example.com'
const tick = () => new Promise((resolve) => setImmediate(resolve))

function createHarness(t, options = {}) {
  const state = { status: { phase: 'ready', enabled: true, address, connectUrl: link }, timers: [], opened: [] }
  Object.assign(state.status, options.status)
  const html = ejs.render(template, {
    theme: 'light', agent: options.agent || 'browser', status: state.status
  }, { filename, includer: () => ({ template: ' ' }) })
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', (error) => { throw error })
  const dom = new JSDOM(html, {
    url: options.origin || 'http://127.0.0.1:42000/',
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole,
    beforeParse(window) {
      if (options.clipboard) {
        Object.defineProperty(window.navigator, 'clipboard', { value: options.clipboard })
      }
      window.document.execCommand = options.execCommand
      window.setTimeout = (callback, delay) => state.timers.push({ callback, delay })
      window.fetch = async (url) => {
        assert.equal(url, '/anywhere/status', 'copying must not use the server clipboard')
        return { ok: true, json: async () => ({ ...state.status }) }
      }
      window.open = (...args) => state.opened.push(args)
    }
  })
  t.after(() => dom.window.close())
  const document = dom.window.document
  return {
    state, document,
    button: document.getElementById('anywhere-copy'),
    feedback: document.getElementById('anywhere-copy-status'),
    manual: document.getElementById('anywhere-copy-manual'),
    input: document.getElementById('anywhere-copy-value'),
    poll: () => state.timers.shift().callback()
  }
}

for (const agent of ['browser', 'electron']) {
  test(`Remote copies the full URL directly from the ${agent} click without opening a window`, async (t) => {
    const copied = []
    const h = createHarness(t, {
      agent,
      clipboard: { writeText: async (text) => { copied.push(text) } },
      execCommand: () => assert.fail('modern clipboard succeeded')
    })
    h.button.focus()
    h.button.click()
    assert.deepEqual(copied, [link], 'clipboard is invoked synchronously in the click')
    assert.equal(h.button.disabled, true)
    h.button.click()
    await tick()
    assert.deepEqual(copied, [link], 'pending copies are not duplicated')
    assert.equal(h.feedback.textContent, 'Link copied.')
    assert.equal(h.manual.hidden, true)
    assert.equal(h.button.disabled, false)
    assert.equal(h.document.activeElement, h.button)
    assert.deepEqual(h.state.opened, [])
    assert.equal(h.document.getElementById('anywhere-address').getAttribute('href'), link)
    assert.equal(h.feedback.getAttribute('role'), 'status')
    if (agent === 'electron') {
      h.document.getElementById('anywhere-address').click()
      assert.deepEqual(h.state.opened, [[link, '_blank', 'browser']])
    }
  })
}

for (const scenario of ['insecure LAN', 'denied', 'synchronous failure', 'electron']) {
  test(`Remote falls back to selected text copying: ${scenario}`, async (t) => {
    const copied = []
    let h
    h = createHarness(t, {
      agent: scenario === 'electron' ? 'electron' : 'browser',
      origin: scenario === 'insecure LAN' ? 'http://192.168.1.10:42000/' : 'https://pinokio.tail123.ts.net/',
      clipboard: scenario === 'denied'
        ? { writeText: async () => { throw new Error('NotAllowedError') } }
        : scenario === 'synchronous failure'
          ? { writeText: () => { throw new Error('clipboard unavailable') } }
          : undefined,
      execCommand(command) {
        assert.equal(command, 'copy')
        assert.equal(h.document.activeElement, h.input)
        assert.equal(h.input.readOnly, true)
        assert.equal(h.manual.hidden, false)
        copied.push(h.input.value.slice(h.input.selectionStart, h.input.selectionEnd))
        return true
      }
    })
    h.button.focus()
    h.button.click()
    await tick()
    assert.deepEqual(copied, [link])
    assert.equal(h.feedback.textContent, 'Link copied.')
    assert.equal(h.manual.hidden, true)
    assert.equal(h.document.activeElement, h.button)
    assert.deepEqual(h.state.opened, [])
  })
}

for (const failure of ['false', 'undefined', 'throws', 'unavailable']) {
  test(`Remote offers selected manual copy without false success when execCommand ${failure}`, async (t) => {
    const h = createHarness(t, {
      clipboard: { writeText: async () => { throw new Error('denied') } },
      execCommand: failure === 'unavailable' ? undefined : () => {
        if (failure === 'throws') throw new Error('denied')
        return failure === 'false' ? false : undefined
      }
    })
    h.button.click()
    await tick()
    assert.equal(h.manual.hidden, false)
    assert.equal(h.input.value, link)
    assert.equal(h.input.selectionStart, 0)
    assert.equal(h.input.selectionEnd, link.length)
    assert.equal(h.document.activeElement, h.input)
    assert.match(h.feedback.textContent, /Touch and hold.*Ctrl\+C \/ ⌘C/)
    assert.doesNotMatch(h.feedback.textContent, /Link copied/)
    assert.equal(h.button.disabled, false)
    await h.poll()
    assert.equal(h.manual.hidden, false, 'routine polling preserves the manual copy field')
    assert.equal(h.input.selectionEnd, link.length)
    h.state.status.connectUrl = 'https://pinokio.co/anywhere/connect#u=https%3A%2F%2Frenamed.tail123.ts.net'
    await h.poll()
    assert.equal(h.manual.hidden, true, 'a changed URL clears the stale manual field')
    assert.equal(h.feedback.textContent, '')
  })
}

test('Remote does not copy a placeholder or an unavailable address', async (t) => {
  const h = createHarness(t, {
    status: { address: '', connectUrl: '' },
    clipboard: { writeText: () => assert.fail('no URL to copy') },
    execCommand: () => assert.fail('no URL to copy')
  })
  assert.equal(h.button.disabled, true)
  h.button.click()
  await tick()
  assert.equal(h.feedback.textContent, '')
  h.state.status.connectUrl = link
  await h.poll()
  assert.equal(h.button.disabled, false)
  h.state.status.phase = 'off'
  await h.poll()
  assert.equal(h.button.disabled, true)
})

test('Remote restores keyboard focus after disabling the button during modern copy', async (t) => {
  let h
  h = createHarness(t, {
    clipboard: { writeText: async () => { h.button.blur() } }
  })
  h.button.focus()
  h.button.click()
  await tick()
  assert.equal(h.document.activeElement, h.button)
})

test('Remote ignores a pending copy result if the link changes or Remote stops', async (t) => {
  for (const change of [{ connectUrl: 'https://pinokio.co/anywhere/connect#u=https%3A%2F%2Fnew.tail123.ts.net' }, { phase: 'off' }]) {
    let rejectCopy
    const h = createHarness(t, {
      clipboard: { writeText: () => new Promise((resolve, reject) => { rejectCopy = reject }) },
      execCommand: () => assert.fail('must not select a stale URL')
    })
    h.button.click()
    Object.assign(h.state.status, change)
    await h.poll()
    rejectCopy(new Error('denied'))
    await tick()
    assert.equal(h.manual.hidden, true)
    assert.equal(h.feedback.textContent, '')
    assert.equal(h.button.disabled, change.phase === 'off')
  }
})

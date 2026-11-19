const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM, ResourceLoader } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')
const keyboardInset = '--agent-dock-keyboard'

class TerminalPage extends ResourceLoader {
  fetch() {
    return Promise.resolve(Buffer.from('<!doctype html><div id="terminal"><textarea></textarea></div>'))
  }
}

test('the mobile Agent Bar panel stays under a terminal tap until Safari delivers its click', async (t) => {
  const dom = new JSDOM('<!doctype html><body class="app-page"></body>', {
    url: 'https://pinokio.example/p/demo',
    resources: new TerminalPage(),
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  const viewport = Object.assign(new window.EventTarget(), { height: 695, offsetTop: 0 })
  window.innerWidth = 390
  window.innerHeight = 695
  window.visualViewport = viewport
  window.fetch = async () => ({ ok: true, json: async () => [] })
  window.eval(script('agent-bar.js'))
  window.eval(script('agent-bar-panel.js'))
  await window.PinokioAgentBar.ready
  assert.equal(window.PinokioAgentDock.openWithAgent({
    agentHref: '/pinokio/run/plugin/codex/pinokio.js?cwd=/home/api/demo&session=test',
  }), true)
  const panel = document.querySelector('.agent-bar-panel')
  const frame = panel.querySelector('iframe')
  await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }))

  const terminal = frame.contentDocument.querySelector('#terminal')
  const pointer = (type, pointerType = 'touch') => terminal.dispatchEvent(Object.assign(
    new frame.contentWindow.Event(type, { bubbles: true }), { pointerType, isPrimary: true },
  ))
  const resize = (height) => {
    viewport.height = height
    viewport.dispatchEvent(new window.Event('resize'))
  }
  const panelInset = () => panel.style.getPropertyValue(keyboardInset)
  const pageInset = () => document.documentElement.style.getPropertyValue(keyboardInset)
  const nextFrame = () => new Promise((resolve) => window.requestAnimationFrame(resolve))

  pointer('pointerdown')
  terminal.querySelector('textarea').focus()
  pointer('pointerup')
  resize(392)
  assert.equal(pageInset(), '303px', 'the latest keyboard measurement is available')
  assert.equal(panelInset(), '0px', 'the panel still covers the original tap target')

  terminal.click()
  assert.equal(panelInset(), '0px', 'the tap target stays in place through click dispatch')
  await nextFrame()
  assert.equal(panelInset(), '', 'the panel now uses the measured keyboard inset')

  pointer('pointerdown')
  assert.equal(panelInset(), '303px')
  pointer('pointercancel')
  assert.equal(panelInset(), '', 'a canceled tap releases the inset even without a click')

  pointer('pointerdown', 'mouse')
  assert.equal(panelInset(), '', 'mouse interactions keep the normal viewport updates')

  pointer('pointerdown')
  frame.contentWindow.dispatchEvent(new frame.contentWindow.Event('pagehide'))
  assert.equal(panelInset(), '', 'leaving the frame releases a pending tap')

  pointer('pointerdown')
  await new Promise((resolve) => window.setTimeout(resolve, 1100))
  assert.equal(panelInset(), '', 'a missing click cannot leave the panel pinned')

  window.innerWidth = 1024
  pointer('pointerdown')
  assert.equal(panelInset(), '', 'wide floating panels keep their normal positioning')
})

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

class StartupTerminalPage extends ResourceLoader {
  fetch(url) {
    const view = new URL(url).pathname.startsWith('/shell/') ? 'shell' : 'terminal'
    const template = fs.readFileSync(path.resolve(__dirname, '../server/views', `${view}.ejs`), 'utf8')
    const startup = template.match(/^ {6}(.*this\.term\.focus\(\))\n {6}this\.observer = new ResizeObserver/m)
    assert.ok(startup, `${view} has a terminal startup focus statement`)
    return Promise.resolve(Buffer.from(`<!doctype html><textarea></textarea><script>
      window.focus = () => {};
      const term = {
        focus() {
          document.querySelector('textarea').focus();
          // JSDOM moves focus into the frame but omits the parent window's blur.
          window.parent.dispatchEvent(new window.parent.Event('blur'));
        },
        onRender() {},
      };
      window.PinokioTerminalSettings = { terminals: new Map([[1, term]]) };
      (function () { ${startup[1]} }).call({ term });
    </script>`))
  }
}

test('restoring agent and shell windows leaves a prefilled composer focused', { timeout: 3000 }, async (t) => {
  const dom = new JSDOM('<!doctype html><body class="main-sidebar-page"><header class="navheader"><h1><div class="flexible"></div></h1></header></body>', {
    url: 'https://pinokio.example/home?universal=&type=create_app&prompt=Build',
    resources: new StartupTerminalPage(),
    runScripts: 'dangerously',
    pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  window.innerWidth = 1760
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.Element.prototype.getBoundingClientRect = () => ({ left: 300, top: 8, right: 900, bottom: 40, width: 600, height: 32 })
  const shell = 'shell/demo_bash?session=shell'
  const running = [
    { id: 'agent', group: '/home/plugin/codex/pinokio.js?cwd=/home/brain&session=agent' },
    { id: shell, path: '/home/api/demo' },
  ]
  window.sessionStorage.setItem('pinokio.agentBar.dock.tabs', JSON.stringify([
    { key: '/plugin/codex/pinokio.js|/home/brain|agent', kind: 'agent', open: true, docked: true, z: 1 },
    { key: shell, kind: 'shell', open: true, z: 2 },
  ]))
  let publishRunning
  const runningResponse = new Promise((resolve) => { publishRunning = resolve })
  window.fetch = async (url) => {
    if (url === '/info/shells') return runningResponse
    return { ok: true, json: async () => ({
      menu: [{ href: '/pinokio/run/plugin/codex/pinokio.js', title: 'Codex', default: true }],
      projectShell: { items: [{ href: '/shell/demo_bash', title: 'Bash' }] },
    }) }
  }
  const restored = new Promise((resolve) => {
    const frames = []
    const loaded = (event) => {
      const frame = event.target
      if (!frame.matches?.('.agent-bar-panel__frame') || !frame.contentWindow.PinokioTerminalSettings) return
      frames.push(frame)
      if (frames.length === 2) {
        document.removeEventListener('load', loaded, true)
        resolve(frames)
      }
    }
    document.addEventListener('load', loaded, true)
  })
  for (const name of ['agent-bar.js', 'agent-bar-compose.js', 'agent-bar-panel.js']) window.eval(script(name))
  await window.PinokioAgentBar.ready
  assert.equal(window.PinokioAgentBar.open({ type: 'create_app', prompt: 'Build' }), true)
  const bar = document.querySelector('.agent-bar')
  const draft = bar.querySelector('textarea')
  const settleFocus = () => new Promise((resolve) => window.setTimeout(resolve, 0))
  assert.equal(bar.dataset.compose, 'centre')
  publishRunning({ ok: true, json: async () => running })
  const frames = await restored
  await settleFocus()
  assert.equal(bar.dataset.compose, 'centre')
  assert.equal(document.activeElement, draft)
  assert.equal(draft.value, 'Build')

  const shellFrame = frames.find((frame) => new URL(frame.src).pathname.startsWith('/shell/'))
  const panel = shellFrame.closest('aside')
  const refreshed = new Promise((resolve) => shellFrame.addEventListener('load', resolve, { once: true }))
  panel.querySelector('[aria-label="More"]').click()
  Array.from(panel.querySelectorAll('.agent-dock__more-row')).find((row) => row.textContent === 'Refresh').click()
  await refreshed
  await settleFocus()
  assert.equal(document.activeElement, shellFrame, 'an explicit refresh still focuses the terminal')
  assert.equal(bar.dataset.compose, undefined)
})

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

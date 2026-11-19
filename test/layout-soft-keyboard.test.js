// The layout shell (server/views/layout.ejs, the page at "/") and a phone's
// on-screen keyboard.
//
// A keyboard covers the bottom of the window without making the window smaller,
// and the browser may slide the page up under it. The shell measures the part
// left visible (window.visualViewport) and its panes must fill exactly that
// part, so a terminal's last rows (an agent's input line) stay above the keyboard.
//
// History this guards: the measurement was added in Nov 2025 using the height
// only, which left an empty band above the keyboard when the page had slid up;
// the fix for the band stopped using the measurement at all, so the bottom of
// every pane was hidden under the keyboard again.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const { JSDOM } = require('jsdom')

const filename = path.resolve(__dirname, '../server/views/layout.ejs')
const template = fs.readFileSync(filename, 'utf8')

// a phone window with no keyboard up
function fullWindow() {
  return { height: 812, offsetTop: 0, pageTop: 0, scale: 1, addEventListener() {} }
}

function shell(t, viewport) {
  const html = ejs.render(template, {
    theme: 'dark',
    agent: 'browser',
    platform: 'darwin',
    initialPath: '/home',
    defaultPath: '/home',
    sessionId: null
  }, { filename })
  const frames = []
  const changes = []
  const dom = new JSDOM(html, {
    url: 'http://127.0.0.1:42000/',
    // inline scripts only: Socket.js, common.js and layout.js are not loaded
    runScripts: 'dangerously',
    beforeParse(window) {
      window.requestAnimationFrame = (callback) => frames.push(callback)
      window.visualViewport = viewport
      window.addEventListener('pinokio:viewport-change', (event) => changes.push(event.detail))
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const style = window.document.documentElement.style
  return {
    window,
    changes,
    // what the browser does when the keyboard moves: an event, then a frame
    resize() {
      window.dispatchEvent(new window.Event('resize'))
      frames.splice(0).forEach((callback) => callback())
    },
    measured: () => ({
      height: style.getPropertyValue('--layout-viewport-height'),
      top: style.getPropertyValue('--layout-viewport-top')
    })
  }
}

test('the panes are sized and placed by the measured visible part of the window', () => {
  const css = template.slice(template.indexOf('#layout-root {'), template.indexOf('}', template.indexOf('#layout-root {')))
  assert.match(css, /height:\s*calc\(var\(--layout-viewport-height\)/)
  assert.match(css, /top:\s*var\(--layout-viewport-top/)
})

test('with the keyboard up, the visible part is what is left above it', (t) => {
  const viewport = fullWindow()
  const page = shell(t, viewport)
  assert.deepEqual(page.measured(), { height: '812px', top: '0px' })

  viewport.height = 470
  page.resize()
  assert.deepEqual(page.measured(), { height: '470px', top: '0px' })
  assert.equal(page.changes.at(-1).height, 470)

  viewport.height = 812
  page.resize()
  assert.deepEqual(page.measured(), { height: '812px', top: '0px' })
})

test('the outer layout defers its keyboard resize until a terminal tap finishes', (t) => {
  const viewport = fullWindow()
  const page = shell(t, viewport)
  const finishTap = page.window.PinokioLayoutViewport.hold()
  Object.assign(viewport, { height: 470, pageTop: 40 })
  page.resize()
  assert.deepEqual(page.measured(), { height: '812px', top: '0px' })

  finishTap()
  assert.deepEqual(page.measured(), { height: '470px', top: '40px' })
})

test('when the browser slides the page up under the keyboard, the panes follow', (t) => {
  const viewport = fullWindow()
  const page = shell(t, viewport)
  Object.assign(viewport, { height: 470, offsetTop: 120, pageTop: 120 })
  page.resize()
  assert.deepEqual(page.measured(), { height: '470px', top: '120px' })

  // only the position changes: still followed
  Object.assign(viewport, { offsetTop: 40, pageTop: 40 })
  page.resize()
  assert.deepEqual(page.measured(), { height: '470px', top: '40px' })
})

test('pinch zoom is not mistaken for a keyboard', (t) => {
  const viewport = fullWindow()
  const page = shell(t, viewport)
  Object.assign(viewport, { height: 470, offsetTop: 120, pageTop: 120 })
  page.resize()
  assert.deepEqual(page.measured(), { height: '470px', top: '120px' })

  // zoomed in: no measurement, so the panes fill the window as the stylesheet says
  Object.assign(viewport, { height: 235, offsetTop: 300, pageTop: 300, scale: 2 })
  page.resize()
  assert.deepEqual(page.measured(), { height: '', top: '' })
  const changes = page.changes.length
  page.resize()
  assert.equal(page.changes.length, changes)

  // zoomed back out: measured again
  Object.assign(viewport, { height: 470, offsetTop: 120, pageTop: 120, scale: 1 })
  page.resize()
  assert.deepEqual(page.measured(), { height: '470px', top: '120px' })
})

test('without a visual viewport the window height is used', (t) => {
  const page = shell(t, undefined)
  assert.deepEqual(page.measured(), { height: `${page.window.innerHeight}px`, top: '0px' })
})

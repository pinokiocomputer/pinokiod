// The font size field of the terminal appearance menu
// (server/public/terminal-settings.js): a size is typed one digit at a time, so
// the field is not corrected under the fingers.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const script = fs.readFileSync(path.resolve(__dirname, '../server/public/terminal-settings.js'), 'utf8')

test('a font size can be typed digit by digit, and is settled on leaving the field', (t) => {
  const dom = new JSDOM('<!doctype html><body><div id="runner"></div></body>', {
    url: 'http://127.0.0.1:42000/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(script)
  const settings = window.PinokioTerminalSettings
  const menu = settings.createMenu(window.document.getElementById('runner'))
  // (as initRunnerMenus does for a terminal page's menu)
  settings.menus.add(menu)
  const { sizeInput } = menu
  const type = (value) => {
    sizeInput.value = value
    sizeInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  }

  type('1')
  assert.equal(sizeInput.value, '1', 'the first digit of 14 stays as typed')
  assert.equal(settings.preferences.fontSize, undefined)
  type('14')
  assert.equal(sizeInput.value, '14')
  assert.equal(settings.preferences.fontSize, 14)

  type('140')
  assert.equal(sizeInput.value, '140')
  assert.equal(settings.preferences.fontSize, 14, 'too large a number changes nothing while typing')
  sizeInput.dispatchEvent(new window.Event('blur'))
  assert.equal(sizeInput.value, '72', 'leaving the field brings it into range')
  assert.equal(settings.preferences.fontSize, 72)

  type('')
  assert.equal(settings.preferences.fontSize, undefined, 'an emptied field goes back to the default size')
})

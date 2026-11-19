// What server/public/terminal-settings-sheet.js adds to the terminal appearance
// menu for a phone: Done, a − and a + for the font size, and the fold of the
// theme colors. Which screens show them is the stylesheet's part and is not
// covered: this page has no layout.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { JSDOM } = require('jsdom')

const script = (name) => fs.readFileSync(path.resolve(__dirname, '../server/public', name), 'utf8')

test('the terminal appearance menu gets its phone parts as it is opened', (t) => {
  const dom = new JSDOM('<!doctype html><body><div id="runner"></div></body>', {
    url: 'http://127.0.0.1:42000/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  t.after(() => dom.window.close())
  const { window } = dom
  window.eval(script('terminal-settings.js'))
  window.eval(script('terminal-settings-sheet.js'))
  const settings = window.PinokioTerminalSettings
  const record = settings.createMenu(window.document.getElementById('runner'))
  // (as initRunnerMenus does for a terminal page's menu)
  settings.menus.add(record)
  const { menu, button, sizeInput, themeSection } = record

  button.click()
  assert.equal(menu.hidden, false)
  assert.equal(menu.firstChild.className, 'terminal-config-sheet-head')

  // the steps start from the size in use
  sizeInput.placeholder = '12'
  const [smaller, larger] = menu.querySelectorAll('.terminal-config-step')
  assert.equal(smaller.nextSibling, sizeInput)
  larger.click()
  assert.equal(settings.preferences.fontSize, 13)
  assert.equal(sizeInput.value, '13')
  smaller.click()
  smaller.click()
  assert.equal(settings.preferences.fontSize, 11)
  assert.equal(menu.hidden, false, 'a step leaves the menu open')

  const fold = themeSection.querySelector('.terminal-config-fold')
  assert.equal(fold.getAttribute('aria-expanded'), 'false')
  fold.click()
  assert.equal(fold.getAttribute('aria-expanded'), 'true')
  assert.equal(themeSection.classList.contains('terminal-config-theme--open'), true)

  menu.querySelector('.terminal-config-sheet-done').click()
  assert.equal(menu.hidden, true)

  // opened again, it is not dressed twice
  button.click()
  assert.equal(menu.querySelectorAll('.terminal-config-sheet-head, .terminal-config-fold').length, 2)
  assert.equal(menu.querySelectorAll('.terminal-config-step').length, 2)
})

// Home: an app row's actions as a dropdown (server/public/home-actions-menu.js).
// On a wide window the page opens the row's actions dialog "docked"; the script
// puts it under the row's button and closes it like a menu. The dialog and its
// buttons are the page's own.
//
// The real script runs here in a page that has only what it looks for. The
// page's part (opening the dialog) is done by hand. Layout is not covered.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ejs = require('ejs')
const { JSDOM } = require('jsdom')

const script = fs.readFileSync(path.resolve(__dirname, '../server/public/home-actions-menu.js'), 'utf8')
const MODAL = path.resolve(__dirname, '../server/views/partials/home_action_modal.ejs')

const PAGE = '<!doctype html><body class="is-home">'
  + '<div class="home-app-line line" id="row">'
  + '<div class="menu-btns"><button class="btn open-actions-modal" id="trigger" data-dialog-id="actions-1" aria-expanded="false"></button></div>'
  + '<dialog id="actions-1" class="home-actions-dialog">'
  + '<div class="home-actions-header"><button class="home-actions-close"></button></div>'
  + '<div class="home-actions-body">'
  + '<details class="home-run-menu-group" open><summary class="home-run-menu-summary" id="group">Group</summary>'
  + '<div class="home-run-menu-row"><a class="home-run-command" id="run" href="#">Open Web UI</a><button class="home-run-stop" id="stop"></button></div></details>'
  + '<button class="home-mode-command" id="settings"><i></i><span>Settings</span></button>'
  + '</div></dialog>'
  + '</div>'
  + '<div id="elsewhere"></div>'
  + '<div class="swal2-container"><button id="confirm"></button></div>'
  + '</body>'

async function page(t) {
  const dom = new JSDOM(PAGE, {
    url: 'http://127.0.0.1:42000/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    beforeParse(window) {
      // the row's button, and a menu 280 by 300
      window.Element.prototype.getBoundingClientRect = function () {
        return { left: 200, top: 100, right: 228, bottom: 122, width: 28, height: 22, x: 200, y: 100 }
      }
      Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { get() { return 280 } })
      Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { get() { return 300 } })
    }
  })
  t.after(() => dom.window.close())
  const { window } = dom
  const { document } = window
  window.eval(script)
  const dialog = document.getElementById('actions-1')
  const settle = async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => window.setTimeout(resolve, 0)) }
  return {
    window,
    document,
    dialog,
    settle,
    isOpen: () => dialog.hasAttribute('open'),
    // what the page does on a wide window, and on a narrow one
    async open(docked = true) {
      dialog.classList.toggle('is-docked', docked)
      dialog.setAttribute('open', '')
      await settle()
    },
    async press(id) {
      document.getElementById(id).dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
      await settle()
    },
    async click(id) {
      document.getElementById(id).dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
      await settle()
    }
  }
}

test('the page is marked, so the opened dialog is drawn as a menu', async (t) => {
  const p = await page(t)
  assert.ok(p.document.body.classList.contains('home-actions-menu'))
})

test('the opened menu is put under the row\'s button', async (t) => {
  const p = await page(t)
  await p.open()
  assert.equal(p.dialog.style.left, '200px')
  assert.equal(p.dialog.style.top, '128px')
})

test('with no room below, the menu goes above the button', async (t) => {
  const p = await page(t)
  p.window.innerHeight = 400
  p.window.Element.prototype.getBoundingClientRect = function () {
    return { left: 200, top: 340, right: 228, bottom: 362, width: 28, height: 22, x: 200, y: 340 }
  }
  await p.open()
  assert.equal(p.dialog.style.top, '34px')
})

test('a press elsewhere closes the menu; inside it, on its button, or on a question over it does not', async (t) => {
  const p = await page(t)
  await p.open()
  await p.press('settings')
  await p.press('trigger')
  await p.press('confirm')
  assert.equal(p.isOpen(), true)
  await p.press('elsewhere')
  assert.equal(p.isOpen(), false)
})

test('the press that closes the menu does not also open the row under it', async (t) => {
  const p = await page(t)
  const opened = []
  // the page's own rule: a click on a row opens its app, unless it was cancelled or is on a control
  p.document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.target.closest('button, a, dialog, summary')) return
    if (event.target.closest('.home-app-line')) opened.push('row')
  })
  await p.open()
  await p.press('row')
  assert.equal(p.isOpen(), false)
  await p.click('row')
  assert.deepEqual(opened, [])
  // the click after that is an ordinary one
  await p.press('row')
  await p.click('row')
  assert.deepEqual(opened, ['row'])
  // a button pressed to close the menu still gets its click
  await p.open()
  let clicked = 0
  p.document.getElementById('trigger').addEventListener('click', () => { clicked += 1 })
  await p.press('elsewhere')
  await p.click('trigger')
  assert.equal(clicked, 1)
})

test('picking a command closes the menu, after the page has handled the click', async (t) => {
  for (const id of ['settings', 'run', 'stop']) {
    const p = await page(t)
    await p.open()
    let openWhenHandled = null
    p.document.addEventListener('click', () => { openWhenHandled = p.isOpen() })
    await p.click(id)
    assert.equal(openWhenHandled, true, id)
    assert.equal(p.isOpen(), false, id)
  }
})

test('opening or closing a group of launcher items leaves the menu open', async (t) => {
  const p = await page(t)
  await p.open()
  await p.click('group')
  assert.equal(p.isOpen(), true)
})

test('the page scrolling or the window resizing closes the menu', async (t) => {
  const p = await page(t)
  await p.open()
  p.window.dispatchEvent(new p.window.Event('scroll'))
  assert.equal(p.isOpen(), false)
  await p.open()
  p.window.dispatchEvent(new p.window.Event('resize'))
  assert.equal(p.isOpen(), false)
})

test('a narrow window\'s dialog is left as the page shows it', async (t) => {
  const p = await page(t)
  // a place left over from a wide window is taken off
  await p.open()
  p.dialog.removeAttribute('open')
  await p.open(false)
  assert.equal(p.dialog.style.left, '')
  assert.equal(p.dialog.style.top, '')
  await p.press('elsewhere')
  await p.click('settings')
  assert.equal(p.isOpen(), true)
})

test('the dialog\'s Share section is marked, so the menu can leave it out', async () => {
  const html = await ejs.renderFile(MODAL, {
    id: 'actions-1',
    item: { name: 'Demo', filepath: '/home/api/demo', running: true, menu: [], uri: 'demo', view_url: '/v/demo', url: '/demo' }
  })
  const document = new JSDOM(html).window.document
  const share = document.querySelector('.home-actions-section--share')
  assert.ok(share)
  assert.ok(share.querySelector('.home-share-app'))
  assert.equal(document.querySelectorAll('.home-actions-section--share').length, 1)
})

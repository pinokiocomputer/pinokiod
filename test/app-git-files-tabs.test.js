// The app page's Files and Git tabs: which tab a page opens on, where old Dev
// addresses go, and the Git page's address.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const AppRunTabs = require('../server/lib/app_run_tabs')
const registerGitPageRoutes = require('../server/routes/git_page')

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-tabs-'))
const launcherMenu = { menu: [{ default: true, text: 'Start', href: 'start.js' }] }
const htmlOnly = { menu: [{ default: true, text: 'index.html', href: '/asset/api/demo/index.html' }] }
const listingOnly = { menu: [{ default: true, text: 'Project Files', href: '/files/api/demo' }] }

const page = (query) => ({ params: { name: 'demo' }, query })

test('a link that asks for a tab is recognised, so the page opens without launching the app', () => {
  assert.equal(AppRunTabs.chosen(page({ pinokio_tab: 'files' })), 'files')
  assert.equal(AppRunTabs.chosen(page({ pinokio_tab: 'git' })), 'git')
  assert.equal(AppRunTabs.chosen(page({ git_publish: '1' })), 'git')
  assert.equal(AppRunTabs.chosen(page({ pinokio_tab: 'other' })), '')
  assert.equal(AppRunTabs.chosen(page({})), '')
})

test('the page opens on the tab that was asked for', () => {
  assert.deepEqual(AppRunTabs.locals(page({ pinokio_tab: 'git' }), 'run', launcherMenu), { run_initial_tab: 'git', git_initial_publish: false })
  assert.deepEqual(AppRunTabs.locals(page({ git_publish: '1' }), 'run', launcherMenu), { run_initial_tab: 'git', git_initial_publish: true })
  assert.deepEqual(AppRunTabs.locals(page({}), 'run', launcherMenu), { run_initial_tab: '', git_initial_publish: false })
})

test('a folder with only an index.html keeps opening on that page', () => {
  assert.equal(AppRunTabs.locals(page({}), 'run', htmlOnly).run_initial_tab, '')
})

test('a folder with nothing of its own to show opens on Files', () => {
  assert.equal(AppRunTabs.locals(page({}), 'run', listingOnly).run_initial_tab, 'files')
  // unless the link came for something else: a plugin to start, Settings from Home, a file to reveal
  for (const query of [{ plugin: '/plugin/x' }, { pinokio_home_select: '{}' }, { reveal: 'a.bin' }]) {
    assert.equal(AppRunTabs.locals(page(query), 'run', listingOnly).run_initial_tab, '')
  }
  // or its launcher chose a page of its own, even one under the same address
  const docs = { menu: [{ default: true, text: 'Docs', href: '/files/api/demo/docs' }] }
  assert.equal(AppRunTabs.locals(page({}), 'run', docs).run_initial_tab, '')
})

test('old Dev addresses go to the app page without launching, on the matching tab', () => {
  const redirect = (query, tab) => {
    let target = ''
    AppRunTabs.redirectDev({ params: { name: 'my app' }, query }, { redirect: (url) => { target = url } }, tab)
    return target
  }
  assert.equal(redirect({}), '/v/my%20app')
  assert.equal(redirect({}, 'files'), '/v/my%20app?pinokio_tab=files')
  assert.equal(redirect({ pinokio_dev_tab: 'files' }), '/v/my%20app?pinokio_tab=files')
  assert.equal(redirect({ 'pinokio.publish': '1' }), '/v/my%20app?git_publish=1')
  assert.equal(redirect({ plugin: '/plugin/x', prompt: 'hi' }), '/v/my%20app?plugin=%2Fplugin%2Fx&prompt=hi')
  assert.equal(redirect({ prompt: ['first', 'second'] }), '/v/my%20app?prompt=first&prompt=second')
})

test('the Git page only opens for a folder directly inside the apps folder', async () => {
  const apiRoot = tempDir()
  fs.mkdirSync(path.join(apiRoot, 'demo'))
  let handler
  registerGitPageRoutes({ get: (route, fn) => { handler = fn } }, {
    kernel: { path: (first, ...rest) => path.join(apiRoot, ...rest) },
    getPageContext: () => ({ theme: 'light' }),
  })
  const open = async (name) => {
    const result = {}
    await handler({ params: { name }, query: {} }, {
      status: (code) => { result.status = code; return { send: () => {} } },
      render: (view, locals) => { result.view = view; result.locals = locals },
    })
    return result
  }
  const ok = await open('demo')
  assert.equal(ok.view, 'git_page')
  assert.equal(ok.locals.cwd, path.join(apiRoot, 'demo'))
  for (const name of ['..', '.', 'missing', 'a/b', 'a\\b']) {
    assert.equal((await open(name)).status, 404, name)
  }
})

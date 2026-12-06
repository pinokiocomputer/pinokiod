const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const script = fs.readFileSync(path.join(__dirname, "../server/public/dependency-recheck.js"), "utf8")

function page(fetch) {
  const element = () => ({
    disabled: false,
    listeners: {},
    addEventListener(name, callback) { this.listeners[name] = callback }
  })
  const recheck = element()
  const install = element()
  const form = element()
  const status = { textContent: "" }
  let reloads = 0
  const document = {
    querySelector(selector) {
      return { "[data-dependency-recheck]": recheck, "[data-dependency-recheck-status]": status, "#install-form": form }[selector]
    },
    querySelectorAll() { return [recheck, install] }
  }
  vm.runInNewContext(script, { document, fetch, window: { location: { reload() { reloads++ } } } })
  return { recheck, install, form, status, reloads: () => reloads }
}

test("recheck prevents overlapping actions and reloads when complete", async () => {
  let finish
  let calls = 0
  const p = page(() => {
    calls++
    return new Promise((resolve) => { finish = resolve })
  })
  const pending = p.recheck.listeners.click()
  assert.equal(p.install.disabled, true)
  await p.recheck.listeners.click()
  assert.equal(calls, 1)
  let prevented = false
  p.form.listeners.submit({ preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  finish({ ok: true, json: async () => ({ success: true }) })
  await pending
  assert.equal(p.reloads(), 1)
})

test("recheck reports failure and lets the user retry", async () => {
  const p = page(async () => ({ ok: false, json: async () => ({ error: "An install is running" }) }))
  await p.recheck.listeners.click()
  assert.equal(p.status.textContent, "An install is running")
  assert.equal(p.recheck.disabled, false)
  assert.equal(p.install.disabled, false)
  assert.equal(p.reloads(), 0)
})

test("install submission disables further dependency actions", () => {
  const p = page(() => { throw new Error("unexpected request") })
  p.form.listeners.submit({ preventDefault() { throw new Error("first submission was blocked") } })
  assert.equal(p.recheck.disabled, true)
  let prevented = false
  p.form.listeners.submit({ preventDefault() { prevented = true } })
  assert.equal(prevented, true)
})

test("setup offers a bundle-scoped install action and recheck", () => {
  const ejs = require("ejs")
  const { JSDOM } = require("jsdom")
  const filename = path.join(__dirname, "../server/views/setup.ejs")
  const html = ejs.render(fs.readFileSync(filename, "utf8"), {
    agent: "web", theme: "dark", mode: "dev", current: "/tools",
    requirements: [{ name: "node", installed: false }],
    requirements_pending: false, install_required: true, error: null, wait: null,
  }, { filename, includer: () => ({ template: "" }) })
  const dom = new JSDOM(html)
  const form = dom.window.document.querySelector("#install-form")
  assert.equal(form.action, "/pinokio/install")
  assert.deepEqual(JSON.parse(form.elements.requirements.value), [{ name: "node", installed: false }])
  assert.match(form.textContent, /Install required tools/)
  assert.match(dom.window.document.querySelector("[data-dependency-recheck]").textContent, /Recheck Dependencies/)
  assert.doesNotMatch(dom.window.document.body.textContent, /Upgrade All/)
  dom.window.close()
})

test("Tools recheck and install controls retain their bundle scope", () => {
  const ejs = require("ejs")
  const { JSDOM } = require("jsdom")
  const filename = path.join(__dirname, "../server/views/tools.ejs")
  const html = ejs.render(fs.readFileSync(filename, "utf8"), {
    agent: "web", theme: "dark", pending: false, installs: [], bundles: [{
      name: "dev", title: "Coding", description: "Development tools", setup: "/setup/dev?callback=/tools",
      install_required: true, requirements: [{ name: "node", installed: false }],
    }]
  }, { filename, includer: () => ({ template: "" }) })
  const dom = new JSDOM(html)
  const link = dom.window.document.querySelector(".tools-bundle-actions a")
  assert.equal(link.getAttribute("href"), "/setup/dev?callback=/tools")
  assert.match(link.textContent, /Review and install/)
  assert.match(dom.window.document.querySelector("[data-dependency-recheck]").textContent, /Recheck Dependencies/)
  assert.doesNotMatch(dom.window.document.body.textContent, /Upgrade All/)
  dom.window.close()
})

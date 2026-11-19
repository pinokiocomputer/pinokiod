"use strict"

// An app's launcher used to be able to declare plugins of its own in a
// `plugins` list. Pinokio no longer reads that list: plugins come with Pinokio
// or live in the plugin folder, and nowhere else.

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { createContentValidationService } = require("../server/lib/content_validation")
const { loadPluginMenu } = require("../kernel/plugin_sources")

const withHome = async (run) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-app-plugins-"))
  try {
    await run(home)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}
const PLUGIN = 'module.exports = { title: "From an app", run: [{ method: "shell.run", params: { message: "echo hi", path: "{{args.cwd}}" } }] }\n'

test("a plugins list in an app's launcher is not checked: the field means nothing", async () => {
  await withHome(async (home) => {
    const app = path.join(home, "api", "demo")
    fs.mkdirSync(app, { recursive: true })
    const kernel = { path: (...parts) => path.join(home, ...parts), api: { launcher_path: async () => app } }
    const validation = createContentValidationService({ kernel })
    // a list, and two shapes that were errors while the list was read
    for (const plugins of ['["plugins/tool/pinokio.js"]', '"plugins/tool/pinokio.js"', '["../outside.js"]']) {
      fs.writeFileSync(path.join(app, "pinokio.js"), `module.exports = { title: "Demo", plugins: ${plugins}, menu: [] }\n`)
      const result = await validation.validateAppByName("demo")
      assert.equal(result.valid, true, `plugins: ${plugins}`)
      assert.deepEqual(result.errors, [])
    }
  })
})

test("a plugin file inside an app's folder is not in the plugin list", async () => {
  await withHome(async (home) => {
    const inApp = path.join(home, "api", "demo", "plugins", "tool")
    const inPluginFolder = path.join(home, "plugin", "tool")
    fs.mkdirSync(inApp, { recursive: true })
    fs.mkdirSync(inPluginFolder, { recursive: true })
    fs.writeFileSync(path.join(home, "api", "demo", "pinokio.js"), 'module.exports = { title: "Demo", plugins: ["plugins/tool/pinokio.js"], menu: [] }\n')
    fs.writeFileSync(path.join(inApp, "pinokio.js"), PLUGIN)
    fs.writeFileSync(path.join(inPluginFolder, "pinokio.js"), PLUGIN.replace("From an app", "In the plugin folder").replace("{ title", '{ path: "plugin", title'))

    const kernel = { homedir: home, require: async (file) => require(file) }
    const titles = (await loadPluginMenu(kernel)).filter((plugin) => plugin.source === "local").map((plugin) => plugin.title)
    assert.deepEqual(titles, ["In the plugin folder"])
  })
})

test("nothing in the server reads an app's plugins list", () => {
  const server = fs.readFileSync(path.resolve(__dirname, "../server/index.js"), "utf8")
  assert.equal(/meta\.plugins\b/.test(server), false)
  assert.equal(/ownerApp/.test(server), false, "no plugin is owned by an app")
})

"use strict"

// Where a shell's cleaned log is kept: logs/shell/cleaned/<path of its group>.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const Kernel = require("../kernel")

const withKernel = async (run) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-shell-log-"))
  // the home and what comes with Pinokio are two folders, neither inside the other
  const kernel = {
    homedir: path.join(root, "home"),
    systemPath: (...parts) => path.resolve(root, "program", "pinokiod", "system", ...parts),
    shellLogPath: Kernel.prototype.shellLogPath,
    _log: Kernel.prototype._log,
    clearLog: Kernel.prototype.clearLog
  }
  try {
    await run(kernel, path.join(kernel.homedir, "logs", "shell"))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}
const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(dir, path.join(entry.parentPath || entry.path, entry.name)).split(path.sep).join("/"))
  .sort()

test("a built-in plugin's shell log is kept under cleaned, like every other script's", async () => {
  await withKernel(async (kernel, logs) => {
    const app = path.join(kernel.homedir, "api", "Speech", "start.js")
    const plugin = path.join(kernel.homedir, "plugin", "mine", "pinokio.js")
    const builtin = kernel.systemPath("plugin", "opencode", "pinokio.js")

    assert.equal(kernel.shellLogPath(app), path.join("api", "Speech", "start.js"))
    assert.equal(kernel.shellLogPath(plugin), path.join("plugin", "mine", "pinokio.js"))
    assert.equal(kernel.shellLogPath(builtin), path.join("system", "plugin", "opencode", "pinokio.js"))

    await kernel._log({ cleaned: "app\n" }, app, { index: 1 })
    await kernel._log({ cleaned: "mine\n" }, plugin, { index: 1 })
    await kernel._log({ cleaned: "one\n" }, builtin, { index: 1 })
    await kernel._log({ cleaned: "two\n" }, builtin, { index: 2 })
    await kernel._log({ cleaned: "no group\n" }, undefined, { index: 1 })
    assert.deepEqual(files(logs), [
      "cleaned/api/Speech/start.js.1.txt",
      "cleaned/index.txt",
      "cleaned/plugin/mine/pinokio.js.1.txt",
      "cleaned/system/plugin/opencode/pinokio.js.1.txt",
      "cleaned/system/plugin/opencode/pinokio.js.2.txt"
    ], "nothing lands outside cleaned")
    assert.equal(fs.readFileSync(path.join(logs, "cleaned", "system", "plugin", "opencode", "pinokio.js.2.txt"), "utf8"), "two\n")

    // its earlier logs are cleared where they are kept, and only its own
    await kernel.clearLog(builtin)
    assert.deepEqual(files(logs), [
      "cleaned/api/Speech/start.js.1.txt",
      "cleaned/index.txt",
      "cleaned/plugin/mine/pinokio.js.1.txt"
    ])
  })
})

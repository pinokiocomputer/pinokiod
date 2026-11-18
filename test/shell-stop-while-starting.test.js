"use strict"

// A step's shell takes a moment to start. When its run is stopped in that
// moment, the shell must not launch its command afterwards: nothing could stop
// it any more. The real Shells and Shell classes, with a real shell.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const Shells = require("../kernel/shells")

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Starts one step of a run; `stopAfter` stops the run that many milliseconds
// in, the way stopping a run does: its shells are killed and it is no longer
// running. Gives back whether the step's command did its work.
const runStep = async ({ stopAfter, owned = true }) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-shell-start-"))
  const marker = path.join(home, "the-command-ran")
  fs.writeFileSync(path.join(home, "ENVIRONMENT"), "")
  const kernel = {
    platform: process.platform,
    homedir: home,
    envs: {},
    bracketedPasteSupport: { bash: true },
    connect: { keys: async () => null },
    exists: async (target) => fs.promises.access(target).then(() => true, () => false),
    which: () => null,
    path: (...parts) => path.join(home, ...parts),
    bin: { path: (...parts) => path.join(home, "bin", ...parts), envs: (env) => env || {}, activationCommands: () => [] },
    memory: { local: {} },
    log: () => {},
    template: { render: (value) => value },
    api: { running: { "run-1": true }, resolvePath: (cwd, target) => path.resolve(cwd, target), clearRunning(id) { delete this.running[id] } }
  }
  const shells = new Shells(kernel)
  kernel.shell = shells
  const params = { message: `sleep 0.4 && echo done > "${marker}"`, path: home }
  if (owned) {
    params.$parent = { id: "run-1", path: path.join(home, "pinokio.js"), uri: path.join(home, "pinokio.js"), action: "run" }
  }
  const step = shells.run(params, { group: "run-1", cwd: home }, () => {}).catch((error) => error)
  try {
    if (stopAfter === undefined) {
      await step
    } else {
      await sleep(stopAfter)
      shells.kill({ group: "run-1" })
      delete kernel.api.running["run-1"]
      await Promise.race([step, sleep(4000)])
      await sleep(900) // longer than the command takes
    }
    return { ran: fs.existsSync(marker), registered: shells.shells.length }
  } finally {
    shells.kill({ group: "run-1" })
    fs.rmSync(home, { recursive: true, force: true })
  }
}

test("a run stopped while its shell is still starting does not launch the command afterwards", { skip: process.platform === "win32" }, async () => {
  // left alone, the step runs its command
  assert.equal((await runStep({})).ran, true)
  // stopped before the shell has registered itself, and before it has launched
  for (const stopAfter of [5, 60, 150]) {
    assert.deepEqual(await runStep({ stopAfter }), { ran: false, registered: 0 }, `stopped ${stopAfter} ms in`)
  }
  // a shell that belongs to no run is not asked anything
  assert.equal((await runStep({ owned: false })).ran, true)
})

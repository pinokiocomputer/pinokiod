const assert = require("node:assert/strict")
const fs = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")

const Api = require("../kernel/api")

function createKernel() {
  return {
    info: { platform: "test" },
    vars: { extra: "value" },
    envs: {},
    memory: {
      global: {},
      local: {},
      key: {},
      rpc: {},
      args: {},
      input: {},
    },
    script: {},
    template: {
      update: () => {},
      render: (value) => value,
      istemplate: () => false,
      flatten: (value) => value,
    },
    port: async () => 42001,
    path: (...parts) => ["/pinokio"].concat(parts).join("/"),
    update_sysinfo: async () => {},
  }
}

async function withStepApi(fn) {
  const homedir = await fs.mkdtemp(path.join(os.tmpdir(), "pinokio-plugin-action-"))
  try {
    const appDir = path.join(homedir, "api", "demo")
    await fs.mkdir(appDir, { recursive: true })
    await fs.writeFile(path.join(homedir, "ENVIRONMENT"), "PINOKIO_TEST_ENV=1\n")
    await fs.writeFile(path.join(appDir, "ENVIRONMENT"), "PINOKIO_APP_TEST_ENV=1\n")

    const kernel = createKernel()
    kernel.homedir = homedir
    kernel.path = (...parts) => path.join(homedir, ...parts)
    kernel.exists = async (targetPath) => {
      return fs.access(targetPath).then(() => true).catch(() => false)
    }

    const api = new Api(kernel)
    api.init = async () => {}
    await fn({ api, appDir })
  } finally {
    await fs.rm(homedir, { recursive: true, force: true })
  }
}

test("resolveActionSteps preserves array actions without changing launcher syntax", async () => {
  const api = new Api(createKernel())
  const request = { id: "array-request", path: "/pinokio/api/demo/start.js" }
  const steps = [{ method: "shell.run", params: { message: "echo ok" } }]
  const script = { run: steps }

  const resolved = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio/api/demo",
    actionKey: "run",
    input: {},
    args: {},
  })

  assert.strictEqual(resolved, steps)
  assert.deepEqual(api.resolved_actions["array-request"], {
    actionKey: "run",
    steps,
  })
})

test("running request ids retain their authoritative script paths", () => {
  const api = new Api(createKernel())
  const request = { id: "custom-run-id", path: "/pinokio/api/demo/start.js" }

  api.setRunning(request, () => {})
  assert.equal(api.running[request.id], true)
  assert.equal(api.running_paths[request.id], request.path)

  api.clearRunning(request)
  assert.equal(api.running[request.id], undefined)
  assert.equal(api.running_paths[request.id], undefined)
})

test("resolveActionSteps executes function actions once per request and clears cached steps", async () => {
  const api = new Api(createKernel())
  const request = { id: "function-request", path: "/pinokio/api/demo/plugin/pinokio.js" }
  let calls = 0
  const script = {
    run: async function (kernel, info, context) {
      calls += 1
      assert.strictEqual(this, script)
      assert.equal(kernel.info.platform, "test")
      assert.equal(info.platform, "test")
      assert.equal(context.extra, "context")
      return [{
        method: "shell.run",
        params: { message: `echo ${context.input.prompt}` },
      }]
    },
  }

  api.actionContext = async ({ input, args, actionKey }) => ({
    input,
    args,
    action: actionKey,
    extra: "context",
  })

  const first = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio/api/demo/plugin",
    actionKey: "run",
    input: { prompt: "first" },
    args: { prompt: "first" },
  })
  const second = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio/api/demo/plugin",
    actionKey: "run",
    input: { prompt: "second" },
    args: { prompt: "second" },
  })

  assert.equal(calls, 1)
  assert.strictEqual(second, first)
  assert.equal(second[0].params.message, "echo first")

  api.clearResolvedAction(request)
  const third = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio/api/demo/plugin",
    actionKey: "run",
    input: { prompt: "third" },
    args: { prompt: "third" },
  })

  assert.equal(calls, 2)
  assert.equal(third[0].params.message, "echo third")
})

test("resolveActionSteps prompts plugin-managed setup before first run", async () => {
  const api = new Api(createKernel())
  const request = { id: "plugin-run-install", path: "/pinokio/plugin/demo/pinokio.js" }
  let runCalls = 0
  let installCalls = 0
  let installedCalls = 0
  const installSteps = [{ method: "shell.run", params: { message: "install" } }]
  const runSteps = [{ method: "shell.run", params: { message: "run" } }]
  const script = {
    installed: async () => {
      installedCalls += 1
      return false
    },
    install: async () => {
      installCalls += 1
      return installSteps
    },
    run: async () => {
      runCalls += 1
      return runSteps
    },
  }

  api.actionContext = async ({ input, args, actionKey }) => ({
    input,
    args,
    action: actionKey,
  })

  const steps = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio/plugin/demo",
    actionKey: "run",
    input: { prompt: "first" },
    args: { prompt: "first" },
  })

  assert.equal(installedCalls, 1)
  assert.equal(installCalls, 0)
  assert.equal(runCalls, 0)
  assert.deepEqual(steps, [{
    method: "notify",
    params: {
      html: "This plugin is not installed. Open the plugin page and click Install.",
      href: "/plugin?path=%2Fplugin%2Fdemo%2Fpinokio.js&next=install",
      target: "_parent",
      type: "warning",
    }
  }])

  api.clearResolvedAction(request)
  const restarted = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio/plugin/demo",
    actionKey: "run",
    input: { prompt: "first" },
    args: { prompt: "first" },
  })

  assert.equal(installedCalls, 2)
  assert.equal(installCalls, 0)
  assert.equal(runCalls, 0)
  assert.deepEqual(restarted, steps)
})

test("resolveActionSteps links system plugin setup prompts to plugin detail", async () => {
  const kernel = createKernel()
  kernel.systemPath = (...parts) => ["/pinokio-system"].concat(parts).join("/")
  const api = new Api(kernel)
  const request = { id: "system-plugin-run-install", path: "/pinokio-system/plugin/demo/pinokio.js" }
  const script = {
    title: "Demo System Plugin",
    installed: async () => false,
    install: async () => [{ method: "shell.run", params: { message: "install" } }],
    run: async () => [{ method: "shell.run", params: { message: "run" } }],
  }

  api.actionContext = async ({ input, args, actionKey }) => ({
    input,
    args,
    action: actionKey,
  })

  const steps = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio-system/plugin/demo",
    actionKey: "run",
    input: {},
    args: {},
  })

  assert.equal(steps[0].method, "notify")
  assert.equal(steps[0].params.html, "Demo System Plugin is not installed. Open the plugin page and click Install.")
  assert.equal(steps[0].params.href, "/plugin?path=%2Fpinokio%2Frun%2Fplugin%2Fdemo%2Fpinokio.js&next=install")
  assert.equal(steps[0].params.target, "_parent")
})

test("process uses kernel bin as a bundled plugin's implicit cwd", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pinokio-plugin-cwd-"))
  try {
    const virtualSystemRoot = path.join(root, "app.asar", "node_modules", "pinokiod", "system")
    const virtualPluginDir = path.join(virtualSystemRoot, "plugin", "demo")

    const kernel = createKernel()
    kernel.homedir = path.join(root, "pinokio")
    kernel.path = (...parts) => path.join(kernel.homedir, ...parts)
    kernel.shell = { init: async () => {} }
    kernel.systemPath = (...parts) => path.join(virtualSystemRoot, ...parts)
    const api = new Api(kernel)
    const request = { uri: path.join(virtualPluginDir, "pinokio.js") }
    api.logSessions = null
    api.resolveScript = async () => ({
      cwd: virtualPluginDir,
      script: { run: [{ method: "shell.run", params: { message: "install" } }] },
    })
    api.queue = () => {}

    await api.process(request, () => {})

    assert.equal(request.cwd, kernel.path("bin"))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("resolveActionSteps runs plugin action directly when installed check passes", async () => {
  const api = new Api(createKernel())
  const request = { id: "plugin-run-installed", path: "/pinokio/plugin/demo/pinokio.js" }
  let installCalls = 0
  let runCalls = 0
  const runSteps = [{ method: "shell.run", params: { message: "run" } }]
  const script = {
    installed: async () => true,
    install: async () => {
      installCalls += 1
      return [{ method: "shell.run", params: { message: "install" } }]
    },
    run: async () => {
      runCalls += 1
      return runSteps
    },
  }

  api.actionContext = async ({ input, args, actionKey }) => ({
    input,
    args,
    action: actionKey,
  })

  const steps = await api.resolveActionSteps({
    request,
    script,
    scriptDir: "/pinokio/plugin/demo",
    actionKey: "run",
    input: {},
    args: {},
  })

  assert.equal(installCalls, 0)
  assert.equal(runCalls, 1)
  assert.strictEqual(steps, runSteps)
})

test("step clears resolved function actions when an RPC returns an error", async () => {
  await withStepApi(async ({ api, appDir }) => {
    const request = {
      id: "function-error",
      path: path.join(appDir, "plugin", "pinokio.js"),
    }
    const steps = [{ method: "test.fail" }]
    api.running[request.id] = true
    api.running_paths[request.id] = request.path
    api.resolved_actions[request.id] = { actionKey: "run", steps }
    api.resolveScript = async () => ({
      cwd: appDir,
      script: { run: steps }
    })
    api.resolveMethod = async () => ({
      method: async () => {},
      dirname: appDir
    })
    api.run = async () => ({
      error: "boom",
      response: "failed"
    })

    await api.step(request, steps[0], {}, 0, 1, {})

    assert.equal(api.resolved_actions[request.id], undefined)
    assert.equal(api.running[request.id], true)
    assert.equal(api.running_paths[request.id], request.path)
  })
})

test("step clears resolved function actions when an RPC throws", async () => {
  await withStepApi(async ({ api, appDir }) => {
    const request = {
      id: "function-throw",
      path: path.join(appDir, "plugin", "pinokio.js"),
    }
    const steps = [{ method: "test.throw" }]
    api.running[request.id] = true
    api.running_paths[request.id] = request.path
    api.resolved_actions[request.id] = { actionKey: "run", steps }
    api.resolveScript = async () => ({
      cwd: appDir,
      script: { run: steps }
    })
    api.resolveMethod = async () => ({
      method: async () => {},
      dirname: appDir
    })
    api.run = async () => {
      throw new Error("boom")
    }

    const originalLog = console.log
    console.log = () => {}
    try {
      await api.step(request, steps[0], {}, 0, 1, {})
    } finally {
      console.log = originalLog
    }

    assert.equal(api.resolved_actions[request.id], undefined)
    assert.equal(api.running[request.id], true)
    assert.equal(api.running_paths[request.id], request.path)
  })
})

// ---- jobs ---------------------------------------------------------------------

test("a job follows the same installed check as run, and prints the notice it has no page for", async () => {
  const api = new Api(createKernel())
  let installed = false
  let jobCalls = 0
  const script = {
    title: "Demo Plugin",
    installed: async () => installed,
    install: [{ method: "shell.run", params: { message: "install" } }],
    run: [{ method: "shell.run", params: { message: "run" } }],
    job: async () => {
      jobCalls += 1
      return [{ method: "shell.run", params: { message: "work once" } }]
    },
  }
  api.actionContext = async ({ input, args, actionKey }) => ({ input, args, action: actionKey })
  const resolve = (id, actionKey = "job") => api.resolveActionSteps({
    request: { id, path: "/pinokio/plugin/demo/pinokio.js" },
    script,
    scriptDir: "/pinokio/plugin/demo",
    actionKey,
    input: {},
    args: {},
  })
  const steps = [{ method: "shell.run", params: { message: "work once" } }]

  // not installed: neither action starts. `run` shows its notice on the page,
  // a job prints it
  assert.deepEqual(await resolve("job-1"), [{
    method: "log",
    params: { raw: "Demo Plugin is not installed. Open its plugin page in Pinokio and click Install.\n" },
  }])
  assert.equal(jobCalls, 0, "the job's own steps are not built")
  assert.equal((await resolve("run-1", "run"))[0].method, "notify")

  // installed: both start
  installed = true
  assert.deepEqual(await resolve("job-2"), steps)
  assert.deepEqual(await resolve("run-2", "run"), script.run)

  // a plugin with nothing to install is started whatever the check says, by either action
  installed = false
  delete script.install
  assert.deepEqual(await resolve("job-3"), steps)
  assert.deepEqual(await resolve("run-3", "run"), script.run)
})

// a real Api that gets as far as queueing the first step, which is recorded instead of run
async function withJobApi(fn) {
  await withStepApi(async ({ api, appDir }) => {
    const packets = []
    const queued = []
    const killed = []
    api.kernel.shell = { kill: ({ group }) => killed.push(group), init: async () => {} }
    api.kernel.dns = async () => {}
    api.logSessions = null
    api.listen("test", (packet) => packets.push(packet))
    api.queue = (request, rawrpc) => queued.push({ id: request.id, rawrpc })
    // a job's plugin is never inside an app's folder; the agent works in one here
    const script = path.join(api.kernel.homedir, "plugin", "demo", "pinokio.js")
    await fs.mkdir(path.dirname(script), { recursive: true })
    await fs.writeFile(script, "module.exports = {}\n")
    const steps = [{ method: "test.ok" }]
    api.resolveScript = async () => ({ cwd: path.dirname(script), script: { run: steps, job: steps } })
    const request = (id, action = "job") => ({ id, uri: script, path: script, cwd: appDir, action, input: {} })
    await fn({ api, script, packets, queued, killed, request })
  })
}

test("a plugin's job runs only for a request the job runner registered", async () => {
  await withJobApi(async ({ api, packets, queued, request }) => {
    const refusal = "A plugin's job is started by Pinokio's job runner only."

    // from a page or the socket: nothing registered it
    const forged = request("forged")
    await api.process(forged)
    assert.deepEqual(queued, [])
    assert.equal(api.running.forged, undefined)
    assert.deepEqual(packets.filter((packet) => packet.type === "error").map((packet) => [packet.id, packet.data]), [["forged", refusal]])

    // the same id as a registered job, but not the runner's own request
    const real = request("real")
    api.jobs.set("real", real)
    await api.process(request("real"))
    assert.deepEqual(queued, [])
    assert.equal(packets.filter((packet) => packet.type === "error").length, 2)

    // the runner's request
    await api.process(real)
    assert.deepEqual(queued.map((item) => item.id), ["real"])
    assert.equal(api.running.real, true)

    // every other action is as before
    await api.process(request("a-run", "run"))
    assert.deepEqual(queued.map((item) => item.id), ["real", "a-run"])
  })
})

test("a job stopped before its steps have started runs none of them", async () => {
  await withJobApi(async ({ api, packets, queued, request }) => {
    // stopped while the plugin's file is being read: it is no longer a job when its turn comes
    const early = request("early")
    api.jobs.set("early", early)
    const { resolveScript } = api
    api.resolveScript = async (...args) => {
      api.endJob("early")
      return resolveScript(...args)
    }
    await api.process(early)
    api.resolveScript = resolveScript
    assert.deepEqual(queued, [])
    assert.equal(api.running.early, undefined)
    assert.deepEqual(packets.map((packet) => packet.type), ["disconnect", "error"])
  })
})

test("a job's steps are not what the kernel remembers as its last run", async () => {
  await withJobApi(async ({ api, script, request }) => {
    api.resolveMethod = async () => ({ method: async () => {}, dirname: path.dirname(script) })
    api.run = async () => ({ response: "ok" })
    const step = { method: "test.ok" }

    // an ordinary run is remembered, as before
    const run = request("a-run", "run")
    api.running[run.id] = true
    api.resolved_actions[run.id] = { actionKey: "run", steps: [step] }
    await api.step(run, step, {}, 0, 1, {})
    assert.equal(api.executing, run)
    const remembered = api.state
    assert.ok(remembered)

    // a job is kept by its id and by nothing else: once it has ended, nothing here points at it
    const job = request("job-1")
    api.jobs.set("job-1", job)
    api.running[job.id] = true
    api.resolved_actions[job.id] = { actionKey: "job", steps: [step] }
    await api.step(job, step, {}, 0, 1, {})
    assert.equal(api.executing, run, "not the job's request")
    assert.equal(api.state, remembered, "nor its step's values")
  })
})

test("ending a job lets go of everything kept under its id, and of nothing else", async () => {
  await withJobApi(async ({ api, script, packets, killed, request }) => {
    const calls = []
    api.stopProxy = (...args) => calls.push(["stopProxy", ...args])
    api.kernel.resumeprocess = (...args) => calls.push(["resumeprocess", ...args])
    api.kernel.stopCloudflare = async (...args) => calls.push(["stopCloudflare", ...args])
    api.kernel.markAppLaunchStopped = () => calls.push(["markAppLaunchStopped"])

    // another run of the same plugin, kept by script path
    let others = 0
    api.running[script] = true
    api.running_paths[script] = script
    api.done[script] = () => { others += 1 }
    api.kernel.memory.local[script] = { kept: true }
    api.waiter[script] = { resolve() {}, reject() { calls.push(["waiter rejected"]) } }

    const job = request("job-1")
    api.jobs.set("job-1", job)
    await api.process(job)
    for (const kept of ["local", "global", "rpc", "args", "input"]) {
      api.kernel.memory[kept]["job-1"] = { own: true }
    }
    assert.equal(await api.stop({ params: { id: "job-1" } }, null, { internal_completion: true }), true)

    assert.deepEqual(killed, ["job-1"], "only its own shells")
    assert.equal(api.running["job-1"], undefined)
    assert.equal(api.running_paths["job-1"], undefined)
    assert.equal("job-1" in api.done, false)
    assert.equal(api.resolved_actions["job-1"], undefined)
    for (const kept of ["local", "global", "rpc", "args", "input"]) {
      assert.equal("job-1" in api.kernel.memory[kept], false, `nothing of it is left in memory.${kept}`)
    }
    assert.equal(api.jobs.has("job-1"), false)
    assert.deepEqual(packets.map((packet) => [packet.id, packet.type]), [["job-1", "disconnect"]])
    // ended once: a second time does and says nothing
    assert.equal(api.endJob("job-1"), false)

    // a shell that cannot be killed does not keep the job: it is let go of all the same
    const stuck = request("job-2")
    api.jobs.set("job-2", stuck)
    await api.process(stuck)
    const { kill } = api.kernel.shell
    api.kernel.shell.kill = () => { throw new Error("the shell would not die") }
    assert.throws(() => api.endJob("job-2"), /the shell would not die/)
    api.kernel.shell.kill = kill
    assert.equal(api.jobs.has("job-2"), false)
    assert.equal(api.running["job-2"], undefined)
    assert.equal(api.hasActiveRequest(stuck), false, "no further step of it runs")
    assert.deepEqual(packets.map((packet) => [packet.id, packet.type]), [["job-1", "disconnect"], ["job-2", "disconnect"]])
    packets.pop()
    assert.deepEqual(killed, ["job-1"])
    assert.equal(packets.length, 1)
    // the other run is untouched
    assert.equal(api.running[script], true)
    assert.equal(api.running_paths[script], script)
    assert.deepEqual(api.kernel.memory.local[script], { kept: true })
    assert.equal(typeof api.done[script], "function")
    assert.equal(others, 0)
    assert.ok(api.waiter[script])
    assert.deepEqual(calls, [], "nothing kept by script path is stopped")
  })
})

// a real Api whose steps really run, with a method that does what the test says
async function withRunningJobApi(fn) {
  await withJobApi(async ({ api, script, packets, request }) => {
    api.queue = Api.prototype.queue
    // each step is rendered into a copy, as the real template does
    api.kernel.template.render = (value) => (value && typeof value === "object" && !Array.isArray(value) ? { ...value } : value)
    const progress = []
    api.kernel.markAppLaunchProgress = (launchPath) => { progress.push(path.basename(launchPath)) }
    api.kernel.resumeprocess = () => {}
    api.kernel.stopCloudflare = async () => {}
    api.stopProxy = () => {}
    // a script that started this plugin's file is waiting for it by path
    let waiting = 0
    api.done[script] = () => { waiting += 1 }
    let answer = async () => ({})
    api.resolveMethod = async (rpc) => (rpc.method === "test.nothing" ? {} : { method: async () => {}, dirname: path.dirname(script) })
    api.run = async () => answer()
    const until = async (check, what) => {
      for (let tries = 0; tries < 400; tries += 1) {
        if (check()) {
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      assert.fail(`never happened: ${what}`)
    }
    // `rest` is what else the plugin's file says, such as `daemon`
    const start = async (id, action, steps, rest = {}) => {
      const run = request(id, action)
      if (action === "job") {
        api.jobs.set(id, run)
      }
      api.resolveScript = async () => ({ cwd: path.dirname(script), script: { ...rest, [action]: steps } })
      await api.process(run)
      return run
    }
    await fn({ api, script, packets, progress, start, until, waiting: () => waiting, answers: (next) => { answer = next } })
  })
}

test("a job answers nobody and records nothing under its plugin's path", async () => {
  await withRunningJobApi(async ({ api, script, packets, progress, start, until, waiting, answers }) => {
    const about = (id) => packets.filter((packet) => packet.id === id).map((packet) => packet.type)
    const untouched = (what) => {
      assert.deepEqual(progress, [], `${what}: no progress is recorded for the plugin's file`)
      assert.equal(waiting(), 0, `${what}: a script waiting for this file by its path is not answered`)
      assert.deepEqual(about(script), [], `${what}: nothing is said under the plugin's path`)
    }

    // a job whose steps run to their end
    await start("done", "job", [{ method: "test.ok" }, { method: "test.ok" }])
    await until(() => about("done").includes("disconnect"), "the job ends by itself")
    await new Promise((resolve) => setTimeout(resolve, 20))
    untouched("a job that ended")
    assert.equal(api.running.done, undefined)
    assert.equal(api.jobs.has("done"), false)
    assert.equal("done" in api.kernel.memory.local, false)

    // a job whose step fails: the error is the job's, and the job is still the kernel's until it is ended
    answers(async () => ({ error: ["boom"], response: "it broke" }))
    await start("failed", "job", [{ method: "test.ok" }])
    await until(() => about("failed").includes("error"), "the failure is said under the job's id")
    await new Promise((resolve) => setTimeout(resolve, 20))
    untouched("a job that failed")
    assert.equal(api.endJob("failed"), true)

    // a step that names a method Pinokio does not have
    answers(async () => ({}))
    await start("unknown", "job", [{ method: "test.nothing" }])
    await until(() => about("unknown").includes("error"), "the error is said under the job's id")
    assert.match(packets.find((packet) => packet.id === "unknown" && packet.type === "error").data, /RPC endpoint doesn't exist/)
    await new Promise((resolve) => setTimeout(resolve, 20))
    untouched("a job with an unknown method")
    assert.equal(api.endJob("unknown"), true)

    // a step that throws inside the queue
    const { step } = api
    api.step = async () => { throw new Error("cannot run this step") }
    await start("thrown", "job", [{ method: "test.ok" }])
    await until(() => about("thrown").includes("error"), "the error is said under the job's id")
    api.step = step
    untouched("a job whose step threw")
    assert.equal(api.endJob("thrown"), true)

    // a job stopped while a step is still working: the late end of that step changes nothing either
    let finish
    answers(() => new Promise((resolve) => { finish = resolve }))
    await start("late", "job", [{ method: "test.ok" }])
    await until(() => typeof finish === "function", "the step is working")
    assert.equal(api.endJob("late"), true)
    finish({})
    await new Promise((resolve) => setTimeout(resolve, 20))
    untouched("a job stopped in the middle of a step")

    // the same steps as `run`: its progress is recorded and said under the path, as before
    answers(async () => ({}))
    const run = `${script}?cwd=/somewhere/else`
    await start(run, "run", [{ method: "test.ok" }])
    await until(() => about(run).includes("disconnect") || about(run).includes("error"), "the run ends")
    assert.deepEqual(about(run).filter((type) => type === "error"), [])
    assert.deepEqual(progress, ["pinokio.js"])
    assert.ok(about(script).includes("memory"))
  })
})

test("a job ends when its steps are over, also in a plugin whose run stays up", async () => {
  await withRunningJobApi(async ({ api, script, packets, start, until }) => {
    const about = (id) => packets.filter((packet) => packet.id === id).map((packet) => packet.type)
    const stays = (id) => packets.some((packet) => packet.id === id && packet.type === "start" && packet.data && /daemon mode/.test(packet.data.description || ""))

    // its last step ran
    await start("ran", "job", [{ method: "test.ok" }], { daemon: true })
    await until(() => about("ran").includes("disconnect"), "the job ends after its last step")
    assert.equal(api.jobs.has("ran"), false)
    assert.equal(api.running.ran, undefined)
    assert.equal(stays("ran"), false)

    // its last step was skipped
    await start("skipped", "job", [{ method: "test.ok" }, { when: "", method: "test.ok" }], { daemon: true })
    await until(() => about("skipped").includes("disconnect"), "the job ends after a skipped last step")
    assert.equal(api.running.skipped, undefined)
    assert.equal(stays("skipped"), false)

    // the same file's `run` stays up after its steps, as before
    const run = `${script}?cwd=/somewhere/else`
    await start(run, "run", [{ method: "test.ok" }], { daemon: true })
    await until(() => stays(run), "the run says it stays up")
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(api.running[run], true)
    assert.equal(about(run).includes("disconnect"), false)
  })
})

test("a job that ends while one of its steps is starting leaves nothing under its id", async () => {
  await withRunningJobApi(async ({ api, start, until, answers }) => {
    const left = (id) => ["running", "running_paths", "done", "resolved_actions"].filter((kept) => id in api[kept])
      .concat(["local", "global", "rpc", "args", "input"].filter((kept) => id in api.kernel.memory[kept]).map((kept) => `memory.${kept}`))

    // ended while the step is still reading what it needs
    let release
    api.kernel.update_sysinfo = () => new Promise((resolve) => { release = resolve })
    await start("early", "job", [{ method: "test.ok" }])
    await until(() => typeof release === "function", "the step is starting")
    assert.equal(api.endJob("early"), true)
    release()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(left("early"), [])
    api.kernel.update_sysinfo = async () => {}

    // ended just after the step has said what it starts with: the request it carries is not kept either
    api.listen("stopper", (packet) => {
      if (packet.id === "later" && packet.type === "memory") {
        api.endJob("later")
      }
    })
    await start("later", "job", [{ method: "test.ok" }])
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(left("later"), [])
    api.listeners.stopper = () => {}

    // ended while its steps are being made: none of them runs
    let ran = 0
    answers(async () => { ran += 1; return {} })
    await start("building", "job", async () => {
      api.endJob("building")
      return [{ method: "test.ok" }]
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(ran, 0)
    assert.deepEqual(left("building"), [])
  })
})

// ---- errors of a run reach whoever watches that run ----------------------------

test("a step that throws outside its own handling is reported as an error of that run", async () => {
  await withStepApi(async ({ api, appDir }) => {
    const packets = []
    api.listen("test", (packet) => packets.push(packet))
    api.logSessions = null
    const script = path.join(appDir, "start.js")
    api.running.thrower = true
    api.step = async () => { throw new Error("cannot resolve this step") }
    api.queue({ id: "thrower", uri: script, path: script, action: "run" }, { method: "test.unknown" }, {}, 0, 1, appDir, {})
    for (let tries = 0; tries < 100 && packets.length === 0; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(packets.length, 1)
    assert.equal(packets[0].id, "thrower")
    assert.equal(packets[0].type, "error")
    assert.match(packets[0].data, /cannot resolve this step/)
  })
})

test("a step that names a method Pinokio does not have is reported under the run's own id", async () => {
  await withStepApi(async ({ api, appDir }) => {
    const packets = []
    api.listen("test", (packet) => packets.push(packet))
    // each step is rendered into a copy, as the real template does
    api.kernel.template.render = (value) => (value && typeof value === "object" && !Array.isArray(value) ? { ...value } : value)
    const script = path.join(appDir, "plugin", "pinokio.js")
    const request = { id: `${script}?cwd=/somewhere`, path: script }
    const steps = [{ method: "test.nothing" }]
    api.running[request.id] = true
    api.resolved_actions[request.id] = { actionKey: "run", steps }
    api.resolveScript = async () => ({ cwd: appDir, script: { run: steps } })
    api.resolveMethod = async () => ({})

    await api.step(request, steps[0], {}, 0, 1, {})

    const errors = packets.filter((packet) => packet.type === "error")
    assert.equal(errors.length, 1)
    assert.equal(errors[0].id, request.id, "not under the bare script path, which nobody watching this run listens to")
    assert.match(errors[0].data, /RPC endpoint doesn't exist/)
  })
})

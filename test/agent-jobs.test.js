"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const http = require("http")
const express = require("express")
const Sessions = require("../server/lib/agent_sessions")
const Brain = require("../server/lib/brain")
const { createJobs, plain, registerJobRoutes } = require("../server/lib/agent_jobs")

const withFolder = async (run) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-jobs-"))
  try {
    await run(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
const tree = (dir) => fs.readdirSync(dir).sort().join(" ")
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8")
const json = (...parts) => JSON.parse(read(...parts))
const until = async (check, what) => {
  for (let tries = 0; tries < 400; tries += 1) {
    if (await check()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`never happened: ${what}`)
}
const LINE = (file) => `My message is in ${file}. Read it and respond as if I had typed it here.`

// ---- the folder and the log ---------------------------------------------------

test("a job's folder is kept apart from sessions, in the brain and in an app", async () => {
  await withFolder(async (home) => {
    const brain = path.join(home, "brain")
    const app = path.join(home, "api", "Speech")
    fs.mkdirSync(brain)
    fs.mkdirSync(app, { recursive: true })

    const inBrain = await Sessions.create(brain, { id: "j1", type: "job", plugin: "/plugin/claude/pinokio.js", from: "Registry Client", label: "answer a post", words: "look at this" })
    assert.equal(inBrain.dir, path.join(brain, "jobs", "j1"))
    assert.equal(inBrain.prompt, LINE("jobs/j1/request.md"))
    assert.deepEqual(json(inBrain.dir, "info.json"), { id: "j1", type: "job", plugin: "/plugin/claude/pinokio.js", cwd: brain, from: "Registry Client", label: "answer a post" })
    assert.equal(read(inBrain.dir, "request.md"), `look at this\n\nOutput folder: ${path.join(inBrain.dir, "output")}\n`)

    const inApp = await Sessions.create(app, { id: "j2", type: "job", plugin: "/plugin/codex/pinokio.js", app: "Speech", words: "say hi" })
    assert.equal(inApp.dir, path.join(app, ".pinokio-jobs", "j2"))
    assert.equal(inApp.prompt, LINE(".pinokio-jobs/j2/request.md"))
    assert.equal(read(app, ".pinokio-jobs", ".gitignore"), "*\n", "it hides itself from the app's git")
    assert.deepEqual(json(inApp.dir, "info.json"), { id: "j2", type: "job", plugin: "/plugin/codex/pinokio.js", cwd: app, app: "Speech" }, "no from or label when the starter gave none")

    // a session next to them goes to its own folder and has neither value
    const session = await Sessions.create(app, { id: "s1", plugin: "/plugin/codex/pinokio.js", app: "Speech", from: "x", label: "y", words: "hi" })
    assert.equal(session.dir, path.join(app, ".pinokio-sessions", "s1"))
    assert.deepEqual(Object.keys(json(session.dir, "info.json")), ["id", "type", "plugin", "cwd", "app"])
    assert.equal(tree(app), ".pinokio-jobs .pinokio-sessions")
    assert.equal(tree(brain), "jobs")
  })
})

test("a job's log lines carry its label and who started it, never its request", async () => {
  await withFolder(async (brain) => {
    await Sessions.log(brain, { id: "j1", type: "job", plugin: "/plugin/claude/pinokio.js", from: "Registry\nClient", label: `answer  a post ${"x".repeat(300)}`, words: "SECRET WORDS" })
    await Sessions.log(brain, { id: "j2", type: "job", plugin: "/plugin/codex/pinokio.js", app: "Speech", from: "nightly", label: "check" })
    await Sessions.log(brain, { id: "j3", type: "job", plugin: "/plugin/codex/pinokio.js", app: "Speech", words: "SECRET WORDS" })
    await Sessions.logEnded(brain, "j1")
    await Sessions.log(brain, { id: "s1", plugin: "/plugin/codex/pinokio.js", from: "ignored", label: "ignored", words: "the user's words" })
    const lines = read(brain, "log.md").split("\n")
    assert.ok(lines[0].startsWith("- j1 | job | started | /plugin/claude/pinokio.js, from Registry Client | answer a post xxx"))
    assert.ok(lines[0].endsWith("…"))
    assert.equal(lines[1], "- j2 | job | started | /plugin/codex/pinokio.js in Speech, from nightly | check")
    assert.equal(lines[2], "- j3 | job | started | /plugin/codex/pinokio.js in Speech |", "no label: the column is empty")
    assert.equal(lines[3], "- j1 | job | ended")
    assert.equal(lines[4], "- s1 | run | started | /plugin/codex/pinokio.js | the user's words")
    assert.equal(read(brain, "log.md").includes("SECRET"), false)
  })
})

// ---- what a job printed -------------------------------------------------------

test("what a terminal printed is kept as plain text", () => {
  const printed = "\u001B[1mbold\u001B[0m plain\r\nnext \u001B]0;a title\u0007line\r\n\u001B[38;5;196mred\u001B[0m\rdone \u001B]8;;http://x\u001B\\link\u001B]8;;\u001B\\\n"
  assert.equal(plain(printed), "bold plain\nnext line\nred\ndone link\n")
  assert.equal(plain(""), "")
})

// ---- running jobs -------------------------------------------------------------

// the kernel as the runner sees it: it starts a run, tells what the run prints,
// lets go of a job once (endJob), and then says `disconnect`
const fakeKernel = () => {
  const listeners = {}
  const started = [] // the requests
  const released = [] // the jobs the kernel let go of
  const emit = (packet) => Object.values(listeners).forEach((listener) => listener(packet))
  const kernel = {
    api: {
      jobs: new Map(),
      listen: (name, listener) => { listeners[name] = listener },
      process: async (request) => { started.push(request) },
      endJob: (id) => {
        if (!kernel.api.jobs.delete(id)) {
          return false
        }
        released.push(id)
        emit({ id, type: "disconnect" })
        return true
      }
    }
  }
  // the job's steps are over: the kernel ends it by itself
  const over = (id) => kernel.api.endJob(id)
  return { kernel, listeners, started, released, emit, over }
}
const newJob = (home, id) => {
  const dir = path.join(home, "jobs", id)
  fs.mkdirSync(dir, { recursive: true })
  return { id, script: "/plugins/claude/pinokio.js", cwd: home, dir, prompt: LINE(`jobs/${id}/request.md`) }
}
const quietly = async (run) => {
  const warn = console.warn
  const said = []
  console.warn = (...args) => said.push(args.join(" "))
  try {
    await run()
  } finally {
    console.warn = warn
  }
  return said
}

test("a job runs the plugin's job with the folder and the request line, and keeps what it printed", async () => {
  await withFolder(async (home) => {
    const t = fakeKernel()
    const ended = []
    const jobs = createJobs({ kernel: t.kernel, ended: async (id) => ended.push(id) })
    assert.equal(jobs.state("a"), null)
    jobs.add(newJob(home, "a"))
    assert.equal(jobs.state("a"), "running")
    assert.deepEqual(t.started[0], {
      id: "a",
      uri: "/plugins/claude/pinokio.js",
      path: "/plugins/claude/pinokio.js",
      cwd: home,
      action: "job",
      input: { cwd: home, prompt: LINE("jobs/a/request.md") }
    }, "the plugin receives the folder and the prompt, nothing else")
    assert.equal(t.kernel.api.jobs.get("a"), t.started[0], "the kernel knows this request as a job")

    t.emit({ id: "a", type: "stream", data: { raw: "\u001B[32mworking\u001B[0m\r\n" } })
    t.emit({ id: "other", type: "stream", data: { raw: "someone else's output\r\n" } })
    t.emit({ id: "a", type: "stream", data: { raw: "the answer is 4\r\n" } })
    t.emit({ id: "a", type: "result", data: { raw: "not printed" } })
    assert.equal(ended.length, 0)
    t.over("a")
    assert.equal(jobs.state("a"), "running", "not ended before what it printed is written")
    await until(() => jobs.state("a") === "ended", "the job ends")
    assert.deepEqual(ended, ["a"])
    assert.equal(read(home, "jobs", "a", "terminal.txt"), "working\nthe answer is 4\n")
    assert.deepEqual(t.released, ["a"], "the kernel let go of it once")
    assert.equal(t.kernel.api.jobs.has("a"), false)
    // nothing more is kept or said for a job that has ended
    t.emit({ id: "a", type: "stream", data: { raw: "late\r\n" } })
    t.emit({ id: "a", type: "disconnect" })
    t.emit({ id: "a", type: "error", data: "late" })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(ended, ["a"])
    assert.deepEqual(t.released, ["a"])
    assert.equal(read(home, "jobs", "a", "terminal.txt"), "working\nthe answer is 4\n")
    assert.deepEqual(Object.keys(t.listeners), ["jobs"], "one listener for every job")
  })
})

test("any number of jobs run at once, each until it ends or is stopped", async () => {
  await withFolder(async (home) => {
    const t = fakeKernel()
    const ended = []
    const jobs = createJobs({ kernel: t.kernel, ended: async (id) => ended.push(id) })
    const ids = ["a", "b", "c", "d", "e", "f"]
    for (const id of ids) {
      jobs.add(newJob(home, id))
    }
    assert.deepEqual(ids.map(jobs.state), ids.map(() => "running"), "none waits for another")
    assert.deepEqual(t.started.map((request) => request.id), ids)
    assert.deepEqual(Object.keys(t.listeners), ["jobs"])

    // one ends by itself: the others go on
    t.over("b")
    await until(() => jobs.state("b") === "ended", "b ends")
    assert.deepEqual(ids.map(jobs.state), ["running", "ended", "running", "running", "running", "running"])

    // one is stopped: the answer comes once it has ended, and only it is stopped
    t.emit({ id: "a", type: "stream", data: { raw: "half done" } })
    assert.equal(await jobs.stop("a"), "ended")
    assert.deepEqual(t.released, ["b", "a"])
    assert.deepEqual(ended, ["b", "a"])
    assert.equal(read(home, "jobs", "a", "terminal.txt"), "half done")
    assert.deepEqual(ids.map(jobs.state), ["ended", "ended", "running", "running", "running", "running"])

    // ended or unknown: nothing happens
    assert.equal(await jobs.stop("a"), "ended")
    assert.equal(await jobs.stop("nobody"), null)
    assert.deepEqual(t.released, ["b", "a"])
    assert.deepEqual(ended, ["b", "a"])

    // nothing ends a job that is still working
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.deepEqual(["c", "d", "e", "f"].map(jobs.state), ["running", "running", "running", "running"])
  })
})

test("a job ends once, and everything that ends it gets the same answer", async () => {
  await withFolder(async (home) => {
    const t = fakeKernel()
    const ended = []
    let logged
    const log = new Promise((resolve) => { logged = resolve })
    // the `ended` line takes a while to write
    const jobs = createJobs({ kernel: t.kernel, ended: async (id) => { ended.push(id); await log } })

    // three stops at once, and the state asked meanwhile
    jobs.add(newJob(home, "a"))
    const stops = [jobs.stop("a"), jobs.stop("a"), jobs.stop("a")]
    await new Promise((resolve) => setTimeout(resolve, 30))
    logged()
    assert.deepEqual(await Promise.all(stops), ["ended", "ended", "ended"])
    assert.deepEqual(ended, ["a"])
    assert.deepEqual(t.released, ["a"])

    // a stop that arrives while the job is ending by itself, and an error on top
    jobs.add(newJob(home, "b"))
    t.over("b")
    t.emit({ id: "b", type: "error", data: "said after the end" })
    assert.equal(await jobs.stop("b"), "ended")
    assert.deepEqual(ended, ["a", "b"])
    assert.deepEqual(t.released, ["a", "b"])
    assert.equal(read(home, "jobs", "b", "terminal.txt"), "", "nothing is added once a job is ending")

    // a start that fails after the job was stopped adds nothing to what it printed
    let fail
    const { process: start } = t.kernel.api
    t.kernel.api.process = () => new Promise((resolve, reject) => { fail = reject })
    jobs.add(newJob(home, "late"))
    assert.equal(await jobs.stop("late"), "ended")
    fail(new Error("the plugin's file could not be read"))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(read(home, "jobs", "late", "terminal.txt"), "")
    t.kernel.api.process = start
    ended.pop()
    t.released.pop()

    // the kernel cannot let go of it cleanly: the job has still ended
    jobs.add(newJob(home, "c"))
    t.kernel.api.endJob = () => { throw new Error("a shell would not die") }
    const said = await quietly(async () => {
      assert.equal(await jobs.stop("c"), "ended")
    })
    assert.equal(said.filter((line) => line.includes("a shell would not die")).length, 1)
    assert.deepEqual(ended, ["a", "b", "c"])
  })
})

test("a job that fails or cannot start has ended, with the reason in terminal.txt, and the kernel holds nothing of it", async () => {
  await withFolder(async (home) => {
    const t = fakeKernel()
    const ended = []
    const said = await quietly(async () => {
      // the log line cannot be written: the job has still ended
      const jobs = createJobs({ kernel: t.kernel, ended: async (id) => { ended.push(id); throw new Error("log is not writable") } })
      jobs.add(newJob(home, "a"))
      t.emit({ id: "a", type: "stream", data: { raw: "starting\r\n" } })
      t.emit({ id: "a", type: "error", data: "missing or invalid attribute: job" })
      await until(() => jobs.state("a") === "ended", "an error ends it")
      assert.equal(read(home, "jobs", "a", "terminal.txt"), "starting\n\nmissing or invalid attribute: job\n")
      assert.deepEqual(t.released, ["a"], "what it had started is let go of")

      // the plugin cannot be started at all
      t.kernel.api.process = async () => { throw new Error("no such script") }
      jobs.add(newJob(home, "b"))
      await until(() => jobs.state("b") === "ended", "a failed start ends it")
      assert.equal(read(home, "jobs", "b", "terminal.txt"), "\nno such script\n")
      assert.deepEqual(t.released, ["a", "b"], "the kernel does not go on holding a job that never started")
      assert.equal(t.kernel.api.jobs.size, 0)
      assert.deepEqual(ended, ["a", "b"])
    })
    assert.equal(said.filter((line) => line.includes("log is not writable")).length, 2)
  })
})

test("when what a job prints cannot be kept, that is said once and the job still ends", async () => {
  await withFolder(async (home) => {
    const t = fakeKernel()
    const jobs = createJobs({ kernel: t.kernel, ended: async () => {} })
    const job = newJob(home, "a")
    fs.rmSync(job.dir, { recursive: true }) // its folder is gone: terminal.txt cannot be written
    const said = await quietly(async () => {
      jobs.add(job)
      t.emit({ id: "a", type: "stream", data: { raw: "one\r\n" } })
      t.emit({ id: "a", type: "stream", data: { raw: "two\r\n" } })
      t.over("a")
      await until(() => jobs.state("a") === "ended", "the job ends")
    })
    assert.equal(said.length, 1)
    assert.match(said[0], /job a: what it prints cannot be kept/)
  })
})

// ---- preparing a job ------------------------------------------------------------

const PluginSources = require("../kernel/plugin_sources")
const WITH_JOB = `{ run: [{ method: "shell.run" }], job: [{ method: "shell.run" }] }`
const newHome = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-jobs-home-"))
  const home = path.join(root, "home")
  const own = path.join(root, "pinokio", "system") // what comes with Pinokio, outside the home
  const plugin = (folder, body = WITH_JOB) => {
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, "pinokio.js"), `module.exports = ${body}\n`)
  }
  plugin(path.join(home, "plugin", "agent"))
  plugin(path.join(home, "plugin", "jobless"), `{ run: [{ method: "shell.run" }] }`)
  plugin(path.join(home, "plugin", "empty"), `{ run: [{ method: "shell.run" }], job: [] }`)
  plugin(path.join(home, "plugin", "both"))
  plugin(path.join(home, "api", "Speech", "tools", "helper"))
  plugin(path.join(own, "plugin", "builtin"))
  plugin(path.join(own, "plugin", "both"))
  const kernel = {
    homedir: home,
    path: (...parts) => path.resolve(home, ...parts),
    systemPath: (...parts) => path.resolve(own, ...parts),
    api: {
      resolveScript: async (file) => {
        await fs.promises.stat(file)
        return { cwd: path.dirname(file), script: require(file) }
      }
    }
  }
  const brain = Brain.createBrain({ kernel, copyUploads: async () => [], pluginHref: PluginSources.resolveLauncherPluginHref })
  return { root, home, own, brain, dir: path.join(home, "brain"), api: path.join(home, "api") }
}
const withHome = async (run) => {
  const t = newHome()
  try {
    await run(t)
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true })
  }
}
const BODY = { plugin: "plugin/agent", cwd: "", prompt: "look at this", from: "", label: "" }

test("a job that starts in the brain has its folder, the instruction files and a log line", async () => {
  await withHome(async (t) => {
    const job = await t.brain.prepareJob({ ...BODY, from: "Registry Client", label: "answer a post" })
    assert.match(job.id, /^\d{8}-\d{6}-[a-f0-9]{8}$/)
    const dir = path.join(t.dir, "jobs", job.id)
    assert.deepEqual(job, { id: job.id, script: path.join(t.home, "plugin", "agent", "pinokio.js"), cwd: t.dir, dir, prompt: LINE(`jobs/${job.id}/request.md`) })
    assert.equal(tree(dir), "info.json request.md", "a job has no attached files")
    assert.deepEqual(json(dir, "info.json"), { id: job.id, type: "job", plugin: "/plugin/agent/pinokio.js", cwd: t.dir, from: "Registry Client", label: "answer a post" })
    assert.equal(read(dir, "request.md"), `look at this\n\nOutput folder: ${path.join(dir, "output")}\n`)
    assert.equal(tree(t.dir), "AGENTS.md CLAUDE.md GEMINI.md jobs log.md")
    assert.equal(read(t.dir, "log.md"), `- ${job.id} | job | started | /plugin/agent/pinokio.js, from Registry Client | answer a post\n`)
    await t.brain.jobEnded(job.id)
    assert.equal(read(t.dir, "log.md").split("\n")[1], `- ${job.id} | job | ended`)

    // the brain can also be named
    for (const cwd of ["brain", "brain/"]) {
      const named = await t.brain.prepareJob({ ...BODY, cwd })
      assert.equal(named.cwd, t.dir)
      assert.equal(named.dir, path.join(t.dir, "jobs", named.id))
    }
  })
})

test("a plugin is named plugin/<name>, which also finds one that comes with Pinokio", async () => {
  await withHome(async (t) => {
    const start = async (plugin) => {
      const job = await t.brain.prepareJob({ ...BODY, plugin })
      return { script: job.script, plugin: json(job.dir, "info.json").plugin }
    }
    const inHome = { script: path.join(t.home, "plugin", "agent", "pinokio.js"), plugin: "/plugin/agent/pinokio.js" }
    assert.deepEqual(await start("plugin/agent"), inHome)
    assert.deepEqual(await start("plugin/agent/"), inHome)
    // not in the home: the one that comes with Pinokio, recorded the way the plugin menu writes it
    assert.deepEqual(await start("plugin/builtin"), { script: path.join(t.own, "plugin", "builtin", "pinokio.js"), plugin: "/pinokio/run/plugin/builtin/pinokio.js" })
    // in both: the user's own wins
    assert.deepEqual(await start("plugin/both"), { script: path.join(t.home, "plugin", "both", "pinokio.js"), plugin: "/plugin/both/pinokio.js" })
  })
})

test("a job that starts in an app has its folder inside that app and the skill line in its request", async () => {
  await withHome(async (t) => {
    const app = path.join(t.api, "Speech")
    fs.rmSync(app, { recursive: true, force: true })
    fs.mkdirSync(app, { recursive: true })
    const job = await t.brain.prepareJob({ ...BODY, cwd: "api/Speech" })
    const dir = path.join(app, ".pinokio-jobs", job.id)
    assert.equal(job.cwd, app, "the answer and the plugin get the full path")
    assert.equal(job.dir, dir)
    assert.equal(job.prompt, LINE(`.pinokio-jobs/${job.id}/request.md`))
    assert.equal(tree(app), ".pinokio-jobs")
    assert.equal(read(app, ".pinokio-jobs", ".gitignore"), "*\n")
    assert.deepEqual(json(dir, "info.json"), { id: job.id, type: "job", plugin: "/plugin/agent/pinokio.js", cwd: app, app: "Speech" })
    assert.equal(read(dir, "request.md"), `look at this\n\nOutput folder: ${path.join(dir, "output")}\n\nThis app's skill (skill_dir): ${path.join(app, ".pinokio-skill")} (skill_state: none)\n`)
    assert.equal(tree(t.dir), "log.md", "only the log is in the brain")
    assert.equal(read(t.dir, "log.md"), `- ${job.id} | job | started | /plugin/agent/pinokio.js in Speech |\n`)
    assert.equal((await t.brain.prepareJob({ ...BODY, cwd: "api/Speech/" })).cwd, app)
  })
})

test("a job that cannot be prepared leaves nothing behind", async () => {
  await withHome(async (t) => {
    fs.mkdirSync(path.join(t.api, "Speech", "sub"), { recursive: true })
    const refused = async (body, status, message) => {
      await assert.rejects(t.brain.prepareJob({ ...BODY, ...body }), (error) => {
        assert.equal(error.status, status)
        assert.match(error.message, message)
        return true
      })
    }
    await refused({ prompt: "" }, 400, /needs words/)
    await refused({ plugin: "plugin/nobody" }, 404, /Plugin not found/)
    await refused({ plugin: "plugin/jobless" }, 400, /no job/)
    await refused({ plugin: "plugin/empty" }, 400, /no job/)
    // one way to name a plugin: its folder from Pinokio's home
    for (const plugin of ["", "agent", "builtin", "claude", "pinokio/run/plugin/builtin", "/pinokio/run/plugin/builtin/pinokio.js", "run/plugin/agent", "/plugin/agent", path.join(t.home, "plugin", "agent"), "plugin", "plugin/", "brain/agent", "plugin/agent/pinokio.js", "api/Speech/tools/helper/pinokio.js",
      // a folder, never a file: also not with a slash after it
      "plugin/agent/pinokio.js/", "api/Speech/start.js/", "api/Speech/pinokio.json", "api/Speech/tools/helper/PINOKIO.JS",
      // never an app's folder, or a plugin file inside one
      "api/Speech", "api/Speech/", "api", "api/", "api/Speech/tools/helper", "api/Speech/tools/helper/", "api/Speech/nothing",
      // nothing but folder names
      "plugin/../api/Speech/tools/helper", "api/Speech/../Speech/tools/helper", "plugin/./agent", "plugin//agent", "plugin/agent//", "plugin/code/claude", "plugin\\agent"]) {
      await refused({ plugin }, 400, /plugin must be a plugin's folder as a path from the Pinokio home/)
    }
    await refused({ cwd: "api/Nothing" }, 404, /App not found/)
    await refused({ cwd: "api/.." }, 404, /App not found/)
    // the start folder is the brain or an app's folder, as a path from Pinokio's home
    for (const cwd of [path.join(t.api, "Speech"), t.dir, "/", "../brain", "api", "api/", "api/Speech/sub", "api\\Speech", "brains", "plugin/agent", "Speech", 7, null, ["brain"], { brain: true }]) {
      await refused({ cwd }, 400, /cwd must be/)
    }
    assert.equal(fs.existsSync(t.dir), false, "no brain, no folder, no log line")
    assert.equal(tree(path.join(t.api, "Speech")), "sub tools")
  })
})

// ---- the calls ------------------------------------------------------------------

const call = (port, method, route, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const text = body ? JSON.stringify(body) : ""
  const req = http.request({ host: "127.0.0.1", port, method, path: route, headers: { ...(text ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
    let data = ""
    res.on("data", (chunk) => { data += chunk })
    res.on("end", () => resolve({ code: res.statusCode, ...JSON.parse(data) }))
  })
  req.on("error", reject)
  req.end(text)
})
const withServer = async (routes, run) => {
  const app = express()
  app.use(express.json())
  registerJobRoutes(app, routes)
  const server = app.listen(0, "127.0.0.1")
  await new Promise((resolve) => server.once("listening", resolve))
  try {
    await run(server.address().port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test("the calls start a job, tell its state and stop it", async () => {
  await withFolder(async (home) => {
    const t = fakeKernel()
    const jobs = createJobs({ kernel: t.kernel, ended: async () => {} })
    const prepared = []
    const prepare = async (job) => {
      prepared.push(job)
      if (job.plugin === "nobody") {
        throw Object.assign(new Error("Plugin not found."), { status: 404 })
      }
      return newJob(home, `job${prepared.length}`)
    }
    await withServer({ jobs, prepare }, async (port) => {
      const started = await call(port, "POST", "/brain/job", { body: { plugin: " plugin/agent ", cwd: " brain ", prompt: "  look  ", from: " me ", label: " a label ", files: ["ignored"], extra: "ignored" } })
      assert.deepEqual(started, { code: 200, ok: true, id: "job1", cwd: home })
      assert.deepEqual(prepared[0], { plugin: "plugin/agent", cwd: "brain", prompt: "look", from: "me", label: "a label" })
      // a cwd that is not text is passed on as it is, to be refused
      await call(port, "POST", "/brain/job", { body: { plugin: "plugin/agent", cwd: 7, prompt: "x" } })
      assert.equal(prepared[1].cwd, 7)
      await call(port, "POST", "/brain/job", { body: { plugin: "plugin/agent", prompt: "x" } })
      assert.equal(prepared[2].cwd, "")
      assert.deepEqual(await call(port, "GET", "/brain/job/job1"), { code: 200, ok: true, id: "job1", state: "running" })
      assert.deepEqual(await call(port, "POST", "/brain/job/job1/stop"), { code: 200, ok: true, id: "job1", state: "ended" })
      assert.deepEqual(await call(port, "GET", "/brain/job/job1"), { code: 200, ok: true, id: "job1", state: "ended" })
      assert.deepEqual(t.released, ["job1"])

      assert.deepEqual(await call(port, "GET", "/brain/job/nobody"), { code: 404, ok: false, error: "Job not found." })
      assert.deepEqual(await call(port, "POST", "/brain/job/nobody/stop"), { code: 404, ok: false, error: "Job not found." })
      assert.deepEqual(await call(port, "POST", "/brain/job", { body: { prompt: "x", plugin: "nobody" } }), { code: 404, ok: false, error: "Plugin not found." })
      assert.equal(jobs.state("job4"), null, "a job that could not be prepared is not started")
    })
  })
})

test("only this computer may use the calls", async () => {
  await withFolder(async (home) => {
    const t = fakeKernel()
    const jobs = createJobs({ kernel: t.kernel, ended: async () => {} })
    let count = 0
    const prepare = async () => newJob(home, `job${count += 1}`)
    await withServer({ jobs, prepare }, async (port) => {
      const start = (headers) => call(port, "POST", "/brain/job", { body: { prompt: "x", plugin: "agent" }, headers })
      const refused = { code: 403, ok: false, error: "Only this computer may use jobs." }
      // Pinokio's own page, opened on this computer
      assert.equal((await start({ origin: `http://127.0.0.1:${port}` })).code, 200)
      // another site's page in the user's browser
      assert.deepEqual(await start({ origin: "https://example.com" }), refused)
      assert.deepEqual(await start({ origin: `http://localhost:${port + 1}` }), refused)
      // passed on from somewhere else
      assert.deepEqual(await start({ "x-forwarded-for": "203.0.113.9" }), refused)
      assert.deepEqual(await start({ "x-pinokio-peer": "1" }), refused)
      // reached under a name that is not this computer's
      assert.deepEqual(await start({ host: "pinokio.example.com" }), refused)
      assert.deepEqual(await call(port, "GET", "/brain/job/job1", { headers: { origin: "https://example.com" } }), refused)
      assert.deepEqual(await call(port, "POST", "/brain/job/job1/stop", { headers: { origin: "https://example.com" } }), refused)
      assert.equal(count, 1, "a refused call prepares nothing")
      assert.equal(jobs.state("job1"), "running", "and stops nothing")
    })
  })
})

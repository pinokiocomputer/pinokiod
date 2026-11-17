const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const git = require("isomorphic-git")

const Brain = require("../server/lib/brain")

// spec/requirements/brain.md

const author = { name: "t", email: "t@t" }
const newHome = (options = {}) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-brain-"))
  const kernel = { homedir: home, path: (...parts) => path.resolve(home, ...parts) }
  const brain = Brain.createBrain({
    kernel,
    copyUploads: options.copyUploads || (async () => []),
    pluginHref: options.pluginHref || ((tool) => `/run/plugin/${tool}/pinokio.js`)
  })
  return { home, kernel, brain, dir: path.join(home, "brain"), api: path.join(home, "api") }
}
const withHome = async (options, run) => {
  const t = newHome(options)
  try {
    await run(t)
  } finally {
    fs.rmSync(t.home, { recursive: true, force: true })
  }
}
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const commit = async (dir, file, text) => {
  fs.mkdirSync(dir, { recursive: true })
  if (!fs.existsSync(path.join(dir, ".git"))) {
    await git.init({ fs, dir, defaultBranch: "main" })
  }
  fs.writeFileSync(path.join(dir, file), text)
  await git.add({ fs, dir, filepath: file })
  return (await git.commit({ fs, dir, message: "c", author })).slice(0, 7)
}
const skill = (appDir, version) => write(path.join(appDir, ".pinokio-skill", "SKILL.md"), `---\nname: s\ndescription: d\nversion: ${version}\n---\n`)
// through the same door the browser uses
const ask = (brain, body = {}) => new Promise((resolve) => {
  const res = { code: 200, status(code) { this.code = code; return this }, json(value) { resolve({ code: this.code, ...value }) } }
  brain.handleAsk({ body: { prompt: "p", tool: "claude", ...body } }, res)
})
const query = (answer) => new URL(answer.url, "http://x").searchParams
// spec/requirements/request-files.md: the agent gets this line, the request is in the file
const requestPath = (id) => `.pinokio-temp/requests/${id}.md`
const requestLine = (id) => `My message is in ${requestPath(id)}. Read it and respond as if I had typed it here.`
const requestIn = (dir, id) => fs.readFileSync(path.join(dir, ".pinokio-temp", "requests", `${id}.md`), "utf8")
const seen = async (kernel, name) => (await Brain.addSkills(kernel, [{ app_id: name }]))[0]
const logLines = (dir) => fs.readFileSync(path.join(dir, "me", "log.md"), "utf8").trim().split("\n")
const tree = (dir) => fs.readdirSync(dir).sort().join(" ")
const quietly = async (run) => {
  const warn = console.warn
  const said = []
  console.warn = (...args) => said.push(args.join(" "))
  try {
    return { result: await run(), said }
  } finally {
    console.warn = warn
  }
}

test("a top-bar Ask starts in the brain with the request and a log line", async () => {
  await withHome({}, async (t) => {
    const a = await ask(t.brain, { prompt: "  say hello  " })
    const id = query(a).get("session")
    assert.deepEqual(Object.keys(a).sort(), ["code", "cwd", "ok", "url"])
    assert.equal(a.cwd, t.dir)
    assert.equal(query(a).get("cwd"), t.dir)
    assert.equal(query(a).get("chrome"), "full")
    assert.match(id, /^\d{8}-[a-f0-9]{8}$/)
    assert.equal(query(a).get("prompt"), requestLine(id), "the agent is started with the request line, not the request")
    assert.equal(requestIn(t.dir, id), `say hello\n\nOutput folder: me/files/${id}/\n`)
    assert.equal(tree(t.dir), ".pinokio-temp AGENTS.md CLAUDE.md GEMINI.md me")
    assert.equal(tree(path.join(t.dir, "me")), "files log.md")
    assert.equal(fs.existsSync(path.join(t.dir, "me", "files", id)), false, "the output folder is named, not created")
    assert.match(logLines(t.dir)[0], new RegExp(`^- \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d \\| ${id} \\| claude \\| say hello$`))

    const empty = await ask(t.brain, { prompt: "" })
    assert.equal(query(empty).get("prompt"), null)
    assert.equal(tree(path.join(t.dir, ".pinokio-temp", "requests")), `${id}.md`, "an empty request has no file")
  })
})

test("attached files are copied into the Ask's folder and named in the request", async () => {
  await withHome({ copyUploads: async (token, dir) => { fs.writeFileSync(path.join(dir, "a.jpg"), "x"); return ["a.jpg"] } }, async (t) => {
    const a = await ask(t.brain, { prompt: "crop", uploadToken: "a".repeat(32) })
    const id = query(a).get("session")
    assert.equal(query(a).get("prompt"), requestLine(id))
    assert.equal(requestIn(t.dir, id), `crop\n\nAttached files:\n- me/files/${id}/a.jpg\n\nOutput folder: me/files/${id}/\n`)
    assert.equal(fs.existsSync(path.join(t.dir, "me", "files", id, "a.jpg")), true)
  })
  await withHome({}, async (t) => {
    const a = await ask(t.brain, { prompt: "nothing copied", uploadToken: "a".repeat(32) })
    assert.equal(fs.existsSync(path.join(t.dir, "me", "files", query(a).get("session"))), false)
    assert.equal(requestIn(t.dir, query(a).get("session")).includes("Attached files"), false)
  })
})

test("an Ask whose request file cannot be written is not sent", async () => {
  await withHome({}, async (t) => {
    fs.mkdirSync(t.dir, { recursive: true })
    fs.writeFileSync(path.join(t.dir, ".pinokio-temp"), "not a folder")
    const a = await ask(t.brain)
    assert.deepEqual([a.code, a.ok, "url" in a], [500, false, false])

    const app = path.join(t.api, "Thing")
    fs.mkdirSync(app, { recursive: true })
    fs.writeFileSync(path.join(app, ".pinokio-temp"), "not a folder")
    const b = await ask(t.brain, { app: "Thing" })
    assert.deepEqual([b.code, b.ok, "prompt" in b], [500, false, false])
    assert.equal(fs.existsSync(path.join(t.dir, "me", "log.md")), false, "an Ask that was not sent is not logged")
  })
})

test("only an unknown tool, the brain folder, a failed copy or the request file can stop a top-bar Ask", async () => {
  await withHome({ pluginHref: () => { throw Object.assign(new Error("No such plugin."), { status: 400 }) } }, async (t) => {
    const a = await ask(t.brain)
    assert.deepEqual([a.code, a.ok, a.error], [400, false, "No such plugin."])
    assert.equal(fs.existsSync(t.dir), false, "nothing is written")
  })
  await withHome({ copyUploads: async () => { throw Object.assign(new Error("Upload expired."), { status: 400 }) } }, async (t) => {
    const a = await ask(t.brain, { uploadToken: "a".repeat(32) })
    assert.deepEqual([a.code, a.ok], [400, false])
    assert.equal(fs.readdirSync(path.join(t.dir, "me", "files")).length, 0)
  })
  await withHome({}, async (t) => {
    fs.mkdirSync(t.dir, { recursive: true })
    fs.writeFileSync(path.join(t.dir, "me"), "not a folder")
    const { result, said } = await quietly(() => ask(t.brain))
    assert.equal(result.ok, true)
    assert.ok(said.some((line) => line.includes("folders failed")))
    assert.ok(said.some((line) => line.includes("log failed")))
  })
})

test("the instruction files are fixed text", async () => {
  await withHome({}, async (t) => {
    await ask(t.brain, { prompt: "first" })
    const file = path.join(t.dir, "AGENTS.md")
    const first = fs.readFileSync(file, "utf8")
    const own = first.includes("\n## Pinokio\n") ? first.slice(0, first.indexOf("\n## Pinokio\n")) : first
    assert.ok(first.startsWith("# Pinokio Brain\n"))
    assert.ok(own.includes("## Which app to use"))
    assert.ok(own.includes("read `me/preferences.md` if it exists"))
    assert.ok(own.includes("ask the user once, in one line, whether to use that app for this kind of task from now on. Write the line only if they say yes."))
    assert.equal(/apps\/|Apps with/i.test(own), false, "no list of apps")
    assert.equal(fs.readFileSync(path.join(t.dir, "CLAUDE.md"), "utf8"), first)
    assert.equal(fs.readFileSync(path.join(t.dir, "GEMINI.md"), "utf8"), first)

    const stamp = fs.statSync(file).mtimeMs
    const app = path.join(t.api, "Speech")
    skill(app, await commit(app, "pinokio.js", "1"))
    write(path.join(t.dir, "me", "preferences.md"), "- speak text aloud: `Speech`\n")
    await new Promise((resolve) => setTimeout(resolve, 20))
    await ask(t.brain, { prompt: "something else entirely" })
    assert.equal(fs.readFileSync(file, "utf8"), first)
    assert.equal(fs.statSync(file).mtimeMs, stamp, "not rewritten")
    assert.equal(fs.readFileSync(path.join(t.dir, "me", "preferences.md"), "utf8"), "- speak text aloud: `Speech`\n", "Pinokio never writes the preferences")
  })
})

test("Pinokio only writes an instruction file that is missing or its own", async () => {
  await withHome({}, async (t) => {
    write(path.join(t.dir, "AGENTS.md"), "")
    write(path.join(t.dir, "CLAUDE.md"), "# Pinokio Brain\r\nan older copy with Windows line ends\r\n")
    write(path.join(t.dir, "GEMINI.md"), "# Pinokio Brainstorm\nmy own notes\n")
    await ask(t.brain)
    assert.equal(fs.readFileSync(path.join(t.dir, "AGENTS.md"), "utf8"), "", "an empty file that is not Pinokio's")
    assert.ok(fs.readFileSync(path.join(t.dir, "CLAUDE.md"), "utf8").includes("## Which app to use"), "its own older copy is put back")
    assert.equal(fs.readFileSync(path.join(t.dir, "GEMINI.md"), "utf8"), "# Pinokio Brainstorm\nmy own notes\n")
    assert.equal(fs.existsSync(path.join(t.dir, ".git")), false, "the brain is never a git repository")
  })
})

test("the log puts a request on one line and cuts it at 200 characters", async () => {
  await withHome({}, async (t) => {
    await ask(t.brain, { prompt: `line one\n  line two ${"x".repeat(300)}`, tool: "some agent" })
    const words = logLines(t.dir)[0].split(" | ").slice(3).join(" | ")
    assert.equal(logLines(t.dir).length, 1)
    assert.ok(words.startsWith("line one line two x"))
    assert.equal(words.length, 201)
    assert.ok(words.endsWith("…"))
    const many = await Promise.all(Array.from({ length: 20 }, (_, i) => ask(t.brain, { prompt: `parallel ${i}` })))
    assert.equal(new Set(many.map((a) => query(a).get("session"))).size, 20)
    assert.equal(logLines(t.dir).length, 21)
  })
})

test("an app's skill lives in the app's own folder and hides itself from git", async () => {
  await withHome({}, async (t) => {
    const app = path.join(t.api, "Plain")
    const first = await commit(app, "pinokio.js", "1")
    let s = await seen(t.kernel, "Plain")
    assert.deepEqual(s, { app_id: "Plain", skill_dir: path.join(app, ".pinokio-skill"), skill_state: "none", app_version: first })
    assert.equal(tree(app), ".git pinokio.js", "an app with no skill is not touched")

    skill(app, first)
    s = await seen(t.kernel, "Plain")
    assert.equal(s.skill_state, "current")
    assert.equal(fs.readFileSync(path.join(app, ".pinokio-skill", ".gitignore"), "utf8"), "*\n")
    const visible = (await git.statusMatrix({ fs, dir: app })).filter((row) => row[0].startsWith(".pinokio-skill"))
    assert.deepEqual(visible, [], "git no longer sees the folder")
    assert.equal(fs.existsSync(path.join(app, ".git", "info", "exclude")) && /pinokio-skill/.test(fs.readFileSync(path.join(app, ".git", "info", "exclude"), "utf8")), false)

    fs.writeFileSync(path.join(app, ".pinokio-skill", ".gitignore"), "mine\n")
    await seen(t.kernel, "Plain")
    assert.equal(fs.readFileSync(path.join(app, ".pinokio-skill", ".gitignore"), "utf8"), "mine\n", "never replaced")

    const copy = path.join(t.api, "Plain-copy")
    await commit(copy, "pinokio.js", "1")
    assert.equal((await seen(t.kernel, "Plain-copy")).skill_state, "none", "another copy has its own skill")
    assert.equal((await seen(t.kernel, "Plain-copy")).skill_dir, path.join(copy, ".pinokio-skill"))

    write(path.join(app, ".pinokio-skill", "SKILL.md"), "")
    assert.equal((await seen(t.kernel, "Plain")).skill_state, "none", "an empty SKILL.md")
    assert.equal((await seen(t.kernel, "not-installed")).skill_state, "none")
    assert.equal(fs.existsSync(path.join(t.api, "not-installed")), false)
  })
})

test("the version covers the app's folder and the code repositories it keeps", async () => {
  await withHome({}, async (t) => {
    const app = path.join(t.api, "Both")
    const launcher = await commit(app, "pinokio.js", "1")
    assert.equal((await seen(t.kernel, "Both")).app_version, launcher)

    const code = await commit(path.join(app, "app"), "main.py", "1")
    assert.equal((await seen(t.kernel, "Both")).app_version, `${launcher}+${code}`)
    skill(app, `${launcher}+${code}`)
    assert.equal((await seen(t.kernel, "Both")).skill_state, "current")

    const updated = await commit(path.join(app, "app"), "main.py", "2")
    let s = await seen(t.kernel, "Both")
    assert.deepEqual([s.skill_state, s.app_version], ["check", `${launcher}+${updated}`], "the code was updated, the launcher was not")

    const other = await commit(path.join(app, "tool"), "main.py", "3")
    const nested = await commit(path.join(app, "app", "comfyui"), "main.py", "4")
    await commit(path.join(app, "app", "comfyui", "custom_nodes", "deep"), "main.py", "5")
    s = await seen(t.kernel, "Both")
    assert.equal(s.app_version, `${launcher}+${updated}+${other}+${nested}`, "one level inside the folder and inside app, no deeper")

    const bare = path.join(t.api, "Bare")
    skill(bare, "abc1234")
    s = await seen(t.kernel, "Bare")
    assert.deepEqual([s.skill_state, s.app_version], ["current", ""], "an app with no git history is never check")
  })
})

test("an app-page Ask writes the request into the app's folder and gets back the request line", async () => {
  await withHome({}, async (t) => {
    const app = path.join(t.api, "Plain")
    const version = await commit(app, "pinokio.js", "1")
    skill(app, "older")
    const a = await ask(t.brain, { app: "Plain", prompt: "say hi" })
    const id = logLines(t.dir)[0].split(" | ")[1]
    const brainLines = (appDir, state, outputId) => `Pinokio brain:\n- This app's skill (skill_dir): ${path.join(appDir, ".pinokio-skill")} (skill_state: ${state})\n- Output folder: ${path.join(t.dir, "me", "files", outputId)}`
    assert.deepEqual(Object.keys(a).sort(), ["code", "ok", "prompt"])
    assert.equal(a.prompt, requestLine(id))
    assert.equal(requestIn(app, id), `say hi\n\n${brainLines(app, `check, app_version: ${version}`, id)}\n`)
    assert.match(logLines(t.dir)[0], new RegExp(`\\| ${id} \\| claude in Plain \\| say hi$`))
    assert.equal(tree(t.dir), "me", "the instruction files are not written")

    fs.mkdirSync(path.join(t.api, "NoGit"))
    const noGit = path.join(t.api, "NoGit")
    await ask(t.brain, { app: "NoGit", prompt: "x" })
    const plainId = logLines(t.dir)[1].split(" | ")[1]
    assert.ok(requestIn(noGit, plainId).includes("(skill_state: none)\n"), "no version, so none is named")

    // files the page uploaded for this app are named in the request; with no words they are still a request
    const upload = path.join(noGit, ".pinokio-temp", "uploads", "t", "a.png")
    await ask(t.brain, { app: "NoGit", prompt: "", files: [upload] })
    const fileId = logLines(t.dir)[2].split(" | ")[1]
    assert.equal(requestIn(noGit, fileId), `Attached files:\n- ${upload}\n\n${brainLines(noGit, "none", fileId)}\n`)

    // anything else is refused and nothing is written
    const before = tree(path.join(noGit, ".pinokio-temp", "requests"))
    for (const files of [[path.join(noGit, "pinokio.js")], [path.join(noGit, ".pinokio-temp", "uploads")], [path.join(noGit, ".pinokio-temp", "uploads", "..", "..", "x")], [path.join(t.api, "Plain", ".pinokio-temp", "uploads", "t", "a.png")], [7]]) {
      const refused = await ask(t.brain, { app: "NoGit", prompt: "x", files })
      assert.deepEqual([refused.code, refused.ok], [400, false], JSON.stringify(files))
    }
    const emptyAsk = await ask(t.brain, { app: "NoGit", prompt: "", files: [] })
    assert.deepEqual([emptyAsk.code, emptyAsk.ok], [400, false], "an empty request is not an Ask")
    assert.equal(tree(path.join(noGit, ".pinokio-temp", "requests")), before)
    assert.equal(logLines(t.dir).length, 3)
  })
  await withHome({}, async (t) => {
    fs.mkdirSync(path.join(t.api, "Thing"), { recursive: true })
    for (const bad of ["../Thing", "..", ".", "a/b", "a\\b", "C:", "nope"]) {
      const a = await ask(t.brain, { app: bad })
      assert.deepEqual([bad, a.code, a.ok], [bad, 404, false])
    }
    assert.equal(fs.existsSync(t.dir), false, "nothing is written for a refused name")
  })
})

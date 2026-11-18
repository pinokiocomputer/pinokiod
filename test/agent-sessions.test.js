"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const Sessions = require("../server/lib/agent_sessions")

const withBrain = async (run) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-sessions-"))
  try {
    await run(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
const tree = (dir) => fs.readdirSync(dir).sort().join(" ")
const LINE = (file) => `My message is in ${file}. Read it and respond as if I had typed it here.`

test("the id is the start time and 8 random characters", () => {
  assert.equal(Sessions.newId(new Date(2026, 10, 7, 4, 5, 9)).slice(0, 16), "20261107-040509-")
  assert.match(Sessions.newId(), /^\d{8}-\d{6}-[a-f0-9]{8}$/)
  assert.equal(new Set(Array.from({ length: 50 }, () => Sessions.newId())).size, 50)
})

test("a session that starts in the brain has its folder in the brain's sessions", async () => {
  await withBrain(async (brain) => {
    const id = "20261117-140502-a1b2c3d4"
    const dir = path.join(brain, "sessions", id)
    const session = await Sessions.create(brain, {
      id,
      plugin: "/plugin/claude/pinokio.js",
      words: "say hi\n\nin two lines",
      attach: async (inputDir) => {
        fs.writeFileSync(path.join(inputDir, "a.png"), "x")
        return ["a.png"]
      }
    })
    assert.deepEqual(session, { dir, prompt: LINE(`sessions/${id}/request.md`) }, "the line names the file from the start folder, with /")
    assert.equal(tree(path.join(brain, "sessions")), id, "nothing is hidden in the brain")
    assert.equal(tree(dir), "info.json input request.md", "the output folder is named, not made")
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "info.json"), "utf8")), { id, type: "run", plugin: "/plugin/claude/pinokio.js", cwd: brain })
    assert.equal(fs.readFileSync(path.join(dir, "request.md"), "utf8"), [
      "say hi\n\nin two lines",
      `Attached files:\n- ${path.join(dir, "input", "a.png")}`,
      `Output folder: ${path.join(dir, "output")}\n`
    ].join("\n\n"))
  })
})

test("a session that starts in an app has its folder inside that app, hidden from the app's git", async () => {
  await withBrain(async (home) => {
    const app = path.join(home, "api", "Speech")
    fs.mkdirSync(app, { recursive: true })
    const id = "20261117-140502-a1b2c3d4"
    const dir = path.join(app, ".pinokio-sessions", id)
    const session = await Sessions.create(app, { id, plugin: "/plugin/codex/pinokio.js", app: "Speech", words: "say hi", lines: ["This app's skill (skill_dir): /somewhere"] })
    assert.deepEqual(session, { dir, prompt: LINE(`.pinokio-sessions/${id}/request.md`) })
    assert.equal(tree(app), ".pinokio-sessions", "nothing else is added to the app's folder")
    assert.equal(tree(path.join(app, ".pinokio-sessions")), `.gitignore ${id}`)
    assert.equal(fs.readFileSync(path.join(app, ".pinokio-sessions", ".gitignore"), "utf8"), "*\n")
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "info.json"), "utf8")), { id, type: "run", plugin: "/plugin/codex/pinokio.js", cwd: app, app: "Speech" })
    assert.equal(fs.readFileSync(path.join(dir, "request.md"), "utf8"), `say hi\n\nOutput folder: ${path.join(dir, "output")}\n\nThis app's skill (skill_dir): /somewhere\n`)

    // an existing .gitignore is never replaced
    fs.writeFileSync(path.join(app, ".pinokio-sessions", ".gitignore"), "mine\n")
    await Sessions.create(app, { id: "second", plugin: "/plugin/codex/pinokio.js", app: "Speech", words: "again" })
    assert.equal(fs.readFileSync(path.join(app, ".pinokio-sessions", ".gitignore"), "utf8"), "mine\n")
  })
})

test("a session needs words or files, and leaves nothing behind otherwise", async () => {
  await withBrain(async (brain) => {
    const base = { plugin: "/plugin/claude/pinokio.js" }
    // words only: no input folder, and no app in the facts
    const words = await Sessions.create(brain, { ...base, id: "a", words: "hello" })
    assert.equal(tree(words.dir), "info.json request.md")
    assert.equal("app" in JSON.parse(fs.readFileSync(path.join(words.dir, "info.json"), "utf8")), false)
    assert.equal(fs.readFileSync(path.join(words.dir, "request.md"), "utf8"), `hello\n\nOutput folder: ${path.join(words.dir, "output")}\n`)

    // files only is still a request
    const files = await Sessions.create(brain, { ...base, id: "b", words: "", attach: async (inputDir) => { fs.writeFileSync(path.join(inputDir, "a"), "x"); return ["a"] } })
    assert.ok(fs.readFileSync(path.join(files.dir, "request.md"), "utf8").startsWith("Attached files:\n- "))

    // no words and no files: not recorded
    assert.equal(await Sessions.create(brain, { ...base, id: "c", words: "" }), null)
    assert.equal(await Sessions.create(brain, { ...base, id: "d", words: "", attach: async () => [] }), null)
    // words with an upload that brought nothing: no input folder
    const none = await Sessions.create(brain, { ...base, id: "e", words: "x", attach: async () => [] })
    assert.equal(tree(none.dir), "info.json request.md")

    // a failed copy leaves no folder
    await assert.rejects(Sessions.create(brain, { ...base, id: "f", words: "x", attach: async () => { throw new Error("copy failed") } }), /copy failed/)
    assert.equal(tree(path.join(brain, "sessions")), "a b e")
  })
})

test("an id is used once: a folder that is already there is neither written into nor removed", async () => {
  await withBrain(async (brain) => {
    const base = { id: "20261117-140502-a1b2c3d4", plugin: "/plugin/claude/pinokio.js" }
    const first = await Sessions.create(brain, { ...base, words: "first" })
    fs.mkdirSync(path.join(first.dir, "output"))
    fs.writeFileSync(path.join(first.dir, "output", "made.txt"), "work")
    const before = fs.readFileSync(path.join(first.dir, "request.md"), "utf8")

    await assert.rejects(Sessions.create(brain, { ...base, words: "second" }), /could not be prepared/)
    await assert.rejects(Sessions.create(brain, { ...base, words: "x", attach: async () => { throw new Error("copy failed") } }), /could not be prepared/)
    await assert.rejects(Sessions.create(brain, { ...base, words: "" }), /could not be prepared/)
    assert.equal(fs.readFileSync(path.join(first.dir, "request.md"), "utf8"), before)
    assert.equal(fs.readFileSync(path.join(first.dir, "output", "made.txt"), "utf8"), "work")
  })
})

test("the log has one line per session: id, type, what happened, who, the words", async () => {
  await withBrain(async (brain) => {
    await Sessions.log(brain, { id: "20261117-140502-a1b2c3d4", plugin: "/plugin/claude/pinokio.js", words: `line one\n  line two ${"x".repeat(300)}` })
    await Sessions.log(brain, { id: "20261117-140503-bbbbbbbb", plugin: "/plugin/codex/pinokio.js", app: "Speech", words: "say hi | loudly" })
    await Sessions.log(brain, { id: "20261117-140504-cccccccc", plugin: "/plugin/codex/pinokio.js", words: "" })
    const lines = fs.readFileSync(path.join(brain, "log.md"), "utf8").split("\n")
    assert.equal(lines.length, 4)
    const first = lines[0].split(" | ")
    assert.deepEqual(first.slice(0, 4), ["- 20261117-140502-a1b2c3d4", "run", "started", "/plugin/claude/pinokio.js"])
    assert.ok(first[4].startsWith("line one line two x"))
    assert.equal(first[4].length, 201)
    assert.ok(first[4].endsWith("…"))
    assert.equal(lines[1], "- 20261117-140503-bbbbbbbb | run | started | /plugin/codex/pinokio.js in Speech | say hi | loudly")
    assert.equal(lines[2], "- 20261117-140504-cccccccc | run | started | /plugin/codex/pinokio.js |", "files only: no words")
  })
})

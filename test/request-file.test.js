"use strict"

// spec/requirements/request-files.md
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const RequestFile = require("../kernel/request_file")

const withFolder = async (run) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-request-file-"))
  try {
    await run(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
const LINE = (file) => `My message is in ${file}. Read it and respond as if I had typed it here.`

test("the request line is one line that names the file", () => {
  assert.equal(RequestFile.line("SPEC.md"), LINE("SPEC.md"))
  assert.equal(/[\r\n]/.test(RequestFile.line(".pinokio-temp/requests/20261117-aaaaaaaa.md")), false)
})

test("an Ask's request is saved in the folder the agent starts in, lines intact", async () => {
  await withFolder(async (dir) => {
    const line = await RequestFile.save(dir, "20261117-aaaaaaaa", "one\n\ntwo\n- three")
    assert.equal(line, LINE(".pinokio-temp/requests/20261117-aaaaaaaa.md"), "the path uses / on every system")
    assert.equal(fs.readFileSync(path.join(dir, ".pinokio-temp", "requests", "20261117-aaaaaaaa.md"), "utf8"), "one\n\ntwo\n- three\n")
    await RequestFile.save(dir, "20261117-bbbbbbbb", "another")
    assert.equal(fs.readdirSync(path.join(dir, ".pinokio-temp", "requests")).length, 2, "an earlier request is kept")
  })
})

test("a new folder's request line points to the SPEC.md that holds the words", async () => {
  await withFolder(async (dir) => {
    assert.equal(await RequestFile.forSpec(dir, "build a thing"), null, "no SPEC.md")
    fs.writeFileSync(path.join(dir, "SPEC.md"), "build a thing\nwith two lines\n")
    assert.equal(await RequestFile.forSpec(dir, "  build a thing\nwith two lines "), LINE("SPEC.md"))
    assert.equal(await RequestFile.forSpec(dir, "something else"), null, "SPEC.md holds other words")
    assert.equal(await RequestFile.forSpec(dir, ""), null, "no words")
  })
})

test("a start address carries the request line in place of the words", async () => {
  await withFolder(async (dir) => {
    const words = "make a radio\n\nwith a queue & a 100% volume knob"
    const address = `/p/radio/dev?plugin=/plugin/codex/pinokio.js&prompt=${encodeURIComponent(words)}`
    assert.equal(await RequestFile.pointAddressToSpec(address, dir), address, "left alone without SPEC.md")
    fs.writeFileSync(path.join(dir, "SPEC.md"), `${words}\n`)
    const pointed = new URL(await RequestFile.pointAddressToSpec(address, dir), "http://x")
    assert.equal(pointed.pathname, "/p/radio/dev")
    assert.equal(pointed.searchParams.get("plugin"), "/plugin/codex/pinokio.js")
    assert.equal(pointed.searchParams.get("prompt"), LINE("SPEC.md"))
    for (const same of ["/p/radio/dev", "/p/radio/dev?plugin=/plugin/codex/pinokio.js&prompt=", undefined, ""]) {
      assert.equal(await RequestFile.pointAddressToSpec(same, dir), same)
    }
  })
})

test("creating an app hands back an address that carries the request line", async () => {
  const Proto = require("../kernel/prototype")
  await withFolder(async (home) => {
    // a creation script that does what the real ones do with the words:
    // save them as SPEC.md and put them in the address
    const script = path.join(home, "prototype", "system", "default", "new", "index.js")
    fs.mkdirSync(path.dirname(script), { recursive: true })
    fs.writeFileSync(script, `
      const fs = require("fs"), path = require("path")
      module.exports = async (req) => {
        fs.mkdirSync(req.cwd, { recursive: true })
        if (req.input.aiPrompt) fs.writeFileSync(path.resolve(req.cwd, "SPEC.md"), req.input.aiPrompt + "\\n")
        return { success: "/p/" + req.input.name + "/dev?plugin=/plugin/" + req.input.tool + "/pinokio.js&prompt=" + encodeURIComponent(req.input.aiPrompt) }
      }`)
    const kernel = { path: (...parts) => path.resolve(home, ...parts), require: async (file) => require(file) }
    const log = console.log
    console.log = () => {}
    let made
    let bare
    try {
      made = await new Proto(kernel).create({ cwd: path.join(home, "api"), params: { name: "radio", projectType: "default", startType: "new", aiPrompt: "make a radio\nwith a queue", tool: "codex" } }, () => {})
      bare = await new Proto(kernel).create({ cwd: path.join(home, "api"), params: { name: "empty", projectType: "default", startType: "new", aiPrompt: "", tool: "codex" } }, () => {})
    } finally {
      console.log = log
    }
    const address = new URL(made.success, "http://x")
    assert.equal(address.pathname, "/p/radio/dev")
    assert.equal(address.searchParams.get("prompt"), LINE("SPEC.md"))
    assert.equal(fs.readFileSync(path.join(home, "api", "radio", "SPEC.md"), "utf8"), "make a radio\nwith a queue\n")
    assert.equal(new URL(bare.success, "http://x").searchParams.get("prompt"), "", "no words, nothing to point to")
  })
})

"use strict"

// The files an agent made for a session, as a page reads them: only that
// session's output folder, nothing outside it, and markdown made safe.

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("fs")
const os = require("os")
const path = require("path")
const http = require("http")
const express = require("express")
const SessionFiles = require("../server/lib/session_files")

const ID = "20261118-211145-a46df201"

// A Pinokio home with one session in the brain and one in an app, and the
// addresses served from it.
const withHome = async (run) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-session-files-")))
  const brain = path.join(home, "brain")
  const appDir = path.join(home, "api", "Speech")
  const brainOut = path.join(brain, "sessions", ID, "output")
  const appOut = path.join(appDir, ".pinokio-sessions", ID, "output")
  fs.mkdirSync(brainOut, { recursive: true })
  fs.mkdirSync(appOut, { recursive: true })
  fs.writeFileSync(path.join(home, "secret.txt"), "not for a page")
  fs.writeFileSync(path.join(brain, "sessions", ID, "request.md"), "the request")
  const app = express()
  SessionFiles.registerSessionFiles(app, { kernel: { homedir: home } })
  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const address = (tail, cwd, more = {}) => `${base}/pinokio/session-files${tail}?${new URLSearchParams({ cwd, session: ID, ...more })}`
  try {
    await run({ home, brain, appDir, brainOut, appOut, address })
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(home, { recursive: true, force: true })
  }
}
const write = (dir, relative, text) => {
  const file = path.join(dir, ...relative.split("/"))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

test("a session's output folder is in the brain's sessions or in the app's own folder", () => {
  const home = path.resolve("/home/pinokio")
  assert.equal(SessionFiles.outputDir(home, path.join(home, "brain"), ID), path.join(home, "brain", "sessions", ID, "output"))
  assert.equal(SessionFiles.outputDir(home, `${path.join(home, "brain")}${path.sep}`, ID), path.join(home, "brain", "sessions", ID, "output"), "a trailing separator is the same folder")
  assert.equal(SessionFiles.outputDir(home, path.join(home, "api", "Speech"), ID), path.join(home, "api", "Speech", ".pinokio-sessions", ID, "output"))
})

test("no other folder has session files", () => {
  const home = path.resolve("/home/pinokio")
  const refused = (cwd, id, status) => assert.throws(() => SessionFiles.outputDir(home, cwd, id), (error) => error.status === status)
  refused(home, ID, 404)
  refused(path.join(home, "api"), ID, 404)
  refused(path.join(home, "api", "Speech", "app"), ID, 404)
  refused(path.join(home, "workspaces", "notes"), ID, 404)
  refused(path.join(home, "brain", "..", ".."), ID, 404)
  refused(path.resolve("/somewhere/else"), ID, 404)
  refused("brain", ID, 400)
  refused("", ID, 400)
  refused(path.join(home, "brain"), "../../etc", 400)
  refused(path.join(home, "brain"), "20261118-211145-a46df201/..", 400)
  refused(path.join(home, "brain"), undefined, 400)
})

test("a session that made nothing has an empty list", async () => {
  await withHome(async ({ brain, address }) => {
    const body = await fetch(address("", brain)).then((response) => response.json())
    assert.deepEqual(body, { ok: true, files: [], more: false })
    // a session whose folder was never made (an empty request) is the same
    const none = await fetch(address("", brain, { session: "20200101-000000-00000000" })).then((response) => response.json())
    assert.deepEqual(none, { ok: true, files: [], more: false })
  })
})

test("every file in the output folder is listed by its path, folders included", async () => {
  await withHome(async ({ brain, brainOut, appDir, appOut, address }) => {
    write(brainOut, "report/README.md", "# hi")
    write(brainOut, "report/assets/b10.png", "png")
    write(brainOut, "report/assets/b2.png", "png")
    write(brainOut, "summary.txt", "12345")
    write(appOut, "voice.wav", "wav")
    const body = await fetch(address("", brain)).then((response) => response.json())
    assert.deepEqual(body.files.map((file) => file.path), ["report/assets/b2.png", "report/assets/b10.png", "report/README.md", "summary.txt"])
    assert.equal(body.files[3].size, 5)
    assert.equal(typeof body.files[3].modified, "number")
    const inApp = await fetch(address("", appDir)).then((response) => response.json())
    assert.deepEqual(inApp.files.map((file) => file.path), ["voice.wav"], "an app's session lists its own folder only")
  })
})

test("a link out of the output folder is neither listed nor served", async (t) => {
  await withHome(async ({ home, brain, brainOut, address }) => {
    write(brainOut, "real.txt", "real")
    try {
      fs.symlinkSync(path.join(home, "secret.txt"), path.join(brainOut, "link.txt"))
      fs.symlinkSync(home, path.join(brainOut, "up"))
    } catch (error) {
      t.skip("links cannot be made here")
      return
    }
    const body = await fetch(address("", brain)).then((response) => response.json())
    assert.deepEqual(body.files.map((file) => file.path), ["real.txt"])
    assert.equal((await fetch(address("/file/link.txt", brain))).status, 404)
    assert.equal((await fetch(address("/file/up/secret.txt", brain))).status, 404)
  })
})

test("a file is served as itself, can be saved, and nothing outside the folder is", async () => {
  await withHome(async ({ brain, brainOut, address }) => {
    write(brainOut, "report/notes one.txt", "hello there")
    const shown = await fetch(address("/file/report/notes%20one.txt", brain))
    assert.equal(shown.status, 200)
    assert.equal(await shown.text(), "hello there")
    assert.match(shown.headers.get("content-type"), /^text\/plain/)
    assert.match(shown.headers.get("content-security-policy"), /^sandbox;/, "opened by itself, a file an agent made runs nothing")
    assert.equal(shown.headers.get("x-content-type-options"), "nosniff")
    assert.equal(shown.headers.get("content-disposition"), null, "shown in place")
    const saved = await fetch(address("/file/report/notes%20one.txt", brain, { download: "1" }))
    assert.match(saved.headers.get("content-disposition"), /^attachment; filename="notes one.txt"/)
    const part = await fetch(address("/file/report/notes%20one.txt", brain), { headers: { Range: "bytes=0-4" } })
    assert.equal(part.status, 206, "a video can be read in pieces")
    assert.equal(await part.text(), "hello")

    for (const escape of ["/file/..%2F..%2Frequest.md", "/file/%2E%2E/request.md", "/file/report/..%2F..%2F..%2Frequest.md", "/file/..%5C..%5Crequest.md"]) {
      const response = await fetch(address(escape, brain))
      assert.ok([400, 404].includes(response.status), `${escape} is refused (${response.status})`)
      assert.notEqual(await response.text(), "the request")
    }
    assert.equal((await fetch(address("/file/missing.txt", brain))).status, 404)
    assert.equal((await fetch(address("/file/report", brain))).status, 404, "a folder is not a file")
  })
})

test("a file in a hidden folder of the session is served", async () => {
  await withHome(async ({ appDir, appOut, address }) => {
    write(appOut, ".cache/a.txt", "x")
    const response = await fetch(address("/file/.cache/a.txt", appDir))
    assert.equal(response.status, 200)
    assert.equal(await response.text(), "x")
  })
})

test("a link in a file leads to another file of the session, or nowhere", () => {
  const at = (href) => SessionFiles.linkedPath("report/README.md", href)
  assert.equal(at("assets/pic.png"), "report/assets/pic.png")
  assert.equal(at("./assets/pic%20one.png?raw=1#top"), "report/assets/pic one.png")
  assert.equal(at("../summary.wav"), "summary.wav")
  assert.equal(at("/summary.wav"), "summary.wav", "from the top of the output folder")
  assert.equal(at("../../outside.txt"), null, "it never climbs out")
  assert.equal(at("#section"), null)
  assert.equal(at("https://example.com/a.png"), null)
  assert.equal(at("//example.com/a.png"), null)
  assert.equal(at("javascript:alert(1)"), null)
  assert.equal(at("data:text/html,x"), null)
  assert.equal(at("%E0%A4%A"), null, "an address that cannot be read")
  assert.equal(at(""), null)
})

test("markdown becomes a page with nothing of the file's own HTML in it", () => {
  const cwd = "/home/pinokio/brain"
  const html = SessionFiles.renderMarkdown([
    "# Title",
    "",
    "<script>alert(1)</script>",
    "",
    "Text <img src=x onerror=alert(2)> and <b onclick=\"alert(3)\">bold</b>.",
    "",
    "![The picture](assets/pic%20one.png)",
    "![Remote](https://example.com/track.png)",
    "![Bad](javascript:alert(4))",
    "",
    "[other file](notes/prompt.txt) [site](https://example.com/?a=1&b=\"2\") [bad](javascript:alert(5)) [worse](JaVaScRiPt:alert(6)) [data](data:text/html,<script>alert(7)</script>) [climb](../../../etc/passwd)"
  ].join("\n"), { from: "report/README.md", cwd, id: ID })
  assert.match(html, /<h1>Title<\/h1>/)
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /onerror|onclick/i)
  assert.doesNotMatch(html, /href="(?!#"|https?:\/\/)/i, "a link is a web address or a file of the session, nothing else")
  assert.doesNotMatch(html, /src="(?!\/pinokio\/session-files\/file\/)/i, "a picture is a file of the session, nothing else")
  assert.match(html, /<a href="#" data-session-file="report\/notes\/prompt.txt">other file<\/a>/)
  assert.match(html, /<a href="https:\/\/example.com\/\?a=1&amp;b=%222%22" target="_blank" rel="noopener noreferrer">site<\/a>|<a href="https:\/\/example.com\/\?a=1&amp;b=&quot;2&quot;" target="_blank" rel="noopener noreferrer">site<\/a>/)
  assert.match(html, /<a href="https:\/\/example.com\/track.png" target="_blank" rel="noopener noreferrer">Remote<\/a>/, "a picture from another site is a link, not loaded")
  const picture = /<img src="([^"]+)" alt="The picture"/.exec(html)
  assert.ok(picture, "the session's own picture is shown")
  const address = new URL(picture[1].replace(/&amp;/g, "&"), "http://x")
  assert.equal(decodeURIComponent(address.pathname), "/pinokio/session-files/file/report/assets/pic one.png")
  assert.equal(address.searchParams.get("cwd"), cwd)
  assert.equal(address.searchParams.get("session"), ID)
  for (const word of ["bad", "worse", "data", "climb"]) {
    assert.doesNotMatch(html, new RegExp(`<a[^>]*>${word}</a>`), `"${word}" is plain words`)
    assert.match(html, new RegExp(word))
  }
})

test("a markdown file is served as that page", async () => {
  await withHome(async ({ brain, brainOut, address }) => {
    write(brainOut, "report/README.md", "# Hello\n\n![p](assets/p.png)\n\n<script>bad()</script>\n")
    write(brainOut, "report/assets/p.png", "png")
    const body = await fetch(address("/markdown/report/README.md", brain)).then((response) => response.json())
    assert.equal(body.ok, true)
    assert.match(body.html, /<h1>Hello<\/h1>/)
    assert.doesNotMatch(body.html, /<script/)
    const src = /<img src="([^"]+)"/.exec(body.html)[1].replace(/&amp;/g, "&")
    const picture = await fetch(new URL(src, address("", brain)))
    assert.equal(picture.status, 200, "the page's picture is found at the address it was given")
    assert.equal(await picture.text(), "png")
    assert.equal((await fetch(address("/markdown/report/none.md", brain))).status, 404)
  })
})

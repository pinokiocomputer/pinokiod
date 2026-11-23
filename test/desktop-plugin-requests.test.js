// The Cursor and VS Code plugins hand the request to the app by the app's own
// way in: Cursor's prompt link, VS Code's `code chat` (or its link, when the
// command is nowhere on the machine).
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")

const cursor = require("../system/plugin/cursor/pinokio")
const vscode = require("../system/plugin/vscode/pinokio")
const URI = require("../kernel/api/uri")
const { execFileSync } = require("node:child_process")
const Shell = require("../kernel/shell")

const LINE = "My message is in .pinokio-sessions/s1/request.md. Read it and respond as if I had typed it here."

test("Cursor: the folder is opened, then the request goes in by Cursor's prompt link", () => {
  const [open, link, missing] = cursor.run
  assert.equal(open.method, "exec")
  assert.equal(open.params.message, "cursor .")
  assert.equal(open.params.path, "{{args.cwd}}")

  assert.equal(link.method, "uri.open")
  assert.equal(link.when, "{{which('cursor') && args.prompt}}", "only with a request, and only when Cursor is there")
  assert.deepEqual(link.params, { uri: "cursor://anysphere.cursor-deeplink/prompt", params: { text: "{{args.prompt}}" } })
  // the address Pinokio opens for it, with the text made safe for an address
  const address = new URI().build({ uri: link.params.uri, params: { text: `${LINE} a&b "c" d+e` } })
  const parsed = new URL(address)
  assert.equal(`${parsed.protocol}//${parsed.host}${parsed.pathname}`, "cursor://anysphere.cursor-deeplink/prompt")
  assert.equal(parsed.searchParams.get("text"), `${LINE} a&b "c" d+e`)
  assert.ok(!address.includes(" "))

  assert.equal(missing.method, "notify")
  assert.equal(missing.when, "{{!which('cursor')}}")
})

const steps = (kernel, args) => vscode.run(kernel, {}, { args })
// a machine with `code` on the PATH, and one where it is nowhere
const onPath = (platform = "linux") => ({ platform, which: () => "/opt/bin/code" })
const nowhere = { platform: "linux", which: () => null }
const realExists = fs.existsSync
const withoutInstall = (t) => {
  fs.existsSync = (file) => (/code(\.cmd)?$/.test(String(file)) ? false : realExists(file))
  t.after(() => { fs.existsSync = realExists })
}

test("VS Code: `code` is found on the PATH, or where VS Code installs it", (t) => {
  assert.equal(vscode.launch_type, "desktop", "its steps are built in code, so its kind is said outright")
  assert.equal(steps(onPath(), { cwd: "/w" })[0].params.message._[0], "/opt/bin/code")

  const inApp = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
  fs.existsSync = (file) => file === inApp || (!/code(\.cmd)?$/.test(String(file)) && realExists(file))
  t.after(() => { fs.existsSync = realExists })
  const [open] = steps({ platform: "darwin", which: () => null }, { cwd: "/w" })
  assert.equal(open.method, "shell.run")
  assert.equal(open.params.message._[0], inApp)
  // a `which` that throws is the same as not found
  assert.equal(steps({ platform: "darwin", which: () => { throw new Error("no") } }, { cwd: "/w" })[0].params.message._[0], inApp)
})

test("VS Code: without a request the folder is opened; with one, `code chat` gets it", () => {
  const [plain, wait] = steps(onPath(), { cwd: "/w" })
  assert.deepEqual(plain, { method: "shell.run", params: { conda: { skip: true }, message: { _: ["/opt/bin/code", "."] }, path: "/w" } })
  assert.equal(wait.method, "process.wait")

  const [chat] = steps(onPath(), { cwd: "/w", prompt: LINE })
  assert.deepEqual(chat.params.message, { _: ["/opt/bin/code", "chat", LINE] })
  assert.equal(Object.prototype.hasOwnProperty.call(chat.params, "input"), false, "it takes no typing: it is not a terminal tool")
})

test("VS Code: with `code` nowhere, VS Code's own links are opened instead", (t) => {
  withoutInstall(t)
  const [withRequest, wait] = steps(nowhere, { cwd: "/home/me/my app", prompt: LINE })
  assert.equal(withRequest.method, "uri.open")
  assert.deepEqual(withRequest.params, { uri: "vscode://agents/new", params: { prompt: LINE, workspace: "file:///home/me/my%20app" } })
  const address = new URL(new URI().build(withRequest.params))
  assert.equal(address.searchParams.get("prompt"), LINE)
  assert.equal(address.searchParams.get("workspace"), "file:///home/me/my%20app")
  assert.equal(wait.method, "process.wait")

  const [folder] = steps(nowhere, { cwd: "/home/me/my app" })
  assert.deepEqual(folder, { method: "uri.open", params: { uri: "vscode://file/home/me/my%20app" } })
})

// the command line Pinokio makes of the step's words, for a shell
const commandLine = (message, shell) => Shell.prototype.buildStructuredMessage.call(Object.assign(Object.create(Shell.prototype), { shell }), message, shell)

test("VS Code: the request reaches `code chat` whole, and nothing in it is run", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-code-chat-"))
  try {
    // a stand-in `code`, in a folder with a space in its name, that writes down what it was given
    const bin = path.join(dir, "my bin")
    fs.mkdirSync(bin)
    const out = path.join(dir, "out.txt")
    fs.writeFileSync(path.join(bin, "code"), `#!/bin/sh\nfor arg in "$@"; do printf "%s\\n--\\n" "$arg" >> "${out}"; done\n`, { mode: 0o755 })
    const request = `${LINE} "quoted" 'single' $(touch ${path.join(dir, "ran")}) \`touch ${path.join(dir, "ran2")}\` $HOME ; echo hi`
    const [chat] = steps({ platform: process.platform, which: () => path.join(bin, "code") }, { cwd: dir, prompt: request })
    execFileSync("bash", ["-c", commandLine(chat.params.message, "bash")], { cwd: dir })
    assert.equal(fs.readFileSync(out, "utf8"), `chat\n--\n${request}\n--\n`)
    assert.equal(fs.existsSync(path.join(dir, "ran")), false)
    assert.equal(fs.existsSync(path.join(dir, "ran2")), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("VS Code: on Windows the request's quotes, percent signs and ampersands are escaped for cmd", () => {
  const [chat] = steps({ platform: "win32", which: () => "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd" }, { cwd: "C:\\w", prompt: 'say "hi" & calc %PATH%' })
  const line = commandLine(chat.params.message, "cmd.exe")
  assert.ok(line.includes('say ^"hi^" ^& calc ^%PATH^%'), line)
})

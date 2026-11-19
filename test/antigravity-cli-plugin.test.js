const assert = require("node:assert/strict")
const fsp = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const Template = require("jimini")

const antigravityCli = require("../system/plugin/antigravity-cli/pinokio")
const antigravityCliAuto = require("../system/plugin/antigravity-cli-auto/pinokio")
const antigravityCommon = require("../system/plugin/antigravity-cli/common")
const antigravityInstaller = require("../system/plugin/antigravity-cli/install")

function createKernel(root, platform = "darwin") {
  return {
    platform,
    path: (...parts) => path.join(root, ...parts),
    exists: (...parts) => fsp.access(path.join(root, ...parts)).then(() => true, () => false),
  }
}

test("Antigravity CLI plugins expose managed lifecycle actions", () => {
  assert.equal(typeof antigravityCli.install, "function")
  assert.equal(typeof antigravityCli.update, "function")
  assert.equal(typeof antigravityCli.uninstall, "function")
  assert.equal(typeof antigravityCli.installed, "function")
  assert.equal(typeof antigravityCli.run, "function")

  assert.equal(typeof antigravityCliAuto.installed, "function")
  for (const action of ["install", "update", "uninstall", "run"]) {
    assert.ok(Array.isArray(antigravityCliAuto[action]) && antigravityCliAuto[action].length > 0)
  }
})

test("Antigravity CLI Auto uses the official installers and manages only its own files", async () => {
  const root = path.join(os.tmpdir(), "pinokio-antigravity-O'Brien")
  const template = new Template()
  await template.init({})
  const runtime = path.join(root, "plugin", "antigravity-cli-auto", "runtime")
  for (const platform of ["darwin", "linux", "win32"]) {
    const context = { platform, kernel: createKernel(root, platform) }
    const windows = platform === "win32"
    const executable = path.join(runtime, windows ? "agy.exe" : "agy")
    const install = antigravityCliAuto.install.filter((step) => template.render(step.when, context))
    assert.equal(install.length, 1)
    assert.equal(install[0].method, "shell.run")
    const params = template.render(install[0].params, context)
    const installer = params.message._.at(-1)
    assert.equal(params.path, runtime)
    assert.deepEqual(params.env, windows ? { LOCALAPPDATA: runtime } : { HOME: runtime, ZDOTDIR: runtime })
    if (windows) {
      assert.ok(installer.includes("https://antigravity.google/cli/install.ps1"))
      assert.ok(installer.includes("'--skip-path' '--skip-aliases'"))
    } else {
      assert.ok(installer.includes('https://antigravity.google/cli/install.sh | bash -s -- --dir "$PWD"'))
    }
    assert.deepEqual(template.render(antigravityCliAuto.update[0].params.message, context), { _: [executable, "update"] })
    assert.deepEqual(template.render(antigravityCliAuto.uninstall, context), [
      { method: "fs.rm", params: { path: runtime } },
    ])
  }
})

test("Antigravity CLI install and update call the bundled installer internally", async () => {
  const root = path.join(os.tmpdir(), "pinokio-antigravity-test")
  const kernel = createKernel(root)
  const calls = []
  const originalInstall = antigravityInstaller.install
  antigravityInstaller.install = async (options) => {
    calls.push(options)
  }

  try {
    const install = await antigravityCli.install(kernel, {})
    const update = await antigravityCli.update(kernel, {})

    assert.deepEqual(calls, [{
      installDir: path.join(root, "bin"),
      managedDir: path.join(root, "bin", "antigravity-cli"),
    }, {
      installDir: path.join(root, "bin"),
      managedDir: path.join(root, "bin", "antigravity-cli"),
    }])

    for (const steps of [install, update]) {
      assert.equal(steps.length, 1)
      assert.equal(steps[0].method, "notify")
      assert.equal(steps[0].params.type, "success")
    }
  } finally {
    antigravityInstaller.install = originalInstall
  }
})

test("Antigravity CLI installer script downloads and verifies official release assets", () => {
  const source = require("node:fs").readFileSync(antigravityCommon.installerPath(), "utf8")

  assert.match(source, /api\.github\.com\/repos\/google-antigravity\/antigravity-cli\/releases\/latest/)
  assert.match(source, /assetNameForPlatform/)
  assert.match(source, /agy_cli_mac_.*\.tar\.gz/)
  assert.match(source, /agy_cli_linux_.*\.tar\.gz/)
  assert.match(source, /agy_cli_windows_.*\.zip/)
  assert.match(source, /asset\.digest/)
  assert.match(source, /install\.json/)
  assert.doesNotMatch(source, /profile|bashrc|zshrc/)
  assert.doesNotMatch(source, /antigravity-cli-auto-updater/)
})

test("Antigravity CLI uninstall removes only the managed binary and staging directory", () => {
  const root = path.join(os.tmpdir(), "pinokio-antigravity-test")
  const kernel = createKernel(root)
  const step = antigravityCli.uninstall(kernel, {})[0]

  assert.equal(step.method, "shell.run")
  assert.equal(step.params.path, path.join(root, "bin"))
  assert.match(step.params.message, new RegExp(`rm -f '${path.join(root, "bin", "agy")}'`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(step.params.message, new RegExp(`rm -rf '${path.join(root, "bin", "antigravity-cli")}'`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.doesNotMatch(step.params.message, new RegExp(`rm -rf '${path.join(root, "bin")}'`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.equal(Object.prototype.hasOwnProperty.call(step.params, "input"), false)
})

test("Antigravity CLI run uses the Pinokio-managed binary path", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pinokio-antigravity-run-"))
  try {
    const kernel = createKernel(root)
    const bin = antigravityCommon.binaryPath(kernel, "darwin")
    await fsp.mkdir(path.dirname(bin), { recursive: true })
    await fsp.writeFile(bin, "")

    const steps = antigravityCli.run(kernel, {}, {
      args: { cwd: "/tmp/workspace", prompt: "build this" },
      input: {},
    })

    assert.equal(steps.length, 1)
    assert.equal(steps[0].method, "shell.run")
    assert.deepEqual(steps[0].params.message, {
      _: [bin, "--prompt-interactive", "build this"]
    })
    assert.equal(steps[0].params.path, "/tmp/workspace")
    assert.equal(steps[0].params.conda.skip, true)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test("Antigravity CLI installed checks the Pinokio-managed agy binary", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pinokio-antigravity-installed-"))
  try {
    const kernel = createKernel(root)
    const bin = antigravityCommon.binaryPath(kernel, "darwin")

    assert.equal(antigravityCli.installed(kernel, {}), false)

    await fsp.mkdir(path.dirname(bin), { recursive: true })
    await fsp.writeFile(bin, "")

    assert.equal(antigravityCli.installed(kernel, {}), true)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test("Antigravity CLI Auto adds the current permission-skip flag", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pinokio-antigravity-auto-"))
  try {
    const kernel = createKernel(root)
    const shared = antigravityCommon.binaryPath(kernel, "darwin")
    await fsp.mkdir(path.dirname(shared), { recursive: true })
    await fsp.writeFile(shared, "")
    assert.equal(await antigravityCliAuto.installed(kernel), false)
    const runtime = path.join(root, "plugin", "antigravity-cli-auto", "runtime")
    await fsp.mkdir(runtime, { recursive: true })
    await fsp.writeFile(path.join(runtime, "agy"), "")
    assert.equal(await antigravityCliAuto.installed(kernel), true)

    const template = new Template()
    await template.init({})
    const [step] = antigravityCliAuto.run
    assert.equal(step.method, "shell.run")
    for (const platform of ["darwin", "win32"]) {
      const context = { platform, kernel, args: {}, input: { prompt: "build this" } }
      const params = template.render(step.params, context)
      assert.deepEqual(params.message, {
        _: [path.join(runtime, platform === "win32" ? "agy.exe" : "agy"), "--dangerously-skip-permissions"],
        "prompt-interactive": "build this",
      })
      assert.equal(params.path, path.join(root, "home"))
      assert.equal(params.input, true)
    }
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test("both Antigravity CLI plugins have a job: the one-off command, with the request and the folder", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pinokio-antigravity-job-"))
  try {
    const kernel = createKernel(root)
    const args = { cwd: "/tmp/workspace", prompt: "My message is in jobs/j1/request.md." }

    const [plain] = antigravityCli.job(kernel, {}, { args, input: {} })
    assert.equal(plain.method, "shell.run")
    assert.deepEqual(plain.params.message, {
      _: [antigravityCommon.binaryPath(kernel, "darwin"), "--dangerously-skip-permissions"],
      print: args.prompt,
    })
    assert.equal(plain.params.path, "/tmp/workspace")
    assert.equal("input" in plain.params, false, "nobody is there to type")

    const template = new Template()
    await template.init({})
    assert.equal(antigravityCliAuto.job.length, 1)
    const [step] = antigravityCliAuto.job
    for (const platform of ["darwin", "win32"]) {
      const params = template.render(step.params, { platform, kernel, args, input: {} })
      assert.deepEqual(params.message, {
        _: [path.join(root, "plugin", "antigravity-cli-auto", "runtime", platform === "win32" ? "agy.exe" : "agy"), "--dangerously-skip-permissions"],
        print: args.prompt,
      })
      assert.equal(params.path, "/tmp/workspace")
      assert.equal("input" in params, false)
    }
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test("Antigravity CLI run asks for Pinokio install when managed binary is missing", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pinokio-antigravity-missing-"))
  try {
    const kernel = createKernel(root)
    const steps = antigravityCli.run(kernel, {}, {
      args: { cwd: "/tmp/workspace" },
      input: {},
    })

    assert.equal(steps[0].method, "notify")
    assert.match(steps[0].params.html, /Open the plugin page/)
    assert.equal(steps[0].params.href, "/plugin?path=%2Fpinokio%2Frun%2Fplugin%2Fantigravity-cli%2Fpinokio.js&next=install")
    assert.equal(steps[0].params.target, "_parent")
    assert.equal(steps[0].params.type, "warning")
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test("Antigravity CLI uses kernel.platform for Windows binary paths", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pinokio-antigravity-win-"))
  try {
    const kernel = createKernel(root, "win32")
    const bin = antigravityCommon.binaryPath(kernel, "win32")
    await fsp.mkdir(path.dirname(bin), { recursive: true })
    await fsp.writeFile(bin, "")

    assert.equal(bin, path.join(root, "bin", "agy.exe"))
    assert.equal(antigravityCli.installed(kernel, {}), true)

    const uninstall = antigravityCli.uninstall(kernel, {})[0]
    assert.equal(uninstall.params.shell, "powershell")
    assert.match(uninstall.params.message, /agy\.exe/)

    const run = antigravityCli.run(kernel, {}, {
      args: { cwd: "C:\\workspace" },
      input: {},
    })
    assert.deepEqual(run[0].params.message, { _: [bin] })
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

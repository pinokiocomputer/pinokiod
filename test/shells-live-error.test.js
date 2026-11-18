const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')

async function runWithFakeShell ({ platform = 'win32', chunks, response, waitForBreak = false, on, extraParams = {}, api = {} }) {
  class FakeShell {
    constructor () {
      this.id = 'fake-shell'
      this.monitor = ''
      this.breakResolver = null
      this.resolved = undefined
    }

    stripAnsi (value) {
      return value
    }

    kill (message) {
      this.resolved = message || response
      if (this.breakResolver) {
        this.breakResolver(this.resolved)
      }
    }

    continue (message) {
      this.resolved = message || response
      if (this.breakResolver) {
        this.breakResolver(this.resolved)
      }
    }

    async start (_params, onstream) {
      let breakPromise = null
      if (waitForBreak) {
        breakPromise = new Promise((resolve) => {
          this.breakResolver = resolve
        })
      }
      for (const chunk of chunks) {
        await onstream({ raw: chunk })
        if (this.resolved !== undefined) {
          return this.resolved
        }
      }
      if (waitForBreak) {
        return await breakPromise
      }
      return response
    }
  }

  const shellsModulePath = require.resolve('../kernel/shells')
  delete require.cache[shellsModulePath]

  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === './shell' && parent && /kernel[\\/]shells\.js$/.test(parent.filename)) {
      return FakeShell
    }
    return originalLoad.apply(this, arguments)
  }

  try {
    const Shells = require('../kernel/shells')
    const kernel = {
      platform,
      homedir: '/tmp/pinokio-home',
      bracketedPasteSupport: { 'cmd.exe': true },
      bin: { envs: (env) => env || {} },
      api: {
        resolvePath: (_cwd, execPath) => execPath,
        running: {},
        ...api
      },
      which: () => null
    }
    const output = []
    const shells = new Shells(kernel)
    const runParams = { message: 'python wgp.py', ...extraParams }
    if (on !== undefined) {
      runParams.on = on
    }
    const result = await shells.run(runParams, { cwd: '/tmp/app' }, (stream) => {
      output.push(stream.raw || '')
    })

    return { output, result }
  } finally {
    Module._load = originalLoad
    delete require.cache[shellsModulePath]
  }
}

test('shell.run promotes a live break match to an error when the final response loses it', async () => {
  const { output, result } = await runWithFakeShell({
    chunks: [
      "Traceback (most recent call last):\r\n",
      "ModuleNotFoundError: No module named 'torch'\r\n"
    ],
    response: "(env) (base) C:\\pinokio\\api\\wan2gp-amd.git\\app>"
  })

  assert.equal(output.some((chunk) => chunk.includes('# input.event')), true)
  assert.deepEqual(result.event[0], 'Error:')
  assert.deepEqual(result.error, ['Error:'])
})

test('shell.run promotes a live argparse error to an error when the final response loses it', async () => {
  const { output, result } = await runWithFakeShell({
    platform: 'darwin',
    chunks: [
      "usage: x-voice_infer-gradio [-h] [--port PORT] [--host HOST]\n",
      "x-voice_infer-gradio: error: argument --port: invalid int value: 'aaaa'\n"
    ],
    response: "(/Users/x/pinokio/api/X-Voice.git2/app/conda_env) <<PINOKIO_SHELL>>"
  })

  assert.equal(output.some((chunk) => chunk.includes('# input.event')), true)
  assert.deepEqual(result.event[0], 'error:')
  assert.deepEqual(result.error, ['error:'])
})

test('shell.run resolves an interactive run on a real live break match', async () => {
  const { output, result } = await runWithFakeShell({
    platform: 'darwin',
    chunks: [
      "x-voice_infer-gradio: error: argument --port: invalid int value: 'aaaa'\n"
    ],
    response: "(/Users/x/pinokio/api/X-Voice.git2/app/conda_env) <<PINOKIO_SHELL>>",
    waitForBreak: true
  })

  assert.equal(output.some((chunk) => chunk.includes('# input.event')), true)
  assert.deepEqual(result.event[0], 'error:')
  assert.deepEqual(result.error, ['error:'])
})

test('shell.run does not live-break automatic errors for input sessions', async () => {
  const { output, result } = await runWithFakeShell({
    platform: 'darwin',
    chunks: [
      "ModuleNotFoundError: No module named 'charset_normalizer'\n"
    ],
    response: "ModuleNotFoundError: No module named 'charset_normalizer'\nagent continues",
    extraParams: {
      input: true
    }
  })

  assert.equal(output.some((chunk) => chunk.includes('# input.event')), true)
  assert.match(result.response, /agent continues/)
  assert.deepEqual(result.event[0], 'Error:')
  assert.deepEqual(result.error, ['Error:'])
})

test('shell.run does not return an error for a live match covered by break:false', async () => {
  const { result } = await runWithFakeShell({
    platform: 'darwin',
    chunks: [
      "error: triton is not available, continuing without it\n"
    ],
    response: "error: triton is not available, continuing without it\nready"
  })

  assert.equal(result.error, undefined)
})

test("shell.run in a job does not fail on error words the agent prints", async () => {
  const text = "I ran it and got Error: no such file, so I fixed the path.\nagent continues"
  const job = await runWithFakeShell({
    platform: 'darwin',
    chunks: [`${text}\n`],
    response: text,
    extraParams: { $parent: { action: "job" } }
  })
  assert.equal(job.output.some((chunk) => chunk.includes('# input.event')), false)
  assert.match(job.result.response, /agent continues/)
  assert.equal(job.result.error, undefined)

  // a handler the plugin wrote itself still applies
  const own = await runWithFakeShell({
    platform: 'darwin',
    chunks: ["FATAL: out of credits\n"],
    response: "FATAL: out of credits",
    on: [{ event: "/FATAL:/", break: true }],
    extraParams: { $parent: { action: "job" } }
  })
  assert.deepEqual(own.result.error, ["FATAL:"])

  // every other action is as before
  const run = await runWithFakeShell({
    platform: 'darwin',
    chunks: [`${text}\n`],
    response: text,
    extraParams: { $parent: { action: "run" } }
  })
  assert.deepEqual(run.result.error, ["Error:"])
})

test("an `on` handler cannot trigger a plugin's job, and a job's steps trigger nothing", async () => {
  const queued = []
  const steps = [{ method: "shell.run", params: { message: "work" } }]
  const parent = { id: "r1", uri: "/tmp/plugin/pinokio.js", path: "/tmp/plugin/pinokio.js", action: "run", body: { job: steps, update: steps } }
  const log = console.log
  console.log = () => {}
  try {
    const run = (trigger, from = parent) => runWithFakeShell({
      platform: 'darwin',
      chunks: ["READY\n"],
      response: "READY",
      on: [{ event: "/READY/", trigger }],
      extraParams: { $parent: from },
      api: { running: { r1: true }, queue: (request) => queued.push(request.action) }
    })
    const job = await run("job")
    assert.deepEqual(queued, [], "the job's steps are not queued")
    assert.ok(job.output.some((chunk) => chunk.includes("A plugin's job is started by Pinokio's job runner only.")))
    // a job's own steps trigger nothing: the job goes on and says why
    const inJob = await run("update", { ...parent, action: "job" })
    assert.deepEqual(queued, [])
    assert.ok(inJob.output.some((chunk) => chunk.includes("A job's steps cannot trigger another action.")))
    assert.match(inJob.result.response, /READY/)
    // every other action is triggered as before
    await run("update")
    assert.deepEqual(queued, ["update"])
  } finally {
    console.log = log
  }
})

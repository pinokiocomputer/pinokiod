"use strict"

// Runs a plugin's `job`: the agent's one-off command, with no page and nobody
// to answer it. A job runs until its steps end or it is stopped: Pinokio limits
// neither how many run nor for how long. What a job prints is kept as
// terminal.txt in its folder. Pinokio learns that a job ended, never whether it
// did what was asked. Only this runner starts a plugin's `job`: the kernel
// refuses one from anywhere else, and keeps a job by its id only
// (kernel/api/index.js, isJob and endJob).

const fs = require("fs")
const path = require("path")

// ---- what a terminal printed, as plain text ---------------------------------
// What a terminal draws with: a window title and the like (ended by a bell or
// by ESC \), then the pattern the shell itself strips.
const DRAWING = new RegExp([
  "\\u001B\\][^\\u0007\\u001B]*(?:\\u0007|\\u001B\\\\)",
  "[\\u001B\\u009B][[\\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]*)*)?\\u0007)",
  "(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-Za-z=><~]))"
].join("|"), "g")
// Each piece of output is cleaned by itself. terminal.txt is a record for
// reading, with no format: a code cut across two pieces may leave a few
// characters in it.
const plain = (text) => text.replace(DRAWING, "").replace(/\r\n?/g, "\n")

// ---- the jobs ---------------------------------------------------------------
//   kernel   its api runs the plugin and tells what happens to each run
//   ended    called with a job's id when it has ended, however it ended
const createJobs = ({ kernel, ended }) => {
  // Every job since Pinokio started, by id: what a running one needs, and then
  // only the word "ended".
  const jobs = new Map()

  // The one way a job ends, whatever ended it: its steps are over, one of them
  // failed, it was stopped, or it never started. The kernel lets go of what it
  // holds for the job, what the job printed is written out, and only then is it
  // "ended". Everything that ends a job waits for this same result.
  const end = (id) => {
    const job = jobs.get(id)
    if (!job || job === "ended") {
      return null
    }
    if (!job.ending) {
      job.ending = Promise.resolve().then(async () => {
        await job.written
        jobs.set(id, "ended")
        await Promise.resolve().then(() => ended(id)).catch((error) => {
          console.warn("[brain] job:", error && error.message ? error.message : error)
        })
      })
      try {
        kernel.api.endJob(id) // after `ending` is set: the kernel answers with `disconnect`
      } catch (error) {
        console.warn("[brain] job:", error && error.message ? error.message : error)
      }
    }
    return job.ending
  }

  // One listener for every job. The kernel says `disconnect` when a run is
  // over, whoever stopped it.
  const listen = (packet) => {
    const job = packet && jobs.get(packet.id)
    if (!job || job === "ended" || job.ending) {
      return
    }
    if (packet.type === "stream" && packet.data && typeof packet.data.raw === "string") {
      job.print(plain(packet.data.raw))
    } else if (packet.type === "error") {
      // the plugin's steps failed: there is nothing more to wait for
      job.print(`\n${typeof packet.data === "string" ? packet.data : JSON.stringify(packet.data)}\n`)
      end(packet.id)
    } else if (packet.type === "disconnect") {
      end(packet.id)
    }
  }
  kernel.api.listen("jobs", listen)

  // Starts a job whose folder is ready: { id, script, cwd, dir, prompt }.
  //   script   the plugin's file
  //   cwd      the folder the agent starts in
  //   dir      the job's folder
  //   prompt   the request line
  const add = ({ id, script, cwd, dir, prompt }) => {
    const file = path.resolve(dir, "terminal.txt")
    let failed = false
    const write = (step) => step.catch((error) => {
      if (!failed) {
        failed = true
        console.warn(`[brain] job ${id}: what it prints cannot be kept:`, error && error.message ? error.message : error)
      }
    })
    const job = { written: write(fs.promises.writeFile(file, "", "utf8")) }
    job.print = (text) => {
      if (text) {
        job.written = job.written.then(() => write(fs.promises.appendFile(file, text, "utf8")))
      }
    }
    jobs.set(id, job)

    // the plugin receives the folder and the prompt, nothing else
    const request = { id, uri: script, path: script, cwd, action: "job", input: { cwd, prompt } }
    kernel.api.jobs.set(id, request) // only a request the kernel knows as a job may run one
    // a start that fails is an error of the job like any other
    kernel.api.process(request).catch((error) => listen({ id, type: "error", data: error && error.message ? error.message : String(error) }))
  }

  // "running" or "ended"; null for a job Pinokio does not know.
  const state = (id) => (!jobs.has(id) ? null : jobs.get(id) === "ended" ? "ended" : "running")

  // Stops a running job, and gives back its state once it has ended.
  const stop = async (id) => {
    await end(id)
    return state(id)
  }

  return { add, state, stop }
}

// ---- the calls --------------------------------------------------------------
// A job runs an agent with nobody watching, so only this computer may start
// one: a program here, or Pinokio's own page opened here.
const isThisComputer = (address) => {
  const value = String(address || "").toLowerCase().replace(/^::ffff:/, "")
  return value === "::1" || value === "localhost" || /^127(?:\.\d{1,3}){3}$/.test(value)
}
const hostOf = (host) => {
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "").toLowerCase()
  } catch (_) {
    return ""
  }
}
const isLocal = (req) => {
  if (!isThisComputer(req.socket && req.socket.remoteAddress) || !isThisComputer(hostOf(req.get("host")))) {
    return false
  }
  // passed on by something in between, or by another Pinokio
  if (["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-pinokio-peer"].some((name) => req.get(name))) {
    return false
  }
  // a page in a browser: only Pinokio's own
  const origin = req.get("origin")
  if (origin) {
    try {
      const from = new URL(origin)
      return from.protocol === "http:" && from.host.toLowerCase() === String(req.get("host") || "").toLowerCase()
    } catch (_) {
      return false
    }
  }
  return true
}

//   POST /brain/job            { plugin, cwd, prompt, from, label } -> { ok, id, cwd }
//   GET  /brain/job/<id>       -> { ok, id, state }
//   POST /brain/job/<id>/stop  -> { ok, id, state }
//   prepare(job)   makes the job's folder and gives back what `add` takes (brain.js)
const registerJobRoutes = (app, { jobs, prepare }) => {
  const text = (value) => (typeof value === "string" ? value.trim() : "")
  const answer = (handle) => async (req, res) => {
    res.set("Cache-Control", "no-store")
    try {
      if (!isLocal(req)) {
        throw Object.assign(new Error("Only this computer may use jobs."), { status: 403 })
      }
      res.json({ ok: true, ...await handle(req) })
    } catch (error) {
      res.status(Number.isInteger(error && error.status) ? error.status : 500).json({
        ok: false,
        error: error && error.message ? error.message : "The job call failed."
      })
    }
  }
  const known = (id, state) => {
    if (!state) {
      throw Object.assign(new Error("Job not found."), { status: 404 })
    }
    return { id, state }
  }
  app.post("/brain/job", answer(async (req) => {
    const body = req.body && typeof req.body === "object" ? req.body : {}
    const job = await prepare({
      plugin: text(body.plugin),
      cwd: body.cwd === undefined || typeof body.cwd === "string" ? text(body.cwd) : body.cwd, // anything else is refused
      prompt: text(body.prompt),
      from: text(body.from),
      label: text(body.label)
    })
    jobs.add(job)
    return { id: job.id, cwd: job.cwd }
  }))
  app.get("/brain/job/:id", answer(async (req) => known(req.params.id, jobs.state(req.params.id))))
  app.post("/brain/job/:id/stop", answer(async (req) => known(req.params.id, await jobs.stop(req.params.id))))
}

module.exports = { createJobs, plain, registerJobRoutes, isLocal }

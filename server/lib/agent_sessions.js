"use strict"

// One folder per request: what was asked, the files that came with it, and
// where the agent puts what it makes. It is inside the folder the agent starts
// in, so any agent can reach it and nothing is asked of the plugin. A session
// (a plugin's `run`) and a job (a plugin's `job`) are kept apart.
//
//   <pinokio home>/brain/sessions/<id>/               a session that starts in the brain
//   <pinokio home>/brain/jobs/<id>/                   a job that starts in the brain
//   <pinokio home>/api/<app>/.pinokio-sessions/<id>/  a session that starts in an app's folder
//   <pinokio home>/api/<app>/.pinokio-jobs/<id>/      a job that starts in an app's folder
//       info.json         facts fixed at the start
//       request.md        the request
//       input/            attached files
//       output/           files the agent makes: named in the request, never made here
//       terminal.txt      what a job printed (agent_jobs.js)
//
//   <pinokio home>/brain/log.md                       one line per event, wherever it started

const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const RequestFile = require("../../kernel/request_file")

const LOG_WORDS_LENGTH = 200
// In an app's folder they are kept out of the way and hide themselves from that
// app's git, like the app's skill.
const FOLDERS = { run: "sessions", job: "jobs" }
const FOLDERS_IN_APP = { run: ".pinokio-sessions", job: ".pinokio-jobs" }

const two = (number) => String(number).padStart(2, "0")

// The start time and 8 random characters. For a session it is also the session
// value in the plugin's address.
const newId = (now = new Date()) => {
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  return `${day}-${time}-${crypto.randomBytes(4).toString("hex")}`
}

// Makes the request's folder inside `cwd`, the folder the agent starts in, and
// everything Pinokio puts in it.
//   type              "run" for a session, "job" for a job
//   app               the app's name, when `cwd` is an app's folder
//   from, label       for a job: what started it, and a few words for the log
//   attach(inputDir)  copies the attached files in and gives back their names
//   lines             lines the request ends with, after the output folder
// Gives back { dir, prompt }, where prompt is the request line the plugin is
// started with. A request with no words and no files is not recorded: it gives
// back null. If anything fails, no folder is left.
const create = async (cwd, { id, type = "run", plugin, app, from, label, words, attach, lines = [] }) => {
  const root = path.resolve(cwd, (app ? FOLDERS_IN_APP : FOLDERS)[type])
  const dir = path.resolve(root, id)
  await fs.promises.mkdir(root, { recursive: true })
  // an id is used once: a folder that is already there is never written into
  // or removed
  await fs.promises.mkdir(dir).catch((error) => {
    throw error.code === "EEXIST" ? new Error("This request could not be prepared. Please send it again.") : error
  })
  try {
    if (app) {
      // one file that ignores everything in the folder, itself included:
      // written when missing and never replaced
      await fs.promises.writeFile(path.resolve(root, ".gitignore"), "*\n", { flag: "wx" }).catch((error) => {
        if (error.code !== "EEXIST") {
          throw error
        }
      })
    }
    const info = { id, type, plugin, cwd }
    if (app) {
      info.app = app
    }
    if (type === "job" && from) {
      info.from = from
    }
    if (type === "job" && label) {
      info.label = label
    }
    await fs.promises.writeFile(path.resolve(dir, "info.json"), `${JSON.stringify(info, null, 2)}\n`, "utf8")

    const inputDir = path.resolve(dir, "input")
    let names = []
    if (attach) {
      await fs.promises.mkdir(inputDir)
      names = await attach(inputDir)
      if (names.length === 0) {
        await fs.promises.rm(inputDir, { recursive: true, force: true })
      }
    }
    if (!words && names.length === 0) {
      await fs.promises.rm(dir, { recursive: true, force: true })
      return null
    }

    const request = words ? [words] : []
    if (names.length > 0) {
      request.push(`Attached files:\n${names.map((name) => `- ${path.resolve(inputDir, name)}`).join("\n")}`)
    }
    request.push(`Output folder: ${path.resolve(dir, "output")}`, ...lines)
    const file = path.resolve(dir, "request.md")
    await fs.promises.writeFile(file, `${request.join("\n\n")}\n`, "utf8")
    // the request line names the file from the start folder, with `/` on every system
    return { dir, prompt: RequestFile.line(path.relative(cwd, file).split(path.sep).join("/")) }
  } catch (error) {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

const oneLine = (text) => {
  const line = String(text || "").replace(/\s+/g, " ").trim()
  return line.length > LOG_WORDS_LENGTH ? `${line.slice(0, LOG_WORDS_LENGTH)}…` : line
}
const addLine = async (brainDir, line) => {
  await fs.promises.mkdir(brainDir, { recursive: true }) // a request from an app's folder may be the first
  await fs.promises.appendFile(path.resolve(brainDir, "log.md"), `${line.trimEnd()}\n`, "utf8")
}

// One line for a request that was prepared: the id, its type, what happened,
// who, and a few words. For a session the words are the user's. For a job they
// are its label, never its request: that text may not be the user's.
const log = (brainDir, { id, type = "run", plugin, app, from, words, label }) => {
  const who = `${plugin}${app ? ` in ${app}` : ""}${type === "job" && from ? `, from ${oneLine(from)}` : ""}`
  return addLine(brainDir, `- ${id} | ${type} | started | ${who} | ${oneLine(type === "job" ? label : words)}`)
}

// One line when a job has ended, however it ended.
const logEnded = (brainDir, id) => addLine(brainDir, `- ${id} | job | ended`)

module.exports = { newId, create, log, logEnded }

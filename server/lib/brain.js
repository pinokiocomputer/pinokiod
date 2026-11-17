"use strict"

// The brain: the one folder every Ask from the top bar runs in.
//
//   <pinokio home>/brain
//     AGENTS.md, CLAUDE.md, GEMINI.md   the same fixed instructions
//     me/preferences.md                 which app the user wants for which kind of task
//     me/log.md                         one line per Ask
//     me/files/<id>/                    the files given to, or made by, one Ask
//     .pinokio-temp/requests/<id>.md    one Ask's request (kernel/request_file.js)
//
// What agents learn about an app is not kept here but in the app's own folder:
//
//   <pinokio home>/api/<app>/.pinokio-skill
//     SKILL.md, clients/, references/
//
// Pinokio, not the agent, does the bookkeeping: it tells the agent where each
// app's skill is, writes the instruction files and adds a log line. It only
// rewrites instruction files it wrote itself, and none of this bookkeeping can
// stop an Ask. An Ask from an app's page runs in the app's own folder, so there
// the place of the app's skill and the output folder are added to the request,
// which is written into that folder's .pinokio-temp/requests.

const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const git = require("isomorphic-git")
const ManagedSkills = require("../../kernel/managed_skills")
const RequestFile = require("../../kernel/request_file")

const LOG_PROMPT_LENGTH = 200
const BRAIN_HEADING = "# Pinokio Brain"
// The same instructions under each name an agent may look for. `AGENTS.md` is
// read by most agents. Claude skips it when a `CLAUDE.md` is in the folder or
// any folder above, and Gemini does not read it unless told to.
const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]
const SKILL_FOLDER = ".pinokio-skill"

const brainRoot = (kernel) => kernel.path("brain")

// ---- an app's skill ---------------------------------------------------------
// An app's version is the commit its launcher is at, plus the commit of each
// repository the launcher keeps the app's code in: a folder directly inside
// the launcher's folder (`app`, `facefusion`) or directly inside `app`
// (`app/comfyui`). An update to either one changes the version.
const commitOf = async (dir) => {
  const repository = await fs.promises.stat(path.resolve(dir, ".git", "HEAD")).then(() => true, () => false)
  return repository ? git.resolveRef({ fs, dir, ref: "HEAD" }).then((oid) => oid.slice(0, 7), () => "") : ""
}
const foldersIn = (dir) => {
  return fs.promises.readdir(dir, { withFileTypes: true }).then((entries) => {
    return entries.filter((entry) => entry.isDirectory() && entry.name !== ".git").map((entry) => path.resolve(dir, entry.name)).sort()
  }, () => [])
}
const versionOf = async (appDir) => {
  const inside = [...await foldersIn(appDir), ...await foldersIn(path.resolve(appDir, "app"))]
  const commits = await Promise.all([appDir, ...inside].map(commitOf))
  return commits.filter(Boolean).join("+")
}
// The app version a saved skill was learned on; null when no skill is saved.
const skillVersion = async (skillDir) => {
  const content = await fs.promises.readFile(path.resolve(skillDir, "SKILL.md"), "utf8").catch(() => "")
  if (!content) {
    return null
  }
  const head = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  const line = head && head[1].match(/^version:\s*(.*)$/m)
  return line ? line[1].trim().replace(/^["']|["']$/g, "") : ""
}
const describeApp = async (kernel, appName) => {
  const appDir = kernel.path("api", appName)
  const skillDir = path.resolve(appDir, SKILL_FOLDER)
  const [appVersion, learnedOn] = await Promise.all([versionOf(appDir), skillVersion(skillDir)])
  let state = "none"
  if (learnedOn !== null) {
    state = appVersion && learnedOn !== appVersion ? "check" : "current"
    // The folder keeps itself out of the app's own git: one file that ignores
    // everything in it, written when missing and never replaced.
    await fs.promises.writeFile(path.resolve(skillDir, ".gitignore"), "*\n", { flag: "wx" }).catch(() => {})
  }
  return { skill_dir: skillDir, skill_state: state, app_version: appVersion }
}
// Search results tell the agent where each app's skill is, so the agent never
// has to name the folder itself.
const addSkills = async (kernel, apps) => {
  if (!Array.isArray(apps)) {
    return apps
  }
  return Promise.all(apps.map(async (app) => {
    try {
      const appName = app && (app.app_id || app.name)
      return appName ? { ...app, ...await describeApp(kernel, appName) } : app
    } catch (_) {
      return app
    }
  }))
}

// ---- before each Ask --------------------------------------------------------
const createBrain = ({ kernel, copyUploads, pluginHref }) => {
  const two = (number) => String(number).padStart(2, "0")
  const newId = (now) => {
    const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
    return `${day}-${crypto.randomBytes(4).toString("hex")}`
  }

  // Fixed text: it only comes out different when Pinokio's own skills change.
  const buildInstructions = async () => {
    const pinokio = (await ManagedSkills.readEnabledManagedSkillBody(kernel, "pinokio").catch(() => "")).trim()
    const gepeto = await ManagedSkills.getManagedSkill(kernel, "gepeto", { sync: false }).catch(() => null)
    const sections = [
      [
        BRAIN_HEADING,
        "",
        "This file is written by Pinokio. Do not edit it: Pinokio puts its own text back before the next Ask.",
        "",
        "This folder is shared by every Ask on this computer. Other Asks may be running here at the same time, so do not delete or move files you did not create.",
        "",
        "- What was learned about an app is kept in that app's own folder: the `skill_dir` given with the app's search result.",
        "- Files you make for a request go in the output folder named at the end of the request."
      ].join("\n"),
      [
        "## Which app to use",
        "",
        "Before choosing an app, read `me/preferences.md` if it exists. Each line there is the user's own choice of app for a kind of task. A line that fits the request wins over the ranking rules.",
        "",
        "Keep that file right:",
        "- When the user says which app to use for a kind of task, or names an app in a request (\"use X to do Y\"), write one line: the kind of task in a few words, then the app's `app_id` in backticks. Example: ``- speak text aloud: `Qwen3-TTS-MLX` ``",
        "- When no line fits and you had to choose between several apps that could do it, finish the request first. Then ask the user once, in one line, whether to use that app for this kind of task from now on. Write the line only if they say yes.",
        "- Keep one line per kind of task. If there is already one, replace it.",
        "- When the user says to stop using an app for a kind of task, or the app is no longer installed, remove the line.",
        "- Tell the user in one line what you saved or removed."
      ].join("\n")
    ]
    if (pinokio) {
      sections.push(["## Pinokio", "", pinokio].join("\n"))
    }
    if (gepeto && gepeto.enabled && gepeto.valid && gepeto.path) {
      sections.push([
        "## Building launchers",
        "",
        `Before building or changing a Pinokio launcher, read \`${gepeto.path}\`.`
      ].join("\n"))
    }
    return `${sections.join("\n\n")}\n`
  }
  const writeInstructions = async (dir) => {
    const content = await buildInstructions()
    for (const filename of INSTRUCTION_FILES) {
      const filepath = path.resolve(dir, filename)
      // written when missing; rewritten only when its first line is Pinokio's own
      // heading. Any other file, or one that cannot be read, is left alone.
      const existing = await fs.promises.readFile(filepath, "utf8").catch((error) => (error.code === "ENOENT" ? undefined : null))
      const ours = typeof existing === "string" && existing.split(/\r?\n/, 1)[0] === BRAIN_HEADING
      if (existing === undefined || (ours && existing !== content)) {
        await attempt(filename, () => fs.promises.writeFile(filepath, content, "utf8"))
      }
    }
  }

  const appendLog = async (dir, { id, now, tool, app, prompt }) => {
    const when = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`
    let asked = prompt.replace(/\s+/g, " ").trim()
    if (asked.length > LOG_PROMPT_LENGTH) {
      asked = `${asked.slice(0, LOG_PROMPT_LENGTH)}…`
    }
    const who = `${String(tool || "agent").replace(/\s+/g, " ").slice(0, 80)}${app ? ` in ${app}` : ""}`
    const line = `- ${when} | ${id} | ${who} | ${asked}\n`
    await fs.promises.appendFile(path.resolve(dir, "me", "log.md"), line, "utf8")
  }

  // Bookkeeping must never stop an Ask: a step that fails is reported and skipped.
  const attempt = async (what, step) => {
    try {
      return await step()
    } catch (error) {
      console.warn(`[brain] ${what} failed:`, error && error.message ? error.message : error)
    }
  }

  const makeFolders = (dir) => attempt("folders", () => fs.promises.mkdir(path.resolve(dir, "me", "files"), { recursive: true }))

  const prepare = async ({ prompt, tool, uploadToken }) => {
    const href = pluginHref(tool)
    const dir = brainRoot(kernel)
    const now = new Date()
    const id = newId(now)
    await fs.promises.mkdir(dir, { recursive: true }) // the agent starts here
    await makeFolders(dir)

    // The request the agent gets: the user's words, then where this Ask's files are.
    const request = prompt ? [prompt] : []
    if (uploadToken) {
      const filesDir = path.resolve(dir, "me", "files", id)
      await fs.promises.mkdir(filesDir)
      let copied = []
      try {
        copied = await copyUploads(uploadToken, filesDir)
      } finally {
        if (copied.length === 0) {
          await fs.promises.rm(filesDir, { recursive: true, force: true }).catch(() => {})
        }
      }
      if (copied.length > 0) {
        request.push(`Attached files:\n${copied.map((name) => `- me/files/${id}/${name}`).join("\n")}`)
      }
    }
    // The agent is started with one line that points to the request, which is
    // in a file in this folder (spec/requirements/request-files.md).
    let requestLine = ""
    if (request.length > 0) {
      request.push(`Output folder: me/files/${id}/`)
      requestLine = await RequestFile.save(dir, id, request.join("\n\n"))
    }

    await attempt("instructions", () => writeInstructions(dir))
    await attempt("log", () => appendLog(dir, { id, now, tool, prompt }))

    const params = new URLSearchParams()
    params.set("cwd", dir)
    params.set("chrome", "full")
    params.set("session", id)
    if (requestLine) {
      params.set("prompt", requestLine)
    }
    return {
      ok: true,
      cwd: dir,
      url: `${href}?${params.toString()}`
    }
  }

  // An Ask from an app's page. The agent runs in the app's folder, which the
  // page starts itself; this writes the request into that folder and hands back
  // the line the page starts the agent with (spec/requirements/request-files.md).
  const prepareForApp = async ({ app, prompt, tool, files }) => {
    const appDir = /^[^/\\:]+$/.test(app) && app !== "." && app !== ".." ? kernel.path("api", app) : ""
    const appStat = appDir ? await fs.promises.stat(appDir).catch(() => null) : null
    if (!appStat || !appStat.isDirectory()) {
      const error = new Error("App not found.")
      error.status = 404
      throw error
    }
    // only files the page uploaded for this app
    const uploads = path.resolve(appDir, ".pinokio-temp", "uploads")
    const attached = files.map((file) => (typeof file === "string" ? path.resolve(file) : ""))
    const outside = attached.some((file) => {
      const inside = file ? path.relative(uploads, file) : ""
      return !inside || inside.startsWith("..") || path.isAbsolute(inside)
    })
    if (outside || (!prompt && attached.length === 0)) {
      const error = new Error(outside ? "Attached files must be this app's uploads." : "The request is empty.")
      error.status = 400
      throw error
    }
    const dir = brainRoot(kernel)
    const now = new Date()
    const id = newId(now)
    await makeFolders(dir)

    const { skill_dir, skill_state, app_version } = await describeApp(kernel, app)
    const request = prompt ? [prompt] : []
    if (attached.length > 0) {
      request.push(`Attached files:\n${attached.map((file) => `- ${file}`).join("\n")}`)
    }
    request.push([
      "Pinokio brain:",
      `- This app's skill (skill_dir): ${skill_dir} (skill_state: ${skill_state}${app_version ? `, app_version: ${app_version}` : ""})`,
      `- Output folder: ${path.resolve(dir, "me", "files", id)}`
    ].join("\n"))
    const requestLine = await RequestFile.save(appDir, id, request.join("\n\n"))
    await attempt("log", () => appendLog(dir, { id, now, tool, app, prompt }))
    return {
      ok: true,
      prompt: requestLine
    }
  }

  const handleAsk = async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {}
      const ask = {
        prompt: typeof body.prompt === "string" ? body.prompt.trim() : "",
        tool: typeof body.tool === "string" ? body.tool : "",
        uploadToken: typeof body.uploadToken === "string" ? body.uploadToken.trim() : "",
        app: typeof body.app === "string" ? body.app : "",
        files: Array.isArray(body.files) ? body.files : []
      }
      res.json(await (ask.app ? prepareForApp(ask) : prepare(ask)))
    } catch (error) {
      const status = Number.isInteger(error && error.status) ? error.status : 500
      res.status(status).json({
        ok: false,
        error: error && error.message ? error.message : "Failed to prepare the Ask."
      })
    }
  }

  return { handleAsk }
}

module.exports = {
  addSkills,
  createBrain
}

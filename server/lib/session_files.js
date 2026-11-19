"use strict"

// The files an agent made for one session, for the page that shows the session.
//
// A session's files are in its output folder (agent_sessions.js): the agent is
// told that folder in its request, and whatever it puts there is listed here.
// Nothing else is reachable through these addresses, so a page on another
// device can show a session's files without being able to read the rest of
// the computer.
//
//   GET /pinokio/session-files?cwd=<start folder>&session=<id>
//       { ok, files: [{ path, size, modified }], more }
//   GET /pinokio/session-files/file/<path>?cwd=...&session=...[&download=1]
//       the file itself; with download=1 the browser saves it
//   GET /pinokio/session-files/markdown/<path>?cwd=...&session=...
//       { ok, html }: the file as a page, safe to put into a document
//
// `cwd` is the folder the session started in: the brain or an app's folder.
// `path` is inside the output folder, written with `/`.

const fs = require("fs")
const path = require("path")
const marked = require("marked")

const ID = /^\d{8}-\d{6}-[a-f0-9]{8}$/
// what one listing holds, however much an agent made
const MAX_FILES = 2000
const MAX_DEPTH = 12
const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024
const BASE = "/pinokio/session-files"

const fail = (status, message) => Object.assign(new Error(message), { status })
const inside = (parent, child) => {
  const relative = path.relative(parent, child)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

// The output folder of the session `id` that started in `cwd`. Only the two
// places a session can start in have one: the brain, and an app's own folder.
const outputDir = (home, cwd, id) => {
  if (typeof id !== "string" || !ID.test(id)) {
    throw fail(400, "Unknown session.")
  }
  if (typeof cwd !== "string" || !cwd.trim() || !path.isAbsolute(cwd.trim())) {
    throw fail(400, "Unknown folder.")
  }
  const start = path.resolve(cwd.trim())
  if (path.relative(path.resolve(home, "brain"), start) === "") {
    return path.resolve(start, "sessions", id, "output")
  }
  const api = path.resolve(home, "api")
  const relative = path.relative(api, start)
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative) && !relative.includes(path.sep)) {
    return path.resolve(start, ".pinokio-sessions", id, "output")
  }
  throw fail(404, "This session keeps no files.")
}

// A path given by a page, as the parts of a path inside the output folder.
const partsOf = (raw) => {
  const parts = String(raw || "").replace(/\\/g, "/").split("/").filter((part) => part && part !== ".")
  if (parts.length === 0 || parts.some((part) => part === ".." || part.includes("\0"))) {
    throw fail(400, "Invalid path.")
  }
  return parts
}

// Every file in the output folder, by name. A link to somewhere else is not
// followed and not listed: the folder only shows what is really in it.
const list = async (dir) => {
  const files = []
  let more = false
  const walk = async (folder, prefix, depth) => {
    let entries
    try {
      entries = await fs.promises.readdir(folder, { withFileTypes: true })
    } catch (error) {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        more = true
        return
      }
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH) {
          more = true
          continue
        }
        await walk(path.resolve(folder, entry.name), relative, depth + 1)
      } else if (entry.isFile()) {
        const stat = await fs.promises.stat(path.resolve(folder, entry.name)).catch(() => null)
        if (stat) {
          files.push({ path: relative, size: stat.size, modified: stat.mtimeMs })
        }
      }
    }
  }
  await walk(dir, "", 0)
  return { files, more }
}

// The full path of one file in the output folder. A link that leads out of the
// folder is refused, wherever in the path it is.
const locate = async (dir, raw) => {
  const target = path.resolve(dir, ...partsOf(raw))
  if (!inside(dir, target)) {
    throw fail(400, "Invalid path.")
  }
  const [realDir, realTarget] = await Promise.all([
    fs.promises.realpath(dir).catch(() => null),
    fs.promises.realpath(target).catch(() => null)
  ])
  if (!realDir || !realTarget || !inside(realDir, realTarget)) {
    throw fail(404, "File not found.")
  }
  const stat = await fs.promises.stat(realTarget).catch(() => null)
  if (!stat || !stat.isFile()) {
    throw fail(404, "File not found.")
  }
  return { file: realTarget, size: stat.size }
}

const escapeHtml = (text) => String(text == null ? "" : text).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]))

const fileAddress = (relative, cwd, id, download) => {
  const query = new URLSearchParams({ cwd, session: id })
  if (download) {
    query.set("download", "1")
  }
  return `${BASE}/file/${relative.split("/").map(encodeURIComponent).join("/")}?${query.toString()}`
}

// Where a link written in a file leads, as a path inside the output folder.
// Null when it is not a file of this session: another site, a place in the
// page, or a path that climbs out of the folder.
const linkedPath = (from, href) => {
  let link = String(href || "").trim()
  if (!link || link.startsWith("#") || link.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(link)) {
    return null
  }
  link = link.split("#")[0].split("?")[0]
  try {
    link = decodeURIComponent(link)
  } catch (error) {
    return null
  }
  const parts = link.startsWith("/") ? [] : from.split("/").slice(0, -1)
  for (const piece of link.replace(/\\/g, "/").split("/")) {
    if (piece === "..") {
      if (parts.length === 0) {
        return null
      }
      parts.pop()
    } else if (piece && piece !== ".") {
      parts.push(piece)
    }
  }
  return parts.length > 0 ? parts.join("/") : null
}

// A markdown file as a page. The text was written by an agent, so nothing in
// it is trusted: HTML written in the file is left out, and a link only ever
// becomes one of two things: a web address that opens in a new tab, or the
// name of another file of this session, which the page opens itself. A picture
// is shown only when it is a file of this session.
const renderMarkdown = (text, { from, cwd, id }) => {
  const renderer = new marked.Renderer()
  renderer.html = () => ""
  renderer.link = (href, title, label) => {
    const link = String(href || "").trim()
    if (/^https?:\/\//i.test(link)) {
      return `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${label}</a>`
    }
    const target = linkedPath(from, link)
    return target ? `<a href="#" data-session-file="${escapeHtml(target)}">${label}</a>` : label
  }
  renderer.image = (href, title, label) => {
    const link = String(href || "").trim()
    const target = linkedPath(from, link)
    if (target) {
      return `<img src="${escapeHtml(fileAddress(target, cwd, id))}" alt="${escapeHtml(label)}" loading="lazy">`
    }
    if (/^https?:\/\//i.test(link)) {
      return `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label || link)}</a>`
    }
    return escapeHtml(label)
  }
  return marked.parse(String(text || ""), { renderer, mangle: false, headerIds: false })
}

const registerSessionFiles = (app, { kernel }) => {
  const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((error) => {
      const status = error && error.status ? error.status : 500
      if (status === 500) {
        console.warn("[session-files]", error && error.message ? error.message : error)
      }
      res.status(status).json({ ok: false, error: status === 500 ? "Could not read this session's files." : error.message })
    })
  }
  const dirOf = (req) => outputDir(kernel.homedir, req.query.cwd, req.query.session)

  app.get(BASE, handle(async (req, res) => {
    const found = await list(dirOf(req))
    res.set("Cache-Control", "no-store")
    res.json({ ok: true, files: found.files, more: found.more })
  }))

  app.get(`${BASE}/file/*`, handle(async (req, res) => {
    const { file } = await locate(dirOf(req), req.params[0])
    // A file an agent made is never a page of Pinokio's: opened by itself it
    // runs no script and reaches nothing.
    res.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'")
    res.set("X-Content-Type-Options", "nosniff")
    res.set("Cache-Control", "no-store")
    if (req.query.download === "1") {
      res.attachment(path.basename(file))
    }
    await new Promise((resolve, reject) => {
      res.sendFile(file, { dotfiles: "allow" }, (error) => {
        // a browser that stops reading (a video it has enough of) is not an error
        if (error && !res.headersSent) {
          reject(fail(404, "File not found."))
        } else {
          resolve()
        }
      })
    })
  }))

  app.get(`${BASE}/markdown/*`, handle(async (req, res) => {
    const { file, size } = await locate(dirOf(req), req.params[0])
    if (size > MAX_MARKDOWN_BYTES) {
      throw fail(413, "This file is too large to show.")
    }
    const text = await fs.promises.readFile(file, "utf8")
    const from = partsOf(req.params[0]).join("/")
    res.set("Cache-Control", "no-store")
    res.json({ ok: true, html: renderMarkdown(text, { from, cwd: String(req.query.cwd), id: String(req.query.session) }) })
  }))
}

module.exports = { registerSessionFiles, outputDir, list, locate, linkedPath, renderMarkdown, fileAddress, MAX_FILES }

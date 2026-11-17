"use strict"

// How the text of a request reaches an agent: the request is in a file inside
// the folder the agent starts in, and the plugin is started with one line that
// points to the file. spec/requirements/request-files.md

const fs = require("fs")
const path = require("path")

const FOLDER = [".pinokio-temp", "requests"]
const SPEC = "SPEC.md"

// The request line. `file` is relative to the folder the agent starts in, with
// `/` on every system.
const line = (file) => `My message is in ${file}. Read it and respond as if I had typed it here.`

// An Ask: writes the request into `cwd` and gives back the request line.
const save = async (cwd, id, text) => {
  const dir = path.resolve(cwd, ...FOLDER)
  await fs.promises.mkdir(dir, { recursive: true })
  await fs.promises.writeFile(path.resolve(dir, `${id}.md`), `${text}\n`, "utf8")
  return line([...FOLDER, `${id}.md`].join("/"))
}

// Create app and Create plugin: the new folder already holds the user's words as
// SPEC.md. Gives back the request line for it, or null when SPEC.md is not there
// or holds something else.
const forSpec = async (cwd, words) => {
  const asked = typeof words === "string" ? words.trim() : ""
  if (!asked) return null
  const saved = await fs.promises.readFile(path.resolve(cwd, SPEC), "utf8").catch(() => null)
  return saved !== null && saved.trim() === asked ? line(SPEC) : null
}

// The same for a start address that carries the words as `prompt`
// (`/p/<app>/dev?plugin=...&prompt=...`): the address with the request line in
// their place. An address without words, or without a matching SPEC.md, is
// given back as it is.
const pointAddressToSpec = async (address, cwd) => {
  if (typeof address !== "string" || !address) return address
  let url
  try {
    url = new URL(address, "http://localhost")
  } catch (_) {
    return address
  }
  const requestLine = await forSpec(cwd, url.searchParams.get("prompt"))
  if (!requestLine) return address
  url.searchParams.set("prompt", requestLine)
  return `${url.pathname}${url.search}${url.hash}`
}

module.exports = { line, save, forSpec, pointAddressToSpec }

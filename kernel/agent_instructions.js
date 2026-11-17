const fs = require("fs")
const path = require("path")

// The launcher guide: the template from the proto repository with this
// machine's paths filled in. It is written into an app folder that has none,
// and it is the `gepeto` managed skill. It is not kept at the top of the home
// folder, because that folder is above every folder an agent starts in, so an
// agent that also reads the folders above its own would load it twice.
// spec/requirements/instruction-sync.md

const FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "QWEN.md",
  ".windsurfrules",
  ".cursorrules",
  ".clinerules"
]

const render = async (kernel, root) => {
  const template = kernel.path("prototype/system/AGENTS.md")
  if (!(await kernel.exists(template))) {
    return ""
  }
  const structure = await fs.promises.readFile(kernel.path("prototype/system/structure/clone"), "utf-8")
  return kernel.renderFile(template, {
    structure,
    examples: kernel.path("prototype/system/examples"),
    browser_logs: kernel.path("logs/browser.log"),
    PINOKIO_DOCUMENTATION: kernel.path("prototype/PINOKIO.md"),
    PTERM_DOCUMENTATION: kernel.path("prototype/PTERM.md"),
    app_root: root,
    proto_path: kernel.path("prototype"),
    home_path: kernel.homedir
  })
}

// Earlier versions wrote the guide at the top of the home folder on every
// start. Those copies are removed. Every copy Pinokio ever wrote there starts
// with GUIDE_HEADING; the guide's current first line is checked as well, in
// case the template's heading changes. A file that starts with neither is the
// user's own and is left alone.
const GUIDE_HEADING = "# Development Guide for Pinokio Projects"
const removeOwn = async (root, guide) => {
  const headings = [GUIDE_HEADING, guide.split(/\r?\n/, 1)[0]].filter(Boolean)
  for (const filename of FILES) {
    const filepath = path.resolve(root, filename)
    const text = await fs.promises.readFile(filepath, "utf8").catch(() => null)
    if (text !== null && headings.includes(text.split(/\r?\n/, 1)[0])) {
      await fs.promises.rm(filepath, { force: true }).catch(() => {})
    }
  }
}

module.exports = { FILES, render, removeOwn }

const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")

const AgentInstructions = require("../kernel/agent_instructions")

// spec/requirements/instruction-sync.md, section 3

const guide = "# Development Guide for Pinokio Projects\n\nthe guide for <%= app_root %>\n"
const newHome = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pinokio-guide-"))
  fs.mkdirSync(path.join(home, "prototype/system/structure"), { recursive: true })
  fs.writeFileSync(path.join(home, "prototype/system/AGENTS.md"), guide)
  fs.writeFileSync(path.join(home, "prototype/system/structure/clone"), "")
  const kernel = {
    homedir: home,
    path: (...parts) => path.resolve(home, ...parts),
    exists: async (target) => fs.existsSync(target),
    renderFile: async (target, vars) => fs.readFileSync(target, "utf8").replace("<%= app_root %>", vars.app_root)
  }
  return { home, kernel }
}

test("the guide is the template with the folder filled in, and empty without a template", async () => {
  const { home, kernel } = newHome()
  try {
    assert.equal(await AgentInstructions.render(kernel, "/some/app"), "# Development Guide for Pinokio Projects\n\nthe guide for /some/app\n")
    fs.rmSync(path.join(home, "prototype/system/AGENTS.md"))
    assert.equal(await AgentInstructions.render(kernel, "/some/app"), "")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("at the top of the home, only Pinokio's own copies of the guide are removed", async () => {
  const { home, kernel } = newHome()
  try {
    const older = "# Development Guide for Pinokio Projects\n\nan older text\n\n## User Soul\n\nmine\n"
    for (const name of AgentInstructions.FILES) {
      fs.writeFileSync(path.join(home, name), older)
    }
    fs.writeFileSync(path.join(home, "CLAUDE.md"), "# My own instructions\n")
    fs.writeFileSync(path.join(home, "GEMINI.md"), "")
    fs.writeFileSync(path.join(home, "SOUL.md"), "mine\n")
    fs.writeFileSync(path.join(home, "AGENTS.md.pinokio.backup"), "# Development Guide for Pinokio Projects\n")
    fs.mkdirSync(path.join(home, ".cursorrules-keep"))

    await AgentInstructions.removeOwn(home, await AgentInstructions.render(kernel, home))

    const left = fs.readdirSync(home).sort()
    assert.deepEqual(left, [".cursorrules-keep", "AGENTS.md.pinokio.backup", "CLAUDE.md", "GEMINI.md", "SOUL.md", "prototype"])
    assert.equal(fs.readFileSync(path.join(home, "CLAUDE.md"), "utf8"), "# My own instructions\n")
    assert.equal(fs.readFileSync(path.join(home, "GEMINI.md"), "utf8"), "")
    assert.equal(fs.readFileSync(path.join(home, "SOUL.md"), "utf8"), "mine\n")

    // a later template with another heading still clears the copies older versions wrote
    fs.writeFileSync(path.join(home, "AGENTS.md"), older)
    fs.writeFileSync(path.join(home, "QWEN.md"), "# A New Heading\n\nwritten from a newer template\n")
    await AgentInstructions.removeOwn(home, "# A New Heading\n\nthe guide\n")
    assert.equal(fs.existsSync(path.join(home, "AGENTS.md")), false)
    assert.equal(fs.existsSync(path.join(home, "QWEN.md")), false)
    assert.equal(fs.readFileSync(path.join(home, "CLAUDE.md"), "utf8"), "# My own instructions\n")
    assert.equal(fs.existsSync(path.join(home, "GEMINI.md")), true, "an empty file is not Pinokio's")
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

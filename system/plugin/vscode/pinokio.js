// VS Code is opened by its own `code` command: `code chat <request>` opens the
// folder's window with a chat that holds the request, and `code .` opens the
// folder when there is no request.
//
// VS Code does not put `code` on the PATH by itself (on a Mac the user has to
// run "Install 'code' command in PATH"), so the command is also looked for where
// VS Code installs it. When it is nowhere, VS Code's own links are opened
// instead: the system finds the app for them, and Pinokio says so when no app
// takes the link.
//
// The command is given as a list of words, which Pinokio quotes for the shell it
// runs in, so nothing in the request is read by the shell as a command.
const fs = require("fs")
const os = require("os")
const path = require("path")
const { pathToFileURL } = require("url")

function installPlaces(platform) {
  if (platform === "darwin") {
    const inApp = "Visual Studio Code.app/Contents/Resources/app/bin/code"
    return [path.join("/Applications", inApp), path.join(os.homedir(), "Applications", inApp)]
  }
  if (platform === "win32") {
    return [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "bin", "code.cmd"),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Microsoft VS Code", "bin", "code.cmd")].filter(Boolean)
  }
  return ["/usr/bin/code", "/usr/share/code/bin/code", "/snap/bin/code"]
}

function codeCommand(kernel) {
  let found = null
  try {
    found = kernel.which("code")
  } catch (_) {}
  return found || installPlaces(kernel.platform).find((place) => fs.existsSync(place)) || null
}

function runSteps(kernel, info, context) {
  const args = context && context.args ? context.args : {}
  const cwd = args.cwd
  const request = typeof args.prompt === "string" ? args.prompt : ""
  const code = codeCommand(kernel)

  let open
  if (code) {
    open = {
      method: "shell.run",
      params: {
        conda: { skip: true },
        message: { _: request ? [code, "chat", request] : [code, "."] },
        path: cwd
      }
    }
  } else if (request) {
    open = {
      method: "uri.open",
      params: {
        uri: "vscode://agents/new",
        params: { prompt: request, workspace: pathToFileURL(cwd).href }
      }
    }
  } else {
    open = {
      method: "uri.open",
      params: { uri: `vscode://file${pathToFileURL(cwd).pathname}` }
    }
  }

  return [open, {
    method: "process.wait",
    params: {
      title: "Launched",
      description: "Click the stop button to stop watching file changes"
    }
  }]
}

module.exports = {
  title: "VS Code",
  link: "https://code.visualstudio.com/",
  icon: "vscode.png",
  description: "The AI Code Editor",
  // said outright: Pinokio reads a plugin's kind from its steps only when they are a list
  launch_type: "desktop",
  run: runSteps,
}

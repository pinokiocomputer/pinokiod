const runtime = "plugin/antigravity-cli-auto/runtime"
const dir = `{{kernel.path('${runtime}')}}`
const agy = `{{kernel.path('${runtime}', platform === 'win32' ? 'agy.exe' : 'agy')}}`
const conda = { skip: true }

module.exports = {
  title: "Antigravity CLI Auto",
  icon: "antigravity.png",
  description: "Antigravity CLI with tool permission prompts skipped.",
  link: "https://antigravity.google/product/antigravity-cli",
  installed: (kernel) => kernel.exists(runtime, kernel.platform === "win32" ? "agy.exe" : "agy"),
  install: [{
    when: "{{platform !== 'win32'}}",
    method: "shell.run",
    params: {
      path: dir,
      conda,
      env: { HOME: dir, ZDOTDIR: dir },
      message: { _: ["bash", "-o", "pipefail", "-c",
        'curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir "$PWD" || { printf "Error%s\\n" ": Antigravity install failed" >&2; exit 1; }'
      ] }
    }
  }, {
    when: "{{platform === 'win32'}}",
    method: "shell.run",
    params: {
      path: dir,
      conda,
      env: { LOCALAPPDATA: dir },
      message: { _: ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference = 'Stop'\ntry { & ([ScriptBlock]::Create((Invoke-RestMethod 'https://antigravity.google/cli/install.ps1'))) '--dir' $PWD.Path '--skip-path' '--skip-aliases' } catch { Write-Host ('Error' + ': Antigravity install failed'); throw }"
      ] }
    }
  }],
  update: [{ method: "shell.run", params: { path: dir, conda, message: { _: [agy, "update"] } } }],
  uninstall: [{ method: "fs.rm", params: { path: dir } }],
  run: [{
    id: "run",
    method: "shell.run",
    params: {
      conda,
      message: {
        _: [agy, "--dangerously-skip-permissions"],
        "prompt-interactive": "{{args.prompt || input?.prompt || undefined}}"
      },
      path: "{{args.cwd || kernel.path('home')}}",
      buffer: 1024,
      input: true
    }
  }],
  // The same agent's one-off command: it does the request, prints its answer and
  // ends. It is started with permission to act, since nobody is there to give it.
  job: [{
    method: "shell.run",
    params: {
      conda,
      message: {
        _: [agy, "--dangerously-skip-permissions"],
        print: "{{args.prompt}}"
      },
      path: "{{args.cwd}}"
    }
  }]
}

module.exports = {
  title: "Opencode Auto",
  icon: "icon.png",
  description: "OpenCode with permission prompts automatically approved unless explicitly denied.",
  link: "https://opencode.ai/",
  path: "plugin",
  async installed(kernel) {
    return Boolean(kernel.which("opencode"))
  },
  install: [{
    method: "shell.run",
    params: {
      message: "npm install -g opencode-ai@latest"
    }
  }],
  uninstall: [{
    method: "shell.run",
    params: {
      message: "npm uninstall -g opencode-ai"
    }
  }, {
    method: "fs.rm",
    params: {
      path: "."
    }
  }],
  update: [{
    method: "shell.run",
    params: {
      message: "git pull",
    }
  }, {
    method: "shell.run",
    params: {
      message: "npm install -g opencode-ai@latest"
    }
  }],
  run: [{
    when: "{{platform === 'win32'}}",
    method: "shell.run",
    params: {
      shell: "bash",
      message: {
        _: ["opencode"],
        prompt: "{{args.prompt || undefined}}",
        auto: true
      },
      path: "{{args.cwd}}",
      input: true
    }
  }, {
    when: "{{platform !== 'win32'}}",
    id: "run",
    method: "shell.run",
    params: {
      message: {
        _: ["opencode"],
        prompt: "{{args.prompt || undefined}}",
        auto: true
      },
      path: "{{args.cwd}}",
      input: true
    }
  }]
}

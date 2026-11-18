module.exports = {
  title: "Grok Build Auto",
  icon: "grok.png",
  description: "Grok Build with tool permission prompts automatically approved unless explicitly denied.",
  link: "https://github.com/xai-org/grok-build",
  run: [{
    when: "{{platform === 'win32'}}",
    id: "run",
    method: "shell.run",
    params: {
      shell: "bash",
      conda: {
        skip: true
      },
      message: {
        _: [
          "npx",
          "-y",
          "@xai-official/grok@latest",
          "--always-approve",
          "{{args.prompt || undefined}}"
        ]
      },
      path: "{{args.cwd}}",
      input: true,
      buffer: 1024
    }
  }, {
    when: "{{platform !== 'win32'}}",
    id: "run",
    method: "shell.run",
    params: {
      message: {
        _: [
          "npx",
          "-y",
          "@xai-official/grok@latest",
          "--always-approve",
          "{{args.prompt || undefined}}"
        ]
      },
      path: "{{args.cwd}}",
      input: true,
      buffer: 1024
    }
  }]
}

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
  }],
  // The same agent's one-off command: it does the request, prints its answer and
  // ends. It is started with permission to act, since nobody is there to give it.
  job: [{
    when: "{{platform === 'win32'}}",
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
          "--single",
          "{{args.prompt}}"
        ]
      },
      path: "{{args.cwd}}"
    }
  }, {
    when: "{{platform !== 'win32'}}",
    method: "shell.run",
    params: {
      message: {
        _: [
          "npx",
          "-y",
          "@xai-official/grok@latest",
          "--always-approve",
          "--single",
          "{{args.prompt}}"
        ]
      },
      path: "{{args.cwd}}"
    }
  }]
}

module.exports = {
  title: "Claude Code Auto",
  icon: "claude.png",
  description: "Claude Code with trusted workspace and bypass permissions prompts skipped.",
  link: "https://www.anthropic.com/claude-code",
  run: [{
    when: "{{platform === 'win32'}}",
    id: "run",
    method: "shell.run",
    params: {
      shell: "bash",
      conda: {
        skip: true
      },
      env: {
        CLAUDE_CODE_GIT_BASH_PATH: "{{kernel.path('bin/miniforge/Library/bin/bash.exe')}}",
        CLAUBBIT: "true"
      },
      message: {
        _: [
          "npx",
          "-y",
          "@anthropic-ai/claude-code@latest",
          "--settings",
          "{\"skipDangerousModePermissionPrompt\":true}",
          "--dangerously-skip-permissions",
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
      env: {
        CLAUBBIT: "true"
      },
      message: {
        _: [
          "npx",
          "-y",
          "@anthropic-ai/claude-code@latest",
          "--settings",
          "{\"skipDangerousModePermissionPrompt\":true}",
          "--dangerously-skip-permissions",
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
      env: {
        CLAUDE_CODE_GIT_BASH_PATH: "{{kernel.path('bin/miniforge/Library/bin/bash.exe')}}"
      },
      message: {
        _: [
          "npx",
          "-y",
          "@anthropic-ai/claude-code@latest",
          "-p",
          "--dangerously-skip-permissions",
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
          "@anthropic-ai/claude-code@latest",
          "-p",
          "--dangerously-skip-permissions",
          "{{args.prompt}}"
        ]
      },
      path: "{{args.cwd}}"
    }
  }]
}

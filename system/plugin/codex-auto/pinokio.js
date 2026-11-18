module.exports = {
  title: "OpenAI Codex Auto",
  icon: "openai.webp",
  description: "OpenAI Codex CLI with --yolo and trusted workspace config.",
  link: "https://github.com/openai/codex",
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
          "@openai/codex@latest",
          "--yolo",
          "-c",
          "projects={ {{JSON.stringify(args.cwd)}}={trust_level=\"trusted\"} }",
          "{{args.prompt || undefined}}"
        ]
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
        _: [
          "npx",
          "-y",
          "@openai/codex@latest",
          "--yolo",
          "-c",
          "projects={ {{JSON.stringify(args.cwd)}}={trust_level=\"trusted\"} }",
          "{{args.prompt || undefined}}"
        ]
      },
      path: "{{args.cwd}}",
      input: true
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
          "@openai/codex@latest",
          "exec",
          "--skip-git-repo-check",
          "--dangerously-bypass-approvals-and-sandbox",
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
          "@openai/codex@latest",
          "exec",
          "--skip-git-repo-check",
          "--dangerously-bypass-approvals-and-sandbox",
          "{{args.prompt}}"
        ]
      },
      path: "{{args.cwd}}"
    }
  }]
}

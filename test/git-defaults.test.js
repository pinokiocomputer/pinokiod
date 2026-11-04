const assert = require('node:assert/strict')
const { execFile, execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { promisify } = require('node:util')
const ini = require('ini')

const KernelGit = require('../kernel/git')
const execFileAsync = promisify(execFile)

async function withTempHome(fn) {
  const homedir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinokio-git-defaults-'))
  try {
    await fn(homedir)
  } finally {
    await fs.rm(homedir, { recursive: true, force: true })
  }
}

function createKernel(homedir) {
  return {
    homedir,
    platform: process.platform,
    path: (...parts) => path.resolve(homedir, ...parts),
  }
}

function githubCredentialSection(config) {
  return config['credential "https://github'] && config['credential "https://github']['com"']
}

test('Git defaults point new Pinokio gitconfig files at the GitHub CLI credential helper', async () => {
  await withTempHome(async (homedir) => {
    const kernel = createKernel(homedir)
    const git = new KernelGit(kernel)

    await git.ensureDefaults()

    const content = await fs.readFile(path.join(homedir, 'gitconfig'), 'utf8')
    assert.doesNotMatch(content, /manager/)
    const config = ini.parse(content)
    assert.equal(config.credential.helper, '')
    assert.equal(githubCredentialSection(config).helper, '!gh auth git-credential')
    assert.equal(githubCredentialSection(config).provider, undefined)
    const { stdout } = await execFileAsync('git', ['config', '--file', path.join(homedir, 'gitconfig'), '--get', 'credential.https://github.com.helper'])
    assert.equal(stdout.trim(), '!gh auth git-credential')
  })
})

test('Git defaults migrate Git Credential Manager settings to the GitHub CLI helper', async () => {
  await withTempHome(async (homedir) => {
    await fs.writeFile(path.join(homedir, 'gitconfig'), [
      '[credential]',
      '  helper = manager',
      '  gitHubAuthModes = oauth',
      '  namespace = pinokio',
      '[credential "https://github.com"]',
      '  helper = manager',
      '  provider = github',
      '[user]',
      '  name = custom',
      '  email = custom@example.test',
      '',
    ].join('\n'))
    const kernel = createKernel(homedir)
    const git = new KernelGit(kernel)

    await git.ensureDefaults()

    const content = await fs.readFile(path.join(homedir, 'gitconfig'), 'utf8')
    assert.doesNotMatch(content, /manager/)
    assert.doesNotMatch(content, /gitHubAuthModes/)
    const config = ini.parse(content)
    assert.equal(config.credential.helper, '')
    assert.equal(githubCredentialSection(config).helper, '!gh auth git-credential')
    assert.equal(githubCredentialSection(config).provider, undefined)
    assert.equal(config.user.name, 'custom')
    assert.equal(config.user.email, 'custom@example.test')

    // running again leaves the file untouched
    const before = await fs.stat(path.join(homedir, 'gitconfig'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await git.ensureDefaults()
    const after = await fs.stat(path.join(homedir, 'gitconfig'))
    assert.equal(after.mtimeMs, before.mtimeMs)
  })
})

test('Git defaults reset credential sections to built-in defaults before Git reads config', async () => {
  await withTempHome(async (homedir) => {
    const staleHelpers = [
      '!custom-helper auth git-credential',
      '!gh auth git-credential',
      '!gh.exe auth git-credential',
      `!'${path.win32.join('Z:\\', 'Any Folder', 'bin', 'gh.exe')}' auth git-credential`,
    ]

    for (const [index, helper] of staleHelpers.entries()) {
      const caseHome = path.join(homedir, `case-${index}`)
      await fs.mkdir(caseHome)
      const gitconfigPath = path.join(caseHome, 'gitconfig')
      await fs.writeFile(gitconfigPath, [
        '[credential "https://github.com"]',
        `  helper = ${helper}`,
        '  provider = github',
        '[credential "https://gist.github.com"]',
        `  helper = ${helper}`,
        '[credential "https://enterprise.example"]',
        `  helper = ${helper}`,
        '[credential]',
        `  helper = ${helper}`,
        '  gitHubAuthModes = device',
        '  namespace = stale',
        '[user]',
        '  name = custom',
        '  email = custom@example.test',
        '',
      ].join('\n'))
      const kernel = createKernel(caseHome)
      const git = new KernelGit(kernel)

      await git.ensureDefaults()

      const content = await fs.readFile(gitconfigPath, 'utf8')
      assert.doesNotMatch(content, /custom-helper|gh\.exe|Any Folder/)
      const { stdout } = await execFileAsync('git', ['config', '--file', gitconfigPath, '--list'])
      assert.match(stdout, /credential\.https:\/\/github\.com\.helper=!gh auth git-credential$/m)
      assert.match(stdout, /^credential\.helper=$/m)
      assert.ok(stdout.indexOf('credential.helper=\n') < stdout.indexOf('credential.https://github.com.helper='), 'reset must come before the GitHub helper')
      assert.doesNotMatch(stdout, /credential\.githubauthmodes/)
      assert.doesNotMatch(stdout, /credential\.namespace/)
      assert.doesNotMatch(stdout, /credential\.https:\/\/gist\.github\.com/)
      assert.doesNotMatch(stdout, /credential\.https:\/\/enterprise\.example/)
      const config = ini.parse(content)
      assert.equal(config.user.name, 'custom')
      assert.equal(config.user.email, 'custom@example.test')
    }
  })
})

test('Git isomorphic auth callback returns stored credentials for GitHub URLs', async () => {
  const git = new KernelGit(createKernel('/tmp/pinokio'))
  let requestedUrl = ''
  git.getCredentialForUrl = async (url) => {
    requestedUrl = url
    return {
      username: 'octocat',
      password: 'secret-token'
    }
  }

  const auth = await git.getIsomorphicGitAuth('https://github.com/octocat/private.git')

  assert.equal(requestedUrl, 'https://github.com/octocat/private.git')
  assert.deepEqual(auth, {
    username: 'octocat',
    password: 'secret-token'
  })
})

test('Git isomorphic auth callback stays anonymous when no credential is stored', async () => {
  const git = new KernelGit(createKernel('/tmp/pinokio'))
  git.getCredentialForUrl = async () => null

  const auth = await git.getIsomorphicGitAuth('https://github.com/octocat/public.git')

  assert.equal(auth, undefined)
})

test('Git defaults put the helper reset before the GitHub helper on an already-migrated gitconfig', { skip: process.platform === 'win32' && 'needs sh helpers' }, async () => {
  await withTempHome(async (homedir) => {
    const gitconfigPath = path.join(homedir, 'gitconfig')
    // the layout written before the general reset existed: GitHub section last, no [credential]
    await fs.writeFile(gitconfigPath, [
      '[user]',
      '  name = custom',
      '[credential "https://github.com"]',
      '  helper = !gh auth git-credential',
      '',
    ].join('\n'))
    const git = new KernelGit(createKernel(homedir))

    await git.ensureDefaults()

    const content = await fs.readFile(gitconfigPath, 'utf8')
    assert.ok(content.indexOf('[credential]') < content.indexOf('[credential "https://github.com"]'))

    // a helper inherited from the system config (Git for Windows ships helper-selector there)
    // must not run for github.com: only gh does
    const bin = path.join(homedir, 'bin')
    const log = path.join(homedir, 'log')
    await fs.mkdir(bin)
    await fs.writeFile(path.join(bin, 'git-credential-inherited'), `#!/bin/sh\necho inherited >> "${log}"\n`, { mode: 0o755 })
    await fs.writeFile(path.join(bin, 'gh'), `#!/bin/sh\necho gh >> "${log}"\n`, { mode: 0o755 })
    const systemConfig = path.join(homedir, 'system-gitconfig')
    await fs.writeFile(systemConfig, '[credential]\n  helper = inherited\n')
    const env = {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      GIT_CONFIG_SYSTEM: systemConfig,
      GIT_CONFIG_GLOBAL: gitconfigPath,
      GIT_TERMINAL_PROMPT: '0',
    }
    try {
      execFileSync('git', ['credential', 'fill'], { env, input: 'protocol=https\nhost=github.com\n\n', stdio: 'pipe' })
    } catch (_) {}
    assert.equal(await fs.readFile(log, 'utf8'), 'gh\n')
  })
})

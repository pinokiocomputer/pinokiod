const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')

const GitBin = require('../kernel/bin/git')

function createGitBin(platform, packages, executed = []) {
  const git = new GitBin()
  git.kernel = {
    platform,
    homedir: '/tmp/pinokio',
    path: (...parts) => path.join('/tmp/pinokio', ...parts),
    bin: {
      installed: {
        conda: new Set(packages),
        conda_versions: { git: '2.51.0' },
      },
      exec: async (req) => {
        executed.push(req.message)
      },
    },
  }
  return git
}

test('Git bin installs Git, Git LFS and GitHub CLI without Git Credential Manager', () => {
  assert.equal(
    createGitBin('darwin', []).cmd(),
    '"git>=2.51.0" git-lfs gh=2.82.1'
  )
  assert.equal(
    createGitBin('linux', []).cmd(),
    '"git>=2.51.0" git-lfs gh=2.82.1'
  )
  assert.equal(
    createGitBin('win32', []).cmd(),
    '"git>=2.51.0" git-lfs gh=2.82.1 m2-base'
  )
})

test('Git bin readiness requires Git and GitHub CLI', async () => {
  assert.equal(
    await createGitBin('darwin', ['git', 'git-lfs']).installed(),
    false
  )
  assert.equal(
    await createGitBin('darwin', ['git', 'git-lfs', 'gh']).installed(),
    true
  )
  assert.equal(
    await createGitBin('win32', ['git', 'git-lfs', 'gh']).installed(),
    false
  )
  assert.equal(
    await createGitBin('win32', ['git', 'git-lfs', 'gh', 'm2-base']).installed(),
    true
  )
})

test('Git bin treats a leftover Git Credential Manager as not installed so it gets removed', async () => {
  assert.equal(
    await createGitBin('darwin', ['git', 'git-lfs', 'gh', 'git-credential-manager']).installed(),
    false
  )

  const executed = []
  await createGitBin('darwin', ['git', 'git-lfs', 'gh', 'git-credential-manager'], executed).install({}, () => {})
  assert.equal(executed[0], 'conda remove -y git-credential-manager')
  assert.match(executed[executed.length - 1].join('\n'), /conda install -y -c conda-forge "git>=2\.51\.0" git-lfs gh=2\.82\.1/)

  const fresh = []
  await createGitBin('darwin', [], fresh).install({}, () => {})
  assert.equal(fresh.some((message) => /git-credential-manager/.test(String(message))), false)
})

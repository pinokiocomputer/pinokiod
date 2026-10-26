const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { managedPythonEnv } = require('../python_env')
const semver = require('semver')
const { PIP_MIN_VERSION, PIP_SEED_SCRIPT } = require('./conda-pins')

async function buildCondaListFromMeta(minicondaPath, useCondaList) {
  if (!useCondaList) {
    const metaOutput = await readFromMeta(minicondaPath)
    if (metaOutput) {
      return { response: metaOutput, source: 'conda-meta' }
    }
  }
  return await runCondaList(minicondaPath)
}

async function readFromMeta(minicondaPath) {
  if (!minicondaPath) {
    return null
  }
  const metaDir = path.join(minicondaPath, 'conda-meta')
  let entries
  try {
    entries = await fs.promises.readdir(metaDir, { withFileTypes: true })
  } catch (err) {
    return null
  }
  const lines = [
    '# packages in environment (generated from conda-meta)',
    '#',
    '# name version build channel'
  ]
  let count = 0
  for (const entry of entries) {
    if (!entry || !entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }
    const fullpath = path.join(metaDir, entry.name)
    try {
      const content = await fs.promises.readFile(fullpath, 'utf8')
      const json = JSON.parse(content)
      if (json && json.name && json.version) {
        const build = json.build_string || json.build || 'meta'
        const channel = json.channel || ''
        lines.push(`${json.name} ${json.version} ${build} ${channel}`)
        count++
      }
    } catch (err) {
      // ignore malformed entries
    }
  }
  if (count === 0) {
    return null
  }
  return lines.join('\n')
}

async function runCondaList(minicondaPath) {
  const condaBinary = resolveCondaBinary(minicondaPath)
  if (!condaBinary) {
    return { response: '', source: 'conda-list' }
  }
  return await new Promise((resolve) => {
    execFile(condaBinary, ['list'], {
      env: managedPythonEnv(),
      windowsHide: true,
    }, (err, stdout) => {
      if (err) {
        resolve({ response: '', source: 'conda-list' })
      } else {
        resolve({ response: stdout || '', source: 'conda-list' })
      }
    })
  })
}

async function managedCondaRuns(minicondaPath, platform = process.platform) {
  const condaBinary = resolveCondaBinary(minicondaPath, platform, false)
  if (!condaBinary) {
    return false
  }
  return await new Promise((resolve) => {
    execFile(condaBinary, ['--version'], {
      env: managedPythonEnv(),
      windowsHide: true,
      timeout: 15000,
    }, (err) => {
      resolve(!err)
    })
  })
}

function resolveCondaBinary(minicondaPath, platform = process.platform, allowFallback = true) {
  if (platform === 'win32') {
    if (minicondaPath) {
      const scriptPath = path.join(minicondaPath, 'Scripts', 'conda.exe')
      if (fs.existsSync(scriptPath)) {
        return scriptPath
      }
    }
    return allowFallback ? 'conda' : null
  }
  if (minicondaPath) {
    const binPath = path.join(minicondaPath, 'bin', 'conda')
    if (fs.existsSync(binPath)) {
      return binPath
    }
  }
  return allowFallback ? 'conda' : null
}

async function hasSecureManagedPip(prefix, platform = process.platform) {
  const python = path.join(prefix, platform === 'win32' ? 'python.exe' : 'bin/python')
  return await new Promise(resolve => {
    execFile(python, ['-I', '-m', 'pip', '--version'], {
      env: managedPythonEnv(), windowsHide: true, timeout: 15000,
    }, (error, stdout) => {
      const version = !error && semver.coerce(String(stdout).trim().match(/^pip\s+(\S+)/)?.[1] || '')
      resolve(!!version && semver.gte(version, PIP_MIN_VERSION))
    })
  })
}

async function runPipSeedRepair(prefix, wheel, platform = process.platform, check = false) {
  const python = path.join(prefix, platform === 'win32' ? 'python.exe' : 'bin/python')
  return await new Promise((resolve, reject) => {
    execFile(python, ['-I', '-B', PIP_SEED_SCRIPT, wheel, prefix, ...(check ? ['--check'] : [])], {
      env: managedPythonEnv(), windowsHide: true, timeout: 15000,
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(`Managed Python pip seed ${check ? 'check' : 'repair'} failed: ${stderr || error.message}`))
      else resolve(stdout)
    })
  })
}

async function hasSecureManagedPipSeed(prefix, wheel, platform = process.platform) {
  return await runPipSeedRepair(prefix, wheel, platform, true).then(() => true, () => false)
}

module.exports = {
  buildCondaListFromMeta,
  managedCondaRuns,
  hasSecureManagedPip,
  hasSecureManagedPipSeed,
  runPipSeedRepair,
}

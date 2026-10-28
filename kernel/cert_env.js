const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')

// The managed CA bundle: the conda-forge ca-certificates package inside Miniforge.
// Every app's Python HTTPS traffic is pointed at this one file so a revoked root is
// retired for all apps, old or new, by updating this file alone.
function managedCertPaths(homedir, platform = process.platform) {
  const dir = platform === 'win32'
    ? path.resolve(homedir, 'bin', 'miniforge', 'Library', 'ssl')
    : path.resolve(homedir, 'bin', 'miniforge', 'ssl')
  return { dir, file: path.resolve(dir, 'cacert.pem') }
}

function findEnvKey(env, key) {
  const wanted = key.toLowerCase()
  return Object.keys(env).find(envKey => envKey.toLowerCase() === wanted)
}

function hasEnvValue(env, key) {
  const envKey = findEnvKey(env, key)
  return !!envKey && typeof env[envKey] === 'string' && env[envKey].trim().length > 0
}

function setEnvValue(env, key, value) {
  env[findEnvKey(env, key) || key] = value
}

// Defaults for the three readers that otherwise fall back to a private certifi copy:
// httpx and Python's ssl module (SSL_CERT_FILE), requests (REQUESTS_CA_BUNDLE) and pip (PIP_CERT).
// A default is applied only when none of its related variables is set, because the readers
// rank them: httpx prefers SSL_CERT_FILE over SSL_CERT_DIR and requests prefers
// REQUESTS_CA_BUNDLE over CURL_CA_BUNDLE, so defaulting one would silently override a
// custom setting of the other.
function applyManagedCertEnv(env, { file, dir, platform = process.platform }) {
  if (!hasEnvValue(env, 'SSL_CERT_FILE') && !hasEnvValue(env, 'SSL_CERT_DIR')) {
    setEnvValue(env, 'SSL_CERT_FILE', file)
    if (platform === 'win32') {
      // conda-forge OpenSSL on Windows points SSL_CERT_DIR at an empty directory, which uv treats
      // as an explicit (empty) certificate source. Give it the directory that holds the bundle.
      setEnvValue(env, 'SSL_CERT_DIR', dir)
    }
  }
  if (!hasEnvValue(env, 'REQUESTS_CA_BUNDLE') && !hasEnvValue(env, 'CURL_CA_BUNDLE')) {
    setEnvValue(env, 'REQUESTS_CA_BUNDLE', file)
  }
  if (!hasEnvValue(env, 'PIP_CERT')) {
    setEnvValue(env, 'PIP_CERT', file)
  }
  return env
}

// pip carries its own certifi copy and, from 24.2 on, loads it no matter what the environment
// says. The only way to retire a root from an existing environment's pip is to replace that file.
async function pipVendoredBundles(prefix, platform = process.platform) {
  const sitePackages = []
  if (platform === 'win32') {
    sitePackages.push(path.join(prefix, 'Lib', 'site-packages'))
  } else {
    const lib = path.join(prefix, 'lib')
    const entries = await fs.promises.readdir(lib).catch(() => [])
    for (const entry of entries) {
      if (/^python\d/.test(entry)) sitePackages.push(path.join(lib, entry, 'site-packages'))
    }
  }
  return sitePackages.map(dir => path.join(dir, 'pip', '_vendor', 'certifi', 'cacert.pem'))
}

const bundleCache = new Map()
async function readManagedBundle(file) {
  const stat = await fs.promises.stat(file)
  const cached = bundleCache.get(file)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data
  const data = await fs.promises.readFile(file)
  bundleCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data })
  return data
}

// Replaces pip's vendored cacert.pem under `prefix` with the managed bundle when they differ.
// The file is published with write-to-temp + rename, never edited in place: in conda
// environments pip's files are hardlinked from the package cache, and editing in place would
// change the cached copy too. Returns the paths that were replaced.
async function repairPipVendoredBundle(prefix, bundleFile, platform = process.platform) {
  const managed = await readManagedBundle(bundleFile).catch(() => null)
  if (!managed) return []
  const repaired = []
  for (const target of await pipVendoredBundles(prefix, platform)) {
    const stat = await fs.promises.stat(target).catch(() => null)
    if (!stat || !stat.isFile()) continue
    if (stat.size === managed.length) {
      const current = await fs.promises.readFile(target).catch(() => null)
      if (current && current.equals(managed)) continue
    }
    const temporary = path.join(path.dirname(target), `.cacert-${randomUUID()}.tmp`)
    try {
      await fs.promises.writeFile(temporary, managed, { mode: stat.mode & 0o777 })
      await fs.promises.rename(temporary, target)
      repaired.push(target)
    } finally {
      await fs.promises.rm(temporary, { force: true })
    }
  }
  return repaired
}

module.exports = {
  managedCertPaths,
  applyManagedCertEnv,
  pipVendoredBundles,
  repairPipVendoredBundle,
}

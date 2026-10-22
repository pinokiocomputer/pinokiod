const fs = require('fs/promises')
const path = require('path')

function pipConfigDisabledPath(platform) {
  // pip compares this string exactly with Python's os.devnull.
  return platform === 'win32' ? 'nul' : '/dev/null'
}

async function normalizeLegacyPipConfig(source, { platform, homedir }) {
  if (typeof source.PIP_CONFIG_FILE !== 'string') return source
  const legacyPath = path.resolve(homedir, 'pipconfig')
  const configuredPath = path.resolve(source.PIP_CONFIG_FILE)
  const comparable = value => platform === 'win32' ? value.toLowerCase() : value
  if (comparable(configuredPath) !== comparable(legacyPath)) return source

  try {
    // The old config may have been replaced with a directory, device, or pipe.
    if (!(await fs.stat(legacyPath)).isFile()) return source
    const contents = await fs.readFile(legacyPath, 'utf8')
    if (!/^\s*\[global\]\s+timeout\s*=\s*1000\s*$/.test(contents)) return source
  } catch (error) {
    // Failure to recognize the stock config must not prevent shell startup.
    if (error.code !== 'ENOENT') return source
  }
  // Existing ENVIRONMENT files point at this generated timeout-only config.
  // Retain customized configs as intentional overrides; never rewrite files.
  return { ...source, PIP_CONFIG_FILE: pipConfigDisabledPath(platform) }
}

module.exports = { normalizeLegacyPipConfig, pipConfigDisabledPath }

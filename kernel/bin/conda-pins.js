const semver = require('semver')
const path = require('path')
const { resolveAsarPath } = require('../util')
const PIP_WHEEL = require('../../system/pip_seed.json')

const CONDA_PIN_VERSION = "26.5.3"
// Conda 26.9.4 has no Python 3.10 builds. Apply its CA-bundle requirements
// explicitly while retaining the managed Python version required by apps.
const TLS_PACKAGE_MINIMUMS = {
  'ca-certificates': '2026.10.19',
  certifi: '2026.10.19',
}
// conda-forge's patched pip requires Python 3.11; this official wheel supports 3.10.
// Bootstrap URL and hash: https://discuss.python.org/t/109576
const PIP_MIN_VERSION = PIP_WHEEL.version
const PIP_SEED_SCRIPT = resolveAsarPath(path.resolve(__dirname, '../../system/repair_pip_seed.py'))
const TLS_PACKAGE_SPECS = Object.entries(TLS_PACKAGE_MINIMUMS).map(([name, version]) => `${name}>=${version}`)
const hasSecureTlsPackages = (versions = {}) => Object.entries(TLS_PACKAGE_MINIMUMS).every(([name, minimum]) => {
  const version = semver.coerce(versions[name])
  return version && semver.gte(version, minimum)
})
const PYTHON_PIN_VERSION = "3.10.20"
const PYTHON_INSTALL_SPEC = `python=${PYTHON_PIN_VERSION}`
const WINDOWS_PYTHON_SSL_FIX_SPEC = `${PYTHON_INSTALL_SPEC}=*_1_cpython`

const isExpectedCondaPinned = (version) => String(version) === CONDA_PIN_VERSION

const condaBuildNumber = (build) => {
  const chunks = String(build || "").split("_").reverse()
  const buildNumber = chunks.find((chunk) => /^\d+$/.test(chunk))
  return buildNumber ? Number(buildNumber) : null
}

const isExpectedPythonPinned = (platform, version, build) => {
  const coerced = semver.coerce(version)
  if (!coerced) {
    return false
  }
  if (!semver.eq(coerced, PYTHON_PIN_VERSION)) {
    return false
  }
  if (platform === "win32") {
    const buildNumber = condaBuildNumber(build)
    return typeof buildNumber === "number" && buildNumber >= 1
  }
  return true
}

module.exports = {
  CONDA_PIN_VERSION,
  PIP_MIN_VERSION,
  PIP_WHEEL,
  PIP_SEED_SCRIPT,
  TLS_PACKAGE_SPECS,
  hasSecureTlsPackages,
  PYTHON_INSTALL_SPEC,
  WINDOWS_PYTHON_SSL_FIX_SPEC,
  isExpectedCondaPinned,
  isExpectedPythonPinned,
}

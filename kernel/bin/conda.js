const fs = require('fs')
const { glob } = require('glob')
const semver = require('semver')
const { createHash, randomUUID } = require('crypto')
const { isPathRemovalBlockedError, removePath } = require('../path_removal')
const { buildCondaListFromMeta, managedCondaRuns, hasSecureManagedPip, hasSecureManagedPipSeed, runPipSeedRepair } = require('./conda-meta')
const {
  CONDA_PIN_VERSION,
  PIP_WHEEL,
  TLS_PACKAGE_SPECS,
  hasSecureTlsPackages,
  PYTHON_INSTALL_SPEC,
  WINDOWS_PYTHON_SSL_FIX_SPEC,
  isExpectedCondaPinned,
  isExpectedPythonPinned,
} = require('./conda-pins')

const MINIFORGE_RELEASE = "26.3.2-3"
const MINIFORGE_BASE_URL = `https://github.com/conda-forge/miniforge/releases/download/${MINIFORGE_RELEASE}`
// GitHub's published SHA-256 asset digests for Miniforge 26.3.2-3.
const MINIFORGE_SHA256 = {
  darwin: {
    x64: '39273e4c89a0a1af4538010615d44ae8f44e1af41007e02def593d20f316b003',
    arm64: '59168f1e24d0a4ad9932021170809fca836cd240e183eeeb331d5bcfc0098168',
  },
  linux: {
    x64: '848194851a98903134187fbb4ab50efe87b003e0c0f808f97644b7524a62bf2c',
    arm64: '2c113a69297e612b01ca0f320c22a3107a11f2ab9b573d79ac868a175945ce29',
  },
  win32: { x64: '14a8635465b5190537ddad6286746ffebbc55a1ed2a7bb14a506595fe3191e1e' },
}
const CONDA_ROOT_DIR = "miniforge"
const LEGACY_CONDA_ROOT_DIR = "miniconda"

class Conda {
  description = "Pinokio uses Conda to install various useful programs in an isolated manner."
  urls = {
    darwin: {
      x64: `${MINIFORGE_BASE_URL}/Miniforge3-MacOSX-x86_64.sh`,
      arm64: `${MINIFORGE_BASE_URL}/Miniforge3-MacOSX-arm64.sh`
    },
    win32: {
      x64: `${MINIFORGE_BASE_URL}/Miniforge3-Windows-x86_64.exe`,
    },
    linux: {
      x64: `${MINIFORGE_BASE_URL}/Miniforge3-Linux-x86_64.sh`,
      arm64: `${MINIFORGE_BASE_URL}/Miniforge3-Linux-aarch64.sh`
    }
  }
  installer = {
    darwin: "installer.sh",
    win32: "installer.exe",
    linux: "installer.sh"
  }
  paths = {
    darwin: [ `${CONDA_ROOT_DIR}/etc/profile.d`, `${CONDA_ROOT_DIR}/bin`, `${CONDA_ROOT_DIR}/condabin`, `${CONDA_ROOT_DIR}/lib`, `${CONDA_ROOT_DIR}/Library/bin`, `${CONDA_ROOT_DIR}/pkgs`, CONDA_ROOT_DIR ],
    win32: [`${CONDA_ROOT_DIR}/etc/profile.d`, `${CONDA_ROOT_DIR}/bin`, `${CONDA_ROOT_DIR}/Scripts`, `${CONDA_ROOT_DIR}/condabin`, `${CONDA_ROOT_DIR}/lib`, `${CONDA_ROOT_DIR}/Library/bin`, `${CONDA_ROOT_DIR}/pkgs`, CONDA_ROOT_DIR],
    linux: [`${CONDA_ROOT_DIR}/etc/profile.d`, `${CONDA_ROOT_DIR}/bin`, `${CONDA_ROOT_DIR}/condabin`, `${CONDA_ROOT_DIR}/lib`, `${CONDA_ROOT_DIR}/Library/bin`, `${CONDA_ROOT_DIR}/pkgs`, CONDA_ROOT_DIR]
  }
  pinnedPackages() {
    return [
      `conda ==${CONDA_PIN_VERSION}`,
      ...TLS_PACKAGE_SPECS,
    ].join("\n")
  }
  async hasCondaMeta() {
    return await this.kernel.exists(`bin/${CONDA_ROOT_DIR}/conda-meta`)
  }
  async verifyInstaller(installer) {
    const expected = MINIFORGE_SHA256[this.kernel.platform]?.[this.kernel.arch]
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(this.kernel.bin.path(installer))) {
      hash.update(chunk)
    }
    if (!expected || hash.digest('hex') !== expected) {
      throw new Error('Miniforge installer SHA-256 verification failed. The installer was not run and existing environments were preserved.')
    }
  }
  async cachePipWheel(ondata) {
    const destination = this.kernel.bin.path(PIP_WHEEL.filename)
    const verified = async file => {
      const hash = createHash('sha256')
      try {
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
        return hash.digest('hex') === PIP_WHEEL.sha256
      } catch (error) {
        if (error.code === 'ENOENT') return false
        throw error
      }
    }
    if (await verified(destination)) return destination
    const temporary = `.pip-seed-${randomUUID()}.whl`
    const temporaryPath = this.kernel.bin.path(temporary)
    try {
      await this.kernel.bin.download(PIP_WHEEL.url, temporary, ondata)
      if (!(await verified(temporaryPath))) throw new Error('Pip wheel SHA-256 verification failed; the runtime was not changed.')
      await fs.promises.rename(temporaryPath, destination)
    } finally {
      await fs.promises.rm(temporaryPath, { force: true })
    }
    return destination
  }
  async preparePipSeed(ondata) {
    const wheel = await this.cachePipWheel(ondata)
    await runPipSeedRepair(this.kernel.bin.path(CONDA_ROOT_DIR), wheel, this.kernel.platform)
  }
  env() {
    let base = {
      CONDA_PREFIX: this.kernel.bin.path(CONDA_ROOT_DIR),
      CONDA_ENVS_PATH: this.kernel.bin.path(`${CONDA_ROOT_DIR}/envs`),
      CONDA_PKGS_DIRS: this.kernel.bin.path(`${CONDA_ROOT_DIR}/pkgs`),
      PYTHON: this.kernel.bin.path(`${CONDA_ROOT_DIR}/python`),
      PATH: this.paths[this.kernel.platform].map((p) => {
        return this.kernel.bin.path(p)
      })
    }
    if (this.kernel.platform === "win32") {
      base.CONDA_BAT = this.kernel.bin.path(`${CONDA_ROOT_DIR}/condabin/conda.bat`)
      base.CONDA_EXE = this.kernel.bin.path(`${CONDA_ROOT_DIR}/Scripts/conda.exe`)
      base.CONDA_PYTHON_EXE = this.kernel.bin.path(`${CONDA_ROOT_DIR}/Scripts/python`)
    }
    if (this.kernel.platform === 'darwin') {
      base.TCL_LIBRARY = this.kernel.bin.path(`${CONDA_ROOT_DIR}/lib/tcl8.6`)
      base.TK_LIBRARY = this.kernel.bin.path(`${CONDA_ROOT_DIR}/lib/tk8.6`)
    }
    return base
  }
  async init() {
    if (this.kernel.homedir) {
        console.log("condarc init")
        await fs.promises.writeFile(this.kernel.path('condarc'), `channels:
  - conda-forge
channel_priority: flexible
create_default_packages:
  - ${PYTHON_INSTALL_SPEC}
${TLS_PACKAGE_SPECS.map(spec => `  - ${spec}`).join("\n")}
envs_dirs:
  - ${this.kernel.bin.path(`${CONDA_ROOT_DIR}/envs`)}
pkgs_dirs:
  - ${this.kernel.bin.path(`${CONDA_ROOT_DIR}/pkgs`)}
remote_connect_timeout_secs: 20.0
remote_read_timeout_secs: 300.0
remote_max_retries: 6
report_errors: false`)
      let pinned_exists = await this.hasCondaMeta()
      if (pinned_exists) {
        await fs.promises.writeFile(this.kernel.path(`bin/${CONDA_ROOT_DIR}/conda-meta/pinned`), this.pinnedPackages())
        await this.ensureCompatibilityAlias()
      }
    }
  }
  async check({ pipSeed = true } = {}) {
    let res = await buildCondaListFromMeta(this.kernel.bin.path(CONDA_ROOT_DIR))

    let lines = res.response.split(/[\r\n]+/)
    let conda_check = {}
    let conda = new Set()
    let conda_versions = {}
    let conda_builds = {}
    let start = false
    for(let line of lines) {
      if (start) {
        let chunks = line.split(/\s+/).filter(x => x)
        if (chunks.length > 2) {
          let name = chunks[0]
          let version = chunks[1]
          let build = chunks[2]
          conda.add(name)
          conda_versions[name] = version
          conda_builds[name] = build
          if (name === "conda") {
            conda_check.conda = isExpectedCondaPinned(version)
          }
          // check conda-libmamba-solver is up to date
          // sometimes it just fails silently so need to check
          if (name === "conda-libmamba-solver") {
            let coerced = semver.coerce(version)
            let mamba_requirement = ">=25.4.0"
            if (semver.satisfies(coerced, mamba_requirement)) {
              conda_check.mamba = true
            }
          }

          if (name === "python") {
            conda_check.python = isExpectedPythonPinned(this.kernel.platform, version, build)
          }
        }
      } else {
        if (/.*name.*version.*build.*channel/i.test(line)) {
          start = true 
        }
      }
    }
    this.kernel.bin.installed.conda = conda
    this.kernel.bin.installed.conda_versions = conda_versions
    this.kernel.bin.installed.conda_builds = conda_builds
    if (!(conda_check.conda && conda_check.mamba && conda_check.python && hasSecureTlsPackages(conda_versions))) {
      return false
    }
    return await hasSecureManagedPip(this.kernel.bin.path(CONDA_ROOT_DIR), this.kernel.platform) &&
      (!pipSeed || await hasSecureManagedPipSeed(this.kernel.bin.path(CONDA_ROOT_DIR), this.kernel.bin.path(PIP_WHEEL.filename), this.kernel.platform)) &&
      await managedCondaRuns(this.kernel.bin.path(CONDA_ROOT_DIR), this.kernel.platform)
  }
  async install(req, ondata) {
    await this.check()
    const { conda_versions: versions, conda_builds: builds } = this.kernel.bin.installed
    if (isExpectedCondaPinned(versions.conda) &&
        isExpectedPythonPinned(this.kernel.platform, versions.python, builds.python) &&
        await managedCondaRuns(this.kernel.bin.path(CONDA_ROOT_DIR), this.kernel.platform)) {
      await this.init()
      const solverReady = semver.satisfies(semver.coerce(versions['conda-libmamba-solver']) || '0.0.0', '>=25.4.0')
      if (solverReady && hasSecureTlsPackages(versions) && await hasSecureManagedPip(this.kernel.bin.path(CONDA_ROOT_DIR), this.kernel.platform)) {
        // Seed/cache damage is repaired without reinstalling Python or Conda.
        await this.preparePipSeed(ondata)
        if (!(await this.check())) throw new Error('Managed Python pip seed repair failed; existing environments were preserved.')
        return
      }
      // Refresh a working runtime in place, preserving named app environments.
      await this.cachePipWheel(ondata)
      if (!solverReady || !hasSecureTlsPackages(versions)) {
        const result = await this.kernel.bin.exec({
          message: [
            `conda install -y${solverReady ? '' : ' --solver classic'} --override-channels -c conda-forge "${this.kernel.platform === "win32" ? WINDOWS_PYTHON_SSL_FIX_SPEC : PYTHON_INSTALL_SPEC}" "conda-libmamba-solver>=25.4.0" ${TLS_PACKAGE_SPECS.map(spec => `"${spec}"`).join(" ")}`,
          ],
        }, ondata)
        if (result?.error?.length) throw new Error("Conda certificate update failed; existing environments were preserved.")
      }
      if (!(await hasSecureManagedPip(this.kernel.bin.path(CONDA_ROOT_DIR), this.kernel.platform))) {
        const pip = await this.kernel.bin.exec({
          message: { _: ['python', '-I', '-m', 'pip', '--isolated', 'install', '--no-index', PIP_WHEEL.filename] },
        }, ondata)
        if (pip?.error?.length) throw new Error("Conda certificate update failed; existing environments were preserved.")
      }
      await this.preparePipSeed(ondata)
      if (!(await this.check())) throw new Error("Conda certificate update failed; existing environments were preserved.")
      return
    }
    for(let i=0; i<5; i++) {
      await this._install(req, ondata)
      let installed = await this.check({ pipSeed: false })
      if (installed) {
        if (!(await hasSecureManagedPipSeed(this.kernel.bin.path(CONDA_ROOT_DIR), this.kernel.bin.path(PIP_WHEEL.filename), this.kernel.platform))) {
          throw new Error('Managed Python pip seed verification failed; the runtime was preserved.')
        }
        console.log("Conda properly installed and updated")
        return
      } else {
        console.log("Conda NOT roperly installed and updated. Trying again...")
      }
    }
  }
  async _install(req, ondata) {
    await this.cachePipWheel(ondata)
    const installer_url = this.urls[this.kernel.platform][this.kernel.arch]
    const installer = this.installer[this.kernel.platform]
    const install_path = this.kernel.bin.path(CONDA_ROOT_DIR)
    const legacy_path = this.kernel.bin.path(LEGACY_CONDA_ROOT_DIR)
    let install_path_exists = await this.kernel.exists(`bin/${CONDA_ROOT_DIR}`)
    let legacy_path_exists = await this.kernel.exists(`bin/${LEGACY_CONDA_ROOT_DIR}`)
    if (install_path_exists || legacy_path_exists) {
      console.log("Install path already exists. Will replace after installer download...", install_path)
    } else {
      console.log("Install path does not exist. Installing...")
    }

    ondata({ raw: `downloading installer: ${installer_url}...\r\n` })
    await this.kernel.bin.download(installer_url, installer, ondata)
    await this.verifyInstaller(installer)

    const caddy = this.kernel.bin.mod && this.kernel.bin.mod.caddy
    if (caddy && typeof caddy.running === "function" && await caddy.running()) {
      ondata({ raw: `stopping Home Server before replacing Miniforge...\r\n` })
      await caddy.stop()
    }

    if (this.kernel.anywhere) {
      ondata({ raw: `stopping Pinokio Anywhere before replacing Miniforge...\r\n` })
      await this.kernel.anywhere.stop()
    }

    legacy_path_exists = await this.kernel.exists(`bin/${LEGACY_CONDA_ROOT_DIR}`)
    if (legacy_path_exists) {
      console.log("Removing legacy install path...", legacy_path)
      await this.removeInstallPath(legacy_path, ondata)
    }
    install_path_exists = await this.kernel.exists(`bin/${CONDA_ROOT_DIR}`)
    if (install_path_exists) {
      console.log("Removing existing install path...", install_path)
      ondata({ raw: `removing existing Miniforge installation...\r\n` })
      await this.removeInstallPath(install_path, ondata)
      ondata({ raw: `existing Miniforge installation removed.\r\n` })
    }

    // 2. run the script
    ondata({ raw: `running installer: ${installer}...\r\n` })

    let cmd
    if (this.kernel.platform === "win32") {
      cmd = `start /wait ${installer} /InstallationType=JustMe /RegisterPython=0 /S /D=${install_path}`
    } else {
      cmd = `bash ${installer} -b -p ${install_path}`
    }
    ondata({ raw: `${cmd}\r\n` })
    ondata({ raw: `path: ${this.kernel.bin.path()}\r\n` })
    await this.kernel.bin.exec({ message: cmd, conda: { skip: true } }, (stream) => {
      ondata(stream)
    })

    // set pinned
    let pinned_exists = await this.kernel.exists(`bin/${CONDA_ROOT_DIR}/conda-meta`)
    if (pinned_exists) {
      await fs.promises.writeFile(this.kernel.path(`bin/${CONDA_ROOT_DIR}/conda-meta/pinned`), this.pinnedPackages())
    }

    const dependencies = new Set(Array.isArray(req.dependencies) ? req.dependencies : [])
    let mods = this.kernel.bin.mods.filter((m) => {
      return dependencies.has(m.name)
    }).map((m) => {
      if (m.mod.cmd) {
        return m.mod.cmd()
      } else {
        return ""
      }
    }).join(" ")
    console.log("Conda dependencies to install", { mods })

    let condaPackages = [
      `"conda=${CONDA_PIN_VERSION}"`,
      this.kernel.platform === "win32" ? `"${WINDOWS_PYTHON_SSL_FIX_SPEC}"` : `"${PYTHON_INSTALL_SPEC}"`,
      `"conda-libmamba-solver>=25.4.0"`,
      ...TLS_PACKAGE_SPECS.map(spec => `"${spec}"`),
    ]

    let cmds = [
      "conda clean -y --all",
      `conda install -y --override-channels -c conda-forge ${condaPackages.join(" ")} ${mods}`.trim(),
      { _: ['python', '-I', '-m', 'pip', '--isolated', 'install', '--no-index', PIP_WHEEL.filename] },
    ]
    await this.kernel.bin.exec({
      message: cmds,
      env: {
        PIP_REQUIRE_VIRTUALENV: "false"
      }
    }, (stream) => {
      ondata(stream)
    })
    await this.preparePipSeed(ondata)
    if (this.kernel.platform === "win32") {
      // copy python.exe to python3.exe so you can run with both python3 and python
      await fs.promises.copyFile(
        this.kernel.bin.path(CONDA_ROOT_DIR, "python.exe"),
        this.kernel.bin.path(CONDA_ROOT_DIR, "python3.exe"),
      )
    }
    await this.ensureCompatibilityAlias()
    ondata({ raw: `Install finished\r\n` })
    await this.kernel.bin.rm(installer, ondata)
  }
  async removeInstallPath(target, ondata) {
    try {
      await removePath(target)
    } catch (error) {
      if (isPathRemovalBlockedError(error)) {
        if (typeof ondata === "function") {
          ondata(error.toJSON(), "path.remove.blocked")
        }
        throw new Error(`__PINOKIO_BLOCKER__ ${error.message}`)
      }
      const reason = error && (error.code || error.message) ? error.code || error.message : String(error)
      throw new Error([
        `Pinokio needs to replace the Conda runtime at ${target}, but it could not delete that folder.`,
        "Close Pinokio and any terminals or editors using Pinokio, delete that folder manually, then reopen Pinokio.",
        `Original error: ${reason}`,
      ].join("\n"))
    }
  }
  async ensureCompatibilityAlias() {
    const target = this.kernel.bin.path(CONDA_ROOT_DIR)
    const alias = this.kernel.bin.path(LEGACY_CONDA_ROOT_DIR)
    if (!(await this.hasCondaMeta())) {
      return
    }
    const aliasExists = await fs.promises.lstat(alias).then(() => true).catch(() => false)
    if (aliasExists) {
      return
    }
    try {
      await fs.promises.symlink(target, alias, this.kernel.platform === "win32" ? "junction" : "dir")
    } catch (error) {
      console.warn("Could not create Conda compatibility alias", error && error.message ? error.message : error)
    }
  }
  async exists(pattern) {
    let paths = this.paths[this.kernel.platform]
    for(let p of paths) {
      const found = await glob(pattern, {
        cwd: this.kernel.bin.path(p)
      })
      if (found && found.length > 0) {
        return true
      }
    }
    return false
  }

  async installed() {
    for(let p of this.paths[this.kernel.platform]) {
      let e = await this.kernel.bin.exists(p)
      if (e && this.kernel.bin.correct_conda) {
        return true
      }
    }
    return false
  }

  async uninstall(req, ondata) {
    await this.kernel.bin.rm(LEGACY_CONDA_ROOT_DIR, ondata)
    return this.kernel.bin.rm(CONDA_ROOT_DIR, ondata)
  }

  onstart() {
    if (this.kernel.platform === "win32") {
      return ["conda_hook"]
    } else {
      //return ['eval \"$(conda shell.bash hook)\"']
      return ['eval "$(conda shell.bash hook)"']
    }
  }

}
module.exports = Conda

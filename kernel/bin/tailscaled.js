const path = require('path')
const fs = require('fs')
const { execFile } = require('child_process')
const { promisify } = require('util')
const run = promisify(execFile)

const VERSION = '1.104.1'

class Tailscaled {
  description = "Installs the Tailscale daemon for Pinokio Anywhere: reach this Pinokio and its apps from your phone or another computer over a private network."
  cmd() {
    return `tailscaled=${VERSION} tailscale=${VERSION}`
  }
  binPath() {
    if (this.kernel.platform === "win32") {
      return this.kernel.bin.path("miniforge", "Library", "bin", "tailscaled.exe")
    }
    return this.kernel.bin.path("miniforge", "bin", "tailscaled")
  }
  cliPath() {
    return path.join(path.dirname(this.binPath()), this.kernel.platform === 'win32' ? 'tailscale.exe' : 'tailscale')
  }
  async install(req, ondata) {
    await this.kernel.bin.exec({
      message: [
        // a stale libmamba index cache reports the package as missing even
        // though `conda search` sees it; clearing just the index fixes that.
        "conda clean -y -i",
        `conda install -y --override-channels -c conda-forge ${this.cmd()}`
      ]
    }, ondata)
  }
  async installed() {
    try {
      const conda = this.kernel.bin.installed && this.kernel.bin.installed.conda
      if (!conda || !['tailscaled', 'tailscale'].every((name) => conda.has(name))) {
        return false
      }
      const versions = this.kernel.bin.installed.conda_versions || {}
      for (const [name, bin] of [['tailscaled', this.binPath()], ['tailscale', this.cliPath()]]) {
        if (versions[name] !== VERSION) return false
        const stat = await fs.promises.stat(bin)
        const key = `${bin}:${stat.mtimeMs}:${stat.size}`
        if (!this.verified) this.verified = new Set()
        if (!this.verified.has(key)) {
          const { stdout } = await run(bin, ['--version'], { shell: false, windowsHide: true, timeout: 5000 })
          if (stdout.trim().split(/\s/)[0] !== VERSION) return false
          this.verified.add(key)
        }
      }
      return true
    } catch (e) {
      console.log("tailscaled installed check error", e)
      return false
    }
  }
  // Called by kernel.bin.init() for every module: resume the daemon when the
  // user had Pinokio Anywhere switched on.
  async start() {
    const anywhere = this.kernel.anywhere
    if (!anywhere || typeof anywhere.autostart !== "function") {
      return
    }
    // not awaited: a slow or broken daemon must not hold up the rest of bin init
    anywhere.autostart().catch((e) => {
      console.log("[anywhere] autostart failed", e && e.message ? e.message : e)
    })
  }
  async uninstall(req, ondata) {
    ondata({ raw: "stopping Pinokio Anywhere\r\n" })
    if (this.kernel.anywhere && typeof this.kernel.anywhere.stop === "function") {
      await this.kernel.anywhere.stop()
    }
    ondata({ raw: "cleaning up\r\n" })
    await this.kernel.bin.exec({
      message: `conda remove -y tailscaled tailscale`,
    }, ondata)
    ondata({ raw: "finished cleaning up\r\n" })
  }
}
module.exports = Tailscaled

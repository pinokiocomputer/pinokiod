// Which console layer a shell starts on, on Windows.
//
// Every Windows shell runs behind a console layer (ConPTY) that sits between
// the program and the terminal page. There are two copies of it: the one built
// into Windows, and a newer one the pty library ships with itself.
//
// The copy built into Windows 10 dates from around 2020 and is no longer
// updated. It keeps a full-screen program's "I own the screen" and "send me the
// mouse" requests to itself, so the page never hears them: it keeps its own
// scrollback and scrollbar next to the one the program draws, and the wheel and
// clicks never reach the program. The shipped copy passes both on.
//
// So shells on Windows 10 start on the shipped copy. Windows 11 and later keep
// the one built into Windows, and anywhere but Windows nothing here does
// anything.
const fs = require('fs')
const os = require('os')
const path = require('path')

// the first Windows 11 build
const WINDOWS_11_BUILD = 22000

// Inside the desktop app the library resolves to a path in the app archive
// (app.asar), while its native module and these files are real files in the
// folder beside it (app.asar.unpacked). Files put there when the app is built
// are not listed in the archive, so they are only found by the real path.
const outsideArchive = (dir, sep = path.sep) => dir.split(`app.asar${sep}`).join(`app.asar.unpacked${sep}`)

// Where the copy has to be for the library to load it: next to its native module.
const bundledFiles = () => {
  const root = path.dirname(require.resolve('@homebridge/node-pty-prebuilt-multiarch/package.json'))
  const dir = path.join(outsideArchive(root), 'build', 'Release', 'conpty')
  return ['conpty.dll', 'OpenConsole.exe'].map((file) => path.join(dir, file))
}

// A shell asked to use the copy while a file is missing does not start at all,
// so the copy is used only when both files are there.
const bundledAvailable = (files = bundledFiles()) => {
  try {
    return files.every((file) => fs.existsSync(file))
  } catch (_) {
    return false
  }
}

// `release` is os.release(), "10.0.19045" on Windows 10 22H2. A version that
// cannot be read counts as not Windows 10.
const isWindows10 = (release = os.release()) => {
  const match = /^\d+\.\d+\.(\d+)/.exec(release || "")
  const build = match ? parseInt(match[1], 10) : 0
  return build > 0 && build < WINDOWS_11_BUILD
}

// Extra options for the pty library when a shell is started.
const ptyOptions = (kernel, available = bundledAvailable, release) => {
  if (!kernel || kernel.platform !== "win32") return {}
  if (!isWindows10(release)) return {}
  return available() ? { useConptyDll: true } : {}
}

module.exports = { ptyOptions, isWindows10, bundledAvailable, bundledFiles, outsideArchive }

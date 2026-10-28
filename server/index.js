const express = require('express');
const querystring = require("querystring");
const diff = require('diff')
const kill = require('kill-sync')
const { isBinaryFile } = require("isbinaryfile");
const { glob, sync, hasMagic } = require('glob-gitignore')
const portfinder = require('portfinder-cp');
const proxy = require('express-http-proxy-cp');
const sudo = require("sudo-prompt-programfiles-x86");
const compressing = require('compressing');
const { rimraf } = require('rimraf')
const { createHttpTerminator } = require('http-terminator')
const cookieParser = require('cookie-parser');
const session = require('express-session');
const mime = require('mime-types')
const httpserver = require('http');
const cors = require('cors');
const path = require("path")
const fs = require('fs');
const os = require('os')
const { fork, execFile } = require('child_process');
const semver = require('semver')
const fse = require('fs-extra')
const QRCode = require('qrcode')
const axios = require('axios')
const crypto = require('crypto')
const system = require('systeminformation')
const serveIndex = require('./serveIndex')
const registerFileRoutes = require('./routes/files')
const registerAppRoutes = require('./routes/apps')
const registerConnectRoutes = require('./routes/connect')
const ServerAutolaunch = require('./autolaunch')
const Git = require("../kernel/git")
const TerminalApi = require('../kernel/api/terminal')
const PluginSources = require("../kernel/plugin_sources")
const ManagedSkills = require("../kernel/managed_skills")
const { rewriteHref: rewriteAnywhereHref, LOOPBACK_HOSTS: ANYWHERE_LOOPBACK_HOSTS } = require("../kernel/anywhere/serve")
const { menuTargets: launcherMenuTargets, isWebUrl } = require("../kernel/api/launcher_target")
const { isPathRemovalBlockedError, removePath } = require("../kernel/path_removal")

// a menu href whose query says "show, don't run" on the desktop (file view, editor, raw file, view source)
const isInterfaceLink = (input) => "fs" in input || "command" in input || "raw" in input || input.mode === "source"

const git = require('isomorphic-git')
const http = require('isomorphic-git/http/node')
const marked = require('marked')
const multer = require('multer');
const ini = require('ini')
//const localtunnel = require('localtunnel');
//const ngrok = require("@ngrok/ngrok");

const ejs = require('ejs');

const DEFAULT_PORT = 42000
const NOTIFICATION_SOUND_EXTENSIONS = new Set(['.aac', '.flac', '.m4a', '.mp3', '.ogg', '.wav', '.webm'])
const LOG_STREAM_INITIAL_BYTES = 512 * 1024
const LOG_STREAM_KEEPALIVE_MS = 25000
const DEFAULT_REGISTRY_URL = 'https://pinokio.co'
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const NON_INTERACTIVE_GIT_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  GCM_INTERACTIVE: "never"
}

const ex = fn => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};




const Socket = require('./socket')
const Kernel = require("../kernel")
const packagejson = require("../package.json")
const Environment = require("../kernel/environment")
const Cloudflare = require("../kernel/api/cloudflare")
const Util = require("../kernel/util")
const Info = require("../kernel/info")
const WorkspaceStatusManager = require("../kernel/workspace_status")

const Setup = require("../kernel/bin/setup")
const { createTerminalSessionHelpers } = require("./lib/terminal_session_helpers")
const { createLauncherInstructionBootstrap } = require("./lib/launcher_instruction_bootstrap")
const { createTerminalGitResetHandler } = require("./lib/terminal_git_reset")
const { createDesktopEventRouter } = require("./lib/desktop_event_router")
const { deletePluginFolder } = require("./lib/plugin_delete")
const { createInjectRouter, resolveInjectList } = require("./lib/inject_router")
const { createTaskPackageService } = require("./lib/task_packages")
const { createTaskWorkspaceLinkService } = require("./lib/task_workspace_links")
const { createContentValidationService } = require("./lib/content_validation")
const { buildSecureRouterDebugSnapshot, createSecureRouterDebugStore } = require("./lib/secure_router_debug")
const logRedaction = require("./lib/log_redaction")
const privacyFilterCache = require("./lib/privacy_filter_cache")
const AppRegistryService = require("./lib/app_registry")
const AppLogService = require("./lib/app_logs")
const AppLogReportService = require("./lib/app_log_report")
const AppSearchService = require("./lib/app_search")
const AppPreferencesService = require("./lib/app_preferences")
const ResourceUsageService = require("../kernel/resource_usage")

function normalize(str) {
  if (!str) return '';
  return (str.endsWith('\n') ? str : str + '\n').replace(/\r\n/g, '\n');
}

function cloneWithFunctionRefs(value, seen = new WeakMap()) {
  if (value === null || value === undefined) {
    return value
  }
  const valueType = typeof value
  if (valueType !== "object") {
    return value
  }
  if (seen.has(value)) {
    return seen.get(value)
  }
  if (Array.isArray(value)) {
    const arr = []
    seen.set(value, arr)
    for (const item of value) {
      arr.push(cloneWithFunctionRefs(item, seen))
    }
    return arr
  }
  if (value instanceof Date) {
    return new Date(value.getTime())
  }
  if (value instanceof RegExp) {
    return new RegExp(value)
  }
  if (value instanceof Map) {
    const map = new Map()
    seen.set(value, map)
    for (const [key, entry] of value.entries()) {
      map.set(cloneWithFunctionRefs(key, seen), cloneWithFunctionRefs(entry, seen))
    }
    return map
  }
  if (value instanceof Set) {
    const set = new Set()
    seen.set(value, set)
    for (const entry of value.values()) {
      set.add(cloneWithFunctionRefs(entry, seen))
    }
    return set
  }
  const clone = {}
  seen.set(value, clone)
  for (const key of Object.keys(value)) {
    const entry = value[key]
    clone[key] = typeof entry === "function" ? entry : cloneWithFunctionRefs(entry, seen)
  }
  return clone
}

function safeStructuredClone(value) {
  try {
    return structuredClone(value)
  } catch (error) {
    return cloneWithFunctionRefs(value)
  }
}

class Server {
  constructor(config) {
    this.tabs = {}
    this.agent = config.agent
    this.port = DEFAULT_PORT
//    this.port = config.port
    this.kernel = new Kernel(config.store)
//    this.tunnels = {}
    this.version = {
      pinokiod: packagejson.version,
      pinokio: config.version
    }

    this.newsfeed = config.newsfeed
    this.profile = config.profile
    this.discover_dark = config.discover_dark
    this.discover_light = config.discover_light
    this.site = config.site
    this.portal = config.portal
    this.install = config.install
    this.kernel.version = this.version
    this.upload = multer();
    this.cf = new Cloudflare()
    this.gitStatusIgnorePatterns = [
      /(^|\/)node_modules\//,
//      /(^|\/)vendor\//,
      /(^|\/)__pycache__\//,
//      /(^|\/)build\//,
//      /(^|\/)dist\//,
//      /(^|\/)tmp\//,
      /(^|\/)\.cache\//,
      /(^|\/)\.ruff_cache\//,
      /(^|\/)\.tox\//,
      /(^|\/)\.terraform\//,
      /(^|\/)\.parcel-cache\//,
      /(^|\/)\.webpack\//,
      /(^|\/)\.mypy_cache\//,
      /(^|\/)\.pytest_cache\//,
      /(^|\/)\.git\//
    ]
    this.workspaceStatus = new WorkspaceStatusManager({
      enableWatchers: process.env.PINOKIO_DISABLE_WATCH === '1' ? false : true,
      fallbackIntervalMs: 60000,
    })
    this.appRegistry = new AppRegistryService({ kernel: this.kernel })
    this.appPreferences = new AppPreferencesService({ kernel: this.kernel })
    this.kernel.appPreferences = this.appPreferences
    this.resourceUsage = new ResourceUsageService({ kernel: this.kernel })
    this.appLogs = new AppLogService({ registry: this.appRegistry })
    this.appLogReports = new AppLogReportService({ registry: this.appRegistry, kernel: this.kernel })
    this.appSearch = new AppSearchService({
      kernel: this.kernel,
      registry: this.appRegistry,
      preferences: this.appPreferences
    })
    this.desktopEventRouter = createDesktopEventRouter({ kernel: this.kernel })
    this.injectRouter = createInjectRouter({ kernel: this.kernel })
    this.autolaunch = new ServerAutolaunch(this)

    // sometimes the C:\Windows\System32 is not in PATH, need to add
    let platform = os.platform()
    if (platform === 'win32') {
      let PATH_KEY;
      if (process.env.Path) {
        PATH_KEY = "Path"
      } else if (process.env.PATH) {
        PATH_KEY = "PATH"
      }
      process.env[PATH_KEY] = [
        "C:\\Windows\\System32",
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0",
        process.env[PATH_KEY]
      ].join(path.delimiter)
    }
    if (platform === "linux") {
      process.env.WEBKIT_DISABLE_DMABUF_RENDERER = 1
    }

      
//    process.env.CONDA_LIBMAMBA_SOLVER_DEBUG_LIBSOLV = 1
    this.startup_status = {
      server_ready: false,
      sys_ready: false,
      managed_ready: false,
      upgrade_in_progress: false,
      phase: "idle",
      error: null,
      started_at: null,
      updated_at: new Date().toISOString()
    }
    this.startup_status_run_id = 0
    this.secure_router_debug = createSecureRouterDebugStore()
    this.installFatalHandlers()
  }
  setStartupStatus(patch = {}) {
    const next = {
      ...(this.startup_status && typeof this.startup_status === "object" ? this.startup_status : {}),
      ...patch
    }
    next.updated_at = new Date().toISOString()
    this.startup_status = next
    return next
  }
  getStartupStatus() {
    const status = this.startup_status && typeof this.startup_status === "object"
      ? this.startup_status
      : {}
    const requirements_pending = !(this.kernel && this.kernel.bin && this.kernel.bin.installed_initialized)
    const server_ready = !!status.server_ready
    const sys_ready = !!status.sys_ready
    const managed_ready = !!status.managed_ready
    const startup_pending = !(server_ready && sys_ready && managed_ready)
    return {
      server_ready,
      sys_ready,
      managed_ready,
      startup_pending,
      requirements_pending,
      upgrade_in_progress: !!status.upgrade_in_progress,
      phase: typeof status.phase === "string" && status.phase ? status.phase : (startup_pending ? "warming" : "ready"),
      error: status.error || null,
      started_at: status.started_at || null,
      updated_at: status.updated_at || null
    }
  }
  installFatalHandlers() {
    if (this.fatalHandlersInstalled) {
      return
    }
    const normalizeError = (value, origin) => {
      if (value instanceof Error) {
        return value
      }
      if (value && typeof value === 'object') {
        try {
          return new Error(`${origin || 'error'}: ${JSON.stringify(value)}`)
        } catch (_) {
          return new Error(String(value))
        }
      }
      if (typeof value === 'string') {
        return new Error(value)
      }
      return new Error(`${origin || 'error'}: ${String(value)}`)
    }
    const invoke = (value, origin) => {
      const error = normalizeError(value, origin)
      try {
        const maybePromise = this.handleFatalError(error, origin)
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch((fatalErr) => {
            console.error('Fatal handler rejection:', fatalErr)
            try {
              process.exit(1)
            } catch (_) {
              // ignore
            }
          })
        }
      } catch (fatalErr) {
        console.error('Fatal handler threw:', fatalErr)
        try {
          process.exit(1)
        } catch (_) {
          // ignore
        }
      }
    }
    process.on('uncaughtException', (error) => invoke(error, 'uncaughtException'))
    process.on('unhandledRejection', (reason) => invoke(reason, 'unhandledRejection'))
    this.fatalHandlersInstalled = true
  }

  async ensureGitconfigDefaults(home) {
    if (!this.kernel.git) {
      this.kernel.git = new Git(this.kernel)
    }
    await this.kernel.git.ensureDefaults(home)
  }
  async handleFatalError(error, origin) {
    if (this.handlingFatalError) {
      console.error(`[Pinokiod] Additional fatal (${origin})`, (error && error.stack) ? error.stack : error)
      return
    }
    this.handlingFatalError = true
    const timestamp = Date.now()
    const message = (error && error.message) ? error.message : 'Unexpected fatal error'
    const stack = (error && error.stack) ? error.stack : String(error || 'Unknown fatal error')
    console.error(`[Pinokiod] Fatal (${origin})`, stack)
    const homeDir = (
      (this.kernel && this.kernel.homedir)
      || (this.kernel && this.kernel.store && typeof this.kernel.store.get === "function" ? this.kernel.store.get("home") : null)
      || process.env.PINOKIO_HOME
      || path.resolve(os.homedir(), 'pinokio')
    )
    const fatalFile = path.resolve(homeDir, 'logs', 'fatal.json')
    const payload = {
      id: `fatal-${timestamp}`,
      type: 'kernel.fatal',
      severity: 'fatal',
      title: 'Pinokio crashed',
      message,
      stack,
      origin,
      timestamp,
      version: this.version,
      pid: process.pid,
      logPath: fatalFile,
    }
    try {
      await fs.promises.mkdir(path.dirname(fatalFile), { recursive: true })
      await fs.promises.writeFile(fatalFile, JSON.stringify(payload, null, 2))
    } catch (err) {
      console.error('Failed to persist fatal error details:', err)
    }
    try {
      if (typeof Util.emitPushEvent === 'function') {
        Util.emitPushEvent(payload)
      } else {
        Util.push({ title: 'Pinokio crashed', message })
      }
    } catch (err) {
      console.error('Failed to emit fatal notification:', err)
    }
  }
  async refreshTopLevelAppInventory() {
    try {
      if (this.kernel && this.kernel.api && typeof this.kernel.api.linkGit === "function") {
        await this.kernel.api.linkGit()
      }
    } catch (error) {
      console.warn("App inventory refresh error:", error && error.message ? error.message : error)
    }
  }
  async findApiRepoByGitUrl(gitUrl) {
    if (!gitUrl || typeof gitUrl !== "string") return null
    const candidates = [gitUrl]
    if (gitUrl.endsWith(".git")) {
      candidates.push(gitUrl.slice(0, -4))
    } else {
      candidates.push(`${gitUrl}.git`)
    }
    const mapping = this.kernel && this.kernel.git ? this.kernel.git.mapping : null
    const removeStaleMapping = (candidate) => {
      if (!mapping) return
      delete mapping[candidate]
      if (candidate.endsWith(".git")) {
        delete mapping[candidate.slice(0, -4)]
      } else {
        delete mapping[`${candidate}.git`]
      }
    }
    const isUsableRepoPath = async (repoPath) => {
      if (!repoPath || typeof repoPath !== "string") return false
      if (this.kernel.git && typeof this.kernel.git.hasGitMetadata === "function") {
        return this.kernel.git.hasGitMetadata(repoPath)
      }
      try {
        const stat = await fs.promises.stat(repoPath)
        return stat.isDirectory()
      } catch (_) {
        return false
      }
    }

    for (const candidate of candidates) {
      const found = this.kernel.git.find(candidate)
      if (found && await isUsableRepoPath(found.path)) return found
      if (found) removeStaleMapping(candidate)
    }

    if (this.kernel.api && this.kernel.api.gitPath) {
      for (const candidate of candidates) {
        const repoPath = this.kernel.api.gitPath[candidate]
        if (repoPath && await isUsableRepoPath(repoPath)) {
          const found = { path: repoPath }
          try {
            found.head = await this.kernel.git.getHead(repoPath)
          } catch (_) {}
          this.kernel.git.mapping[candidate] = found
          return found
        }
      }
    }

    await this.kernel.git.repos(this.kernel.path("api"))
    for (const candidate of candidates) {
      const found = this.kernel.git.find(candidate)
      if (found) return found
    }
    return null
  }
  stop() {
    if (this.resourceUsage && typeof this.resourceUsage.stop === 'function') {
      this.resourceUsage.stop()
    }
    this.server.close()
  }
  killProcessTree(pid, label) {
    const numericPid = typeof pid === 'string' ? parseInt(pid, 10) : pid
    if (!Number.isInteger(numericPid) || numericPid <= 0) {
      return
    }
    if (label) {
      console.log(label, numericPid)
    }
    try {
      kill(numericPid, 'SIGKILL', true)
    } catch (error) {
      if (error && error.code === 'ESRCH') {
        return
      }
      console.error(`Failed to kill pid ${numericPid}`, error)
    }
  }
  killTrackedProcesses() {
    if (this.kernel && this.kernel.processes && this.kernel.processes.map) {
      for (const [pid, name] of Object.entries(this.kernel.processes.map)) {
        if (parseInt(pid, 10) === process.pid) {
          continue
        }
        this.killProcessTree(pid, `kill child ${name}`)
      }
    }
  }
  shutdown(signalLabel) {
    const label = signalLabel || 'Shutdown'
    console.log(`[${label} event] Kill`, process.pid)
    if (this.kernel && this.kernel.shell) {
      try {
        this.kernel.shell.reset()
      } catch (error) {
        console.error('Failed to reset shells', error)
      }
    }
//    this.killTrackedProcesses()
    if (this.kernel && this.kernel.processes && this.kernel.processes.caddy_pid) {
      this.killProcessTree(this.kernel.processes.caddy_pid, 'kill caddy')
    }
    if (this.kernel && this.kernel.anywhere) {
      try {
        this.kernel.anywhere.killSync()
      } catch (error) {
        console.error('Failed to kill tailscaled', error)
      }
    }
    this.killProcessTree(process.pid, 'kill self')
  }
  exists (s) {
    return new Promise(r=>fs.access(s, fs.constants.F_OK, e => r(!e)))
  }
  async resolveWindowsBashPath() {
    if (this.kernel.platform !== "win32") {
      return null
    }
    const bashPath = this.kernel.path("bin/miniforge/Library/bin/bash.exe")
    return await this.exists(bashPath) ? bashPath : null
  }
  running_dynamic (name, menu, selected_query) {
    let cwd = this.kernel.path("api", name)
    const projectSlug = typeof name === 'string' ? name : ''
    const assignProjectSlug = (entry) => {
      if (!entry || !projectSlug) {
        return
      }
      entry.project_slug = projectSlug
    }
    let running_dynamic = []
    const traverse = (obj, indexPath) => {
      if (Array.isArray(obj)) {
        for(let i=0; i<obj.length; i++) {
          let item = obj[i]
          let newIndexPath
          if (indexPath) {
            newIndexPath = indexPath + "." + i
          } else {
            newIndexPath = "" + i
          }
          traverse(item, newIndexPath);
        }
      } else if (obj !== null && typeof obj === 'object') {
        for (const key in obj) {
          if (key === 'href') {
            let href = obj[key]
            if (href.startsWith("/api")) {
              let uri_path = new URL("http://localhost" + href).pathname
              let filepath = this.kernel.path(...uri_path.split("/"))

              let id = `${filepath}?cwd=${cwd}`
              //if (this.kernel.api.running[filepath]) {
              if (this.kernel.api.running[id] || selected_query.plugin === obj.src) {
                obj.running = true
                obj.display = "indent"
                if (selected_query.plugin === obj.src) {
                  obj.default = true
                  for(let key in selected_query) {
                    if (key !== "plugin") {
                      obj.href = obj.href + "&" + key + "=" + encodeURIComponent(selected_query[key])
                    }
                  }
                }
                assignProjectSlug(obj)
                running_dynamic.push(obj)
              }
            } else if (PluginSources.isRunPath(href)) {
              let filepath = PluginSources.resolveRunPath(this.kernel, href)
              let id = `${filepath}?cwd=${cwd}`
              obj.script_id = id
              //if (this.kernel.api.running[filepath]) {
              if (PluginSources.pluginSelectionMatches(obj.src, selected_query && selected_query.plugin)) {
                obj.running = true
                obj.display = "indent"
                obj.default = true
                for(let key in selected_query) {
                  if (key !== "plugin") {
                    obj.href = obj.href + "&" + key + "=" + encodeURIComponent(selected_query[key])
                  }
                }
                assignProjectSlug(obj)
                running_dynamic.push(obj)
              } else {
                const normalizedFilepath = path.normalize(filepath)
                const hasMenuCwd = typeof cwd === 'string'
                const normalizedMenuCwd = hasMenuCwd ? (cwd.length === 0 ? '' : path.normalize(cwd)) : null
                const matchesRunningEntry = (runningKey) => {
                  if (typeof runningKey !== 'string' || runningKey.length === 0) {
                    return false
                  }
                  const questionIndex = runningKey.indexOf('?')
                  const runningPath = questionIndex >= 0 ? runningKey.slice(0, questionIndex) : runningKey
                  if (path.normalize(runningPath) !== normalizedFilepath) {
                    return false
                  }
                  if (!hasMenuCwd) {
                    return questionIndex === -1
                  }
                  if (questionIndex === -1) {
                    return normalizedMenuCwd === ''
                  }
                  const params = querystring.parse(runningKey.slice(questionIndex + 1))
                  const rawCwd = typeof params.cwd === 'string' ? params.cwd : null
                  if (normalizedMenuCwd === '') {
                    return rawCwd !== null && rawCwd.length === 0
                  }
                  if (!rawCwd || rawCwd.length === 0) {
                    return false
                  }
                  try {
                    return path.normalize(rawCwd) === normalizedMenuCwd
                  } catch (_) {
                    return false
                  }
                }
                for(let running_id in this.kernel.api.running) {
                  if (matchesRunningEntry(running_id)) {
                    let obj2 = safeStructuredClone(obj)
                    obj2.running = true
                    obj2.display = "indent"

                    const query = running_id.split("?")[1];
                    const params = query ? querystring.parse(query) : {};

                    let queryStrippedHref = obj2.href.split("?")[0]
                    if (params && Object.keys(params).length > 0) {
                    obj2.href = queryStrippedHref + "?" + querystring.stringify(params)
                  } else {
                    obj2.href = queryStrippedHref
                  }

                  obj2.script_id = running_id
                  obj2.target = "@" + obj2.href
                  obj2.target_full = obj2.href

                  assignProjectSlug(obj2)
                  running_dynamic.push(obj2)
                  }
                }
              }
            }
          } else if (key === "shell") {
            const appendSession = (value, session) => {
              if (!value || !session) {
                return value
              }
              const hasPrefix = value.startsWith("@")
              const raw = hasPrefix ? value.slice(1) : value
              const [pathPart, queryPart] = raw.split("?")
              const parsed = queryPart ? querystring.parse(queryPart) : {}
              parsed.session = session
              const qs = querystring.stringify(parsed)
              const combined = qs ? `${pathPart}?${qs}` : pathPart
              return hasPrefix ? `@${combined}` : combined
            }

            let unix_path = Util.p2u(this.kernel.path("api", name))
            let shell_id = this.get_shell_id(unix_path, indexPath, obj[key])
            let decoded_shell_id = decodeURIComponent(shell_id)
            let id = "shell/" + decoded_shell_id

            const originalHref = obj.href
            const originalTarget = obj.target

            const activeShells = (this.kernel.shell && Array.isArray(this.kernel.shell.shells))
              ? this.kernel.shell.shells.filter((entry) => {
                  if (!entry || !entry.id) {
                    return false
                  }
                  return entry.id === id || entry.id.startsWith(`${id}?session=`)
                })
              : []

            if (activeShells.length > 0 || selected_query.plugin === id) {
              obj.running = true
              obj.display = "indent"
              if (selected_query.plugin === id) {
                obj.default = true
                for(let key in selected_query) {
                  if (key !== "plugin") {
                    obj.href = obj.href + "&" + key + "=" + encodeURIComponent(selected_query[key])
                  }
                }
              }

              if (activeShells.length === 0) {
                assignProjectSlug(obj)
                running_dynamic.push(obj)
              } else {
                activeShells.forEach((shellEntry) => {
                  const clone = safeStructuredClone(obj)
                  clone.running = true
                  clone.display = "indent"
                  clone.shell_id = shellEntry.id
                  const sessionMatch = /[?&]session=([^&]+)/.exec(shellEntry.id)
                  if (sessionMatch && sessionMatch[1]) {
                    const sessionValue = sessionMatch[1]
                    clone.href = appendSession(originalHref, sessionValue)
                    const baseTarget = originalTarget || `@${originalHref}`
                    clone.target = appendSession(baseTarget, sessionValue)
                    clone.target_full = clone.href
                  } else {
                    clone.href = originalHref
                    clone.target = originalTarget ? originalTarget : `@${clone.href}`
                    clone.target_full = clone.href
                  }
                  assignProjectSlug(clone)
                  running_dynamic.push(clone)
                })
              }
            }
          }
          traverse(obj[key], indexPath);
        }
      }
    }
    traverse(menu)
    return running_dynamic
  }
  getMemory(filepath) {
    let localMem = this.kernel.memory.local[filepath]
    let globalMem = this.kernel.memory.global[filepath]

    let mem = []
    let localhosts = ["localhost", "127.0.0.1", "0.0.0.0"]
    for(let key in localMem) {
      let val = localMem[key]
      // check for localhost url
//      let localhost = false
//      let tunnel
//      try {
//        let url = new URL(val)
//        if (localhosts.includes(url.hostname)) {
//          localhost = true
//          if (this.tunnels[val]) {
//            tunnel = this.tunnels[val].url()
//            //tunnel = this.tunnels[val].url
//          }
//        }
//      } catch (e) { }
      mem.push({
        type: "local",
        key,
        val,
//        tunnel,
//        localhost,
      })
    }
    return mem
  }
  normalizeHomeShareCandidate(value) {
    if (typeof value !== "string") {
      return ""
    }
    let candidate = value.trim()
    if (!candidate) {
      return ""
    }
    if (candidate.startsWith("@")) {
      candidate = candidate.slice(1).trim()
    }
    if (!candidate) {
      return ""
    }
    let parsed
    try {
      parsed = new URL(candidate)
    } catch (_) {
      return ""
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return ""
    }
    const hostname = (parsed.hostname || "").trim().toLowerCase()
    const isLoopback = this.appRegistry && typeof this.appRegistry.isLoopbackHostname === "function"
      ? this.appRegistry.isLoopbackHostname(hostname)
      : LOOPBACK_HOSTS.has(hostname)
    if (!isLoopback || !parsed.port) {
      return ""
    }
    return parsed.toString()
  }
  findHomeShareReadyUrlFromMenu(menu = []) {
    const stack = Array.isArray(menu) ? menu.slice() : []
    while (stack.length > 0) {
      const item = stack.shift()
      if (!item || typeof item !== "object") {
        continue
      }
      if (Array.isArray(item.menu)) {
        stack.unshift(...item.menu)
      }
      for (const key of ["target_full", "target", "href"]) {
        const candidate = this.normalizeHomeShareCandidate(item[key])
        if (candidate) {
          return candidate
        }
      }
    }
    return ""
  }
  async getNetworkSharingStatus() {
    const https_active = !!(this.kernel.peer && this.kernel.peer.https_active)
    let installed = false
    let running = false
    try {
      if (this.kernel && typeof this.kernel.network_installed === "function") {
        installed = !!(await this.kernel.network_installed())
      } else {
        const caddy = this.kernel.bin && this.kernel.bin.mod ? this.kernel.bin.mod.caddy : null
        if (caddy && typeof caddy.installed === "function") {
          installed = !!(await caddy.installed())
        }
      }
    } catch (err) {
      try {
        const caddy = this.kernel.bin && this.kernel.bin.mod ? this.kernel.bin.mod.caddy : null
        if (caddy && typeof caddy.installed === "function") {
          installed = !!(await caddy.installed())
        }
      } catch (_) {
        installed = false
      }
    }
    try {
      await axios.get("http://127.0.0.1:2019/config/", { timeout: 750 })
      running = true
    } catch (err) {
      running = false
    }
    if (running) {
      installed = true
    }
    return {
      active: https_active,
      installed,
      running,
      available: https_active && installed
    }
  }
  homeServerStatusFromNetwork(networkStatus) {
    if (!networkStatus || networkStatus.installed === false) {
      return "setup"
    }
    if (!networkStatus.active) {
      return "off"
    }
    if (!networkStatus.running) {
      return "starting"
    }
    return "on"
  }
  buildHomeServerShellUrl(peerInfo) {
    if (!peerInfo || typeof peerInfo !== "object") {
      return ""
    }
    const host = typeof peerInfo.host === "string" && peerInfo.host.trim()
      ? peerInfo.host.trim()
      : Array.isArray(peerInfo.host_candidates)
        ? ((peerInfo.host_candidates.find((candidate) => candidate && candidate.shareable && candidate.address) || {}).address || "")
        : ""
    const portMapping = peerInfo.port_mapping && typeof peerInfo.port_mapping === "object" ? peerInfo.port_mapping : {}
    const mappedPort = portMapping[String(this.port)] || null
    if (!host || !mappedPort) {
      return ""
    }
    return `http://${host}:${mappedPort}`
  }
  collectHomeServerMachines(currentPeerInfo = null) {
    const machines = []
    const peers = this.getPeers()
    const currentHost = currentPeerInfo && currentPeerInfo.host
      ? String(currentPeerInfo.host)
      : (this.kernel.peer && this.kernel.peer.host ? String(this.kernel.peer.host) : "")
    const seen = new Set()
    for (const peer of peers) {
      if (!peer || !peer.host) {
        continue
      }
      const host = String(peer.host)
      if (currentHost && host === currentHost) {
        continue
      }
      const name = peer.name ? String(peer.name) : host
      const key = `${host}:${name}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      const routerInfo = Array.isArray(peer.router_info)
        ? peer.router_info
        : (Array.isArray(peer.processes) ? peer.processes : [])
      const installed = Array.isArray(peer.installed) ? peer.installed : []
      const rewriteMapping = peer.rewrite_mapping && typeof peer.rewrite_mapping === "object"
        ? peer.rewrite_mapping
        : {}
      const url = this.buildHomeServerShellUrl(peer)
      machines.push({
        name,
        host,
        platform: peer.platform ? String(peer.platform) : "",
        url: url || null,
        available: !!url,
        current: false,
        route_url: `/net/${encodeURIComponent(name)}`,
        route_count: routerInfo.length + installed.length + Object.keys(rewriteMapping).length
      })
    }
    return machines
  }
  normalizeHomeServerRouteUrl(value) {
    const raw = typeof value === "string" ? value.trim() : ""
    if (!raw) {
      return ""
    }
    const withProtocol = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`
    try {
      const parsed = new URL(withProtocol)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return ""
      }
      parsed.hash = ""
      return parsed.toString().replace(/\/$/, "")
    } catch (_) {
      return ""
    }
  }
  homeServerRouteKey(value) {
    const normalized = this.normalizeHomeServerRouteUrl(value)
    if (!normalized) {
      return ""
    }
    try {
      const parsed = new URL(normalized)
      const pathname = parsed.pathname.replace(/\/+$/, "")
      return `${parsed.protocol}//${parsed.host}${pathname}`.toLowerCase()
    } catch (_) {
      return normalized.toLowerCase().replace(/\/+$/, "")
    }
  }
  collectHomeServerRoutes(currentPeerInfo = null, apps = [], excludedUrls = []) {
    const peerInfo = currentPeerInfo || (
      this.kernel && this.kernel.peer && this.kernel.peer.info && this.kernel.peer.host
        ? this.kernel.peer.info[this.kernel.peer.host]
        : null
    )
    const routerInfo = peerInfo && Array.isArray(peerInfo.router_info) ? peerInfo.router_info : []
    const appUrlKeys = new Set()
    for (const excludedUrl of Array.isArray(excludedUrls) ? excludedUrls : []) {
      const excludedKey = this.homeServerRouteKey(excludedUrl)
      if (excludedKey) {
        appUrlKeys.add(excludedKey)
      }
    }
    for (const app of Array.isArray(apps) ? apps : []) {
      const appUrl = app && typeof app.url === "string" ? app.url : ""
      const appKey = this.homeServerRouteKey(appUrl)
      if (appKey) {
        appUrlKeys.add(appKey)
      }
      const externalUrls = app && Array.isArray(app.external_ready_urls) ? app.external_ready_urls : []
      for (const point of externalUrls) {
        const pointUrl = point && typeof point.url === "string" ? point.url : ""
        const pointKey = this.homeServerRouteKey(pointUrl)
        if (pointKey) {
          appUrlKeys.add(pointKey)
        }
      }
    }

    const seen = new Set()
    const routes = []
    for (const item of routerInfo) {
      if (!item || typeof item !== "object") {
        continue
      }
      const candidates = []
      if (Array.isArray(item.external_hosts)) {
        for (const hostEntry of item.external_hosts) {
          if (!hostEntry || !hostEntry.url) {
            continue
          }
          candidates.push({
            url: hostEntry.url,
            scope: hostEntry.scope || "",
            interface: hostEntry.interface || ""
          })
        }
      }
      if (candidates.length === 0 && item.external_ip) {
        candidates.push({ url: item.external_ip, scope: "lan", interface: "" })
      }

      const urls = []
      for (const candidate of candidates) {
        const url = this.normalizeHomeServerRouteUrl(candidate.url)
        const key = this.homeServerRouteKey(url)
        if (!url || !key || appUrlKeys.has(key) || seen.has(key)) {
          continue
        }
        seen.add(key)
        urls.push({
          url,
          scope: candidate.scope || "",
          interface: candidate.interface || ""
        })
      }
      if (urls.length === 0) {
        continue
      }
      const fallbackName = item.port ? `Port ${item.port}` : "Route"
      routes.push({
        name: item.title || item.name || fallbackName,
        port: item.port || "",
        url: urls[0].url,
        urls,
        state: "ready"
      })
    }
    routes.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
    return routes
  }
  // ---------------- Pinokio Anywhere ----------------
  portFromUrl(value) {
    if (!value || typeof value !== "string") return null
    try {
      const parsed = new URL(value)
      if (parsed.port) return Number(parsed.port)
    } catch (_) { }
    return null
  }
  // the installed catalog for the phone dashboard (spec/requirements/pinokio-anywhere-api.md)
  async composeAnywhereApps() {
    const entries = await this.kernel.api.listApps()
    return { apps: entries.map((entry) => ({ id: entry.id, name: entry.title || entry.name || entry.id, icon: entry.icon })) }
  }
  // launch and stop are side effects: only pinokio.co and this computer may call them
  anywhereOriginAllowed(origin) {
    if (!origin) return true
    let parsed
    try { parsed = new URL(origin) } catch (_) { return false }
    if (parsed.origin === "https://pinokio.co") return true
    const host = parsed.hostname.toLowerCase()
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return true
    const anywhere = this.kernel ? this.kernel.anywhere : null
    const dnsName = anywhere && typeof anywhere.dnsNameFrom === "function" ? anywhere.dnsNameFrom(anywhere.lastStatus) : null
    return !!dnsName && parsed.protocol === "https:" && host === dnsName.toLowerCase()
  }
  // the app's menu as launch targets: scripts and web addresses, never interface links;
  // text is plain: a launcher may write HTML, which the desktop renders and the phone does not
  async anywhereMenu(api, repoPath) {
    const items = []
    for (const { item, target } of await launcherMenuTargets(api, repoPath)) {
      const web = isWebUrl(target.uri)
      if (!web && !/\.(js|json)$/i.test(target.uri)) continue
      if (isInterfaceLink(target.input)) continue
      items.push({
        text: String(item.text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
        icon: item.icon || "",
        href: target.href,
        default: !!item.default,
        uri: web ? target.href : path.resolve(repoPath, target.uri),
        input: !web && Object.keys(target.input).length > 0 ? target.input : undefined,
      })
    }
    return items
  }
  // the folder of an installed app, or "" for anything that is not exactly one folder name under api/
  async anywhereAppDir(id) {
    const dir = typeof id === "string" ? this.kernel.path("api", id) : ""
    if (!dir || path.dirname(dir) !== this.kernel.path("api") || path.basename(dir) !== id) return ""
    return (await this.kernel.api.exists(dir)) ? dir : ""
  }
  async composeAnywhereLaunch({ id, href } = {}) {
    const api = this.kernel.api
    if (!(await this.anywhereAppDir(id))) {
      return { status: 400, body: { error: `Unknown app: ${id}` } }
    }
    const menu = await this.anywhereMenu(api, await api.launcher_path(id))
    const target = href ? menu.find((item) => item.href === href) : menu.find((item) => item.default)
    if (!target) {
      if (href) return { status: 400, body: { error: `Not in the menu: ${href}` } }
      return { status: 200, body: { action: "menu", menu: menu.map(({ text, icon, href }) => ({ text, icon, href })) } }
    }
    if (isWebUrl(target.uri)) {
      // a local address becomes its Anywhere address, or null until a Serve route carries it; any other URL passes through
      let url = target.uri
      if (ANYWHERE_LOOPBACK_HOSTS.has(new URL(url).hostname)) {
        const snap = this.kernel.anywhere ? await this.kernel.anywhere.snapshot() : null
        const rewritten = snap && snap.phase === "ready" ? rewriteAnywhereHref(url, snap.serve || []) : url
        url = rewritten === url ? null : rewritten
      }
      return { status: 200, body: { action: "open", url } }
    }
    // the same steps as a desktop launch (server/socket.js), so logs, launch counts and the home screen agree
    if (api.logSessions && typeof api.logSessions.reserveLaunch === "function") {
      await api.logSessions.reserveLaunch(target.uri)
    }
    if (!this.kernel.status(target.uri)) {
      this.appPreferences.recordLaunchByPath(target.uri, { source: "ui", timestamp: Date.now() }).catch((err) => {
        console.warn("[anywhere] launch count not recorded", err && err.message ? err.message : err)
      })
      await this.kernel.clearLog(target.uri)
      api.process({ uri: target.uri, input: target.input }).catch((err) => {
        console.error("[anywhere] launch failed", err && err.stack ? err.stack : err)
      })
    }
    return { status: 200, body: { action: "started" } }
  }
  // stops every run under the app's folder the way the desktop stops one (kernel.api.stop by its running key)
  async composeAnywhereStop({ id } = {}) {
    const api = this.kernel.api
    const dir = await this.anywhereAppDir(id)
    if (!dir) {
      return { status: 400, body: { error: `Unknown app: ${id}` } }
    }
    for (const [key, value] of Object.entries(api.running || {})) {
      const rel = path.relative(dir, key.split("?")[0])
      if (value && rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        await api.stop({ params: { id: key } })
      }
    }
    return { status: 200, body: { action: "stopped" } }
  }
  async composeAnywhereStatus({ light } = {}) {
    const anywhere = this.kernel ? this.kernel.anywhere : null
    if (!anywhere) {
      return { phase: "setup", installed: false, enabled: false, running: false }
    }
    let snap
    try {
      snap = await anywhere.snapshot()
    } catch (error) {
      return { phase: "error", installed: true, enabled: true, running: false, error: error && error.message ? error.message : String(error) }
    }
    if (light) {
      return snap
    }
    if (snap.phase === "ready") {
      let entries = []
      try {
        entries = await this.kernel.api.listApps()
      } catch (error) {
        return Object.assign(snap, { phase: "error", error: `Could not list apps: ${error.message}` })
      }
      const serveByLocalPort = new Map((snap.serve || []).map((entry) => [entry.local, entry]))
      let running = []
      try {
        running = await this.collectHomeServerApps(entries, true)
      } catch (error) {
        return Object.assign(snap, { phase: "error", error: `Could not list running apps: ${error.message}` })
      }
      snap.apps = []
      for (const app of running) {
        const port = this.portFromUrl(app.ready_url || app.url)
        const entry = port ? serveByLocalPort.get(port) : null
        snap.apps.push({
          id: app.id,
          name: app.name,
          icon: app.icon,
          // Anywhere's own states: ready once a Serve route carries the app, publishing while it is up locally without one
          state: entry ? "ready" : (app.ready_url || app.url ? "publishing" : "starting"),
          remote: entry ? rewriteAnywhereHref(app.ready_url || app.url, snap.serve) : null,
          exposed: !!entry,
        })
      }
    }
    if (snap.connectUrl) {
      if (!this.anywhereQrCache || this.anywhereQrCache.url !== snap.connectUrl) {
        try {
          this.anywhereQrCache = { url: snap.connectUrl, data: await QRCode.toDataURL(snap.connectUrl, { margin: 1, scale: 6 }) }
        } catch (_) {
          this.anywhereQrCache = { url: snap.connectUrl, data: null }
        }
      }
      snap.qr = this.anywhereQrCache.data
    }
    return snap
  }
  // `entries`: an app list from kernel.api.listApps() the caller already has
  async collectHomeServerApps(entries = null, strict = false) {
    const apps = []
    if (!this.kernel || !this.kernel.api || typeof this.kernel.api.listApps !== "function") {
      return apps
    }
    if (!Array.isArray(entries)) {
      try {
        entries = await this.kernel.api.listApps()
      } catch (_) {
        entries = []
      }
    }
    for (const entry of entries) {
      const appId = entry && (entry.id || entry.name) ? String(entry.id || entry.name) : ""
      if (!appId) {
        continue
      }
      const appRoot = this.kernel.path("api", appId)
      let runtime = null
      try {
        runtime = this.appRegistry && typeof this.appRegistry.collectAppRuntime === "function"
          ? this.appRegistry.collectAppRuntime(appRoot)
          : null
      } catch (error) {
        if (strict) throw error
        runtime = null
      }
      if (!runtime || !runtime.running) {
        continue
      }
      let readyUrl = typeof runtime.ready_url === "string" ? runtime.ready_url : ""
      if (!readyUrl && entry.meta && Array.isArray(entry.meta.menu)) {
        readyUrl = this.findHomeShareReadyUrlFromMenu(entry.meta.menu)
      }
      let externalReadyUrls = []
      if (readyUrl && this.appRegistry && typeof this.appRegistry.buildExternalReadyUrls === "function") {
        try {
          externalReadyUrls = this.appRegistry.buildExternalReadyUrls(readyUrl)
        } catch (_) {
          externalReadyUrls = []
        }
      }
      apps.push({
        id: appId,
        name: (entry.title || entry.name || appId),
        icon: entry.icon || "/pinokio-black.png",
        ready_url: readyUrl,
        url: externalReadyUrls.length > 0 ? externalReadyUrls[0].url : "",
        external_ready_urls: externalReadyUrls,
        state: externalReadyUrls.length > 0 ? "ready" : (readyUrl ? "pending" : "starting")
      })
    }
    apps.sort((a, b) => {
      if (a.state !== b.state) {
        return a.state === "ready" ? -1 : 1
      }
      return String(a.name || "").localeCompare(String(b.name || ""))
    })
    return apps
  }
  getItems(items, meta, p, preferenceMap = null) {
    const preferences = preferenceMap instanceof Map ? preferenceMap : null
    return items.map((x) => {
      let name
      let description
      let icon = "/pinokio-black.png"
      let uri
      let iconpath
      let apipath
      if (meta) {
        let m = meta[x.name]
        name = (m && m.title ? m.title : x.name)
        description = (m && m.description ? m.description : "")
        if (m && m.icon) {
          icon = m.icon
        } else {
          icon = "/pinokio-black.png"
          //icon = null
        }
        if (m && m.iconpath) {
          iconpath = m.iconpath
        }
        if (m && m.path) {
          apipath = m.path
        }
        uri = x.name
      } else {
        if (x.isDirectory()) {
          icon = "fa-solid fa-folder"
        } else {
          icon = "fa-regular fa-file"
        }
        name = x.name
        description = ""
      }


      let browser_url 
      let target

      if (x.run) {
        browser_url = "/env/api/" + x.name
      } else {
        //browser_url = "/pinokio/browser/" + x.name
        browser_url = "/p/" + x.name
      }
      let view_url = "/v/" + x.name
      let dev_url = browser_url + "/dev"
      let review_url = browser_url + "/review"
      let files_url = browser_url + "/files"
      let readyUrl = ""
      let externalReadyUrls = []
      if (meta && this.appRegistry && typeof this.appRegistry.collectAppRuntime === "function") {
        try {
          const appRoot = this.kernel.path("api", x.name)
          const runtime = this.appRegistry.collectAppRuntime(appRoot)
          readyUrl = runtime && typeof runtime.ready_url === "string" ? runtime.ready_url : ""
          if (readyUrl && typeof this.appRegistry.buildExternalReadyUrls === "function") {
            externalReadyUrls = this.appRegistry.buildExternalReadyUrls(readyUrl)
          }
        } catch (_) {
          readyUrl = ""
          externalReadyUrls = []
        }
      }
      if (!readyUrl) {
        readyUrl = this.findHomeShareReadyUrlFromMenu(x.menu)
        if (readyUrl && this.appRegistry && typeof this.appRegistry.buildExternalReadyUrls === "function") {
          externalReadyUrls = this.appRegistry.buildExternalReadyUrls(readyUrl)
        }
      }

      let dns = this.kernel.pinokio_configs[x.name].dns
      let routes = dns["@"]
      const preference = preferences ? (preferences.get(x.name) || null) : null
      const launchCountTotal = preference
        ? Math.max(0, Number.parseInt(String(preference.launch_count_total || 0), 10) || 0)
        : 0
      const launchCountPterm = preference
        ? Math.max(0, Number.parseInt(String(preference.launch_count_pterm || 0), 10) || 0)
        : 0
      const launchCountUi = preference
        ? Math.max(0, Number.parseInt(String(preference.launch_count_ui || 0), 10) || 0)
        : 0
      return {
        filepath: this.kernel.path("api", x.name),
        icon,
        iconpath,
        path: apipath,
        running: x.running ? true : false,
        terminal_online_count: Math.max(0, Number.parseInt(String(x.terminal_online_count || 0), 10) || 0),
        run: x.run,
        menu: x.menu,
        shortcuts: x.shortcuts,
        index: x.index,
        running_scripts: x.running_scripts,
        autolaunch_starting: x.autolaunch_starting ? true : false,
        autolaunch_waiting: x.autolaunch_waiting ? true : false,
        autolaunch_blocked: x.autolaunch_blocked ? true : false,
        autolaunch_status_label: typeof x.autolaunch_status_label === "string" ? x.autolaunch_status_label : "",
        autolaunch_script: typeof x.autolaunch_script === "string" ? x.autolaunch_script : "",
        //icon: (x.isDirectory() ? "fa-solid fa-folder" : "fa-regular fa-file"),
        name,
        uri,
        //description: x.path,
        description,
        url: p + "/" + x.name,
        browser_url,
        target,
        url: browser_url,
        path: uri,
        dev_url,
        view_url,
        review_url,
        files_url,
        ready_url: readyUrl,
        external_ready_urls: externalReadyUrls,
        starred: Boolean(preference && preference.starred),
        starred_at: preference && preference.starred_at ? preference.starred_at : null,
        last_launch_at: preference && preference.last_launch_at ? preference.last_launch_at : null,
        last_launch_source: preference && preference.last_launch_source ? preference.last_launch_source : "unknown",
        launch_count_total: launchCountTotal,
        launch_count_pterm: launchCountPterm,
        launch_count_ui: launchCountUi
      }
    })
  }
  async processMenu(name, config) {
    let cfg = config
    if (cfg) {
      if (cfg.menu) {
        if (typeof cfg.menu === "function") {
          if (cfg.menu.constructor.name === "AsyncFunction") {
            cfg.menu = await cfg.menu(this.kernel, this.kernel.info)
          } else {
            cfg.menu = cfg.menu(this.kernel, this.kernel.info)
          }
        }
      } else {
        cfg = await this.renderIndex(name, cfg)
      }
    } else {
      cfg = await this.renderIndex(name, cfg)
    }
    return cfg
  }
  defaultAppLogLaunchPath(menu) {
    const stack = Array.isArray(menu) ? [...menu] : []
    while (stack.length > 0) {
      const item = stack.shift()
      if (!item || typeof item !== "object") {
        continue
      }
      if (Array.isArray(item.menu)) {
        stack.unshift(...item.menu)
      }
      if (!item.default || typeof item.href !== "string") {
        continue
      }
      let pathname
      try {
        pathname = new URL(item.href, "http://localhost").pathname
      } catch (_) {
        continue
      }
      if (pathname.startsWith("/api/")) {
        try {
          const parts = pathname.slice("/api/".length).split("/").filter(Boolean).map(decodeURIComponent)
          return this.kernel.path("api", ...parts)
        } catch (_) {
          return ""
        }
      }
      if (PluginSources.isRunPath(pathname)) {
        return PluginSources.resolveRunPath(this.kernel, pathname)
      }
    }
    return ""
  }
  async reserveDefaultAppLogSession(menu, enabled, options = {}) {
    if (!enabled || !this.kernel || !this.kernel.api || !this.kernel.api.logSessions) {
      return
    }
    const launchPath = this.defaultAppLogLaunchPath(menu)
    if (launchPath) {
      await this.kernel.api.logSessions.reserveLaunch(launchPath, {
        existingRoutineOnly: !!options.existingRoutineOnly
      })
    }
  }
  async renderIndex(name, cfg) {
    let p = this.kernel.path("api", name)
    let index_path = path.resolve(p, "index.html")
    let index_exists = await this.kernel.exists(index_path)
    let c = cfg
    let menu = []
    if (cfg.menu) {
      ({ menu, ...c } = cfg)
    }
    if (index_exists) {
      return Object.assign({
        title: name, 
        menu: [{
          default: true,
          icon: "fa-solid fa-link",
          text: "index.html",
          href: `/asset/api/${name}/index.html`,
        }].concat(menu)
      }, c)
    } else {
      return Object.assign({
        title: name, 
        menu: [{
          default: true,
          icon: "fa-solid fa-link",
          text: "Project Files",
          href: `/files/api/${name}`,
        }].concat(menu)
      }, c)
    }
  }
  async getGit(ref, filepath) {
    const dir = this.kernel.path("api", filepath)

    const gitDirPath = path.join(dir, '.git')
    let gitDirExists = false
    try {
      const gitStats = await fs.promises.stat(gitDirPath)
      gitDirExists = gitStats.isDirectory()
    } catch (_) {
      gitDirExists = false
    }

    let hasHead = false
    if (gitDirExists) {
      try {
        await git.resolveRef({ fs, dir, ref: 'HEAD' })
        hasHead = true
      } catch (_) {
        hasHead = false
      }
    }

    let branchList = []
    try {
      branchList = await git.listBranches({ fs, dir })
    } catch (_) {}

    const collectLog = async (targetRef) => {
      const entries = await git.log({ fs, dir, depth: 50, ref: targetRef })
      entries.forEach((item) => {
        item.info = `/gitcommit/${item.oid}/${filepath}`
      })
      return entries
    }

    let log = []
    let logError = null
    if (ref) {
      try {
        log = await collectLog(ref)
      } catch (error) {
        logError = error
      }
    }
    if (log.length === 0) {
      try {
        log = await collectLog('HEAD')
      } catch (error) {
        if (!logError) {
          logError = error
        }
      }
    }

    let currentBranch = null
    let isDetached = false
    try {
      currentBranch = await git.currentBranch({ fs, dir, fullname: false })
    } catch (_) {}
    if (!currentBranch) {
      isDetached = true
    }

    let branches = []
    if (branchList.length > 0) {
      branches = branchList.map((name) => ({
        branch: name,
        selected: currentBranch ? name === currentBranch : false
      }))
      if (!currentBranch && log.length > 0) {
        const headOid = log[0].oid
        branches = [{ branch: headOid, selected: true }, ...branches.map((entry) => ({ ...entry, selected: false }))]
        currentBranch = headOid
      }
    } else {
      if (currentBranch) {
        branches = [{ branch: currentBranch, selected: true }]
      } else if (log.length > 0) {
        const headOid = log[0].oid
        branches = [{ branch: headOid, selected: true }]
        currentBranch = headOid
      }
    }

    if (!currentBranch && log.length > 0) {
      currentBranch = log[0].oid
    }

    if (branches.length === 0) {
      branches = [{ branch: currentBranch || 'HEAD', selected: true }]
    }

    const config = await this.kernel.git.config(dir)

    const githubConnection = await this.get_github_connection()
    const connected = Boolean(githubConnection.connected)

    let remote = null
    if (config && config["remote \"origin\""]) {
      remote = config["remote \"origin\""].url
    }

    let remotes = []
    try {
      remotes = await git.listRemotes({ fs, dir, verbose: true })
    } catch (_) {}

    if (!currentBranch) {
      currentBranch = 'HEAD'
    }

    return {
      ref,
      config,
      remote,
      remotes,
      connected,
      log,
      branch: currentBranch,
      branches,
      gitDirExists,
      hasHead,
      dir,
      detached: isDetached,
      logError: logError ? String(logError.message || logError) : null
    }
  }
  async init_env(env_dir_path, options) {
    let current = this.kernel.path(env_dir_path, "ENVIRONMENT")
      // if environment.json doesn't exist, 
    let exists = await this.exists(current)
    if (exists) {
      // if ENVIRONMENT already exists, don't do anything
    } else {
      // if ENVIRONMENT doesn't exist, need to create one
      // 1. if _ENVIRONMENT exists, create ENVIRONMENT by appending _ENVIRONMENT to ENVIRONMENT
      // 2. if _ENVIRONMENT doesn't exist, just write ENVIRONMENT
      // if _ENVIRONMENT exists, 
      let _environment = this.kernel.path(env_dir_path, "_ENVIRONMENT")
      let _exists = await this.exists(_environment)
      if (options && options.no_inherit) {
        if (_exists) {
          let _environmentStr = await fs.promises.readFile(_environment, "utf8")
          await fs.promises.writeFile(current, _environmentStr)
        }
      } else {
        let content = await Environment.ENV("app", this.kernel.homedir, this.kernel)
        if (_exists) {
          let _environmentStr = await fs.promises.readFile(_environment, "utf8")
          await fs.promises.writeFile(current, _environmentStr + "\n\n\n" + content)
        } else {
          await fs.promises.writeFile(current, content)
        }
      }
    }
  }
  async get_github_hosts() {
    const connection = await this.get_github_connection()
    return connection.display
  }
  async get_legacy_github_hosts() {
    let hosts = ""
    let hosts_file = this.kernel.path("config/gh/hosts.yml")
    let e = await this.exists(hosts_file)
    if (e) {
      hosts = await fs.promises.readFile(hosts_file, "utf8")
      if (hosts.startsWith("{}")) {
        hosts = ""
      }
    }
    return hosts
  }
  github_command_env(interactive = false) {
    const env = this.kernel && this.kernel.envs
      ? { ...this.kernel.envs }
      : (this.kernel && this.kernel.bin && typeof this.kernel.bin.envs === 'function'
          ? this.kernel.bin.envs(process.env)
          : { ...process.env })

    if (interactive) {
      delete env.GCM_INTERACTIVE
      delete env.GIT_TERMINAL_PROMPT
      delete env.GIT_ASKPASS
      delete env.SSH_ASKPASS
    } else {
      Object.assign(env, NON_INTERACTIVE_GIT_ENV)
    }

    return env
  }
  async github_gcm(args, options = {}) {
    return new Promise((resolve, reject) => {
      execFile(
        'git',
        ['credential-manager', 'github', ...args],
        {
          cwd: this.kernel.homedir,
          env: this.github_command_env(Boolean(options.interactive)),
          timeout: Number.isFinite(options.timeout) ? options.timeout : 15000,
          maxBuffer: 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error) {
            error.stderr = stderr
            reject(error)
            return
          }
          resolve(stdout || "")
        }
      )
    })
  }
  async get_github_connection(options = {}) {
    if (this._githubConnectionPromise) {
      return this._githubConnectionPromise
    }

    this._githubConnectionPromise = (async () => {
      const legacyHosts = await this.get_legacy_github_hosts()
      let accounts = []
      let gcmError = null

      try {
        const stdout = await this.github_gcm(['list'], {
          timeout: Number.isFinite(options.timeout) ? options.timeout : 10000
        })
        accounts = stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      } catch (error) {
        gcmError = error && (error.stderr || error.message) ? String(error.stderr || error.message).trim() : String(error)
      }

      const display = accounts.length > 0
        ? accounts.map((account) => `github.com: ${account}`).join("\n")
        : ""

      return {
        accounts,
        legacyHosts,
        display,
        connected: accounts.length > 0,
        provider: accounts.length > 0 ? "gcm" : null,
        gcmError,
      }
    })()

    try {
      return await this._githubConnectionPromise
    } finally {
      this._githubConnectionPromise = null
    }
  }
  github_login_params() {
    const doneMarker = "PINOKIO_GITHUB_LOGIN_DONE"
    const delimiter = this.kernel.platform === "win32" ? " && " : " ; "
    const doneCommand = this.kernel.platform === "win32"
      ? "echo P^INOKIO_GITHUB_LOGIN_DONE"
      : "(GCM_DONE=INOKIO_GITHUB_LOGIN_DONE; printf 'P%s\\n' \"$GCM_DONE\")"
    const loginCommand = [
      "git credential-manager github login --device --force",
      doneCommand
    ].join(" && ")

    return {
      doneMarker,
      message: [
        "git config --global --replace-all credential.helper manager",
        "git config --global --replace-all credential.gitHubAuthModes oauth",
        "git config --global --replace-all credential.namespace pinokio",
        "git config --global --replace-all credential.https://github.com.helper manager",
        "git config --global --replace-all credential.https://github.com.provider github",
        loginCommand
      ].join(delimiter)
    }
  }
  github_logout_command(connection) {
    const accounts = connection && Array.isArray(connection.accounts) ? connection.accounts : []
    const safeAccounts = accounts.filter((account) => /^[A-Za-z0-9._-]+$/.test(account))
    if (safeAccounts.length === 0) {
      return null
    }
    const delimiter = this.kernel.platform === "win32" ? " && " : " ; "
    return safeAccounts.map((account) => `git credential-manager github logout ${account}`).join(delimiter)
  }
  async github_logout_params(connection) {
    const hadLegacyAuth = Boolean(connection && connection.legacyHosts && connection.legacyHosts.length > 0)
    if (hadLegacyAuth) {
      await this.clear_legacy_github_auth()
    }
    return {
      hadLegacyAuth,
      message: this.github_logout_command(connection)
    }
  }
  async clear_legacy_github_auth() {
    await fs.promises.rm(this.kernel.path("config/gh/hosts.yml"), { force: true }).catch(() => {})
  }
  async current_urls(current_path) {
    return {}
//    let router_running = await this.check_router_up()
//    let u = new URL("http://localhost:42000")
//
//    let current_urls = {}
//
//    // http
//    if (current_path) {
//      u.pathname = current_path
//    }
//    current_urls.http = u.toString()
//
//    // https
//    if (router_running.success) {
//      let u = new URL("https://pinokio.localhost")
//      if (current_path) {
//        u.pathname = current_path
//      }
//      current_urls.https = u.toString()
//    }
//
//    return current_urls
  }
  async buildShellSidebarContext(req) {
    const peerAccess = await this.composePeerAccessPayload()
    return {
      current_host: this.kernel.peer.host,
      ...peerAccess,
      portal: this.portal,
      logo: this.logo,
      theme: this.theme,
      agent: req.agent,
      list: this.getPeers(),
    }
  }
  async renderInvalidContentPage(req, res, invalid, options = {}) {
    const type = invalid && typeof invalid.type === "string" ? invalid.type : "app"
    const sidebarSelected = options.sidebarSelected || (type === "plugin" ? "plugins" : type === "task" ? "tasks" : "home")
    const sidebarContext = await this.buildShellSidebarContext(req)
    const backHref = typeof options.backHref === "string"
      ? options.backHref
      : (type === "plugin" ? "/plugins" : type === "task" ? "/tasks" : "/home")
    const backLabel = typeof options.backLabel === "string"
      ? options.backLabel
      : "Back"
    const folderPath = invalid && typeof invalid.folderPath === "string" ? invalid.folderPath : ""
    const manifestPath = invalid && typeof invalid.manifestPath === "string" ? invalid.manifestPath : ""
    let folderExists = false
    let manifestExists = false
    if (folderPath) {
      try {
        await fs.promises.stat(folderPath)
        folderExists = true
      } catch (_) {}
    }
    if (manifestPath) {
      try {
        await fs.promises.stat(manifestPath)
        manifestExists = true
      } catch (_) {}
    }
    res.status(Number.isInteger(options.status) ? options.status : 422).render("invalid_content", {
      ...sidebarContext,
      theme: this.theme,
      agent: req.agent,
      invalid: {
        ...invalid,
        folderExists,
        manifestExists,
      },
      sidebarSelected,
      backHref,
      backLabel,
    })
  }

  async chrome(req, res, type, options) {
    console.log("Chrome")

    let name = req.params.name
    if (this.contentValidation) {
      const validation = await this.contentValidation.validateAppByName(name)
      if (validation && !validation.valid) {
        await this.renderInvalidContentPage(req, res, validation, {
          sidebarSelected: "home",
          backHref: "/home",
          backLabel: "Back to Home",
        })
        return
      }
    }
    console.time("bin check")
    let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
      bin: this.kernel.bin.preset("dev"),
    })
    console.timeEnd("bin check")
    if (!requirements_pending && install_required) {
      res.redirect(`/setup/dev?callback=${req.originalUrl}`)
      return
    }

    if (req.query.autolaunch === "1") {
      let fullpath = path.resolve(this.kernel.homedir, "ENVIRONMENT")
      await Util.update_env(fullpath, {
        PINOKIO_ONDEMAND_AUTOLAUNCH: "1"
      })
    } else if (req.query.autolaunch === "0") {
      let fullpath = path.resolve(this.kernel.homedir, "ENVIRONMENT")
      await Util.update_env(fullpath, {
        PINOKIO_ONDEMAND_AUTOLAUNCH: "0"
      })
    }

    let config = await this.kernel.api.meta(name)

    if (options && options.requestPermissions && req.agent === "electron" && this.browser && typeof this.browser.requestPermissions === "function") {
      try {
        const permissions = config && config.permissions ? config.permissions : []
        console.log('[PERMISSION] Dispatch request', { name, agent: req.agent, permissions })
        Promise.resolve(this.browser.requestPermissions({ name, permissions })).catch((err) => {
          console.warn('[PERMISSION] Callback request failed', err)
        })
      } catch (err) {
        console.warn('[PERMISSION] Failed to dispatch callback', err)
      }
    }

    let err = null
    if (config && config.version) {
      let coerced = semver.coerce(config.version)
      if (semver.satisfies(coerced, this.kernel.schema)) {
//        console.log("semver satisfied", config.version, this.kernel.schema)
      } else {
        console.log("semver NOT satisfied", config.version, this.kernel.schema)
        err = `Please update to the latest Pinokio (current script version: ${config.version}, supported: ${this.kernel.schema})`
      }
    }

    let uri = this.kernel.path("api")
    try {
      let launcher = await this.kernel.api.launcher(name)
      req.launcher_root = launcher.launcher_root
      config = await this.processMenu(name, config)
    } catch(e) {
      config.menu = []
    }
    await this.renderMenu(req, uri, name, config, [])

    let platform = os.platform()

    await Environment.init({ name }, this.kernel)

  /*
  REPLACED OUT WITH using .git/info/exclude instead in order to not mess with 3rd party project .gitignore files but still exclude
  */
//    // copy gitignore from ~pinokio/prototype/system/gitignore if it doesn't exist
//
//
//    let gitignore_path = this.kernel.path("api/" + name + "/.gitignore")
//    let dot_path = this.kernel.path("api", name, "pinokio")
//    let gitignore_template_path = this.kernel.path("prototype/system/gitignore")
//    let template_exists = await this.exists(gitignore_template_path)
//    if (template_exists) {
//      let exists = await this.exists(dot_path)
//      if (exists) {
//        // 1. when importing existing projects (.pinokio exists), don't mess with .gitignore
//      } else {
//        // 2. otherwise, merge gitignore
//        await Util.mergeLines(
//          gitignore_path, // existing path
//          gitignore_template_path // overwrite with template
//        )
//      }
//    }




    let mode = "run"
    if (req.query && req.query.mode) {
      mode = req.query.mode
    }
    const env = await this.kernel.env("api/" + name)

//    // profile + feed
//    const repositoryPath = path.resolve(this.kernel.api.userdir, name)
//
//    try {
//      await git.resolveRef({ fs, dir: repositoryPath, ref: 'HEAD' });
//    } catch (err) {
//      // repo doesn't exist. initialize.
//      console.log(`repo doesn't exist at ${repositoryPath}. initialize`)
//      await git.init({ fs, dir: repositoryPath });
//    }
//
//    let gitRemote = await git.getConfig({ fs, http, dir: repositoryPath, path: 'remote.origin.url' })
//    let profile
//    let feed
//    if (gitRemote) {
//      gitRemote = gitRemote.replace(/\.git$/i, '')
//
//      let system_env = {}
//      if (this.kernel.homedir) {
//        system_env = await Environment.get(this.kernel.homedir, this.kernel)
//      }
//      profile = this.profile(gitRemote)
//      feed = this.newsfeed(gitRemote)
//    }

    let current_urls = await this.current_urls(req.originalUrl.slice(1))

    let posix_path = Util.p2u(this.kernel.path("api", name))
    let dev_link
    if (posix_path.startsWith("/")) {
      dev_link = "/d" + posix_path
    } else {
      dev_link = "/d/" + posix_path
    }

    let autoselect
    let run_tab
    if (type === "run") {
      if (options && options.no_autoselect) {
        run_tab = "/v/" + name
        autoselect = false
      } else {
        run_tab = "/p/" + name
        autoselect = true
      }
    } else {
      run_tab = "/p/" + name
      autoselect = false
    }
    await this.reserveDefaultAppLogSession(
      config && config.menu,
      autoselect && env.PINOKIO_SCRIPT_DEFAULT && env.PINOKIO_SCRIPT_DEFAULT.toString().toLowerCase() === "true"
    )
    let dev_tab = "/p/" + name + "/dev"
    let review_tab = "/p/" + name + "/review"
    let files_tab = "/p/" + name + "/files"
    const dev_initial_tab = type === "browse" && req.query && req.query.pinokio_dev_tab === "files"
      ? "files"
      : "plugins"
    const vault_initial_reveal = req.query &&
      typeof req.query.vault_reveal === "string"
      ? req.query.vault_reveal.slice(0, 4096)
      : ""

    const registryEnabled = await this.isRegistryEnabled().catch(() => false)
    let community_url = ""
    if (registryEnabled) {
      try {
        const repositoryPath = path.resolve(this.kernel.api.userdir, name)
        const gitRemote = await git.getConfig({
          fs,
          http,
          dir: repositoryPath,
          path: 'remote.origin.url'
        })
        if (gitRemote && this.portal) {
          community_url = `${this.portal}/resolve?url=${encodeURIComponent(gitRemote)}&embed=1&theme=${encodeURIComponent(this.theme)}&pinokio_checkin_bridge=v1`
        }
      } catch (_) {
        community_url = ""
      }
    }
    const buildGitRemoteWebUrl = (value) => {
      const raw = typeof value === "string" ? value.trim() : ""
      if (!raw) {
        return ""
      }
      if (/^https?:\/\//i.test(raw)) {
        return raw.replace(/\.git$/i, "")
      }
      const sshUrlMatch = raw.match(/^ssh:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/i)
      if (sshUrlMatch && sshUrlMatch[1] && sshUrlMatch[2]) {
        return `https://${sshUrlMatch[1]}/${sshUrlMatch[2]}`
      }
      const scpMatch = raw.match(/^(?:[^@]+@)?([^:/]+):(.+?)(?:\.git)?$/)
      if (scpMatch && scpMatch[1] && scpMatch[2]) {
        return `https://${scpMatch[1]}/${scpMatch[2]}`
      }
      return ""
    }
    const launcherPath = this.kernel.path("api", name)
    const launcherDisplayPath = this.formatLogsDisplayPath(launcherPath)
    const launcherRemote = this.kernel.api && typeof this.kernel.api.parentGitURI === "function"
      ? (this.kernel.api.parentGitURI(launcherPath) || "")
      : ""
    const launcherRemoteUrl = buildGitRemoteWebUrl(launcherRemote)

    let editor_tab = `/pinokio/fileview/${encodeURIComponent(name)}`
    const tabsStorageKey = `${name}:${type}`
    let savedTabs = []
    if (Array.isArray(this.tabs[tabsStorageKey])) {
      savedTabs = this.tabs[tabsStorageKey].filter((entry) => {
        const href = typeof entry === "string"
          ? entry
          : (entry && typeof entry.href === "string" ? entry.href : "")
        return href && href !== editor_tab
      })
    }

    let dynamic_url = "/pinokio/dynamic/" + name;
    const dynamicQueryEntries = Object.entries(req.query || {}).filter(([key]) => {
      return key !== "pinokio_dev_tab"
    })
    if (dynamicQueryEntries.length > 0) {
      let index = 0
      for (let [key, value] of dynamicQueryEntries) {
        if (index === 0) {
          dynamic_url = dynamic_url + `?${key}=${encodeURIComponent(value)}`
        } else {
          dynamic_url = dynamic_url + `&${key}=${encodeURIComponent(value)}`
        }
        index++;
      }
    }
    const protectionPreference = this.appPreferences && typeof this.appPreferences.getPreference === "function"
      ? await this.appPreferences.getPreference(name)
      : null
    let autolaunchAppState = null
    try {
      const appRoot = this.kernel.path("api", name)
      autolaunchAppState = await this.autolaunch.buildAppState({
        id: name,
        name,
        title: config && config.title ? config.title : name,
        description: config && config.description ? config.description : "",
        icon: config && config.icon ? config.icon : "/pinokio-black.png",
        workspace_path: appRoot,
        launcher_path: req.launcher_root ? path.resolve(appRoot, req.launcher_root) : appRoot,
        launcher_root: req.launcher_root || ""
      })
    } catch (error) {
      console.warn("[autolaunch] failed to build app page state", name, error && error.message ? error.message : error)
    }

    const result = {
      dev_link,
//      repos,
      current_urls,
      path: launcherPath,
      launcher_path_display: launcherDisplayPath,
      log_path: this.kernel.path("api", name, "logs"),
      plugin_menu: null,
      portal: this.portal,
      install: this.install,
      error: err,
      env,
      mode,
      port: this.port,
//      mem,
      type,
      autoselect,
      platform,
      running:this.kernel.api.running,
      memory: this.kernel.memory,
      sidebar: "/pinokio/sidebar/" + name,
      repos: "/pinokio/repos/" + name,
      ai: "/pinokio/ai/" + name,
      dynamic: dynamic_url,
//      dynamic: "/pinokio/dynamic/" + name,
      dynamic_content: null,
      name,
//      profile,
//      feed,
      tabs: savedTabs,
      editor_tab: editor_tab,
      dev_initial_tab,
      vault_initial_reveal,
      config,
      protection_enabled: protectionPreference ? protectionPreference.protection_enabled !== false : false,
      autolaunch_app: autolaunchAppState,
      launch_requirements_status_enabled: !!(
        autolaunchAppState &&
        autolaunchAppState.autolaunch &&
        Array.isArray(autolaunchAppState.autolaunch_depends) &&
        autolaunchAppState.autolaunch_depends.length > 0
      ),
//        sidebar_url: "/pinokio/sidebar/" + name,
      home: req.originalUrl,
      run_tab,
      dev_tab,
      review_tab,
      files_tab,
      community_url,
      launcher_remote_url: launcherRemoteUrl,
//        paths,
      theme: this.theme,
      agent: req.agent,
      src: "/_api/" + name,
      //asset: "/asset/api/" + name,
      asset: "/files/api/" + name,
      logs: "/_api/" + name + "/logs",
      execUrl: "/api/" + name,
      git_monitor_url: `/gitcommit/HEAD/${name}`,
      git_history_url: `/info/git/HEAD/${name}`,
      git_status_url: `/info/gitstatus/${name}`,
      git_push_url: `/run/scripts/git/push.json?cwd=${encodeURIComponent(this.kernel.path('api', name))}`,
      git_create_url: `/run/scripts/git/create.json?cwd=${encodeURIComponent(this.kernel.path('api', name))}`,
      git_fork_url: `/run/scripts/git/fork.json?cwd=${encodeURIComponent(this.kernel.path('api', name))}`
//      rawpath,
    }
    result.snapshotFooterEnabled = !!(options && options.snapshotFooterEnabled)
    result.hasSnapshots = !!(options && options.hasSnapshots)
    result.pendingSnapshotId = options && options.pendingSnapshotId ? String(options.pendingSnapshotId) : null
    result.registryEnabled = registryEnabled
    const vault = this.kernel.vault
    if (vault && vault.ready) await vault.ready
    result.vault_enabled = !!(vault && vault.enabled)
    result.vault_automatic_supported = !!(
      vault && vault.automaticScans && vault.automaticScans.supported)
    result.vault_automatic_mode = "automatic"
    result.vault_global_scan_ready = false
    result.vault_automatic_result_signature = null
    if (result.vault_enabled) {
      try {
        const snapshot = await vault.automaticScanStatus()
        result.vault_global_scan_ready =
          snapshot && snapshot.global_scan_ready === true
        const setting = Array.isArray(snapshot && snapshot.settings)
          ? snapshot.settings.find((item) =>
            item && item.app === name)
          : null
        result.vault_automatic_mode = setting && setting.mode === "manual"
          ? "manual"
          : "automatic"
        const automaticResult = Array.isArray(snapshot && snapshot.rows)
          ? snapshot.rows.find((item) =>
            item && item.app === name && item.state === "result")
          : null
        result.vault_automatic_result_signature = automaticResult &&
          typeof automaticResult.signature === "string"
          ? automaticResult.signature
          : null
      } catch (_) {}
    }
    if (!registryEnabled) {
      result.pendingSnapshotId = null
    }
//    if (!this.kernel.proto.config) {
//      await this.kernel.proto.init()
//    }
    res.render("app", result)
  }
  getVariationUrls(req) {
    let edu = new URL("http://localhost" + req.originalUrl)
    edu.searchParams.set("mode", "source")
    let editorUrl = edu.pathname + edu.search

    let referer = req.get("Referer")
    let prevUrl = null
    try {
      if (/\/env\/api\/.+/.test(new URL(referer).pathname)) {
        prevUrl = referer 
      }
    } catch (e) {
    }
    return { editorUrl, prevUrl }
  }
  async isRegistryEnabled() {
    return true
  }
  async updateEnvironmentVars(updates) {
    await Environment.init({}, this.kernel)
    const fullpath = path.resolve(this.kernel.homedir, "ENVIRONMENT")
    await Util.update_env(fullpath, updates)
  }
  async getRegistryConfig() {
    let url = null
    try {
      const env = await Environment.get(this.kernel.homedir, this.kernel)
      if (env && env.PINOKIO_REGISTRY_URL) {
        const v = String(env.PINOKIO_REGISTRY_URL).trim()
        if (v) url = v
      }
    } catch (_) {}
    if (url == null && this.kernel && this.kernel.store) {
      const registry = this.kernel.store.get('registry') || {}
      const updates = {}
      if (url == null && registry.url) {
        const v = String(registry.url).trim()
        if (v) {
          url = v
          updates.PINOKIO_REGISTRY_URL = v
        }
      }
      if (Object.keys(updates).length) {
        await this.updateEnvironmentVars(updates).catch(() => {})
      }
    }
    if (!url) {
      url = DEFAULT_REGISTRY_URL
    }
    return { url, apiKey: null }
  }
  async getRegistryViewUrl(hash) {
    if (!hash) return null
    const registry = await this.getRegistryConfig().catch(() => ({ url: null, apiKey: null }))
    const baseUrlRaw = registry && registry.url ? String(registry.url) : ""
    const baseUrl = baseUrlRaw ? baseUrlRaw.replace(/\/$/, "") : ""
    let uiOrigin = null
    if (baseUrlRaw) {
      try {
        uiOrigin = new URL(baseUrlRaw).origin
      } catch (_) {}
    }
    if (!uiOrigin || !baseUrl) return null
    let appSlug = null
    try {
      const res = await axios.get(`${baseUrl}/checkpoints/${encodeURIComponent(String(hash))}`, {
        headers: { Accept: "application/json" },
        timeout: 10000,
      })
      appSlug = res && res.data && res.data.app && res.data.app.slug ? String(res.data.app.slug) : null
    } catch (_) {}
    if (!appSlug) return null
    const origin = uiOrigin.replace(/\/$/, "")
    return `${origin}/apps/${encodeURIComponent(appSlug)}/checkpoints/${encodeURIComponent(String(hash))}`
  }
  async getSnapshotStatus(name) {
    let hasSnapshots = false
    let pendingSnapshotId = null
    const debugLogs = []
    const registryEnabled = await this.isRegistryEnabled().catch(() => false)
    const shouldTreatPending = (entry) => {
      if (!registryEnabled || !entry || entry.decision) return false
      const status = entry.sync && entry.sync.status ? String(entry.sync.status) : "local"
      if (status === "published" || status === "imported") return false
      return true
    }
    try {
      const apiRoot = this.kernel.path("api", name)
      let remoteKey = null
      let remoteEntry = null
      try {
        const mainRemote = await git.getConfig({
          fs,
          http,
          dir: apiRoot,
          path: 'remote.origin.url'
        })
        if (mainRemote) {
          remoteKey = this.kernel.git.normalizeRemote(mainRemote)
          const apps = this.kernel.git && this.kernel.git.history && this.kernel.git.history.apps ? this.kernel.git.history.apps : {}
          remoteEntry = remoteKey && apps[remoteKey] ? apps[remoteKey] : null
          debugLogs.push({ stage: "remote-derived", mainRemote, remoteKey, remoteEntryFound: !!remoteEntry })
        } else {
          debugLogs.push({ stage: "remote-derived", mainRemote: null })
        }
      } catch (e) {
        debugLogs.push({ stage: "remote-derived-error", error: e && e.message ? e.message : String(e) })
      }
      if (remoteEntry) {
        const activeRaw = this.kernel.git && this.kernel.git.activeSnapshot && this.kernel.git.activeSnapshot[name]
        const active = typeof activeRaw === "object" && activeRaw !== null ? activeRaw.id : activeRaw
        if (active) {
          hasSnapshots = true
          debugLogs.push({ stage: "active-snapshot", active })
          const activeEntry = remoteEntry && Array.isArray(remoteEntry.checkpoints)
            ? remoteEntry.checkpoints.find((c) => c && String(c.id) === String(active))
            : null
          if (activeEntry && activeEntry.decision === "pending") {
            pendingSnapshotId = String(active)
          } else if (activeEntry && shouldTreatPending(activeEntry)) {
            pendingSnapshotId = String(active)
            await this.kernel.git.setCheckpointDecision(remoteKey, String(active), "pending").catch(() => {})
          }
        } else {
          const repos = await this.kernel.git.repos(apiRoot)
          const current = []
          for (const repo of repos) {
            if (!repo) continue
            const rel = repo.gitRelPath ? path.dirname(repo.gitRelPath) : null
            const normalizedPath = rel && rel !== "" && rel !== "." ? rel : "."
            const repoPath = this.kernel.path("api", name, normalizedPath === "." ? "" : normalizedPath)
            let commit = null
            try {
              const headFile = path.join(repoPath, ".git", "HEAD")
              const headRefRaw = await fs.promises.readFile(headFile, "utf8").catch(() => null)
              const headRef = headRefRaw ? headRefRaw.trim() : null
              if (headRef) {
                const refMatch = headRef.match(/^ref: (.+)$/)
                if (refMatch) {
                  const refPath = path.join(repoPath, ".git", refMatch[1])
                  const loose = await fs.promises.readFile(refPath, "utf8").catch(() => null)
                  if (loose && loose.trim()) {
                    commit = loose.trim()
                  } else {
                    // Try packed-refs
                    try {
                      const packed = await fs.promises.readFile(path.join(repoPath, ".git", "packed-refs"), "utf8")
                      const lines = packed.split(/\r?\n/)
                      for (const line of lines) {
                        if (!line || line.startsWith('#') || line.startsWith('^')) continue
                        const [sha, refname] = line.split(' ')
                        if (refname && refname.trim() === refMatch[1]) {
                          commit = sha.trim()
                          break
                        }
                      }
                    } catch (_) {}
                  }
                } else {
                  commit = headRef
                }
              }
            } catch (_) {}
            current.push({
              path: normalizedPath,
              remote: repo && repo.url ? this.kernel.git.canonicalRepoUrl(repo.url) : null,
              commit
            })
          }
          const snaps = await this.kernel.git.listSnapshotsForRemote(remoteKey)
          const snapNorm = snaps.map((snap) => this.kernel.git.normalizeReposArray(snap.repos || []))
          const currNorm = this.kernel.git.normalizeReposArray(current)
          const matchIndex = snapNorm.findIndex((snapRepos) => JSON.stringify(snapRepos) === JSON.stringify(currNorm))
          hasSnapshots = matchIndex >= 0
          if (hasSnapshots) {
            const matched = snaps[matchIndex]
            if (matched && matched.decision === "pending" && matched.id != null) {
              pendingSnapshotId = String(matched.id)
            } else if (matched && matched.id != null && shouldTreatPending(matched)) {
              pendingSnapshotId = String(matched.id)
              await this.kernel.git.setCheckpointDecision(remoteKey, String(matched.id), "pending").catch(() => {})
            }
          }
          debugLogs.push({
            stage: "compare",
            current: currNorm,
            snaps: snapNorm.map((sr, idx) => ({ id: snaps[idx] && snaps[idx].id, repos: sr })),
            match: hasSnapshots
          })
        }
      } else {
        hasSnapshots = false
        debugLogs.push({ stage: "no-remote-entry" })
      }
    } catch (_) {}
    return { hasSnapshots, pendingSnapshotId, debugLogs }
  }
  get_shell_id(name, i, rendered) {
    let shell_id
    if (rendered.id) {
      shell_id = encodeURIComponent(`${name}_${rendered.id}`)
    } else {
      let hash = crypto.createHash('md5').update(JSON.stringify(rendered)).digest('hex')
      //shell_id = encodeURIComponent(`${name}_${i}_session_${hash}`)
      shell_id = encodeURIComponent(`${name}_session_${hash}`)
    }
    return shell_id
  }
  is_subpath(parent, child) {
    const relative = path.relative(parent, child);
    let check = !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    return check
  }
  async getRepoHeadStatus(repoRelPath, options = {}) {
    const repoParam = repoRelPath || ""
    const dir = repoParam ? this.kernel.path("api", repoParam) : this.kernel.path("api")

    if (!dir) {
      return { changes: [], git_commit_url: null }
    }

    let repo_exists = await this.exists(dir)
    if (!repo_exists) {
      return { changes: [], git_commit_url: null }
    }

      let workspaceName = null
      let workspaceRoot = null
      let workspaceRelBase = ''
      let gitIgnoreContext = null
      try {
        if (this.workspaceStatus && this.kernel && typeof this.kernel.path === 'function') {
          if (repoParam && repoParam.length > 0) {
            const parts = repoParam.split('/')
            workspaceName = parts[0]
            workspaceRoot = this.kernel.path("api", workspaceName)
            gitIgnoreContext = options && options.gitIgnoreContext
              ? options.gitIgnoreContext
              : (typeof this.workspaceStatus.createPathScopedGitIgnoreContext === 'function'
                  ? this.workspaceStatus.createPathScopedGitIgnoreContext(workspaceRoot)
                  : null)
            if (parts.length > 1) {
              workspaceRelBase = parts.slice(1).join('/')
            }
          }
        }
      } catch (_) {
      }

      const normalizePath = (p) => p.replace(/\\/g, '/').replace(/\/+/g, '/')
      const shouldIncludePath = (relativePath) => {
        if (!relativePath) {
          return true
        }
        const normalized = normalizePath(relativePath)
        if (this.gitStatusIgnorePatterns && this.gitStatusIgnorePatterns.some((regex) => regex.test(normalized) || regex.test(`${normalized}/`))) {
          return false
        }
        if (normalized.includes('/site-packages/')) {
          return false
        }
        if (normalized.includes('/Scripts/')) {
          return false
        }
        if (normalized.includes('/bin/activate')) {
          return false
        }
        return true
      }

      let stdout = ""
      try {
        const env = this.kernel && this.kernel.envs
          ? this.kernel.envs
          : (this.kernel && this.kernel.bin && typeof this.kernel.bin.envs === 'function'
              ? this.kernel.bin.envs(process.env)
              : process.env)
        stdout = await new Promise((resolve) => {
          execFile(
            'git',
            ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '--untracked-files=all'],
            {
              cwd: dir,
              env,
              maxBuffer: 10 * 1024 * 1024,
            },
            (err, out) => {
              if (err) {
                console.warn('[git] status failed', dir, err && err.message ? err.message : err)
                resolve("")
                return
              }
              resolve(out || "")
            }
          )
        })
      } catch (error) {
        console.warn('[git] status threw', dir, error && error.message ? error.message : error)
        stdout = ""
      }
      const lines = stdout.split(/\r?\n/).filter((line) => line && line.trim().length > 0)

      const changes = []
      for (const line of lines) {
        if (line.length < 3) {
          continue
        }
        const x = line[0]
        const y = line[1]
        if (x === '!' && y === '!') {
          continue
        }
        let rest = line.slice(3)
        const filepath = this.extractGitStatusFilePath(rest)
        if (!filepath) {
          continue
        }
        if (!shouldIncludePath(filepath)) {
          continue
        }
        if (gitIgnoreContext && workspaceName && this.workspaceStatus && typeof this.workspaceStatus.isPathScopedGitIgnored === 'function') {
          const workspaceRelative = workspaceRelBase ? `${workspaceRelBase}/${filepath}` : filepath
          const normalizedWorkspaceRel = normalizePath(workspaceRelative)
          if (await this.workspaceStatus.isPathScopedGitIgnored(gitIgnoreContext, normalizedWorkspaceRel)) {
            continue
          }
        }
        const normalizedFile = normalizePath(filepath)
        const absolutePath = path.join(dir, filepath)
        let stats
        try {
          stats = await fs.promises.stat(absolutePath)
        } catch (error) {
          stats = null
        }
        if (stats && stats.isDirectory()) {
          continue
        }

        let status
        if (x === '?' && y === '?') {
          status = 'new (untracked)'
        } else if (x === 'R' || y === 'R') {
          status = 'renamed'
        } else if (x === 'C' || y === 'C') {
          status = 'copied'
        } else if (x === 'A' || y === 'A') {
          status = 'added (staged)'
        } else if (x === 'D' || y === 'D') {
          status = 'deleted'
        } else if (x === 'M' || y === 'M') {
          if (x === 'M' && y === 'M') {
            status = 'modified (staged + unstaged)'
          } else if (x === 'M') {
            status = 'modified (staged)'
          } else {
            status = 'modified (unstaged)'
          }
        } else {
          status = `unknown (${x}${y})`
        }

        const webpath = "/asset/" + path.relative(this.kernel.homedir, absolutePath)

        changes.push({
          ref: 'HEAD',
          webpath,
          file: normalizedFile,
          path: absolutePath,
          diffpath: `/gitdiff/HEAD/${repoParam}/${normalizedFile}`,
          status,
        })
      }

      const repoHistoryUrl = repoParam ? `/info/git/HEAD/${repoParam}` : null

      const forkUrl = `/run/scripts/git/fork.json?cwd=${encodeURIComponent(dir)}`
      const pushUrl = `/run/scripts/git/push.json?cwd=${encodeURIComponent(dir)}`

      return {
        changes,
        git_commit_url: `/run/scripts/git/commit.json?cwd=${dir}&callback_target=parent&callback=$location.href`,
        git_history_url: repoHistoryUrl,
        git_fork_url: forkUrl,
        git_push_url: pushUrl,
      }
  }
  normalizeGitRelativePath(value) {
    if (typeof value !== "string") {
      return ""
    }
    return value.replace(/\\/g, "/").replace(/\/+/g, "/")
  }
  decodeGitQuotedPath(value) {
    if (typeof value !== "string") {
      return ""
    }
    const trimmed = value.trim()
    if (!(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)) {
      return value
    }
    const source = trimmed.slice(1, -1)
    const bytes = []
    for (let i = 0; i < source.length; i++) {
      const ch = source[i]
      if (ch !== "\\") {
        bytes.push(...Buffer.from(ch, "utf8"))
        continue
      }
      if (i + 1 >= source.length) {
        bytes.push(92)
        continue
      }
      const octal = source.slice(i + 1, i + 4)
      if (/^[0-7]{3}$/.test(octal)) {
        bytes.push(parseInt(octal, 8))
        i += 3
        continue
      }
      const esc = source[i + 1]
      if (esc === "n") {
        bytes.push(10)
      } else if (esc === "r") {
        bytes.push(13)
      } else if (esc === "t") {
        bytes.push(9)
      } else if (esc === '"' || esc === "\\") {
        bytes.push(esc.charCodeAt(0))
      } else {
        bytes.push(...Buffer.from(esc, "utf8"))
      }
      i += 1
    }
    try {
      return Buffer.from(bytes).toString("utf8")
    } catch (_) {
      return source
    }
  }
  extractGitStatusFilePath(statusLinePayload) {
    if (typeof statusLinePayload !== "string" || statusLinePayload.length === 0) {
      return ""
    }
    const renameIdx = statusLinePayload.indexOf(" -> ")
    const candidate = renameIdx !== -1
      ? statusLinePayload.slice(renameIdx + 4)
      : statusLinePayload
    return this.decodeGitQuotedPath(candidate)
  }
  shouldIncludeGitStatusPath(relativePath) {
    if (!relativePath) {
      return true
    }
    const normalized = this.normalizeGitRelativePath(relativePath)
    if (this.gitStatusIgnorePatterns && this.gitStatusIgnorePatterns.some((regex) => regex.test(normalized) || regex.test(`${normalized}/`))) {
      return false
    }
    if (normalized.includes("/site-packages/")) {
      return false
    }
    if (normalized.includes("/Scripts/")) {
      return false
    }
    if (normalized.includes("/bin/activate")) {
      return false
    }
    return true
  }
  buildTerminalGitCommitUrl(repoDir, ref = "HEAD") {
    return `/terminals/git/commit?repo=${encodeURIComponent(repoDir)}&ref=${encodeURIComponent(ref)}`
  }
  buildTerminalGitInfoUrl(repoDir, ref = "HEAD") {
    return `/terminals/git/info?repo=${encodeURIComponent(repoDir)}&ref=${encodeURIComponent(ref)}`
  }
  buildTerminalGitDiffUrl(repoDir, ref = "HEAD", filepath = "") {
    return `/terminals/git/diff?repo=${encodeURIComponent(repoDir)}&ref=${encodeURIComponent(ref)}&file=${encodeURIComponent(filepath)}`
  }
  async getRepoHeadStatusByDir(repoDir) {
    const dir = typeof repoDir === "string" && repoDir.trim().length > 0
      ? path.resolve(repoDir.trim())
      : ""
    if (!dir) {
      return {
        changes: [],
        git_commit_url: null,
        git_history_url: null,
        git_fork_url: null,
        git_push_url: null,
        gitDirExists: false,
        hasHead: false,
      }
    }
    const repoExists = await fs.promises.access(dir, fs.constants.F_OK).then(() => true).catch(() => false)
    if (!repoExists) {
      return {
        changes: [],
        git_commit_url: null,
        git_history_url: null,
        git_fork_url: null,
        git_push_url: null,
        gitDirExists: false,
        hasHead: false,
      }
    }

    const gitDirPath = path.join(dir, ".git")
    let gitDirExists = false
    try {
      const stats = await fs.promises.stat(gitDirPath)
      gitDirExists = stats.isDirectory() || stats.isFile()
    } catch (_) {
      gitDirExists = false
    }

    let hasHead = false
    if (gitDirExists) {
      try {
        await git.resolveRef({ fs, dir, ref: "HEAD" })
        hasHead = true
      } catch (_) {
        hasHead = false
      }
    }

    let stdout = ""
    try {
      const env = this.kernel && this.kernel.envs
        ? this.kernel.envs
        : (this.kernel && this.kernel.bin && typeof this.kernel.bin.envs === "function"
            ? this.kernel.bin.envs(process.env)
            : process.env)
      stdout = await new Promise((resolve) => {
        execFile(
          "git",
          ["-c", "core.quotePath=false", "status", "--porcelain=v1", "--untracked-files=all"],
          {
            cwd: dir,
            env,
            maxBuffer: 10 * 1024 * 1024,
          },
          (error, out) => {
            if (error) {
              resolve("")
              return
            }
            resolve(out || "")
          }
        )
      })
    } catch (_) {
      stdout = ""
    }

    const lines = stdout.split(/\r?\n/).filter((line) => line && line.trim().length > 0)
    const changes = []
    for (const line of lines) {
      if (line.length < 3) {
        continue
      }
      const x = line[0]
      const y = line[1]
      if (x === "!" && y === "!") {
        continue
      }
      let rest = line.slice(3)
      const filepath = this.extractGitStatusFilePath(rest)
      if (!filepath) {
        continue
      }
      if (!this.shouldIncludeGitStatusPath(filepath)) {
        continue
      }
      const normalizedFile = this.normalizeGitRelativePath(filepath)
      const absolutePath = path.join(dir, filepath)
      let stats = null
      try {
        stats = await fs.promises.stat(absolutePath)
      } catch (_) {
      }
      if (stats && stats.isDirectory()) {
        continue
      }

      let status
      if (x === "?" && y === "?") {
        status = "new (untracked)"
      } else if (x === "R" || y === "R") {
        status = "renamed"
      } else if (x === "C" || y === "C") {
        status = "copied"
      } else if (x === "A" || y === "A") {
        status = "added (staged)"
      } else if (x === "D" || y === "D") {
        status = "deleted"
      } else if (x === "M" || y === "M") {
        if (x === "M" && y === "M") {
          status = "modified (staged + unstaged)"
        } else if (x === "M") {
          status = "modified (staged)"
        } else {
          status = "modified (unstaged)"
        }
      } else {
        status = `unknown (${x}${y})`
      }

      changes.push({
        ref: "HEAD",
        webpath: "/asset/" + path.relative(this.kernel.homedir, absolutePath),
        file: normalizedFile,
        path: absolutePath,
        diffpath: this.buildTerminalGitDiffUrl(dir, "HEAD", normalizedFile),
        status,
      })
    }

    return {
      changes,
      git_commit_url: `/run/scripts/git/commit.json?cwd=${encodeURIComponent(dir)}&callback_target=parent&callback=$location.href`,
      git_history_url: this.buildTerminalGitInfoUrl(dir, "HEAD"),
      git_fork_url: `/run/scripts/git/fork.json?cwd=${encodeURIComponent(dir)}`,
      git_push_url: `/run/scripts/git/push.json?cwd=${encodeURIComponent(dir)}`,
      gitDirExists,
      hasHead,
    }
  }
  async getGitByDir(ref, repoDir) {
    const dir = typeof repoDir === "string" && repoDir.trim().length > 0
      ? path.resolve(repoDir.trim())
      : ""
    if (!dir) {
      return {
        ref,
        config: null,
        remote: null,
        remotes: [],
        connected: false,
        log: [],
        branch: "HEAD",
        branches: [{ branch: "HEAD", selected: true }],
        gitDirExists: false,
        hasHead: false,
        dir,
        detached: false,
        logError: null
      }
    }

    const gitDirPath = path.join(dir, ".git")
    let gitDirExists = false
    try {
      const gitStats = await fs.promises.stat(gitDirPath)
      gitDirExists = gitStats.isDirectory() || gitStats.isFile()
    } catch (_) {
      gitDirExists = false
    }

    let hasHead = false
    if (gitDirExists) {
      try {
        await git.resolveRef({ fs, dir, ref: "HEAD" })
        hasHead = true
      } catch (_) {
        hasHead = false
      }
    }

    let branchList = []
    try {
      branchList = await git.listBranches({ fs, dir })
    } catch (_) {}

    const collectLog = async (targetRef) => {
      const entries = await git.log({ fs, dir, depth: 50, ref: targetRef })
      entries.forEach((item) => {
        item.info = this.buildTerminalGitCommitUrl(dir, item.oid)
      })
      return entries
    }

    let log = []
    let logError = null
    if (ref) {
      try {
        log = await collectLog(ref)
      } catch (error) {
        logError = error
      }
    }
    if (log.length === 0) {
      try {
        log = await collectLog("HEAD")
      } catch (error) {
        if (!logError) {
          logError = error
        }
      }
    }

    let currentBranch = null
    let isDetached = false
    try {
      currentBranch = await git.currentBranch({ fs, dir, fullname: false })
    } catch (_) {}
    if (!currentBranch) {
      isDetached = true
    }

    let branches = []
    if (branchList.length > 0) {
      branches = branchList.map((name) => ({
        branch: name,
        selected: currentBranch ? name === currentBranch : false
      }))
      if (!currentBranch && log.length > 0) {
        const headOid = log[0].oid
        branches = [{ branch: headOid, selected: true }, ...branches.map((entry) => ({ ...entry, selected: false }))]
        currentBranch = headOid
      }
    } else {
      if (currentBranch) {
        branches = [{ branch: currentBranch, selected: true }]
      } else if (log.length > 0) {
        const headOid = log[0].oid
        branches = [{ branch: headOid, selected: true }]
        currentBranch = headOid
      }
    }

    if (!currentBranch && log.length > 0) {
      currentBranch = log[0].oid
    }

    if (branches.length === 0) {
      branches = [{ branch: currentBranch || "HEAD", selected: true }]
    }

    const config = await this.kernel.git.config(dir)

    const githubConnection = await this.get_github_connection()
    const connected = Boolean(githubConnection.connected)

    let remote = null
    if (config && config["remote \"origin\""]) {
      remote = config["remote \"origin\""].url
    }

    let remotes = []
    try {
      remotes = await git.listRemotes({ fs, dir, verbose: true })
    } catch (_) {}

    if (!currentBranch) {
      currentBranch = "HEAD"
    }

    return {
      ref,
      config,
      remote,
      remotes,
      connected,
      log,
      branch: currentBranch,
      branches,
      gitDirExists,
      hasHead,
      dir,
      detached: isDetached,
      logError: logError ? String(logError.message || logError) : null
    }
  }
  async getRepoCommitChangesByDir(repoDir, ref = "HEAD") {
    const dir = typeof repoDir === "string" && repoDir.trim().length > 0
      ? path.resolve(repoDir.trim())
      : ""
    if (!dir) {
      return { changes: [], git_commit_url: null }
    }
    if (ref === "HEAD") {
      const status = await this.getRepoHeadStatusByDir(dir)
      return { changes: status.changes, git_commit_url: status.git_commit_url }
    }
    const changes = []
    try {
      const commitOid = await this.kernel.git.resolveCommitOid(dir, ref)
      const parentOid = await this.kernel.git.getParentCommit(dir, commitOid)
      let entries
      if (parentOid !== commitOid) {
        entries = await git.walk({
          fs,
          dir,
          trees: [git.TREE({ ref: parentOid }), git.TREE({ ref: commitOid })],
          map: async (filepath, [A, B]) => {
            if (filepath === ".") return
            if (!A && B) return { filepath, type: "added" }
            if (A && !B) return { filepath, type: "deleted" }
            if (A && B) {
              const Aoid = await A.oid()
              const Boid = await B.oid()
              if (Aoid !== Boid) return { filepath, type: "modified" }
            }
          },
        })
      } else {
        entries = await git.walk({
          fs,
          dir,
          trees: [git.TREE({ ref: commitOid })],
          map: async (filepath, [B]) => {
            if (filepath === ".") return
            return { filepath, type: "added" }
          },
        })
      }
      const diffFiles = (entries || []).filter(Boolean)
      for (const { filepath, type } of diffFiles) {
        if (!this.shouldIncludeGitStatusPath(filepath)) {
          continue
        }
        const fullPath = path.join(dir, filepath)
        const stats = await fs.promises.stat(fullPath).catch(() => null)
        if (!stats || stats.isDirectory()) {
          continue
        }
        const normalizedFile = this.normalizeGitRelativePath(filepath)
        changes.push({
          ref,
          webpath: "/asset/" + path.relative(this.kernel.homedir, fullPath),
          file: normalizedFile,
          path: fullPath,
          diffpath: this.buildTerminalGitDiffUrl(dir, ref, normalizedFile),
          status: type,
        })
      }
    } catch (error) {
      console.error("[terminals git] commit diff error", dir, ref, error)
    }
    return {
      changes,
      git_commit_url: `/run/scripts/git/commit.json?cwd=${encodeURIComponent(dir)}&callback_target=parent&callback=$location.href`
    }
  }
  async getGitDiffByDir(repoDir, ref = "HEAD", repoRelativePath = "") {
    const dir = typeof repoDir === "string" && repoDir.trim().length > 0
      ? path.resolve(repoDir.trim())
      : ""
    const relativePath = this.normalizeGitRelativePath(String(repoRelativePath || "").replace(/^\/+/, ""))
    const fullpath = path.resolve(dir, relativePath)
    const rel = path.relative(dir, fullpath)
    if (!dir || !relativePath || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("Invalid diff target")
    }

    let binary = false
    try {
      binary = await isBinaryFile(fullpath)
    } catch (_) {
      binary = false
    }

    let oldContent = ""
    let newContent = ""
    let change = null
    if (!binary) {
      if (ref === "HEAD") {
        try {
          const commitOid = await git.resolveRef({ fs, dir, ref })
          const { blob } = await git.readBlob({ fs, dir, oid: commitOid, filepath: relativePath })
          oldContent = Buffer.from(blob).toString("utf8")
        } catch (_) {
          oldContent = ""
        }
        try {
          newContent = await fs.promises.readFile(fullpath, "utf8")
        } catch (_) {
          newContent = ""
        }
        const diffs = diff.diffLines(normalize(oldContent), normalize(newContent))
        change = Util.diffLinesWithContext(diffs, 5)
      } else {
        const commitOid = await this.kernel.git.resolveCommitOid(dir, ref)
        const parentOid = await this.kernel.git.getParentCommit(dir, commitOid)
        if (commitOid !== parentOid) {
          try {
            const { blob } = await git.readBlob({ fs, dir, oid: parentOid, filepath: relativePath })
            oldContent = Buffer.from(blob).toString("utf8")
          } catch (_) {
            oldContent = ""
          }
        } else {
          oldContent = ""
        }
        try {
          const { blob } = await git.readBlob({ fs, dir, oid: commitOid, filepath: relativePath })
          newContent = Buffer.from(blob).toString("utf8")
        } catch (_) {
          newContent = ""
        }
        const diffs = diff.diffLines(normalize(oldContent), normalize(newContent))
        change = Util.diffLinesWithContext(diffs, 5)
      }
    }

    return {
      webpath: "/asset/" + path.relative(this.kernel.homedir, fullpath),
      file: relativePath,
      path: fullpath,
      diff: change,
      binary,
    }
  }
  async computeTerminalWorkspaceGitStatusByPath(workspacePath) {
    const workspaceRoot = typeof workspacePath === "string" && workspacePath.trim().length > 0
      ? path.resolve(workspacePath.trim())
      : ""
    if (!workspaceRoot) {
      return { totalChanges: 0, repos: [] }
    }
    const repos = await this.kernel.git.repos(workspaceRoot)
    const statuses = []
    for (const repo of repos) {
      const repoDir = repo && repo.dir ? path.resolve(repo.dir) : ""
      if (!repoDir) {
        continue
      }
      try {
        const status = await this.getRepoHeadStatusByDir(repoDir)
        statuses.push({
          name: repo && repo.name ? repo.name : path.basename(repoDir),
          main: Boolean(repo && repo.main),
          repoKey: repoDir,
          repoDir,
          changeCount: Array.isArray(status.changes) ? status.changes.length : 0,
          changes: Array.isArray(status.changes) ? status.changes : [],
          git_commit_url: status.git_commit_url || null,
          git_history_url: status.git_history_url || this.buildTerminalGitInfoUrl(repoDir, "HEAD"),
          git_fork_url: status.git_fork_url || `/run/scripts/git/fork.json?cwd=${encodeURIComponent(repoDir)}`,
          git_push_url: status.git_push_url || `/run/scripts/git/push.json?cwd=${encodeURIComponent(repoDir)}`,
          hasHead: Boolean(status.hasHead),
          gitDirExists: Boolean(status.gitDirExists),
          url: repo && repo.url ? repo.url : null,
        })
      } catch (error) {
        console.error("[terminals git] status error", repoDir, error)
        statuses.push({
          name: repo && repo.name ? repo.name : path.basename(repoDir),
          main: Boolean(repo && repo.main),
          repoKey: repoDir,
          repoDir,
          changeCount: 0,
          changes: [],
          git_commit_url: null,
          git_history_url: this.buildTerminalGitInfoUrl(repoDir, "HEAD"),
          git_fork_url: `/run/scripts/git/fork.json?cwd=${encodeURIComponent(repoDir)}`,
          git_push_url: `/run/scripts/git/push.json?cwd=${encodeURIComponent(repoDir)}`,
          hasHead: false,
          gitDirExists: false,
          url: repo && repo.url ? repo.url : null,
          error: error ? String(error.message || error) : "unknown",
        })
      }
    }
    statuses.sort((a, b) => {
      if (Boolean(a.main) === Boolean(b.main)) {
        return String(a.name || "").localeCompare(String(b.name || ""))
      }
      return a.main ? -1 : 1
    })
    const totalChanges = statuses.reduce((sum, repo) => sum + (repo.changeCount || 0), 0)
    return { totalChanges, repos: statuses }
  }
  async computeWorkspaceGitStatus(workspaceName) {
    const workspacePath = this.kernel.path("api", workspaceName)
    const repos = await this.kernel.git.repos(workspacePath)
    const gitIgnoreContext = this.workspaceStatus && typeof this.workspaceStatus.createPathScopedGitIgnoreContext === 'function'
      ? this.workspaceStatus.createPathScopedGitIgnoreContext(workspacePath)
      : null

    const statuses = []
    for (const repo of repos) {
      const repoParam = repo.gitParentRelPath || workspaceName
      try {
        const { changes, git_commit_url, git_history_url, git_fork_url, git_push_url } = await this.getRepoHeadStatus(repoParam, { gitIgnoreContext })
        const historyUrl = git_history_url || (repoParam ? `/info/git/HEAD/${repoParam}` : `/info/git/HEAD/${workspaceName}`)
        statuses.push({
          name: repo.name,
          main: repo.main,
          gitParentRelPath: repo.gitParentRelPath,
          repoParam,
          changeCount: changes.length,
          changes,
          git_commit_url,
          git_history_url: historyUrl,
          git_fork_url,
          git_push_url,
          url: repo.url || null,
        })
      } catch (error) {
        console.error('computeWorkspaceGitStatus error', repoParam, error)
        const historyUrl = repoParam ? `/info/git/HEAD/${repoParam}` : `/info/git/HEAD/${workspaceName}`
        statuses.push({
          name: repo.name,
          main: repo.main,
          gitParentRelPath: repo.gitParentRelPath,
          repoParam,
          changeCount: 0,
          changes: [],
          git_commit_url: null,
          git_history_url: historyUrl,
          git_fork_url: `/run/scripts/git/fork.json?cwd=${encodeURIComponent(this.kernel.path('api', repoParam))}`,
          git_push_url: `/run/scripts/git/push.json?cwd=${encodeURIComponent(this.kernel.path('api', repoParam))}`,
          url: repo.url || null,
          error: error ? String(error.message || error) : 'unknown',
        })
      }
    }

    const totalChanges = statuses.reduce((sum, repo) => sum + (repo.changeCount || 0), 0)
    return { totalChanges, repos: statuses }
  }
  async render(req, res, pathComponents, meta) {
    let base_path = req.base || this.kernel.path("api")
    let full_filepath = path.resolve(base_path, ...pathComponents)

    let re = /^(.+\..+)(#.*)$/
    let match = re.exec(full_filepath)

    let filepath
    let hash
    if (match && match.length > 0) {
      filepath = match[1]
      hash = match[2].slice(1)
    } else {
      filepath = full_filepath
    }

    if ((req.action || PluginSources.isRunPath(req.originalUrl)) && this.contentValidation) {
      const validation = await this.contentValidation.validateRunPath(pathComponents, {
        system: req.pinokioSystem === true,
      })
      if (validation && !validation.valid) {
        await this.renderInvalidContentPage(req, res, validation, {
          sidebarSelected: validation.type === "plugin" ? "plugins" : validation.type === "task" ? "tasks" : "home",
          backHref: validation.type === "plugin"
            ? (validation.detailUrl || "/plugins")
            : validation.type === "task"
              ? (validation.detailUrl || "/tasks")
              : (validation.detailUrl || "/home"),
          backLabel: validation.type === "plugin"
            ? "Back to Plugin"
            : validation.type === "task"
              ? "Back to Task"
              : "Back to App",
        })
        return
      }
    }

    // check if it's a folder or a file
    let p = "/api"    // run mode
    let _p = "/_api"   // edit mode
    let paths = [{
      name: "<img src='/pinokio-black.png'>",
      //name: '<i class="fa-solid fa-house"></i>',
      path: "/",
    }, {
      id: "back",
      name: '<i class="fa-solid fa-arrow-left"></i>',
      action: "history.back()"
    }, {
      id: "forward",
      name: '<i class="fa-solid fa-arrow-right"></i>',
      action: "history.forward()"
    }]
    paths = []
    for(let pathComponent of pathComponents) {
      //p = p + "/" + pathComponent
      _p = _p + "/" + pathComponent
      //let pn = (pathComponent.startsWith("0x") ? Buffer.from(pathComponent.slice(2), "hex").toString() : "/ " + pathComponent)
      let pn =  "/ " + pathComponent
      paths.push({
        //name: "/ " + pathComponent,
        name: pn,
        //path: p
        path: _p
      })
    }
    let gitRemote = ""
    if (pathComponents.length > 0) {
      try {
        //const repositoryPath = this.kernel.path(pathComponents[0], pathComponents[1])
        //const repositoryPath = this.kernel.path(pathComponents[0])
        const repositoryPath = path.resolve(this.kernel.api.userdir, pathComponents[0])
        gitRemote = await git.getConfig({
          fs,
          http,
          dir: repositoryPath,
          path: 'remote.origin.url'
        })
      } catch (e) {
//        console.log("ERROR", e)
      }

    }

    if (path.basename(filepath) === "ENVIRONMENT") {
      // if environment.json doesn't exist, 
      let exists = await this.exists(filepath)
      if (!exists) {
        let content = await Environment.ENV("app", this.kernel.homedir, this.kernel)
        await fs.promises.writeFile(filepath, content)
      }
    }

    let stat
    try {
      stat = await fs.promises.stat(filepath)
    } catch (error) {
      if (error && error.code === "ENOENT") {
        const repaired = await this.kernel.git.repairMissingPath(filepath)
        if (repaired) {
          stat = await fs.promises.stat(filepath)
        } else {
          throw error
        }
      } else {
        throw error
      }
    }
    if (pathComponents.length === 0 && req.query.mode === "explore") {
      const peerAccess = await this.composePeerAccessPayload()
      let list = this.getPeers()
      res.render("explore", {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        list,
        discover_dark: this.discover_dark,
        discover_light: this.discover_light,
        portal: this.portal,
        version: this.version,
        schema: this.kernel.schema,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        stars_selected: (req.query.sort === "stars" || !req.query.sort ? "selected" : ""),
        forks_selected: (req.query.sort === "forks" ? "selected" : ""),
        updated_selected: (req.query.sort === "updated" ? "selected" : ""),
        sort: (req.query.sort ? req.query.sort : "stars"),
        direction: "desc",
        paths,
        display: ["form"]
      })
    } else if (pathComponents.length === 0 && req.query.mode === "download") {
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("dev"),
      })
      if (requirements_pending || install_required) {
        res.render("setup", {
          mode: "dev",
          wait: null,
          error,
          current: req.originalUrl,
          install_required,
          requirements,
          requirements_pending,
          portal: this.portal,
          logo: this.logo,
          theme: this.theme,
          agent: req.agent,
        })
        return
      }
      let sanitizedPath = null
      if (typeof req.query.path === 'string') {
        let trimmed = req.query.path.trim()
        if (trimmed) {
          trimmed = trimmed.replace(/^~[\\/]?/, '').replace(/^[\\/]+/, '')
          if (trimmed) {
            const segments = trimmed.split(/[\\/]+/).filter(Boolean)
            if (segments.length > 0 && !segments.some((segment) => segment === '.' || segment === '..')) {
              sanitizedPath = segments.join('/')
              try {
                await fs.promises.mkdir(path.resolve(this.kernel.homedir, sanitizedPath), { recursive: true })
              } catch (mkdirErr) {
                console.warn('Failed to ensure download path exists', mkdirErr)
                sanitizedPath = null
              }
            }
          }
        }
      }
      res.render("download", {
        portal: this.portal,
        error,
        current: req.originalUrl,
        install_required,
        requirements,
        requirements_pending,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        userdir: this.kernel.api.userdir,
        display: ["form"],
        query: sanitizedPath ? { ...req.query, path: sanitizedPath } : req.query
      })
    } else if (pathComponents.length === 0 && req.query.mode === "settings") {
      let system_env = {}
      if (this.kernel.homedir) {
        system_env = await Environment.get(this.kernel.homedir, this.kernel)
      }
      const hasHome = !!this.kernel.homedir
      let configArray = [{
        key: "home",
        val: this.kernel.homedir,
        placeholder: "Enter the absolute path to use as your Pinokio home folder (D:\\pinokio, /Users/alice/pinokiofs, etc.)"
//      }, {
//        key: "drive",
//        val: path.resolve(this.kernel.homedir, "drive"),
//        placeholder: "Pinokio virtual drives folder"
      }, {
        key: "theme",
        val: this.theme,
        options: ["light", "dark"]
      }, {
        key: "mode",
        val: this.mode,
        options: ["desktop", "background"]
      }, {
        key: "HTTP_PROXY",
        val: (system_env.HTTP_PROXY || ""),
        show_on_click: "#proxy",
        placeholder: "(Advanced) Only set if you are behind a proxy"
      }, {
        key: "HTTPS_PROXY",
        val: (system_env.HTTPS_PROXY || ""),
        show_on_click: "#proxy",
        placeholder: "(Advanced) Only set if you are behind a proxy"
      }, {
        key: "NO_PROXY",
        val: (system_env.NO_PROXY || ""),
        show_on_click: "#proxy",
        placeholder: "(Advanced) Only set if you are behind a proxy"
      }]
      let folders = {}
      if (this.kernel.homedir) {
        folders = {
          bin: path.resolve(this.kernel.homedir, "bin"),
          cache: path.resolve(this.kernel.homedir, "cache"),
          drive: path.resolve(this.kernel.homedir, "drive"),
        }
      }
      const peerAccess = await this.composePeerAccessPayload()
      let list = this.getPeers()
      res.render("settings", {
        list,
        current_host: this.kernel.peer.host,
        hasHome,
        ...peerAccess,
        platform,
        version: this.version,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        paths,
        config: configArray,
        query: req.query,
        ...folders
      })
    } else if (stat.isFile()) {
      if (req.query && req.query.raw) {
        try {
//          res.setHeader('Content-Disposition', 'inline');
          if (req.query.frame) {
            let m = mime.lookup(filepath)
            res.type("text/plain")
          }
          res.sendFile(filepath)
        } catch (e) {
          res.status(404).send(e.message);
        }
        return
      }

      // if js or json, editor
      // otherwise, stream the file


//      let filename = pathComponents[pathComponents.length-1]

      // try loading json
      let mod;
      let json
      let js

      if (filepath.endsWith(".json")) {
        try {
          json = (await this.kernel.loader.load(filepath)).resolved
          mod = true
        } catch (e) {
          console.log("######### load error", filepath, e)
        }
      }
      if (filepath.endsWith(".js")) {
        try {
          js = (await this.kernel.loader.load(filepath)).resolved
          mod = true
        } catch (e) {
          console.log("######### load error", filepath, e)
        }
      }

      let editmode = false

      let m = mime.lookup(filepath)
      if (json || js) {
        editmode = true
      } else if (!m) {
        editmode = true
      } else if (m.startsWith("audio") || m.startsWith("video") || m.startsWith("image")) {
        editmode = false
      } else {
        editmode = true
      }

      let runner = json || js

      let rawpath = `/raw/${pathComponents.join('/')}` + "?frame=true"
      if (editmode) {
        let content
        try {
          content = await fs.promises.readFile(filepath, "utf8")
        } catch (e) {
          content = ""
          console.log(">>>>>>>>>> Error", e)
        }

        /********************************************************************
        *
        *   uri :=
        *     | <http uri>
        *     | <relative path in relation to ~/pinokio/api>
        *
        ********************************************************************/

        let uri
        //if (gitRemote) {
        //  uri = `${gitRemote}/${pathComponents.slice(1).join("/")}`
        //} else {
        //  uri = path.resolve(this.kernel.api.userdir, ...pathComponents)
        //}


        //uri = path.resolve(this.kernel.api.userdir, ...pathComponents)
        uri = full_filepath

        let pinokioPath
        if (gitRemote) {
          pinokioPath = `pinokio://?uri=${gitRemote}/${pathComponents.slice(1).join("/")}`
        }

        let filename = pathComponents[pathComponents.length-1]
        let schemaPath



        //if (filename.endsWith(".json") || filename.endsWith(".js")) {
        //  schemaPath = pathComponents.slice(0,-1).join("/") + "/_" + filename
        //  const schemaFullPath = path.resolve(this.kernel.api.userdir, schemaPath)
        //  let exists = await this.exists(schemaFullPath)
        //  if (!exists) {
        //    schemaPath = "" 
        //  }
        //} else {
        //  schemaPath = ""
        //}


        if (filename.endsWith(".json") || filename.endsWith(".js")) {
          let stem = filename.replace(/\.(json|js)$/, "")
          let stempath = pathComponents.slice(0,-1).join("/") + "/_" + stem
          for(let p of [stempath + ".json", stempath + ".js"]) {
            //const schemaFullPath = path.resolve(this.kernel.api.userdir, p)
            const schemaFullPath = path.resolve(this.kernel.api.userdir, p)
            let exists = await this.exists(schemaFullPath)
            if (exists) {
              schemaPath = p
              break;
            }
          }
          if (!schemaPath) schemaPath = ""
        } else {
          schemaPath = ""
        }

        const actionKey = req.action || 'run'
        let runnable
        let resolved
        if (typeof runner === "function") {
          if (runner.constructor.name === "AsyncFunction") {
            resolved = await runner(this.kernel, this.kernel.info)
          } else {
            resolved = runner(this.kernel, this.kernel.info)
          }
          const action = resolved ? resolved[actionKey] : null
          runnable = typeof action === "function" || (Array.isArray(action) && action.length > 0)
        } else {
          resolved = runner
          const action = resolved ? resolved[actionKey] : null
          runnable = typeof action === "function" || (Array.isArray(action) && action.length > 0)
        }

        let template = "terminal"
        if (req.query && req.query.mode === "source") {
          template = "editor"
        }

        let requires_bundle = null
        if (resolved && resolved.requires && !Array.isArray(resolved.requires)) {
          const bundle = resolved.requires.bundle
          if (typeof bundle === "string" && typeof Setup[bundle] === "function") {
            requires_bundle = bundle
          }
        }

        const preset = requires_bundle ? this.kernel.bin.preset(requires_bundle) : this.kernel.bin.preset("dev")
        let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
          bin: preset,
          script: resolved
        })

        if (requires_bundle) {
          console.log({ requires_bundle, requirements_pending, install_required,  })
        }

        if (requires_bundle && !requirements_pending && install_required) {
          res.redirect(`/setup/${requires_bundle}?callback=${req.originalUrl}`)
          return
        }

        //let requirements = this.kernel.bin.requirements(resolved)
        //let requirements_pending = !this.kernel.bin.installed_initialized
        //let install_required = true
        //if (!requirements_pending) {
        //  install_required = false
        //  for(let i=0; i<requirements.length; i++) {
        //    let r = requirements[i]

        //    let relevant = this.relevant(r)
        //    requirements[i].relevant = relevant
        //    if (relevant) {
        //      let installed = await this.installed(r)
        //      requirements[i].installed = installed
        //      if (!installed) {
        //        install_required = true
        //      }
        //    }
        //  }
        //}

        //let error = null
        //try {
        //  this.kernel.bin.compatible()
        //} catch (e) {
        //  error = e.message
        //  install_required = true
        //}

        //requirements = requirements.filter((r) => {
        //  return r.relevant
        //})


        let mem = this.getMemory(filepath)

        let { editorUrl, prevUrl } = this.getVariationUrls(req)


        //let cwd = req.query.cwd ? req.query.cwd : path.dirname(filepath)
        let cwd = req.query.cwd ? req.query.cwd : filepath
        let env_requirements = await Environment.requirements(resolved, cwd, this.kernel)
        if (env_requirements.requires_instantiation) {
          //let p = Util.api_path(filepath, this.kernel)
          let api_path = Util.api_path(cwd, this.kernel)
          let root = await Environment.get_root({ path: api_path }, this.kernel)
          let root_path = root.root
          let platform = os.platform()
          if (platform === "win32") {
            root_path = root_path.replace(/\\/g, '\\\\')
          }
          res.render("required_env_editor", {
            portal: this.portal,
            agent: req.agent,
            theme: this.theme,
            filename,
            filepath: root_path,
            items: env_requirements.items
          })
        } else {
          // check if it's a prototype script
          let kill_message
          let callback
          let callback_target
          if (req.query.callback) {
            callback = req.query.callback
//            kill_message = "Done! Click to go to the project"
          }
          if (req.query.callback_target) {
            callback_target = req.query.callback_target
          }

          let logpath = encodeURIComponent(Util.log_path(filepath, this.kernel))
          const protectionAppId = this.appPreferences && typeof this.appPreferences.resolveAppIdFromPath === "function"
            ? this.appPreferences.resolveAppIdFromPath(full_filepath)
            : ""
          const protectionPreference = protectionAppId && this.appPreferences && typeof this.appPreferences.getPreference === "function"
            ? await this.appPreferences.getPreference(protectionAppId)
            : null
          const activeProcessWait = this.kernel.activeProcessWaits && this.kernel.activeProcessWaits[filepath]
            ? this.kernel.activeProcessWaits[filepath]
            : null
          const result = {
            portal: this.portal,
            projectName: (pathComponents.length > 0 ? pathComponents[0] : ''),
            name: (pathComponents.length > 0 ? pathComponents[0] : ''),
            protection_app_id: protectionAppId,
            protection_enabled: protectionPreference ? protectionPreference.protection_enabled !== false : false,
            active_process_wait: activeProcessWait ? {
              title: activeProcessWait.title,
              description: activeProcessWait.description,
              message: activeProcessWait.message
            } : null,
            kill_message,
            callback,
            callback_target,
            full_navbar: !!(req.query && req.query.chrome === "full"),
            prev: prevUrl,
            error,
            memory: mem,
  //          memory: mem,
            logo: this.logo,
            theme: this.theme,
            //run: (req.query && req.query.run ? true : false),
            //run: true,    // run mode by default
            run: (req.query && req.query.mode === "source" ? false : true),
            stop: (req.query && req.query.stop ? true : false),
            readonly: req.pinokioSystem === true,
            pinokioPath,
            action: actionKey,
            runnable,
            agent: req.agent,
            rawpath,
            gitRemote,
            filename,
            filepath,
            logpath,
            encodedFilePath: encodeURIComponent(filepath),
            schemaPath,
            uri,
            mod,
            json,
            js,
            content,
            paths,
            requirements,
            requirements_pending,
            install_required,
            //current: encodeURIComponent(req.originalUrl),
            current: req.originalUrl,
            editorUrl,
            execUrl: "~" + req.originalUrl.replace(/^\/_api/, "\/api"),
            proxies: this.kernel.api.proxies[filepath],
            cwd: req.query.cwd,
            taskSaveWorkspacesRoot: this.kernel.path("workspaces"),
            script_id: (req.base ? `${full_filepath}?cwd=${req.query.cwd}` : null),
            script_path: (req.base ? full_filepath : null),
            launch_requirements_status_enabled: this.kernel && typeof this.kernel.hasLaunchRequirementConfig === "function"
              ? await this.kernel.hasLaunchRequirementConfig(filepath)
              : false,
          }

          res.render(template, result)
        }






      } else {
        res.render("frame", {
          portal: this.portal,
          logo: this.logo,
          theme: this.theme,
          agent: req.agent,
          rawpath: rawpath + "?frame=true",
          paths,
          filepath
        })
      }
    } else if (stat.isDirectory()) {
      if (req.query && req.query.mode === "browser") {
        return
      }


      let error
      let items
//      if (pathComponents.length === 0) {
//        let files = await fs.promises.readdir(filepath, { withFileTypes: true })
//        items = files
//        //items = files.filter((f) => {
//        //  return f.name === "api"
//        //})
//      } else {
        let files = await fs.promises.readdir(filepath, { withFileTypes: true })
        let f = {
          files: [],
          folders: []
        }

        for(let file of files) {
          let type = await Util.file_type(filepath, file)
          if (type.directory) {
            f.folders.push(file)
          } else {
            f.files.push(file)
          }
        }

        let config
        for(let file of f.files) {
          if (file.name === "pinokio.js") {
            let p = path.resolve(filepath, file.name)
            config  = (await this.kernel.loader.load(p)).resolved

            if (config && config.menu) {
              if (typeof config.menu === "function") {
                if (config.menu.constructor.name === "AsyncFunction") {
                  config.menu = await config.menu(this.kernel, this.kernel.info)
                } else {
                  config.menu = config.menu(this.kernel, this.kernel.info)
                }
              }

              await this.renderMenu(req, filepath.replace("/" + pathComponents[0], ""), pathComponents[0], config, pathComponents.slice(1))
              //for(let i=0; i<config.menu.length; i++) {
              //  let item = config.menu[i]
              //  if (item.href && !item.href.startsWith("http")) {
              //    let absolute = path.resolve(__dirname, ...pathComponents, item.href)
              //    let seed = path.resolve(__dirname)
              //    let p = absolute.replace(seed, "")
              //    let link = p.split(/[\/\\]/).filter((x) => { return x }).join("/")
              //    config.menu[i].href = "/api/" + link
              //  }
              //}

            }
            if (config && config.update) {
              if (typeof config.update === "function") {
                if (config.update.constructor.name === "AsyncFunction") {
                  config.update = await config.update(this.kernel, this.kernel.info)
                } else {
                  config.update = config.update(this.kernel, this.kernel.info)
                }
              }
              let absolute = path.resolve(__dirname, ...pathComponents, config.update)
              let seed = path.resolve(__dirname)
              let p = absolute.replace(seed, "")
              let link = p.split(/[\/\\]/).filter((x) => { return x }).join("/")
              config.update = "/api/" + link
            }
          }

          // override config
          if (file.name === "pinokio_meta.json" || file.name === "pinokio.json") {
            let p = path.resolve(filepath, file.name)
            let c  = (await this.kernel.loader.load(p)).resolved
            if (c.title) {
              if (!config) config = {}
              config.title = c.title
            }
            if (c.description) {
              if (!config) config = {}
              config.description = c.description
            }
            if (c.icon) {
              if (!config) config = {}
              config.icon = c.icon
            }
          }
        }
        if (!config) config = {}


  //      let folder = pathComponents[pathComponents.length - 1]
        if (meta) {
          // home => only show the folders
          items = f.folders
        } else {
          // app view file explorer => show all files and folders
          items = f.folders.concat(f.files)
        }
//      }
      let display = pathComponents.length === 0 ? ["form", "explore"] : []
      //let display = ["form"]

      if (pathComponents.length === 0 && items.length === 0) {
        display.push("onboarding")
      }

      if (gitRemote && pathComponents.length === 1) {
        display.push("pull")
      }

      if (config.install) {
        display.push("install")
      }
      if (config.menu) {
        display.push("menu")
      }


      if (config.dependencies && config.dependencies.length > 0) {
        // check if already installed 
        // 'downloaded' is null if the git_uri does not exist on the file system yet (kernel.api.gitPath)
        config.dependencies = config.dependencies.map((git_uri) => {
          let gitPath = this.kernel.api.gitPath[git_uri]
          let downloaded
          if (gitPath) {
            downloaded = path.basename(gitPath)
          } else {
            downloaded = null
          }
          return {
            uri: git_uri,
            //downloaded: (this.kernel.api.gitPath[git_uri] ? "0x" + Buffer.from(git_uri).toString("hex") : null)
            downloaded: downloaded
          }
        })
        display.push("dependencies")
      }

      let uri = path.resolve(this.kernel.api.userdir, ...pathComponents)

      let pinokioPath
      if (gitRemote) {
        pinokioPath = `pinokio://?uri=${gitRemote}/${pathComponents.slice(1).join("/")}`
      }

      let running = []
      let notRunning = []
      if (pathComponents.length === 0) {
        const normalizedApiRoot = path.normalize(this.kernel.path("api"))
        const normalizedPluginRoot = path.normalize(this.kernel.path("plugin"))
        const normalizedSystemPluginRoot = path.normalize(PluginSources.systemPluginRoot(this.kernel))
        const isPathWithinRoot = (candidatePath, rootPath) => {
          if (typeof candidatePath !== "string" || typeof rootPath !== "string") {
            return false
          }
          const normalizedCandidate = path.normalize(candidatePath)
          const normalizedRoot = path.normalize(rootPath)
          if (normalizedCandidate === normalizedRoot) {
            return true
          }
          const rootWithSep = normalizedRoot.endsWith(path.sep)
            ? normalizedRoot
            : normalizedRoot + path.sep
          return normalizedCandidate.startsWith(rootWithSep)
        }
        const isPluginTerminalLauncherPath = (candidatePath) => {
          if (typeof candidatePath !== "string" || candidatePath.length === 0) {
            return false
          }
          const normalizedCandidate = path.normalize(candidatePath)
          if (path.basename(normalizedCandidate).toLowerCase() !== "pinokio.js") {
            return false
          }
          if (isPathWithinRoot(normalizedCandidate, normalizedPluginRoot)) {
            return true
          }
          if (isPathWithinRoot(normalizedCandidate, normalizedSystemPluginRoot)) {
            return true
          }
          const relativeToApiRoot = path.relative(normalizedApiRoot, normalizedCandidate)
          if (!relativeToApiRoot || relativeToApiRoot.startsWith("..") || path.isAbsolute(relativeToApiRoot)) {
            return false
          }
          return relativeToApiRoot.split(path.sep).includes("plugins")
        }


        let index = 0
        const homeStartupDisplayGraph = !this.kernel.launch_complete
          ? await this.autolaunch.buildHomeStartupDisplayGraph()
          : null
        for(let i=0; i<items.length; i++) {
          let item = items[i]
          let launcher = await this.kernel.api.launcher(item.name)
          let config = launcher.script
          req.launcher_root = launcher.launcher_root
          req.pinokioLauncher = launcher
          await this.kernel.dns({
            name: item.name,
            config
          })


          if (config) {
            try {
              config = await this.processMenu(item.name, config)
              await this.renderMenu(req, this.kernel.path("api"), item.name, config, [])
              items[i].menu = Array.isArray(config.menu) ? config.menu : []
            } catch (e) {
              items[i].menu = []
            }

            if (config.shortcuts) {
              if (typeof config.shortcuts === "function") {
                if (config.shortcuts.constructor.name === "AsyncFunction") {
                  config.shortcuts = await config.shortcuts(this.kernel, this.kernel.info)
                } else {
                  config.shortcuts = config.shortcuts(this.kernel, this.kernel.info)
                }
              }
              await this.renderShortcuts(uri, item.name, config, pathComponents, await Util.NestedLayout.relativeRoot(this.kernel, this.kernel.path("api", item.name)))
              items[i].shortcuts = config.shortcuts
            }
          }

          // lib types should not be displayed on the home page
          if (config && config.type === "lib") {
            continue
          }
          // check if there is a running process with this folder name
          let runningApps = new Set()
          const item_path = this.kernel.path("api", items[i].name)
          const normalizedItemPath = path.normalize(item_path)
          const itemPathWithSep = normalizedItemPath.endsWith(path.sep)
            ? normalizedItemPath
            : normalizedItemPath + path.sep
          const unix_item_path = Util.p2u(item_path)
          const shellPrefix = "shell/" + unix_item_path + "_"
          const isDevTerminalShellId = (shellId) => {
            return typeof shellId === "string"
              && shellId.startsWith(shellPrefix)
              && shellId.slice(shellPrefix.length).startsWith("dev.")
          }
          const matchesShell = (candidate) => {
            if (!candidate) return false
            if (typeof candidate.group === "string" && candidate.group.includes("?cwd=")) {
              return false
            }
            if (isDevTerminalShellId(candidate.id)) {
              return false
            }
            const idMatches = typeof candidate.id === "string" && candidate.id.startsWith(shellPrefix)
            const shellPath = typeof candidate.path === "string" ? path.normalize(candidate.path) : null
            const groupPath = typeof candidate.group === "string" ? path.normalize(candidate.group) : null
            const parentCwd = candidate.params && candidate.params.$parent && typeof candidate.params.$parent.cwd === "string"
              ? path.normalize(candidate.params.$parent.cwd)
              : null
            const paramsCwd = candidate.params && typeof candidate.params.cwd === "string"
              ? path.normalize(candidate.params.cwd)
              : null
            const pathMatches = shellPath && (shellPath === normalizedItemPath || shellPath.startsWith(itemPathWithSep))
            const groupMatches = groupPath && (groupPath === normalizedItemPath || groupPath.startsWith(itemPathWithSep))
            const parentMatches = parentCwd && (parentCwd === normalizedItemPath || parentCwd.startsWith(itemPathWithSep))
            const paramsMatches = paramsCwd && (paramsCwd === normalizedItemPath || paramsCwd.startsWith(itemPathWithSep))
            return idMatches || pathMatches || groupMatches || parentMatches || paramsMatches
          }
          const shellMatches = (this.kernel.shell && typeof this.kernel.shell.find === "function")
            ? this.kernel.shell.find({ filter: matchesShell })
            : []
          const userTerminalShellMatches = (this.kernel.shell && typeof this.kernel.shell.find === "function")
            ? this.kernel.shell.find({
                filter: (candidate) => {
                  if (!candidate || typeof candidate.id !== "string") {
                    return false
                  }
                  return isDevTerminalShellId(candidate.id)
                }
              })
            : []
          const matchesPluginTerminalRun = (runningId) => {
            if (typeof runningId !== "string" || runningId.length === 0 || runningId.startsWith("shell/")) {
              return false
            }
            const questionIndex = runningId.indexOf("?")
            if (questionIndex < 0) {
              return false
            }
            const runningPath = runningId.slice(0, questionIndex)
            if (!isPluginTerminalLauncherPath(runningPath)) {
              return false
            }
            const params = querystring.parse(runningId.slice(questionIndex + 1))
            const rawCwd = typeof params.cwd === "string" ? params.cwd : ""
            if (!rawCwd) {
              return false
            }
            try {
              return path.normalize(rawCwd) === normalizedItemPath
            } catch (_) {
              return false
            }
          }
          let pluginTerminalRunCount = 0
          const addShellEntries = () => {
            if (!shellMatches || shellMatches.length === 0) {
              return
            }
            if (!items[i].running_scripts) {
              items[i].running_scripts = []
            }
            for (const sh of shellMatches) {
              if (!sh || !sh.id) continue
              const exists = items[i].running_scripts.some((entry) => entry && entry.id === sh.id)
              if (!exists) {
                items[i].running_scripts.push({ id: sh.id, name: sh.params.$title || "Shell", type: "shell" })
              }
            }
          }
          for(let key in this.kernel.api.running) {
            //let p = this.kernel.path("api", items[i].name) + path.sep
            let p = item_path

            // not only should include the pattern, but also end with it (otherwise can include similar patterns such as /api/qqqa, /api/qqqaaa, etc.

            if (matchesPluginTerminalRun(key)) {
              pluginTerminalRunCount += 1
            }

            if (key.includes("?cwd=")) {
              continue
            }

            let is_running
            let api_path = this.kernel.path("api")
            if (this.is_subpath(api_path, key)) {
              // normal api script at path p
              if (this.is_subpath(p, key)) {
                is_running = true
              }
            } else {
              if (key.endsWith(p)) {
                // global scripts that run in the path p
                is_running = true
              } else {
                // shell sessions
                if (key.startsWith("shell/")) {
                  if (isDevTerminalShellId(key)) {
                    continue
                  }
                  let unix_path = key.slice(6)
                  let native_path = Util.u2p(unix_path)
                  let chunks = native_path.split("_")
                  if (chunks.length > 1) {
                    let folder = chunks[0]
                    /// if the folder name matches, it's running
                    if (item_path === folder) {
                      is_running = true
                    }
                  }
                }
              }
            }
            // 1. if the script path starts with api path => api script
            //    => check includes and startsWith

            // 2. if the script path starts with anything else => other scripts (prototype, plugin ,etc.)
            //    => check inlcludes and endsWith

            //if (key.includes(p) && key.endsWith(p)) {
            if (is_running) {
              // add to running
              if (!items[i].running) {
                running.push(items[i])
                items[i].running = true
                items[i].index = index
                index++
              }
              if (!items[i].running_scripts) {
                items[i].running_scripts = []
              }

              // add the running script to running_scripts array
              // 1. normal api script
              if (path.isAbsolute(key)) {
                // script
                if (this.is_subpath(api_path, key)) {
                  // scripts inside api folder
                  if (this.is_subpath(p, key)) {
                    const progress = this.kernel && typeof this.kernel.getScriptProgress === "function"
                      ? this.kernel.getScriptProgress(key)
                      : null
                    items[i].running_scripts.push({
                      path: path.relative(this.kernel.homedir, key),
                      name: path.relative(p, key),
                      ...(progress || {})
                    })
                  }
                } else {
                  // other global scripts
                  let chunks = key.split("?")
                  let dev = chunks[0]
                  let relpath = path.relative(this.kernel.homedir, dev)
                  let name_chunks = relpath.split(path.sep)
                  let name = "/" + relpath
                  items[i].running_scripts.push({ id: key, name })
                }
              } else {
                addShellEntries()
              }
            }
          }
          items[i].terminal_online_count = userTerminalShellMatches.length + pluginTerminalRunCount
          if (items[i].running && !this.kernel.launch_complete) {
            const status = this.kernel.autolaunch_status && this.kernel.autolaunch_status.apps
              ? this.kernel.autolaunch_status.apps[items[i].name]
              : null
            if (status && !["ready", "blocked"].includes(status.state || "")) {
              await this.autolaunch.applyHomeStartingState(items[i], items[i].index, homeStartupDisplayGraph)
            }
          }
          if (!items[i].running && shellMatches && shellMatches.length > 0) {
            running.push(items[i])
            items[i].running = true
            items[i].index = index
            addShellEntries()
            index++
          }
          if (!items[i].running) {
            if (await this.autolaunch.applyHomeStartingState(items[i], index, homeStartupDisplayGraph)) {
              running.push(items[i])
              index++
            } else {
              items[i].index = index
              index++;
              notRunning.push(items[i])
            }
          }
        }
      }

      const normalizeHomeSortMode = (value) => {
        const normalized = typeof value === "string" ? value.trim().toLowerCase() : ""
        if (normalized === "most_used" || normalized === "most-used") {
          return "most_used"
        }
        if (normalized === "last_opened" || normalized === "last-opened") {
          return "last_opened"
        }
        if (normalized === "az" || normalized === "a-z") {
          return "az"
        }
        return "most_used"
      }
      const homeSortMode = normalizeHomeSortMode(req.query && typeof req.query.sort === "string" ? req.query.sort : "")

      let appPreferenceMap = new Map()
      if (meta && pathComponents.length === 0 && this.appPreferences && typeof this.appPreferences.readPreferenceMap === "function") {
        try {
          appPreferenceMap = await this.appPreferences.readPreferenceMap()
        } catch (error) {
          appPreferenceMap = new Map()
          console.warn("[home] failed to read app preferences", error && error.message ? error.message : error)
        }
      }
      const parsePreferenceTimestamp = (value) => {
        if (typeof value !== "string" || value.trim().length === 0) {
          return 0
        }
        const parsed = Date.parse(value)
        return Number.isFinite(parsed) ? parsed : 0
      }
      const getPreference = (entry) => {
        if (!(appPreferenceMap instanceof Map) || !entry || typeof entry.name !== "string") {
          return null
        }
        return appPreferenceMap.get(entry.name) || null
      }
      const compareByPreference = (a, b) => {
        const aPref = getPreference(a)
        const bPref = getPreference(b)
        const aStarred = aPref && aPref.starred ? 1 : 0
        const bStarred = bPref && bPref.starred ? 1 : 0
        if (aStarred !== bStarred) {
          return bStarred - aStarred
        }
        const aLast = aPref ? parsePreferenceTimestamp(aPref.last_launch_at) : 0
        const bLast = bPref ? parsePreferenceTimestamp(bPref.last_launch_at) : 0
        const aCount = aPref ? Number.parseInt(String(aPref.launch_count_total || 0), 10) || 0 : 0
        const bCount = bPref ? Number.parseInt(String(bPref.launch_count_total || 0), 10) || 0 : 0
        const an = a && typeof a.name === "string" ? a.name : ""
        const bn = b && typeof b.name === "string" ? b.name : ""
        if (homeSortMode === "last_opened") {
          if (aLast !== bLast) {
            return bLast - aLast
          }
          if (aCount !== bCount) {
            return bCount - aCount
          }
          const byName = an.localeCompare(bn)
          if (byName !== 0) {
            return byName
          }
        } else if (homeSortMode === "az") {
          const byName = an.localeCompare(bn)
          if (byName !== 0) {
            return byName
          }
        } else {
          if (aCount !== bCount) {
            return bCount - aCount
          }
          if (aLast !== bLast) {
            return bLast - aLast
          }
          const byName = an.localeCompare(bn)
          if (byName !== 0) {
            return byName
          }
        }
        const ai = Number.isFinite(a && a.index) ? a.index : Number.MAX_SAFE_INTEGER
        const bi = Number.isFinite(b && b.index) ? b.index : Number.MAX_SAFE_INTEGER
        if (ai !== bi) {
          return ai - bi
        }
        return an.localeCompare(bn)
      }
      running.sort(compareByPreference)
      notRunning.sort(compareByPreference)

      running = this.getItems(running, meta, p, appPreferenceMap)
      notRunning = this.getItems(notRunning, meta, p, appPreferenceMap)

      // check running for each
      // running_items
      items = items.map((x) => {
        //let name = (x.name.startsWith("0x") ? Buffer.from(x.name.slice(2), "hex").toString() : x.name)
        let name
        let description
        let icon = "/pinokio-black.png"
        let iconpath
        let apipath
        let uri
        if (meta) {
          let m = meta[x.name]
          name = (m && m.title ? m.title : x.name)
          description = (m && m.description ? m.description : "")
          if (m && m.icon) {
            icon = m.icon
          } else {
            //icon = null
            icon = "/pinokio-black.png"
          }
          if (m && m.iconpath) {
            iconpath = m.iconpath
          }
          if (m && m.path) {
            apipath = m.path
          }
          uri = x.name
        } else {
          if (x.isDirectory()) {
            icon = "fa-solid fa-folder"
          } else {
            icon = "fa-regular fa-file"
          }
          name = x.name
          description = ""
        }
        return {
          icon,
          iconpath,
          path: apipath,
          menu: x.menu,
          run: x.run,
          shortcuts: x.shortcuts,
          //icon: (x.isDirectory() ? "fa-solid fa-folder" : "fa-regular fa-file"),
          name,
          uri,
          //description: x.path,
          description,
          //url: p + "/" + x.name,
          url: _p + "/" + x.name,
//            url: `${U}/${x.name}`,
          //browser_url: "/pinokio/browser/" + x.name
          browser_url: "/p/" + x.name
        }
      })


//      if (req.query && req.query.mode === "task") {
//        running = running.filter((x) => {
//          return x.run && Array.isArray(x.run)
//        })
//        notRunning = notRunning.filter((x) => {
//          return x.run && Array.isArray(x.run)
//        })
//      } else {
//        running = running.filter((x) => {
//          return !(x.run && Array.isArray(x.run))
//        })
//        notRunning = notRunning.filter((x) => {
//          return !(x.run && Array.isArray(x.run))
//        })
//      }


 //     let U = `${_p}/${pathComponents.join("/")}`
 //     console.log("*******", { filepath, pathComponents, U })

      let pinokio_proxy = this.kernel.api.proxies["/"]
      let pinokio_cloudflare = this.cloudflare_pub

      let qr = null
      let qr_cloudflare = null
      let home_proxy = null
      if (pinokio_proxy && pinokio_proxy.length > 0) {
        qr = await QRCode.toDataURL(pinokio_proxy[0].proxy)
        home_proxy = pinokio_proxy[0]
      }

      if (this.cloudflare_pub) {
        qr_cloudflare = await QRCode.toDataURL(this.cloudflare_pub)
      }

      const peerAccess = await this.composePeerAccessPayload()

      // custom theme
      let exists = await fse.pathExists(this.kernel.path("web"))
      if (exists) {
        let config_exists = await fse.pathExists(this.kernel.path("web/config.json"))
        if (config_exists) {
          let config = (await this.kernel.loader.load(this.kernel.path("web/config.json"))).resolved
          if (config) {
            if (this.colors) {
              if (config.color) this.colors.color = config.color
              if (config.symbolColor) this.colors.symbolColor = config.symbolColor
            }
            if (config.xterm) {
              this.xterm = config.xterm
            }
          }
        }
      }

      await this.kernel.peer.check_peers()
      let current_urls = await this.current_urls()

//      let list = this.getPeerInfo()
      let list = this.getPeers()

      if (meta) {
        items = running.concat(notRunning)
        res.render("index", {
          list,
          current_host: this.kernel.peer.host,
          ...peerAccess,
          current_urls,
          portal: this.portal,
          install: this.install,
          folders: null,
          launch_complete: this.kernel.launch_complete,
          home_url: `http://localhost:${this.port}`,
          proxy: home_proxy,
          cloudflare_pub: this.cloudflare_pub,
          qr,
          qr_cloudflare,
          error: error,
          logo: this.logo,
  //        memory: mem,
          theme: this.theme,
          pinokioPath,
          config,
          display,
          agent: req.agent,
  //        folder,
          paths,
          uri,
          gitRemote,
          userdir: this.kernel.api.userdir,
          ishome: meta,
          home_sort: homeSortMode,
          running,
          notRunning,
          // Keep legacy custom views compatible without loading or rendering README files.
          readme: undefined,
          filepath,
          mode: null,
          kernel: this.kernel,
          //mode: (req.query && req.query.mode ? req.query.mode : null),
          items
        })
      } else {
        res.render("file_explorer", {
          docs: this.docs, 
          portal: this.portal,
          home_url: `http://localhost:${this.port}`,
          proxy: home_proxy,
          cloudflare_pub: this.cloudflare_pub,
          qr,
          qr_cloudflare,
          error: error,
          logo: this.logo,
  //        memory: mem,
          theme: this.theme,
          pinokioPath,
          config,
          display,
          agent: req.agent,
  //        folder,
          paths,
          uri,
          gitRemote,
          userdir: this.kernel.api.userdir,
          ishome: meta,
          running,
          notRunning,
          // Keep legacy custom views compatible without loading or rendering README files.
          readme: undefined,
          filepath,
          mode: null,
          kernel: this.kernel,
          //mode: (req.query && req.query.mode ? req.query.mode : null),
          items
        })
      }

    }
  }
  async renderShortcuts(uri, name, config, pathComponents, launcher_root = "") {
    if (config.shortcuts) {
      for(let i=0; i<config.shortcuts.length; i++) {
        let shortcut = config.shortcuts[i]
        if (shortcut.action) {
          if (shortcut.action.method === "stop") {
            if (shortcut.action.uri) {
              let absolute = path.resolve(__dirname, launcher_root, ...pathComponents, shortcut.action.uri)
              let seed = path.resolve(__dirname)
              let p = absolute.replace(seed, "")
              let link = p.split(/[\/\\]/).filter((x) => { return x }).join("/")
              let uri = "~/api/" + name + "/" + link

              config.shortcuts[i].action.uri = uri


              if (shortcut.hasOwnProperty("text")) {
                if (shortcut.hasOwnProperty("icon")) {
                  config.shortcuts[i].html = `<i class="${shortcut.icon}"></i> ${shortcut.text}` 
                } else {
                  config.shortcuts[i].html = `${shortcut.text}` 
                }
                config.shortcuts[i].btn = shortcut.html
              }

            }
          }
        }
      }
    }
  }


  renderMenu2(config, base, keypath) {
    // when the config has not loaded yet
    if (!config) {
      return { menu: [] }
    }
    if (config.menu) {
      for(let i=0; i<config.menu.length; i++) {
        let item = config.menu[i]
        let new_keypath
        if (keypath) {
          new_keypath = keypath.concat(i)
        } else {
          new_keypath = [i]
        }
        let c = this.renderMenu2(item, base, new_keypath)
        config.menu[i] = c
      }
    }
    if (config.text) {
      if (config.hasOwnProperty("icon")) {
        config.html = `<i class="${config.icon}"></i> ${config.text}` 
      } else if (config.hasOwnProperty("image")) {
        let imagePath = `${base.web_path}/${config.image}`
        config.html = `<img class='menu-item-image' src='${imagePath}' /> ${config.text}`
      } else {
        config.html = `${config.text}` 
      }
      config.btn = config.html
      config.arrow = true
    }
    /*
    if (config.href && !config.href.startsWith("/")) {
      if (base.href) {
        config.href = base.href + "/" + config.href
      }
    }
    */
    if (keypath) {
      config.href = base.href + "/" + keypath.join("/") + "?path=" + base.cwd
      //config.script_id = this.kernel.path(keypath) + "?cwd=" + base.cwd
      config.script_id = path.resolve(base.path, config.href) + "?cwd=" + base.cwd
    }
    return config
  }
  renderShell(cwd, indexPath, subIndexPath, menuitem) {
    if (menuitem.shell) {
      /*
        shell :- {
          id (optional),
          path (required),    // api, bin, quick, network, api/
          message (optional), // if not specified, start an empty shell
          venv,
          input,              // input mode if true
          callback,           // callback url after shutting down
          kill,               // when to kill (regular expression)
        }
      */

      let rendered = this.kernel.template.render(menuitem.shell, {})
      let params = new URLSearchParams()
//          if (rendered.id) {
//            params.set("id", encodeURIComponent(rendered.id))
//          } else {
//            let shell_id = "sh_" + name + "_" + i
//            params.set("id", encodeURIComponent(shell_id))
//          }
      if (rendered.path) {
        params.set("path", encodeURIComponent(this.kernel.api.filePath(rendered.path, cwd)))
      } else {
        params.set("path", encodeURIComponent(cwd))
      }
      if (rendered.message) params.set("message", encodeURIComponent(rendered.message))
      if (rendered.venv) params.set("venv", encodeURIComponent(rendered.venv))
      if (rendered.shell) params.set("shell", encodeURIComponent(rendered.shell))
      if (rendered.input) params.set("input", true)
      if (rendered.callback) params.set("callback", encodeURIComponent(rendered.callback))
      if (rendered.callback_target) params.set("callback_target", rendered_callback_target)
      if (rendered.kill) params.set("kill", encodeURIComponent(rendered.kill))
      if (rendered.done) params.set("done", encodeURIComponent(rendered.done))
      if (rendered.env) {
        for(let key in rendered.env) {
          let env_key = "env." + key
          params.set(env_key, rendered.env[key])
        }
      }
      if (rendered.conda) {
        for(let key in rendered.conda) {
          let conda_key = "conda." + key
          params.set(conda_key, rendered.conda[key])
        }
      }

      // deterministic shell id generation
      // `${api_path}_${i}_${hash}`
      let currentIndexPath
      if (indexPath) {
        currentIndexPath = indexPath + "." + subIndexPath
      } else {
        currentIndexPath = "" + subIndexPath
      }
      let unix_path = Util.p2u(cwd)
      let shell_id = this.get_shell_id(unix_path, currentIndexPath, rendered)

//          let hash = crypto.createHash('md5').update(JSON.stringify(rendered)).digest('hex')
//          let shell_id
//          if (rendered.id) {
//            shell_id = encodeURIComponent(`${name}_${rendered.id}`)
//          } else {
//            shell_id = encodeURIComponent(`${name}_${i}_${hash}`)
//          }
      menuitem.href = "/shell/" + shell_id + "?" + params.toString()
      let decoded_shell_id = decodeURIComponent(shell_id)
      const shellPrefixId = "shell/" + decoded_shell_id
      const appendShellIdentityParams = (href, activeShellId) => {
        if (!href || typeof href !== "string" || !activeShellId || typeof activeShellId !== "string") {
          return href
        }
        const shellQueryIndex = activeShellId.indexOf("?")
        if (shellQueryIndex < 0) {
          return href
        }
        let identityParams
        try {
          identityParams = new URLSearchParams(activeShellId.slice(shellQueryIndex + 1).replace(/&amp;/g, "&"))
        } catch (error) {
          return href
        }
        const hrefQueryIndex = href.indexOf("?")
        const pathPart = hrefQueryIndex >= 0 ? href.slice(0, hrefQueryIndex) : href
        const queryPart = hrefQueryIndex >= 0 ? href.slice(hrefQueryIndex + 1) : ""
        const nextParams = new URLSearchParams(queryPart)
        ;["session", "terminal_id"].forEach((key) => {
          const value = identityParams.get(key)
          if (value && !nextParams.has(key)) {
            nextParams.set(key, value)
          }
        })
        const qs = nextParams.toString()
        return qs ? `${pathPart}?${qs}` : pathPart
      }
      let shell = this.kernel.shell.get(shellPrefixId)
      if (!shell && this.kernel.shell && Array.isArray(this.kernel.shell.shells)) {
        shell = this.kernel.shell.shells.find((entry) => {
          if (!entry || !entry.id) {
            return false
          }
          return entry.id === shellPrefixId || entry.id.startsWith(`${shellPrefixId}?session=`)
        })
      }
      menuitem.shell_id = shellPrefixId
      if (shell) {
        menuitem.shell_id = shell.id || shellPrefixId
        menuitem.href = appendShellIdentityParams(menuitem.href, shell.id)
        menuitem.running = true
      }
    }
    return menuitem
  }

  async renderMenu(req, uri, name, config, pathComponents, indexPath) {
    if (config.menu) {
//      config.menu = [{
//        base: "/",
//        text: "Configure",
//        href: `env/api/${name}/ENVIRONMENT`,
//        icon: "fa-solid fa-gear",
//        mode: "refresh"
////      }, {
////        base: "/",
////        text: "Public Share",
////        action: {
////          method: "env.set",
////          params: {
////            "PINOKIO_SHARE_CLOUDFLARE": true,
////            "PINOKIO_SHARE_LOCAL": true
////          }
////        },
////        href: `env/api/${name}/ENVIRONMENT`,
////        icon: "fa-solid fa-gear"
//      }].concat(config.menu)

      let launcher_root = req.launcher_root || ""
      let nested_root = await Util.NestedLayout.menuRoot(this.kernel, path.resolve(uri, name), launcher_root)

      for(let i=0; i<config.menu.length; i++) {
        let menuitem = config.menu[i]
        if (menuitem.menu) {
          let newIndexPath
          if (indexPath) {
            newIndexPath = indexPath + "." + i
          } else {
            newIndexPath = "" + i
          }
          let m = await this.renderMenu(req, uri, name, { menu: menuitem.menu }, pathComponents, newIndexPath)
          menuitem.menu = m.menu
        }

        if (menuitem.base && menuitem.base.startsWith("/")) {
          config.menu[i].href = menuitem.base + menuitem.href
        } else {
          if (menuitem.href && !menuitem.href.startsWith("http")) {

            // href resolution
            if (menuitem.fs) {
              // file explorer
              config.menu[i].href = path.resolve(this.kernel.homedir, "api", name, launcher_root, menuitem.href)
            } else if (menuitem.command) {
              // file explorer
              config.menu[i].href = path.resolve(this.kernel.homedir, "api", name, launcher_root, menuitem.href)
            } else {
              if (menuitem.href.startsWith("/")) {
                config.menu[i].href = menuitem.href
              } else {
                let absolute = path.resolve(__dirname, ...pathComponents, menuitem.href)
                let seed = path.resolve(__dirname)
                let p = absolute.replace(seed, "")
                let link = p.split(/[\/\\]/).filter((x) => { return x }).join("/")
                if (launcher_root) {
                  config.menu[i].href = "/api/" + name + "/" + launcher_root + "/" + link
                } else {
                  config.menu[i].href = "/api/" + name + "/" + link
                }
              }
            }
          } else if (menuitem.run) {
            let rendered = this.kernel.template.render(menuitem, {})
            // file explorer
            if (typeof rendered.run === "object") {
              let run = rendered.run
              config.menu[i].run = run.message
              if (launcher_root) {
                config.menu[i].cwd = run.path ? path.resolve(this.kernel.homedir, "api", name, launcher_root, run.path) : path.resolve(this.kernel.homedir, "api", name, launcher_root)
                config.menu[i].href = "/api/" + name + "/" + launcher_root
              } else {
                config.menu[i].cwd = run.path ? path.resolve(this.kernel.homedir, "api", name, run.path) : path.resolve(this.kernel.homedir, "api", name)
                config.menu[i].href = "/api/" + name
              }
            } else {
              config.menu[i].run = rendered.run
              config.menu[i].cwd = nested_root ? path.resolve(this.kernel.homedir, "api", name, nested_root) : path.resolve(this.kernel.homedir, "api", launcher_root, name)
              if (launcher_root) {
                config.menu[i].href = "/api/" + name + "/" + launcher_root
              } else {
                config.menu[i].href = "/api/" + name
              }
            }
          }
        }

        if (menuitem.href && menuitem.params) {
          menuitem.href = menuitem.href + "?" + new URLSearchParams(menuitem.params).toString();
        }
        let injectList = []
        if (menuitem.inject) {
          let launcher = req.pinokioLauncher
          if (!launcher) {
            launcher = await this.kernel.api.launcher(name)
            req.pinokioLauncher = launcher
            if (!launcher_root && launcher && launcher.launcher_root) {
              launcher_root = launcher.launcher_root
              req.launcher_root = launcher_root
            }
          }
          injectList = await resolveInjectList({
            workspace: name,
            workspaceRoot: this.kernel.path("api", name),
            launcher,
            inject: menuitem.inject
          })
        }
        if (injectList.length > 0) {
          menuitem.inject = injectList
          config.menu[i].inject = injectList
        } else if (menuitem.inject) {
          delete menuitem.inject
          delete config.menu[i].inject
        }


        if (menuitem.shell) {
          if (launcher_root) {
            let basePath = this.kernel.path("api", name, launcher_root)
            this.renderShell(basePath, indexPath, i, menuitem)
          } else {
            let basePath = this.kernel.path("api", name)
            this.renderShell(basePath, indexPath, i, menuitem)
          }
        }

        if (menuitem.href) {
          let u
          let cwd
          if (menuitem.href.startsWith("http")) {
            menuitem.src = menuitem.href
          } else if (menuitem.href.startsWith("/")) {
            if (PluginSources.isRunPath(menuitem.href)) {
              menuitem.src = menuitem.href
//              u = new URL("http://localhost" + menuitem.href.slice(run_path.length))
//              cwd = u.searchParams.get("cwd")
//              u.search = ""
//              menuitem.src = u.pathname
            } else {
              u = new URL("http://localhost" + menuitem.href)
              cwd = u.searchParams.get("cwd")
              u.search = ""
              menuitem.src = u.pathname
            }
          } else {
            u = new URL("http://localhost/" + menuitem.href)
            cwd = u.searchParams.get("cwd")
            u.search = ""
            menuitem.src = u.pathname
          }

          // check running
          let srcPathname = menuitem.src
          try {
            srcPathname = new URL("http://localhost" + menuitem.src).pathname
          } catch (_) {
          }
          let fullpath = PluginSources.isRunPath(srcPathname)
            ? PluginSources.resolveRunPath(this.kernel, srcPathname)
            : this.kernel.path(srcPathname.slice(1))
          let relpath = path.relative(this.kernel.homedir, fullpath)
          if (relpath.startsWith("api")) {
            // api script
            if (this.kernel.status(fullpath)) {
              menuitem.running = true
            }
          } else {
            // prototype script
            let api_path
            if (launcher_root) {
              api_path = this.kernel.path("api", name, launcher_root)
            } else {
              api_path = this.kernel.path("api", name)
            }
            let id = `${fullpath}?cwd=${api_path}`
            if (this.kernel.api.running[id]) {
              menuitem.running = true
            }
          }

        }

        if (menuitem.action) {
          if (menuitem.action.method === "stop") {
            if (menuitem.action.uri) {
              let absolute = path.resolve(__dirname, nested_root, ...pathComponents, menuitem.action.uri)
              let seed = path.resolve(__dirname)
              let p = absolute.replace(seed, "")
              let link = p.split(/[\/\\]/).filter((x) => { return x }).join("/")
              let uri = "~/api/" + name + "/" + link
              config.menu[i].action.uri = uri
            }
          }
        }






//        if (menuitem.href && menuitem.params) {
//          menuitem.href = menuitem.href + "?" + new URLSearchParams(menuitem.params).toString();
//        }



        // check on/off: if on/off exists => assume that it's a script
        // 1. check if the script is running
        if (menuitem.when) {
          let scriptPath = path.resolve(uri, name, nested_root, menuitem.when)
          let filepath = scriptPath.replace(/\?.+/, "")
          let check = this.kernel.status(filepath)
          if (check) {
            // 2. if it's running, display the "on" HTML. If "on" doesn't exist, don't display anything
            if (menuitem.on) {
              if (menuitem.type === "label") {
                config.menu[i].label = menuitem.on
              } else {
                config.menu[i].btn = menuitem.on
              }
            }
          } else {
            // 3. If it's NOT running, display the "off" HTML, If "off" doesn't exist, don't display anything
            if (menuitem.off) {
              if (menuitem.type === "label") {
                config.menu[i].label = menuitem.off
              } else {
                config.menu[i].btn = menuitem.off
              }
            }
          }
        } else if (menuitem.filter) {
          if (menuitem.filter()) {
            if (menuitem.hasOwnProperty("html")) {
              if (menuitem.type === "label") {
                config.menu[i].label = menuitem.html
              } else {
                config.menu[i].btn = menuitem.html
              }
            }
          }
        } else {
          if (menuitem.hasOwnProperty("html")) {
            if (menuitem.type === "label") {
              config.menu[i].label = menuitem.html
            } else {
              config.menu[i].btn = menuitem.html
            }
          } else if (menuitem.hasOwnProperty("text")) {
            if (menuitem.hasOwnProperty("image")) {
              let imagePath
              if (menuitem.image.startsWith("/")) {
                imagePath = menuitem.image
              } else {
                if (launcher_root) {
                  imagePath = `/api/${name}/${launcher_root}/${menuitem.image}?raw=true`
                } else {
                  imagePath = `/api/${name}/${menuitem.image}?raw=true`
                }
              }
              menuitem.html = `<img class='menu-item-image' src='${imagePath}' /> ${menuitem.text}`
            } else if (menuitem.hasOwnProperty("icon")) {
              menuitem.html = `<i class="${menuitem.icon}"></i> ${menuitem.text}` 
            } else {
              menuitem.html = `${menuitem.text}` 
            }

            if (menuitem.href) {
              // button
              config.menu[i].btn = menuitem.html
            } else if (menuitem.action) {
              config.menu[i].btn = menuitem.html
            } else if (menuitem.menu) {
              config.menu[i].btn = menuitem.html
            } else {
              // label
              config.menu[i].label = menuitem.html
            }
          }
        }
        const targetBase = config.menu[i].id || config.menu[i].src || config.menu[i].href
        config.menu[i].target = targetBase ? "@" + targetBase : undefined
        if (config.menu[i].href) {
          config.menu[i].target_full = config.menu[i].href
        }

        //if (config.menu[i].href && config.menu[i].href.startsWith("http")) {
        //  if (req.agent !== "electron") {
        //    config.menu[i].target = "_blank"
        //  }
        //}

        if (menuitem.shell_id) {
          config.menu[i].shell_id = menuitem.shell_id
        }


      }


      config.menu = config.menu.filter((item) => {
        return item.btn
      })


//      // get all proxies that belong to this repository
//      let childProxies = []
//      for(let scriptPath in this.kernel.api.proxies) {
//        let proxies = this.kernel.api.proxies[scriptPath]
//        for(let proxy of proxies) {
//          if (scriptPath.startsWith(this.kernel.path("api", name))) {
//            childProxies.push(proxy) 
//          }
//        }
//      }
//
//      let proxyMenu = []
//      for(let proxy of childProxies) {
//        proxyMenu.push({
//          btn: `<i class="fa-solid fa-wifi"></i> <strong>WiFi</strong>&nbsp;-&nbsp;${proxy.name}`,
//          target: "_blank",
//          href: proxy.proxy
//        })
//      }
//      config.menu = proxyMenu.concat(config.menu)
//
//      console.log("MENU", JSON.stringify(config.menu, null, 2))

//      if (!config.icon) {
//        if (this.theme === "light") {
//          config.icon = "/pinokio-black.png"
//        } else {
//          config.icon = "/pinokio-white.png"
//        }
//      }
      // Pinokio Anywhere: a visitor on the node's own Tailscale name gets each
      // published app's fixed https address; any other host is left for the
      // Home Server rewrite below, exactly as before.
      if (this.kernel.anywhere) {
        await this.kernel.anywhere.rewriteMenu(req.$source && req.$source.host, config.menu)
      }
      config = Util.rewrite_localhost(this.kernel, config, req.$source)
      return config
    } else {
      return config
    }
  }


  async _installed(name, type) {
    if (type === "conda") {
      return this.kernel.bin.installed.conda.has(name)
    } else if (type === "pip") {
      return this.kernel.bin.installed.pip && this.kernel.bin.installed.pip.has(name)
    } else if (type === "brew") {
      return this.kernel.bin.installed.brew.has(name)
    } else {
      // check kernel/bin/<module>.installed()
      let filepath = path.resolve(__dirname, "..", "kernel", "bin", name + ".js")
      let mod = this.kernel.bin.mod[name]
      let installed = false
      if (mod.installed) {
        installed = await mod.installed()
      }
      return installed
    }
  }
  async installed(r) {
    if (Array.isArray(r.name)) {
      for(let name of r.name) {
        let installed = await this._installed(name, r.type)
        if (!installed) return false
      }
      return true
    } else {
      let installed = await this._installed(r.name, r.type)
      return installed
    }
  }
  async sudo_exec(message, homedir) {
    // sudo-prompt uses TEMP
//    let TEMP = path.resolve(homedir, "cache", "TEMP")
//    await fs.promises.mkdir(TEMP, { recursive: true }).catch((e) => { })
    let response = await new Promise((resolve, reject) => {
//      let env = { TEMP }
      let env = {}
      if (process.env.path) env.path = process.env.path
      if (process.env.Path) env.Path = process.env.Path
      if (process.env.PATH) env.PATH = process.env.PATH
      sudo.exec(message, {
        name: "Pinokio",
        env,
      }, (err, stdout, stderr) => {
        if (err) {
          reject(err)
//        } else if (stderr) {
//          reject(stderr)
        } else {
          resolve(stdout)
        }
      });
    })
    return response
  }
  async mv(existing_home, new_home) {
    //// Next, empty the bin folder => need to reinitialize because of symlinks, etc. with the package managers
    console.log("RUNNING RM BIN")
    const path_to_delete = path.resolve(existing_home, "bin")
    let del_cmd
    if (this.kernel.platform === "win32") {
      del_cmd = `rd /s /q ${path_to_delete}`
    } else {
      del_cmd = `rm -rf ${path_to_delete}`
    }
    console.log("del_cmd", del_cmd)

    await this.sudo_exec(del_cmd, new_home)
    console.log("FINISHED RM BIN")

    console.log("RUNNING MV")
    let mv_cmd
    if (this.kernel.platform === "win32") {
      // robocoyp returns 1 when successful
      //mv_cmd = `start /wait (robocopy ${existing_home} ${new_home} /E /MOVE /NFL /NDL) ^& IF %ERRORLEVEL% LEQ 1 exit 0`
      //mv_cmd = `start /wait robocopy ${existing_home} ${new_home} /E /MOVE /NFL /NDL`
      mv_cmd = `start /wait robocopy ${existing_home} ${new_home} /E /MOVE /NFL`
      //mv_cmd = `start /wait robocopy ${existing_home} ${new_home} /E /MOVE /NFL`
    } else {
      mv_cmd = `mv ${existing_home} ${new_home}`
    }
    try {
      await this.sudo_exec(mv_cmd, existing_home)
    } catch (e) {
      console.log("ROBOCOPY RESULT", e)
    }
    console.log("FINISHED MV")
  }
  getPeerInfo() {
    let list = []
    let peers_info = {}
    if (this.kernel.peer.info) {
      peers_info = this.kernel.peer.info
      let remote_peers = Object.keys(this.kernel.peer.info).filter(x => x !== this.kernel.peer.host)
      let nodes = [this.kernel.peer.host].concat(remote_peers)
      for(let host of nodes) {
        let processes = []
        try {
          let procs = this.kernel.peer.info[host].proc
          let router = this.kernel.peer.info[host].router
          let port_mapping = this.kernel.peer.info[host].port_mapping
          for(let proc of procs) {
            let chunks = proc.ip.split(":")
            let internal_port = chunks[chunks.length-1]
            let internal_host = chunks.slice(0, chunks.length-1).join(":")
            let external_port = port_mapping[internal_port]

            let merged
            let external_ip
            if (external_port) {
              external_ip = `${host}:${external_port}`
//              merged = Array.from(new Set(router[external_ip].concat(router[proc.ip])))
            } else {
//              merged = router[proc.ip]
            }
            processes.push({
              external_router: router[external_ip] || [],
              internal_router: router[proc.ip] || [],
              //router: merged || [],
              external_ip,
              external_port: parseInt(external_port),
              internal_port: parseInt(internal_port),
              ...proc
            })
            //if (external_port) {
            //  let external_ip = `${host}:${external_port}`
            //  // merge router
            //  let merged = Array.from(new Set(router[external_ip].concat(router[proc.ip))
            //  processes.push({
            //    //proxy: this.kernel.caddy.mapping[item.ip] || [],
            //    //router: router[external_ip] || [],
            //    router: merged || [],
            //    external_ip,
            //    external_port: parseInt(external_port),
            //    internal_port: parseInt(internal_port),
            //    ...proc
            //  })
            //} else {
            //  processes.push({
            //    router: [],
            //    external_port: parseInt(external_port),
            //    internal_port: parseInt(internal_port),
            //    ...proc
            //  })
            //}
          }
          // merge processes
          // 1. 
          processes.sort((a, b) => {
            return b.external_port-a.external_port
          })
          list.push({
            host,
            name: this.kernel.peer.info[host].name,
            platform: this.kernel.peer.info[host].platform,
            processes
          })
        } catch (e) {
        }
      }
//      console.log("Loaded yet?", nodes.length, Object.keys(peers_info).length, nodes.length === Object.keys(peers_info).length)
    }
    return list
  }
  scopeLabelForAccessPoint(scope) {
    if (!scope || typeof scope !== 'string') {
      return ''
    }
    const normalized = scope.trim().toLowerCase()
    switch (normalized) {
      case 'lan':
        return 'LAN'
      case 'cgnat':
        return 'VPN'
      case 'public':
        return 'Public'
      case 'loopback':
        return 'Local'
      case 'linklocal':
        return 'Link-Local'
      default:
        return ''
    }
  }
  async buildPeerAccessPoints() {
    const hostMap = new Map()
    const addHost = (candidate = {}) => {
      const raw = candidate && candidate.host ? candidate.host : candidate.address
      if (!raw || typeof raw !== 'string') {
        return
      }
      const host = raw.trim()
      if (!host) {
        return
      }
      if (candidate.shareable === false) {
        return
      }
      const existing = hostMap.get(host)
      const classify = () => {
        if (candidate.scope) {
          return candidate.scope
        }
        if (this.kernel && this.kernel.peer && typeof this.kernel.peer.classifyAddress === 'function') {
          const classification = this.kernel.peer.classifyAddress(host, false)
          return classification && classification.scope ? classification.scope : undefined
        }
        return undefined
      }
      const mergedScope = existing && existing.scope ? existing.scope : classify() || 'unknown'
      const mergedInterface = existing && existing.interface ? existing.interface : (candidate.interface || null)
      hostMap.set(host, {
        host,
        scope: mergedScope,
        interface: mergedInterface
      })
    }

    addHost({ host: this.kernel.peer.host })
    const candidates = Array.isArray(this.kernel.peer.host_candidates) ? this.kernel.peer.host_candidates : []
    candidates.forEach((candidate) => addHost(candidate))

    const accessPoints = []
    for (const meta of hostMap.values()) {
      const url = `http://${meta.host}:${DEFAULT_PORT}`
      let qr = null
      try {
        qr = await QRCode.toDataURL(url)
      } catch (_) {}
      accessPoints.push({
        ...meta,
        url,
        qr,
        scope_label: this.scopeLabelForAccessPoint(meta.scope)
      })
    }
    return accessPoints
  }
  persistAccessConfig() {
    if (!this.kernel || !this.kernel.store) {
      return
    }
    const host = this.kernel && this.kernel.peer && this.kernel.peer.host
      ? String(this.kernel.peer.host).trim()
      : ''
    const candidates = Array.isArray(this.kernel?.peer?.host_candidates)
      ? this.kernel.peer.host_candidates
        .map((candidate) => candidate && candidate.address ? String(candidate.address).trim() : '')
        .filter(Boolean)
      : []
    const accessHost = host || candidates[0] || ''
    if (!accessHost || accessHost === '127.0.0.1' || accessHost === 'localhost') {
      this.kernel.store.delete('access')
      return
    }
    this.kernel.store.set('access', {
      protocol: 'http',
      host: accessHost,
      port: this.port,
      candidates: Array.from(new Set([accessHost].concat(candidates))),
      updated_at: new Date().toISOString()
    })
  }
  async composePeerAccessPayload() {
    let peer_access_points = []
    let peer_access_router_installed = false
    try {
      peer_access_points = await this.buildPeerAccessPoints()
    } catch (error) {
      peer_access_points = []
    }
    try {
      peer_access_router_installed = await this.kernel.network_installed()
    } catch (error) {
      peer_access_router_installed = false
    }
    let peer_url = `http://${this.kernel.peer.host}:${DEFAULT_PORT}`
    let peer_qr = null
    if (peer_access_points.length > 0) {
      peer_url = peer_access_points[0].url
      peer_qr = peer_access_points[0].qr
    } else {
      try {
        peer_qr = await QRCode.toDataURL(peer_url)
      } catch (_) {}
    }
    return { peer_access_points, peer_url, peer_qr, peer_access_router_installed }
  }

  async ensureLogsRootDirectory() {
    const logsRoot = path.resolve(this.kernel.path("logs"))
    await fs.promises.mkdir(logsRoot, { recursive: true })
    return logsRoot
  }
  async resolveLogsRoot(options = {}) {
    const workspace = typeof options.workspace === 'string' ? options.workspace.trim() : ''
    if (workspace) {
      const apiRoot = path.resolve(this.kernel.path("api"))
      const segments = workspace.replace(/\\+/g, '/').split('/').map((segment) => segment.trim()).filter((segment) => segment.length > 0 && segment !== '.')
      if (segments.length === 0) {
        throw new Error('Workspace not found')
      }
      const normalized = segments.join('/')
      const workspacePath = path.resolve(apiRoot, normalized)
      const relative = path.relative(apiRoot, workspacePath)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error('Invalid workspace path')
      }
      let workspaceStats
      try {
        workspaceStats = await fs.promises.stat(workspacePath)
      } catch (error) {
        if (error.code === 'ENOENT') {
          throw new Error('Workspace not found')
        }
        throw error
      }
      if (!workspaceStats.isDirectory()) {
        throw new Error('Workspace path is not a directory')
      }
      const candidate = path.resolve(await this.kernel.api.launcher_path(workspacePath), 'logs')
      await fs.promises.mkdir(candidate, { recursive: true })
      return {
        logsRoot: candidate,
        workspacePath,
        displayPath: this.formatLogsDisplayPath(candidate),
        title: normalized
      }
    }
    const logsRoot = await this.ensureLogsRootDirectory()
    return {
      logsRoot,
      displayPath: this.formatLogsDisplayPath(logsRoot),
      title: null
    }
  }
  sanitizeWorkspaceForFilename(workspace) {
    if (!workspace || typeof workspace !== 'string') {
      return 'workspace'
    }
    const sanitized = workspace.replace(/[^a-zA-Z0-9._-]/g, '_')
    return sanitized.length > 0 ? sanitized : 'workspace'
  }
  async removeRouterSnapshots(targetDir) {
    try {
      const entries = await fs.promises.readdir(targetDir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isFile() && /^router-default-\d+\.json$/.test(entry.name)) {
          await fs.promises.rm(path.join(targetDir, entry.name)).catch(() => {})
        }
      }
    } catch (_) {}
  }
  formatLogsDisplayPath(absolutePath) {
    if (!absolutePath) {
      return ''
    }
    const systemHome = os.homedir ? path.resolve(os.homedir()) : null
    if (systemHome) {
      const relativeToSystem = path.relative(systemHome, absolutePath)
      if (!relativeToSystem || (!relativeToSystem.startsWith('..') && !path.isAbsolute(relativeToSystem))) {
        if (!relativeToSystem) {
          return '~'
        }
        const normalized = relativeToSystem.split(path.sep).join('/')
        return `~/${normalized}`
      }
    }
    const configuredHome = this.kernel.homedir ? path.resolve(this.kernel.homedir) : null
    if (configuredHome) {
      const relativeToConfigured = path.relative(configuredHome, absolutePath)
      if (!relativeToConfigured || (!relativeToConfigured.startsWith('..') && !path.isAbsolute(relativeToConfigured))) {
        if (!relativeToConfigured) {
          return '~'
        }
        const normalized = relativeToConfigured.split(path.sep).join('/')
        return `~/${normalized}`
      }
    }
    return absolutePath
  }
  formatLogsRelativePath(relativePath = '') {
    if (!relativePath || relativePath === '.') {
      return ''
    }
    return relativePath.split(path.sep).join('/')
  }
  resolveLogsAbsolutePath(logsRoot, requestedPath = '') {
    const trimmed = typeof requestedPath === 'string' ? requestedPath.trim() : ''
    const normalizedRequest = trimmed ? path.normalize(trimmed) : '.'
    const absolutePath = path.resolve(logsRoot, normalizedRequest)
    const relativePath = path.relative(logsRoot, absolutePath)
    if (relativePath && (relativePath.startsWith('..') || path.isAbsolute(relativePath))) {
      throw new Error('INVALID_LOGS_PATH')
    }
    return {
      absolutePath,
      relativePath: relativePath === '.' ? '' : relativePath
    }
  }

  async syncConfig() {

    // 1. THEME
    this.theme = this.kernel.store.get("theme") || "light"
    this.mode = this.kernel.store.get("mode") || "desktop"

    // when loaded in electron but in minimal mode,
    // the app is loaded in the web so the agent should be "web"
//    if (this.agent === "electron") {
//      if (this.mode === "minimal" || this.mode === "background") {
//        this.agent = "web"
//      }
//    }

    if (this.theme === "dark") {
      this.colors = {
        color: "#1b1c1d",
//        symbolColor: "white"
        symbolColor: "#F4F4F4"
//        color: "rgb(31, 29, 39)",
//        symbolColor: "#b7a1ff"
      }
    } else {
      this.colors = {
        //color: "white",
        color: "#ffffff",
//        color: "#F5F4FA",
        symbolColor: "#000000",
      }
    }
    //this.logo = (this.theme === 'dark' ?  "<img class='icon' src='/pinokio-white.png'>" : "<img class='icon' src='/pinokio-black.png'>")
    //this.logo = '<i class="fa-solid fa-house"></i>'
    this.logo = "<img src='/pinokio-black.png' class='icon'>"

    // 4. existing home is set + new home is set + existing home does NOT exist => delete the "home" field and DO NOT go through with the move command
    // 5. existing home is NOT set + new home is set => go through with the "home" setting procedure
    // 6. existing home is NOT set + new home is NOT set => don't touch anything => the homedir will be the default home

//    // 2. HOME
//    // 2.1. Check if the config includes NEW_HOME => if so,
//    //    - move the HOME folder to NEW_HOME
//    //    - set HOME=NEW_HOME
//    //    - remove NEW_HOME
//    let existing_home = this.kernel.store.get("home")
//    let new_home = this.kernel.store.get("new_home")
//
//    if (existing_home) {
//      let exists = await fse.pathExists(existing_home)
//      if (exists) {
//        if (new_home) {
//          let new_home_exists = await fse.pathExists(new_home)
//          if (new_home_exists) {
//            // - existing home is set
//            // - existing home exists
//            // - new home is set
//            // - new home exists already
//            //    => delete store.new_home ==> will load at store.home
//            this.kernel.store.delete("new_home")
//          } else {
//            // - existing home is set
//            // - existing home exists
//            // - new home is set
//            // - new home does not exist
//            //    => run mv()
//            //    => update store.home
//            //    => delete store.new_home
//            await this.mv(existing_home, new_home)
//            this.kernel.store.set("home", new_home)
//            this.kernel.store.delete("new_home")
//          }
//        } else {
//          // - existing home is set
//          // - existing home exists
//          // - new home is not set
//          //    => This is most typical scenario => don't touch anything => the homedir will be the existing home
//        }
//      } else {
//        if (new_home) {
//          // - existing home is set
//          // - but the existing home path DOES NOT exist
//          // - new home is set
//          //    => This is an invalid scenario => Just to avoid disaster, just delete store.home and delete store.new_home
//          //    => the app will load at ~/pinokio
//          this.kernel.store.delete("home")
//          this.kernel.store.delete("new_home")
//        } else {
//          // - existing home is set
//          // - but the existing home path DOES NOT exist
//          // - new home is NOT set
//          //    => This is an invalid scenario => just delete store.home
//          //    => the app will load at ~/pinokio
//          this.kernel.store.delete("home")
//        }
//      }
//    } else {
//      if (new_home) {
//        // - existing home is NOT set
//        // - new home is set
//        //    => update store.home
//        //    => delete store.new_home
//        this.kernel.store.set("home", new_home)
//        this.kernel.store.delete("new_home")
//      } else {
//        // - existing home is NOT set
//        // - new home is NOT set
//        //    => don't touch anything => will load at ~/pinokio
//      }
//    }
  }
  async setConfig(config) {
    let home = this.kernel.store.get("home") || process.env.PINOKIO_HOME
    let theme = this.kernel.store.get("theme")
    let mode = this.kernel.store.get("mode")
//    let drive = this.kernel.store.get("drive")

    let theme_changed = false

    // 1. Handle THEME
    if (config.theme) {
      if (config.theme !== theme) {
        theme_changed = true
      }
      this.kernel.store.set("theme", config.theme)
      //this.theme = config.theme
    }
    // 2. Handle HOME
    if (config.home) {
      // set "new_home"

      // if the home is different from the existing home, go forward
      if (config.home !== home) {
        const logHomeCheck = (...args) => {
          try {
            console.log('[home-check]', ...args)
          } catch (_) {
            // ignore logging failures
          }
        }
        const basename = path.basename(config.home)
        // check for invalid path
        let isValidPath = (basename !== '' && basename !== config.home)
        if (!isValidPath) {
          throw new Error("Invalid path: " + config.home)
        }

        const findExistingAncestor = async (p) => {
          let current = p
          while (true) {
            if (await fse.pathExists(current)) {
              return current
            }
            const parent = path.dirname(current)
            if (!parent || parent === current) {
              return null
            }
            current = parent
          }
        }

        const normalizeMountPath = (p) => {
          if (!p) return null
          // on Windows, strip extended-length/UNC prefixes so mountpoint matching is consistent
          if (process.platform === 'win32') {
            const lower = p.toLowerCase()
            if (lower.startsWith('\\\\?\\unc\\')) {
              p = '\\\\' + p.slice(8)
            } else if (lower.startsWith('\\\\?\\') || lower.startsWith('\\\\.\\')) {
              p = p.slice(4)
            }
          }
          const normalized = path.normalize(p)
          const { root } = path.parse(normalized)
          let result
          if (normalized === root) {
            result = root.replace(/\\/g, '/')
          } else {
            result = normalized.replace(/[\\/]+$/g, '').replace(/\\/g, '/')
          }
          // on Windows, drive letters and UNC hostnames can differ in case between user input and systeminformation
          // normalize to lowercase for comparisons
          return process.platform === 'win32' ? result.toLowerCase() : result
        }

        const resolvedHome = path.resolve(config.home)
        const ancestor = await findExistingAncestor(resolvedHome)
        if (!ancestor) {
          throw new Error("Invalid path: unable to locate parent volume for " + config.home)
        }
        logHomeCheck({ step: 'resolved', resolvedHome, ancestor })

        logHomeCheck({ step: 'accept' })

//        // check if the destination already exists => throw error
//        let exists = await fse.pathExists(config.home)
//        if (exists) {
//          throw new Error(`The path ${config.home} already exists. Please remove the folder and retry`)
//        }

        //this.kernel.store.set("new_home", config.home)
        this.kernel.store.set("home", config.home)
      }

    }

    let mode_changed = false
    if (config.mode) {
      if (config.mode !== mode) {
        mode_changed = true
      }
      this.kernel.store.set("mode", config.mode)
    }
//    // 3. Handle Drive
//    if (config.drive) {
//      // if the home is different from the existing home, go forward
//      if (config.drive !== drive) {
//        const basename = path.basename(config.drive)
//        // check for invalid path
//        let isValidPath = (basename !== '' && basename !== config.drive)
//        if (!isValidPath) {
//          throw new Error("Invalid path: " + config.home)
//        }
//
//        // check if the destination already exists => throw error
//        let exists = await fse.pathExists(config.drive)
//        if (exists) {
//          throw new Error(`The path ${config.drive} already exists. Please remove the folder and retry`)
//        }
//
//        this.kernel.store.set("drive", config.drive)
//      }
//
//    }


    home = this.kernel.store.get("home") || process.env.PINOKIO_HOME
    theme = this.kernel.store.get("theme")
    let new_home = this.kernel.store.get("new_home") || process.env.PINOKIO_HOME

    // Handle environment variables
    // HTTP_PROXY
    // HTTPS_PROXY
//    const updated = { }
//    if (config.HTTP_PROXY) {
//      updated.HTTP_PROXY = config.HTTP_PROXY
//    }
//    if (config.HTTPS_PROXY) {
//      updated.HTTPS_PROXY = config.HTTPS_PROXY
//    }
    if (this.kernel.homedir) {
      const updated = {
        HTTP_PROXY: config.HTTP_PROXY,
        HTTPS_PROXY: config.HTTPS_PROXY,
        NO_PROXY: config.NO_PROXY,
      }
      let fullpath = path.resolve(this.kernel.homedir, "ENVIRONMENT")
      await Util.update_env(fullpath, updated)
    }

    this.kernel.store.set("HTTP_PROXY", config.HTTP_PROXY)
    this.kernel.store.set("HTTPS_PROXY", config.HTTPS_PROXY)
    this.kernel.store.set("NO_PROXY", config.NO_PROXY)

    if (theme_changed) {
      await this.syncConfig()
      if (this.onrefresh) {
        try {
          this.onrefresh({ theme: this.theme, colors: this.colors })
        } catch (err) {
          console.error('[Pinokiod] onrefresh error', err)
        }
      }
    }

    if (mode_changed) {
      return {
        title: "Restart Required",
        text: "Please restart the app"
      }
    }
  }
  async startLogging(homedir) {
    if (!this.debug) {
      if (this.logInterval) {
        clearInterval(this.logInterval)
      }
      if (homedir) {
        let logsdir = path.resolve(homedir, "logs")
        await fs.promises.mkdir(logsdir, { recursive: true }).catch((e) => { console.log(e) })
        if (!this.log) {
          this.log = fs.createWriteStream(path.resolve(homedir, "logs/stdout.txt"))
          process.stdout.write = process.stderr.write = this.log.write.bind(this.log)
          this.logInterval = setInterval(async () => {
            try {
              let file = path.resolve(homedir, "logs/stdout.txt")
              let data = await fs.promises.readFile(file, 'utf8')
              let lines = data.split('\n')
              if (lines.length > 100000) {
                let str = lines.slice(-100000).join("\n")
                await fs.promises.writeFile(file, str)
              }
            } catch (e) {
              console.log("Log Error", e)
            }
          }, 1000 * 60 * 10)  // 10 minutes
        }
      }
    }
  }
  async running(port) {
    let p = port || DEFAULT_PORT
    const available = await Util.is_port_available(p)
    if (available) {
      return false
    } else {
      return true
    }
  }
  add_extra_urls(info) {
    if (!this.kernel.peer || !this.kernel.peer.info) {
      return
    }

    const ensureArray = (value) => {
      if (!value) return []
      return Array.isArray(value) ? value.filter(Boolean) : [value].filter(Boolean)
    }

    const normalizeHttpUrl = (value) => {
      if (!value) return null
      const str = String(value).trim()
      if (!str) return null
      if (/^https?:\/\//i.test(str)) {
        return str.replace(/^https:/i, 'http:')
      }
      return `http://${str}`
    }

    const normalizeHttpsUrl = (value) => {
      if (!value) return null
      const str = String(value).trim()
      if (!str) return null
      if (/^https?:\/\//i.test(str)) {
        return str.replace(/^http:/i, 'https:')
      }
      return `https://${str}`
    }

    const seen = new Set()

    const pushEntry = ({ host, name, ip, httpUrl, httpsUrls, description, icon, online = true }) => {
      const normalizedHttp = normalizeHttpUrl(httpUrl)
      const hostNameForAlias = host && host.name ? String(host.name).trim() : ''
      const peerSuffix = hostNameForAlias ? `.${hostNameForAlias}.localhost` : null

      const normalizedHttpsSet = new Set(
        ensureArray(httpsUrls)
          .map(normalizeHttpsUrl)
          .filter(Boolean)
      )

      if (host && host.local && peerSuffix) {
        for (const originalUrl of normalizedHttpsSet) {
          try {
            const parsed = new URL(originalUrl)
            if (parsed.hostname.endsWith(peerSuffix)) {
              const aliasHost = `${parsed.hostname.slice(0, -peerSuffix.length)}.localhost`
              if (aliasHost && aliasHost !== parsed.hostname) {
                let pathname = parsed.pathname || ''
                if (pathname === '/' || pathname === '') {
                  pathname = ''
                }
                const aliasUrl = `${parsed.protocol}//${aliasHost}${pathname}${parsed.search}${parsed.hash}`
                normalizedHttpsSet.add(aliasUrl)
              }
            }
          } catch (_) {
            // continue
          }
        }
      }

      const normalizedHttps = Array.from(normalizedHttpsSet)
      const ipValue = typeof ip === 'string' ? ip : (normalizedHttp ? normalizedHttp.replace(/^https?:\/\//i, '') : null)
      const selectedUrl = normalizedHttps[0] || normalizedHttp || null
      const protocol = normalizedHttps.length > 0 ? 'https' : (normalizedHttp ? 'http' : undefined)
      const hostKey = host && (host.ip || host.name) ? `${host.ip || host.name}` : 'unknown'
      const uniquenessKey = `${hostKey}|${name}|${ipValue || ''}|${selectedUrl || ''}`
      if (seen.has(uniquenessKey)) {
        return
      }
      seen.add(uniquenessKey)

      const entry = {
        online,
        host: { ...host },
        name,
        ip: ipValue,
        url: selectedUrl,
        protocol,
        urls: {
          http: normalizedHttp,
          https: normalizedHttps
        }
      }
      if (description) {
        entry.description = description
      }
      if (icon) {
        entry.icon = icon
      }
      info.push(entry)
    }

    for (const host of Object.keys(this.kernel.peer.info)) {
      const hostInfo = this.kernel.peer.info[host]
      if (!hostInfo) {
        continue
      }

      const hostMeta = {
        ip: host,
        local: this.kernel.peer.host === host,
        name: hostInfo.name,
        platform: hostInfo.platform,
        arch: hostInfo.arch
      }

      const rewrites = hostInfo.rewrite_mapping
      if (rewrites && typeof rewrites === 'object') {
        for (const key of Object.keys(rewrites)) {
          const rewrite = rewrites[key]
          if (!rewrite) {
            continue
          }
          const externalIp = Array.isArray(rewrite.external_ip) ? rewrite.external_ip[0] : rewrite.external_ip
          const httpsSources = [
            ...ensureArray(rewrite.external_router),
            ...ensureArray(rewrite.internal_router)
          ]
          pushEntry({
            host: hostMeta,
            name: `[Website] ${rewrite.name || key}`,
            ip: externalIp || null,
            httpUrl: externalIp,
            httpsUrls: Array.from(new Set(httpsSources))
          })
        }
      }

      const hostRouters = Array.isArray(hostInfo.router_info) ? hostInfo.router_info : []
      for (const route of hostRouters) {
        if (!route) {
          continue
        }
        const externalIp = Array.isArray(route.external_ip) ? route.external_ip[0] : route.external_ip
        const httpUrl = externalIp || null
        const httpsCandidates = Array.from(new Set([
          ...ensureArray(route.external_router),
          ...ensureArray(route.internal_router)
        ]))
        if (httpsCandidates.length === 0 && !httpUrl) {
          continue
        }
        pushEntry({
          host: hostMeta,
          name: route.title || route.name,
          ip: externalIp || null,
          httpUrl,
          httpsUrls: httpsCandidates,
          description: route.description,
          icon: route.icon || route.https_icon || route.http_icon
        })
      }

//      const installedApps = Array.isArray(hostInfo.installed) ? hostInfo.installed : []
//      for (const app of installedApps) {
//        if (!app) {
//          continue
//        }
//        const httpHref = Array.isArray(app.http_href) ? app.http_href[0] : app.http_href
//        const httpsCandidates = Array.from(new Set([
//          ...ensureArray(app.app_href),
//          ...ensureArray(app.https_href)
//        ]))
//        pushEntry({
//          host: hostMeta,
//          name: app.title || app.name || app.folder,
//          ip: httpHref ? httpHref.replace(/^https?:\/\//i, '') : null,
//          httpUrl: httpHref || null,
//          httpsUrls: httpsCandidates,
//          description: app.description,
//          icon: app.https_icon || app.http_icon || app.icon
//        })
//      }
    }
  }
  async terminals(filepath, options = {}) {
    const includeVenvs = options.includeVenvs !== false
    let venvs = []
    if (includeVenvs) {
      venvs = await Util.find_venv(filepath)
    }
    let terminal
    const windowsBashPath = await this.resolveWindowsBashPath()
    const hasWindowsBashOption = this.kernel.platform === "win32" && typeof windowsBashPath === "string" && windowsBashPath.length > 0
    const createRawTerminal = (shellPath = null, subIndexPath = 0) => {
      return this.renderShell(filepath, 0, subIndexPath, {
        icon: "fa-solid fa-terminal",
        title: shellPath ? "Project Terminal (Bash)" : "Project Terminal",
        subtitle: "No Python environment activated",
        text: "Terminal",
        type: "Start",
        shell: {
          ...(shellPath ? { shell: shellPath } : {}),
          input: true
        }
      })
    }
    if (venvs.length > 0) {
      let terminals = [createRawTerminal()]
      if (hasWindowsBashOption) {
        terminals.push(createRawTerminal(windowsBashPath, 1))
      }
      try {
        for(let i=0; i<venvs.length; i++) {
          let venv = venvs[i]
          let parsed = path.parse(venv)
          let relativeVenv = path.relative(filepath, venv)
          if (!relativeVenv || relativeVenv.startsWith("..")) {
            relativeVenv = parsed.base || path.basename(venv)
          }
          terminals.push(this.renderShell(filepath, i + 1, 0, {
            icon: "fa-brands fa-python",
            title: "Python Terminal",
            subtitle: `Activates ${relativeVenv}`,
            text: `Python: ${relativeVenv}`,
            type: "Start",
            shell: {
              venv: venv,
              input: true,
            }
          }))
          if (hasWindowsBashOption) {
            terminals.push(this.renderShell(filepath, i + 1, 1, {
              icon: "fa-brands fa-python",
              title: "Python Terminal (Bash)",
              subtitle: `Activates ${relativeVenv}`,
              text: `Python: ${relativeVenv}`,
              type: "Start",
              shell: {
                shell: windowsBashPath,
                venv: venv,
                input: true,
              }
            }))
          }
        }
      } catch (e) {
        console.log(e)
      }
      terminal = {
        icon: "fa-solid fa-terminal",
        title: "Terminals",
        subtitle: "Open a project shell, with or without Python activated.",
        menu: terminals
      }
    } else {
      let terminals = [createRawTerminal()]
      if (hasWindowsBashOption) {
        terminals.push(createRawTerminal(windowsBashPath, 1))
      }
      terminal = {
        icon: "fa-solid fa-terminal",
        title: "Terminals",
        subtitle: "Open a project shell in the browser.",
        menu: terminals
      }
    }
    return terminal
  }
  async resolveDevTerminalShell(shellKey) {
    if (this.kernel.platform === "win32") {
      if (shellKey === "cmd") {
        return {
          key: "cmd",
          title: "Cmd",
          icon: "fa-brands fa-windows",
          groupIndex: 0,
          shellPath: null,
        }
      }
      if (shellKey === "bash") {
        const windowsBashPath = await this.resolveWindowsBashPath()
        if (typeof windowsBashPath === "string" && windowsBashPath.length > 0) {
          return {
            key: "bash",
            title: "Bash",
            icon: "fa-solid fa-terminal",
            groupIndex: 1,
            shellPath: windowsBashPath,
          }
        }
      }
      return null
    }
    if (shellKey === "bash") {
      return {
        key: "bash",
        title: "Bash",
        icon: "fa-solid fa-terminal",
        groupIndex: 0,
        shellPath: null,
      }
    }
    return null
  }
  async findDevTerminalEnvironments(filepath) {
    const globOptions = {
      nodir: true,
      dot: true,
      cwd: filepath,
      absolute: true,
      ignore: ["**/.git/**", "**/node_modules/**"],
    }
    const environmentsByPath = new Map()
    const normalizeKey = (envPath) => {
      return this.kernel.platform === "win32" ? envPath.toLowerCase() : envPath
    }
    const [venvMarkers, condaMarkers] = await Promise.all([
      Promise.all([
        glob("pyvenv.cfg", globOptions),
        glob("*/pyvenv.cfg", globOptions),
        glob("*/*/pyvenv.cfg", globOptions),
        glob("*/*/*/pyvenv.cfg", globOptions),
      ]).then((groups) => groups.flat()),
      Promise.all([
        glob("conda-meta/history", globOptions),
        glob("*/conda-meta/history", globOptions),
        glob("*/*/conda-meta/history", globOptions),
        glob("*/*/*/conda-meta/history", globOptions),
      ]).then((groups) => groups.flat()),
    ])
    for (const marker of venvMarkers) {
      const envPath = path.dirname(marker)
      environmentsByPath.set(normalizeKey(envPath), { type: "venv", path: envPath })
    }
    for (const marker of condaMarkers) {
      const envPath = path.dirname(path.dirname(marker))
      environmentsByPath.set(normalizeKey(envPath), { type: "conda", path: envPath })
    }
    return Array.from(environmentsByPath.values()).sort((a, b) => {
      return a.path.localeCompare(b.path) || a.type.localeCompare(b.type)
    })
  }
  async devTerminals(filepath, refPath) {
    const shellKeys = this.kernel.platform === "win32" ? ["cmd", "bash"] : ["bash"]
    const environments = await this.findDevTerminalEnvironments(filepath)
    const menu = []
    for (const shellKey of shellKeys) {
      const shell = await this.resolveDevTerminalShell(shellKey)
      if (!shell) {
        continue
      }
      menu.push({
        icon: shell.icon,
        title: shell.title,
        subtitle: environments.length > 0
          ? "Plain shell plus detected Python environments"
          : `Open a plain ${shell.title} shell`,
        menu: await this.devTerminalOptions(filepath, shell.key, environments),
      })
    }
    return {
      icon: "fa-solid fa-terminal",
      title: "Terminals",
      subtitle: "Open a project shell, with or without Python activated.",
      skip_sort: true,
      menu,
    }
  }
  async devTerminalOptions(filepath, shellKey, environments=null) {
    const shell = await this.resolveDevTerminalShell(shellKey)
    if (!shell) {
      return []
    }
    const shellOptions = [
      this.renderShell(filepath, shell.groupIndex, 0, {
        icon: shell.icon,
        title: "Shell",
        subtitle: `Open a plain ${shell.title} shell`,
        text: "Shell",
        type: "Start",
        shell: {
          id: `dev.${shell.key}.plain`,
          ...(shell.shellPath ? { shell: shell.shellPath } : {}),
          input: true,
        }
      })
    ]
    const envs = Array.isArray(environments)
      ? environments
      : await this.findDevTerminalEnvironments(filepath)
    for (let i = 0; i < envs.length; i++) {
      const entry = envs[i]
      let relativeEnvPath = path.relative(filepath, entry.path)
      if (!relativeEnvPath || relativeEnvPath.startsWith("..")) {
        relativeEnvPath = path.basename(entry.path)
      }
      shellOptions.push(this.renderShell(filepath, shell.groupIndex, i + 1, {
        icon: "fa-brands fa-python",
        title: entry.type === "conda" ? "Conda Shell" : "Python Shell",
        subtitle: `Activates ${relativeEnvPath}`,
        text: `${entry.type === "conda" ? "Conda" : "Python"} Shell: ${relativeEnvPath}`,
        type: "Start",
        shell: {
          id: `dev.${shell.key}.${entry.type}.${i}`,
          ...(shell.shellPath ? { shell: shell.shellPath } : {}),
          ...(entry.type === "conda" ? { conda: { path: entry.path } } : { venv: entry.path }),
          input: true,
        }
      }))
    }
    return shellOptions
  }
  normalizeBundledPluginSpec(value) {
    if (this.appRegistry && typeof this.appRegistry.normalizeRelativeScriptPath === "function") {
      return this.appRegistry.normalizeRelativeScriptPath(value)
    }
    if (typeof value !== "string") {
      return ""
    }
    const trimmed = value.trim()
    if (!trimmed) {
      return ""
    }
    const normalized = path.posix.normalize(trimmed.replace(/\\/g, "/"))
    if (!normalized || normalized === "." || normalized.startsWith("../") || normalized.startsWith("/")) {
      return ""
    }
    return normalized
  }
  isValidBundledPluginConfig(pluginConfig) {
    return PluginSources.isValidPluginConfig(pluginConfig)
  }
  isPathInsideRootForBundledPlugin(candidatePath, rootPath) {
    const relative = path.relative(rootPath, candidatePath)
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
  }
  async getBundledPluginAppDescriptor(appName, metaOverride) {
    if (typeof appName !== "string" || !appName.trim()) {
      return null
    }
    const workspacePath = this.kernel.path("api", appName)
    let meta = metaOverride
    if (!meta) {
      try {
        meta = await this.kernel.api.meta(appName)
      } catch (metaError) {
        console.warn("Failed to load app metadata for bundled plugins", appName, metaError)
        meta = null
      }
    }
    const launcherPath = meta && meta.path ? meta.path : workspacePath
    return {
      name: appName,
      title: meta && meta.title ? meta.title : appName,
      description: meta && meta.description ? meta.description : "",
      icon: meta && meta.icon ? meta.icon : "/pinokio-black.png",
      workspacePath,
      launcherPath,
      meta: meta || {
        title: appName,
        description: "",
        icon: "/pinokio-black.png",
        path: launcherPath
      }
    }
  }
  async getBundledPluginMenuItems(appDescriptor) {
    if (!appDescriptor || !appDescriptor.meta) {
      return []
    }
    const pluginSpecs = Array.isArray(appDescriptor.meta.plugins) ? appDescriptor.meta.plugins : []
    if (pluginSpecs.length === 0) {
      return []
    }

    const bundledMenu = []
    for (const pluginSpec of pluginSpecs) {
      const normalizedSpec = this.normalizeBundledPluginSpec(pluginSpec)
      if (!normalizedSpec || path.posix.basename(normalizedSpec) !== "pinokio.js") {
        continue
      }
      const pluginAbsolutePath = path.resolve(appDescriptor.launcherPath, normalizedSpec)
      if (!this.isPathInsideRootForBundledPlugin(pluginAbsolutePath, appDescriptor.launcherPath)) {
        continue
      }

      let pluginConfig
      try {
        pluginConfig = (await this.kernel.loader.load(pluginAbsolutePath)).resolved
      } catch (pluginLoadError) {
        console.warn("Failed to load bundled plugin", pluginAbsolutePath, pluginLoadError)
        continue
      }
      if (!this.isValidBundledPluginConfig(pluginConfig)) {
        continue
      }

      const pluginRelativePath = path.relative(appDescriptor.workspacePath, pluginAbsolutePath).split(path.sep).join("/")
      const menuItem = {
        ...safeStructuredClone(pluginConfig),
        href: `/run/api/${appDescriptor.name}/${pluginRelativePath}`,
        src: `/api/${appDescriptor.name}/${pluginRelativePath}`,
        ownerApp: {
          name: appDescriptor.name,
          title: appDescriptor.title,
          cwd: appDescriptor.workspacePath
        },
        defaultCwd: appDescriptor.workspacePath
      }
      if (typeof menuItem.text !== "string" || !menuItem.text.trim()) {
        if (typeof menuItem.title === "string" && menuItem.title.trim()) {
          menuItem.text = menuItem.title.trim()
        } else {
          menuItem.text = path.posix.basename(path.posix.dirname(normalizedSpec))
        }
      }
      if (typeof pluginConfig.icon === "string" && pluginConfig.icon.trim()) {
        const iconAbsolutePath = path.resolve(path.dirname(pluginAbsolutePath), pluginConfig.icon)
        if (this.isPathInsideRootForBundledPlugin(iconAbsolutePath, appDescriptor.workspacePath)) {
          const iconRelativePath = path.relative(appDescriptor.workspacePath, iconAbsolutePath).split(path.sep).join("/")
          menuItem.image = `/api/${appDescriptor.name}/${iconRelativePath}?raw=true`
        }
      }
      bundledMenu.push(menuItem)
    }
    return bundledMenu
  }
  async getBundledPluginMenuForApp(appName) {
    const appDescriptor = await this.getBundledPluginAppDescriptor(appName)
    return this.getBundledPluginMenuItems(appDescriptor)
  }
  async getBundledPluginMenu() {
    let apps = []
    try {
      apps = await this.kernel.api.listApps()
    } catch (error) {
      console.warn("Failed to enumerate apps for bundled plugins", error)
      return []
    }

    const bundledMenu = []
    for (const app of apps) {
      const appDescriptor = {
        name: app.name,
        title: app.title,
        description: app.description,
        icon: app.icon,
        workspacePath: app.workspace_path,
        launcherPath: app.launcher_path,
        meta: app.meta
      }
      const menuItems = await this.getBundledPluginMenuItems(appDescriptor)
      bundledMenu.push(...menuItems)
    }
    return bundledMenu
  }
  async getPluginGlobal(req, config, terminal, filepath) {
//    if (!this.kernel.plugin.config) {
//      await this.kernel.plugin.init()
//    }
    let c = safeStructuredClone(config || { menu: [] })
    if (!Array.isArray(c.menu)) {
      c.menu = []
    }
    try {
      const bundledMenu = await this.getBundledPluginMenu()
      let menu = safeStructuredClone(terminal.menu || [])
      c.menu = c.menu.concat(bundledMenu, menu)
      let info = new Info(this.kernel)
      info.cwd = () => {
        return filepath
      }
      let menuItems = c.menu.map((item) => {
        return {
          params: {
            cwd: filepath
          },
          ...item
        }
      })
//        let menu = await this.kernel.plugin.config.menu(this.kernel, info)
      let plugin = { menu: menuItems }
      let uri = filepath
      await this.renderMenu(req, uri, filepath, plugin, [])

      function setOnlineIfRunning(obj) {
        if (Array.isArray(obj)) {
          for (const item of obj) setOnlineIfRunning(item);
        } else if (obj && typeof obj === 'object') {
          if (obj.running === true) obj.online = true;
          for (const key in obj) setOnlineIfRunning(obj[key]);
        }
      }

      setOnlineIfRunning(plugin)

      return plugin
    } catch (e) {
      console.log("getPlugin ERROR", e)
      return null
    }
  }
  async getPlugin(req, config, name) {
    let c = safeStructuredClone(config || { menu: [] })
    if (!Array.isArray(c.menu)) {
      c.menu = []
    }
    try {
      let filepath = this.kernel.path("api", name)
      let terminal = await this.terminals(filepath)
      const bundledMenu = await this.getBundledPluginMenu()
      c.menu = c.menu.concat(bundledMenu, terminal.menu)
      let menu = c.menu.map((item) => {
        return {
          params: {
            cwd: filepath,
          },
          ...item
        }
      })
      let plugin = { menu }
      let uri = this.kernel.path("api")
      await this.renderMenu(req, uri, name, plugin, [])
      return plugin
    } catch (e) {
      console.log("getPlugin ERROR", e)
      return null
    }
  }
  getPeers() {
    let list = []
    if (this.kernel.peer.active) {
      for(let key in this.kernel.peer.info) {
        let info = this.kernel.peer.info[key]
        if (info.active) {
          list.push(info)
        }
      }
    }
    return list
  }
  async check_router_up() {
    // check if caddy is runnign properly
    //    try https://pinokio.localhost
    //    if it works, proceed
    //    if not, redirect
    let https_running = false
    try {
      let res = await axios.get(`http://127.0.0.1:2019/config/`, {
        timeout: 2000
      })
      let test = /pinokio\.localhost/.test(JSON.stringify(res.data))
      if (test) {
        https_running = true
      }
    } catch (e) {
      return { error: "caddy admin unavailable" }
    }
//    console.log({ https_running })
    if (!https_running) {
      return { error: "pinokio.host not yet available" }
    }

    // check if pinokio.localhost router is running
    let router_running = false
    let router = this.kernel.router.published()
    for(let ip in router) {
      let domains = router[ip]
      if (domains.includes("pinokio.localhost")) {
        router_running = true
        break
      }
    }
    if (!router_running) {
      return { error: "pinokio.localhost not yet available" }
    }

    return { success: true }
  }
  async start(options) {
    this.debug = false
    if (options) {
      if (Object.prototype.hasOwnProperty.call(options, 'debug')) {
        this.debug = options.debug
      }
      if (Object.prototype.hasOwnProperty.call(options, 'browser')) {
        this.browser = options.browser
      }
      if (typeof options.onrestart === 'function') {
        this.onrestart = options.onrestart
      }
      if (typeof options.onquit === 'function') {
        this.onquit = options.onquit
      }
      if (typeof options.onrefresh === 'function') {
        this.onrefresh = options.onrefresh
      }
    }

    if (this.listening) {
      // stop proxies
      for(let scriptPath in this.kernel.api.proxies) {
        try {
          // Turn off local sharing
          await this.kernel.api.stopProxy({
            script: scriptPath
          })

          // Turn off cloudflare sharing
          await this.kernel.stopCloudflare({
            path: scriptPath
          })
        } catch (e) {
        }
      }
      try {
        await this.httpTerminator.terminate();
      } catch (e) {
      }
//      try {
//        await this.exposeTerminator.terminate();
//      } catch (e) {
//      }
    }

    // configure from kernel.store
    await this.syncConfig()
    if (this.onrefresh) {
      try {
        this.onrefresh({ theme: this.theme, colors: this.colors })
      } catch (err) {
        console.error('[Pinokiod] onrefresh error', err)
      }
    }

    try {
      let _home = this.kernel.store.get("home") || process.env.PINOKIO_HOME
      if (_home) {
        await this.startLogging(_home)
      }
    } catch (e) {
      console.log("start logging attempt", e)
    }

    // determine port if port is not passed in

    if (!this.port) {
      this.port = DEFAULT_PORT
//      let platform = os.platform()
//      if (platform === 'linux') {
//        // on linux you are not allowed to listen on ports below 1024
//        this.port = 42000
//      } else {
//        const primary_port = 80
//        const secondary_port = 42000
//        const available = await Util.is_port_available(primary_port)
//        //const running = await Util.is_port_running(primary_port)
////        const running1 = await Util.port_running("localhost", primary_port)
////        const running2 = await Util.port_running("127.0.0.1", primary_port)
////        const running = running1 || running2
////        const available = !running
//        //const available = await portfinder.isAvailablePromise({ host: "0.0.0.0", port: primary_port })
//        console.log("check available", { primary_port, available })
//        if (available) {
//          this.port = primary_port
//        } else {
//          this.port = secondary_port 
//        }
//      }
    }

    let version = this.kernel.store.get("version")
    let home = this.kernel.store.get("home") || process.env.PINOKIO_HOME
    const pathsExist = async (paths) => {
      for (const target of paths) {
        let exists = await this.kernel.exists(target)
        if (!exists) {
          return false
        }
      }
      return true
    }
    const waitForManagedPaths = async (paths, timeout = 60000, interval = 500) => {
      const start = Date.now()
      while ((Date.now() - start) < timeout) {
        const ready = await pathsExist(paths)
        if (ready) {
          return true
        }
        await new Promise((resolve) => {
          setTimeout(resolve, interval)
        })
      }
      return false
    }
    const waitForKernelSysReady = async (timeout = 60000) => {
      if (!this.kernel || !this.kernel.sysReady) {
        return true
      }
      try {
        return await Promise.race([
          this.kernel.sysReady.then(() => true),
          new Promise((resolve) => {
            setTimeout(() => resolve(false), timeout)
          })
        ])
      } catch (_) {
        return false
      }
    }
    const homeEnvironmentInputs = [
      "prototype/system/AGENTS.md",
      "prototype/PINOKIO.md",
      "prototype/PTERM.md",
    ]
    const managedRefreshTargets = [
      "prototype/system",
      "network/system",
      "prototype/PINOKIO.md",
      "prototype/PTERM.md",
    ]

    let needsManagedRefresh = false
    if (home) {
      if (version === this.version.pinokiod) {
        console.log("version up to date")
      } else if (!(await fse.pathExists(path.resolve(home, "bin/miniforge/conda-meta")))) {
        // if miniconda => miniforge migration hasn't happened yet
        if (!(await fse.pathExists(path.resolve(home, "bin/miniconda/conda-meta")))) {
          // if miniconda folder does NOT exist (new user), set version
          // if miniconda folder exists (existing user), don't set version yet
          //    => version only set after miniconda => miniforge migration has happened
          this.kernel.store.set("version", this.version.pinokiod)
        }
        console.warn("[WARN] Managed home refresh deferred until Miniforge is installed")
      } else {
        // For every update, this gets triggered exactly once.
        // 1. first mkdir if it doesn't exist (this step is irrelevant since at this point the home dir will exist)
        
        let exists = await fse.pathExists(home)
        if (!exists) {
          await fs.promises.mkdir(home, { recursive: true })
        }

        needsManagedRefresh = true
        console.log("[TRY] Updating to the new version")
        let envPath = path.resolve(home, "ENVIRONMENT")
        let envExists = await fse.pathExists(envPath)
        if (!envExists) {
          let str = await Environment.ENV("system", home, this.kernel)
          await fs.promises.writeFile(envPath, str)
        }
        await Environment.ensurePinokioCacheDirs(this.kernel, {
          throwOnFailure: true
        })
        this.kernel.store.set("version", this.version.pinokiod)
        console.log("[DONE] Updating to the new version")
        console.log("not up to date. update py.")
        // remove ~/bin/miniconda/py
        let p = path.resolve(home, "bin/py")
        console.log(`[TRY] reset ${p}`)
        await fse.remove(p)
        console.log(`[DONE] reset ${p}`)

        let p2 = path.resolve(home, "prototype/system")
        await fse.remove(p2)

        let p4 = path.resolve(home, "network/system")
        await fse.remove(p4)

        let p5 = path.resolve(home, "prototype/PINOKIO.md")
        await fse.remove(p5)

        let p6 = path.resolve(home, "prototype/PTERM.md")
        await fse.remove(p6)

        await this.ensureGitconfigDefaults(home)

      }
    }
    // initialize kernel
    const startupRunId = this.startup_status_run_id + 1
    this.startup_status_run_id = startupRunId
    const setStartupStatus = (patch = {}) => {
      if (this.startup_status_run_id !== startupRunId) {
        return this.startup_status
      }
      return this.setStartupStatus(patch)
    }
    setStartupStatus({
      server_ready: false,
      sys_ready: false,
      managed_ready: false,
      upgrade_in_progress: needsManagedRefresh,
      phase: "booting",
      error: null,
      started_at: new Date().toISOString()
    })

    await this.kernel.init({ port: this.port})
    if (this.kernel.homedir) {
      const finalizeStartup = async () => {
        let managedRefreshCompleted = !needsManagedRefresh
        setStartupStatus({
          phase: "waiting_for_sys_ready"
        })
        const kernelReady = await waitForKernelSysReady()
        if (!kernelReady) {
          console.warn("[WARN] Kernel startup did not complete before timeout")
          if (this.kernel && this.kernel.sysReady && typeof this.kernel.sysReady.then === "function") {
            this.kernel.sysReady.then(() => {
              setStartupStatus({
                sys_ready: true,
                phase: this.getStartupStatus().managed_ready ? "ready" : "syncing_managed_home"
              })
            }).catch(() => {})
          }
        } else {
          setStartupStatus({
            sys_ready: true,
            phase: needsManagedRefresh ? "syncing_managed_home" : "initializing_environment"
          })
        }
        const canBootstrapManagedAssets = !!(
          this.kernel.bin &&
          this.kernel.bin.installed &&
          this.kernel.bin.installed.conda &&
          this.kernel.bin.installed.conda.has("git")
        )
        if (canBootstrapManagedAssets) {
          const homeEnvironmentReady = await pathsExist(homeEnvironmentInputs)
          if (!homeEnvironmentReady && this.kernel.proto && typeof this.kernel.proto.init === "function") {
            await this.kernel.proto.init()
          }
          if (needsManagedRefresh) {
            const networkReady = await this.kernel.exists("network/system")
            if (!networkReady && this.kernel.router && typeof this.kernel.router.init === "function") {
              await this.kernel.router.init()
            }
          }
          const homeEnvironmentPrepared = await waitForManagedPaths(homeEnvironmentInputs)
          if (!homeEnvironmentPrepared) {
            console.warn("[WARN] Home environment inputs did not become ready before timeout")
          }
          if (needsManagedRefresh) {
            managedRefreshCompleted = await waitForManagedPaths(managedRefreshTargets, 1000, 100)
            if (!managedRefreshCompleted) {
              console.warn("[WARN] Managed home refresh did not complete before timeout")
            }
          }
        } else if (needsManagedRefresh) {
          managedRefreshCompleted = false
          console.warn("[WARN] Managed home refresh is pending but git is not available")
        }
        setStartupStatus({
          phase: "initializing_environment"
        })
        await Environment.init({}, this.kernel)
        setStartupStatus({
          sys_ready: this.getStartupStatus().sys_ready,
          managed_ready: true,
          phase: this.getStartupStatus().sys_ready ? "ready" : "waiting_for_sys_ready",
          error: managedRefreshCompleted || !needsManagedRefresh ? null : "managed-home-refresh-incomplete"
        })
      }
      this.background_startup_promise = finalizeStartup().catch((error) => {
        console.error("[Pinokiod] Background startup finalization failed", error)
        setStartupStatus({
          phase: "error",
          error: error && error.message ? error.message : String(error)
        })
      })
    } else {
      setStartupStatus({
        sys_ready: true,
        managed_ready: true,
        phase: "ready"
      })
    }
    this.kernel.server_port = this.port
    this.persistAccessConfig()
    this.kernel.peer.start(this.kernel)


    if (needsManagedRefresh) {
      await this.kernel.initHome()
    }

    if (this.kernel.homedir) {
      let ex = await this.kernel.exists(this.kernel.homedir, "ENVIRONMENT")
      if (!ex) {
        let str = await Environment.ENV("system", this.kernel.homedir, this.kernel)
        await fs.promises.writeFile(path.resolve(this.kernel.homedir, "ENVIRONMENT"), str)
      }
    }



    // start proxy for Pinokio itself
//    await this.kernel.api.startProxy("/", `http://127.0.0.1:${this.port}`, "/")

//    if (!debug) {
//      let logsdir = path.resolve(this.kernel.homedir, "logs")
//      await fs.promises.mkdir(logsdir, { recursive: true }).catch((e) => { })
//      if (!this.log) {
//        this.log = fs.createWriteStream(path.resolve(this.kernel.homedir, "logs/stdout.txt"))
//        process.stdout.write = process.stderr.write = this.log.write.bind(this.log)
//        process.on('uncaughtException', (err) => {
//          console.error((err && err.stack) ? err.stack : err);
//        });
//      }
//    }



//    await this.startLogging()

//    // check version from this.store
//    //let version = this.kernel.store.get("version")
//    // if the version is different from package.json version, run update logic
//    console.log({_homedir: this.kernel.homedir, version, pinokiod: this.version.pinokiod })
//    if (this.kernel.homedir) {
//      if (version === this.version.pinokiod) {
//        console.log("version up to date")
//      } else {
//      // update the py module if it's already installed
//        console.log("not up to date")
//
////        // give full permission to pinokio folder on windows
////        if (this.kernel.platform === "win32") {
////          console.log("1 Give full permission")
////          await this.kernel.bin.exec({
////            sudo: true,
////            message: `icacls ${this.kernel.homedir} /grant Users:(OI)(CI)F /T`
////          }, (stream) => {
////            console.log({ stream })
////          })
////          console.log("1 Give full permission done")
////        }
//
//
//        await new Promise((resolve, reject) => {
//          let interval = setInterval(async () => {
//            console.log("checking mod.py")
//            if (this.kernel.bin.mod && this.kernel.bin.mod.py) {
//              console.log("mod.py initialized!")
//              let installed = await this.kernel.bin.mod.py.installed()
//              console.log("py installed", installed)
//              if (installed) {
//                // update
//                console.log("update py")
//                await this.kernel.exec({
//                  message: "git pull",
//                  path: this.kernel.path("bin/py")
//                }, (e) => {
//                  console.log(e)
//                })
//              }
//              // after updating, set the version
//              console.log("set the version", this.version.pinokiod)
//              this.kernel.store.set("version", this.version.pinokiod)
//              console.log("RESTART")
//              clearInterval(interval)
//              resolve()
//            } else {
//              console.log("mod.py not initialized yet")
//            }
//          }, 1000)
//        })
//        this.listening = true   // set this.listening = true so all http connections get reset when restarting
//        await this.start(options)
//        console.log("RESTARTED")
//        return
//      }
//    }

    

    //await this.configure()

    this.started = false
    this.app = express();
    this.app.use((req, res, next) => {
      res.locals.vaultEnabled = !!(this.kernel.vault && this.kernel.vault.enabled)
      res.locals.vaultAutomaticSupported = !!(
        this.kernel.vault && this.kernel.vault.automaticScans &&
        this.kernel.vault.automaticScans.supported)
      next()
    })
    this.app.use(cors({
      origin: '*'
    }));

    this.app.use((req, res, next) => {
      const userAgent = req.get('User-Agent') || '';
      if (userAgent.includes("Pinokio")) {
        req.agent = "electron"
      } else {
        req.agent = "web"
      }
      next();
    })

    if (this.kernel.homedir) {
      this.app.use(express.static(this.kernel.path("web/public")))
      this.app.use('/prototype', express.static(this.kernel.path("prototype")))
    }
    this.app.use((req, res, next) => {
      if (
        req.path === "/universal-launcher.js"
        || req.path === "/universal-launcher.css"
        || req.path === "/task-launcher.js"
        || req.path === "/task-launcher.css"
        || req.path === "/task-share.js"
      ) {
        res.setHeader("Cache-Control", "no-store")
      }
      next()
    })
    this.app.use(express.static(path.resolve(__dirname, 'public')));
    this.app.use("/web", express.static(path.resolve(__dirname, "..", "..", "web")))
    this.app.use(PluginSources.SYSTEM_ASSET_PREFIX, express.static(PluginSources.systemRoot(this.kernel), {
      index: false,
      fallthrough: true,
    }))
    this.app.set('view engine', 'ejs');
    this.app.use((req, res, next) => {
      const peerForwarded = (req.get('X-Pinokio-Peer') || '').trim().toLowerCase()
      const allowPeerSourceOverride = peerForwarded === '1' || peerForwarded === 'true'
      const forwardedProtocol = allowPeerSourceOverride ? req.get('X-Pinokio-Source-Proto') : ''
      const forwardedHost = allowPeerSourceOverride ? req.get('X-Pinokio-Source-Host') : ''
      let protocol = forwardedProtocol || req.get('X-Forwarded-Proto') || "http"
      req.$source = {
        protocol,
        host: forwardedHost || req.get("host")
      }
      // Pinokio Anywhere: only a visitor on the node's own Tailscale name gets the web-app manifest
      res.locals.anywhere_host = !!(this.kernel && this.kernel.anywhere && this.kernel.anywhere.isNodeHost(req.$source.host))
      next()
    })
    if (this.kernel.homedir) {
      this.app.set("views", [
        this.kernel.path("web/views"),
        path.resolve(__dirname, "views")
      ])
      let serve = express.static(this.kernel.homedir, { fallthrough: true, })
      let serve2 = express.static(this.kernel.homedir, { index: false, fallthrough: true, })
      let http_serve = express.static(this.kernel.homedir, {
        redirect: true,
      })
      let https_serve = express.static(this.kernel.homedir, {
        redirect: false,
      })
      this.app.use('/asset', serve, serveIndex(this.kernel.homedir, {icons: true, hidden: true, theme: this.theme }))
//      this.app.use("/asset", async (req, res, next) => {
//        let asset_path = this.kernel.path(req.path.slice(1), "index.html")
//        let exists = await this.exists(asset_path)
//        if (exists) {
//          return res.sendFile(asset_path)
//        } else {
//          let chunks = req.path.slice(1).split("/")
//          let parent_path = chunks.slice(0, -1).join("/")
//          res.redirect("/asset/" + parent_path)
//        }
//      })
      this.app.use('/asset', (req, res, next) => {
        if (req.path.match(/\.(png|jpg|jpeg|gif|ico|svg)$/)) {
          res.sendFile(path.resolve(__dirname, 'public', 'pinokio-black.png'));
        } else {
          next();
        }
      });
      this.app.use('/files', serve2, serveIndex(this.kernel.homedir, {icons: true, hidden: true, theme: this.theme }))
      this.app.use('/pinokio/privacy-filter/models', express.static(privacyFilterCache.cacheRoot(this.kernel), {
        fallthrough: true,
        index: false,
        immutable: true,
        maxAge: '1y'
      }))
    } else {
      this.app.set("views", [
        path.resolve(__dirname, "views")
      ])
    }
    logRedaction.createLogRedactionBodyParsers(express).forEach((parser) => this.app.use(parser))
    this.app.use(cookieParser());
    this.app.use(session({
      secret: "secret",
      resave: false,
      saveUninitialized: false
    }))
    this.app.use((req, res, next) => {
      const originalRedirect = res.redirect;
      res.redirect = function (url) {
        console.log(`Redirect triggered: ${req.method} ${req.originalUrl} -> ${url}`);
        return originalRedirect.call(this, url);
      };
      next();
    });
    registerFileRoutes(this.app, {
      kernel: this.kernel,
      getTheme: () => this.theme,
      exists: (target) => this.exists(target),
    });
    registerAppRoutes(this.app, {
      registry: this.appRegistry,
      preferences: this.appPreferences,
      appSearch: this.appSearch,
      appLogs: this.appLogs,
      appLogReports: this.appLogReports,
      getTheme: () => this.theme
    })

    this.app.get('/pinokio/notification-sounds', ex(async (req, res) => {
      const soundRoot = path.resolve(__dirname, 'public', 'sound');
      let entries = [];
      try {
        const dirEntries = await fs.promises.readdir(soundRoot, { withFileTypes: true });
        entries = dirEntries
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name)
          .filter((name) => NOTIFICATION_SOUND_EXTENSIONS.has(path.extname(name).toLowerCase()))
          .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
      } catch (error) {
        if (error && error.code === 'ENOENT') {
          return res.json({ sounds: [] });
        }
        return res.status(500).json({
          error: 'Failed to enumerate notification sounds',
          details: error && error.message ? error.message : String(error || ''),
        });
      }

      const normalizeLabel = (filename) => {
        const withoutExt = filename.replace(/\.[^.]+$/, '');
        return withoutExt
          .replace(/[-_]+/g, ' ')
          .replace(/\b\w/g, (char) => char.toUpperCase());
      };

      const sounds = entries.map((filename) => {
        const encoded = filename.split('/').map(encodeURIComponent).join('/');
        return {
          id: filename,
          label: normalizeLabel(filename),
          url: `/sound/${encoded}`,
          filename,
        };
      });

      res.json({ sounds });
    }));
    /*
    this.app.get("/asset/*", ex((req, res) => {
      let pathComponents = req.params[0].split("/")
      let filepath = this.kernel.path(...pathComponents)
      console.log("req.originalUrl", req.originalUrl)
      console.log("pathComponents", pathComponents)
//      if (pathComponents.length === 2 && pathComponents[0] === "api") {
//        // ex: /asset/api/comfy.git
//        filepath = path.resolve(filepath, "index.html")
//      }
      try {
        if (req.query.frame) {
          let m = mime.lookup(filepath)
          res.type("text/plain")
        }
        //res.setHeader('Content-Disposition', 'inline');
        res.sendFile(filepath)
      } catch (e) {
        res.status(404).send(e.message);
      }
    })
    */
    this.autolaunch.registerRoutes()
    this.app.get("/pinokio/launch-requirements/:app", ex(async (req, res) => {
      const appId = this.kernel && typeof this.kernel.normalizeAppId === "function"
        ? this.kernel.normalizeAppId(req.params.app)
        : ""
      const status = this.kernel && typeof this.kernel.getLaunchRequirementsStatus === "function"
        ? this.kernel.getLaunchRequirementsStatus(appId || req.params.app)
        : null
      res.json({
        ok: true,
        status
      })
    }))
    this.app.post("/pinokio/launch-requirements/:app/cancel", ex(async (req, res) => {
      const appId = this.kernel && typeof this.kernel.normalizeAppId === "function"
        ? this.kernel.normalizeAppId(req.params.app)
        : ""
      if (!appId) {
        res.status(400).json({ ok: false, error: "Invalid app." })
        return
      }
      const status = this.kernel && typeof this.kernel.getLaunchRequirementsStatus === "function"
        ? this.kernel.getLaunchRequirementsStatus(appId)
        : null
      let script = status && typeof status.script === "string" ? status.script.trim() : ""
      if (!script) {
        const appRoot = this.kernel.path("api", appId)
        const env = await Environment.get(appRoot, this.kernel).catch(() => ({}))
        script = Environment.getScriptAutolaunch(env)
      }
      const launchPath = script ? path.resolve(this.kernel.path("api", appId), script) : ""
      const cancelled = !!(launchPath && this.kernel.launchRequirements && typeof this.kernel.launchRequirements.cancel === "function" && this.kernel.launchRequirements.cancel(launchPath, { force: true }))
      const running = this.kernel && this.kernel.api && this.kernel.api.running ? this.kernel.api.running : {}
      const runningKeys = launchPath
        ? Object.keys(running).filter((key) => {
            const value = String(key || "")
            return value === launchPath || value.startsWith(`${launchPath}?`) || value.startsWith(`${launchPath}&`)
          })
        : []
      for (const key of runningKeys) {
        if (this.kernel && this.kernel.api && typeof this.kernel.api.stop === "function") {
          await this.kernel.api.stop({ params: { id: key } })
        }
      }
      if ((cancelled || runningKeys.length > 0) && this.kernel && this.kernel.api && typeof this.kernel.api.ondata === "function") {
        this.kernel.api.ondata({
          id: launchPath,
          type: "launch.requirements.control",
          data: {
            action: "cancelled",
            app_id: appId
          }
        })
      }
      res.json({
        ok: true,
        cancelled,
        stopped: runningKeys.length > 0
      })
    }))
    this.app.get("/tools", ex(async (req, res) => {
      const peerAccess = await this.composePeerAccessPayload()
      let list = this.getPeers()
      let installs = []
      for(let key in this.kernel.bin.installed) {
        let installed = this.kernel.bin.installed[key]
        let modules = Array.from(installed)
        if (modules.length > 0) {
          installs.push({
            package_manager: key,
            modules,
          })
        }
      }
      // add minimal
      const bundle_names = ["dev", "advanced_dev", "ai", "network"]
      let bundles = []
      let pending
      for(let bundle_name of bundle_names) {
        let result = await this.kernel.bin.check({
          bin: this.kernel.bin.preset(bundle_name)
        })
        if (result.requirements_pending) {
          pending = true
        }
        bundles.push({
          name: bundle_name,
          setup: "/setup/" + bundle_name + "?callback=/tools",
          ...result
        })
      }
      res.render("tools", {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        pending,
        installs,
        bundles,
        version: this.version,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        list,
      })
    }))
    this.app.get("/checkpoints", ex(async (req, res) => {
      const registryEnabled = await this.isRegistryEnabled().catch(() => false)
      const peerAccess = await this.composePeerAccessPayload()
      const list = this.getPeers()
      const history = this.kernel.git && this.kernel.git.history ? this.kernel.git.history : { version: "1", apps: {} }

	      const normalizeSha256Digest = (raw) => {
	        if (!raw) return null
	        const str = String(raw).trim()
	        if (!str) return null
	        const m = str.match(/^sha256:([0-9a-f]{64})$/i)
	        if (m) return `sha256:${m[1].toLowerCase()}`
        const m2 = str.match(/^([0-9a-f]{64})$/i)
        if (m2) return `sha256:${m2[1].toLowerCase()}`
        return null
      }

      const importHash = normalizeSha256Digest(typeof req.query.hash === "string" ? req.query.hash : "")
      const importRegistryRaw = typeof req.query.registry === "string" ? req.query.registry.trim() : ""
      let autoInstall = null
      let importError = null
      if (importHash) {
        let registryUrl = importRegistryRaw
        if (!registryUrl) {
	          try {
	            const registry = await this.getRegistryConfig()
	            registryUrl = registry && registry.url ? String(registry.url) : ""
	          } catch (_) {}
        }
	        registryUrl = (registryUrl || "").replace(/\/$/, "")
	        if (!registryUrl) {
	          importError = "Missing registry URL"
	        } else {

	          try {
	            const response = await axios.get(`${registryUrl}/checkpoints/${encodeURIComponent(importHash)}`, {
	              headers: { Accept: "application/json" },
	              timeout: 15000,
	            })
	            const detail = response && response.data ? response.data : null
	            const checkpoint = detail && detail.checkpoint && typeof detail.checkpoint === "object" ? detail.checkpoint : null
	            if (!checkpoint) throw new Error("Invalid checkpoint payload")

          const hashed = this.kernel.git.hashCheckpoint(checkpoint)
          if (!hashed || !hashed.canonical || !hashed.digest) throw new Error("Invalid checkpoint payload")
          if (String(hashed.digest) !== importHash) throw new Error("Checkpoint hash mismatch")

          // Persist commit metadata (subject/authorName/committedAt) returned by the registry for richer UI.
          const commitInfo = detail && detail.commitInfo && typeof detail.commitInfo === "object" ? detail.commitInfo : null
          if (commitInfo && hashed.canonical && Array.isArray(hashed.canonical.repos)) {
            for (const repo of hashed.canonical.repos) {
              if (!repo || !repo.repo || !repo.commit) continue
              const key = `${repo.repo}@${repo.commit}`
              const info = commitInfo[key]
              if (!info || typeof info !== "object") continue
              try {
                this.kernel.git.upsertCommitMeta(repo.repo, repo.commit, {
                  subject: info.subject || null,
                  authorName: info.authorName || null,
                  committedAt: info.committedAt || null,
                })
              } catch (_) {}
            }
          }

          const rootRemote = hashed.canonical.root
          const remoteEntry = this.kernel.git.ensureApp(rootRemote)
          if (!remoteEntry) throw new Error("Invalid checkpoint root")
          const { remoteKey, entry } = remoteEntry

          let snapshotId = null
          if (entry && Array.isArray(entry.checkpoints)) {
            const existing = entry.checkpoints.find((c) => c && String(c.hash) === importHash && c.id != null)
            if (existing) snapshotId = String(existing.id)
          }

          if (!snapshotId) {
            snapshotId = String(Date.now())
            await this.kernel.git.writeCheckpointPayload(remoteKey, rootRemote, {
              checkpoint: hashed.canonical,
              id: snapshotId,
              visibility: "public",
              system: null,
            })
          } else {
            const filePath = this.kernel.git.checkpointFilePath(importHash)
            if (filePath) {
              try {
                await fs.promises.access(filePath, fs.constants.F_OK)
              } catch (_) {
                await fs.promises.mkdir(path.dirname(filePath), { recursive: true }).catch(() => {})
                await fs.promises.writeFile(filePath, JSON.stringify(hashed.canonical, null, 2))
              }
            }
          }

	            await this.kernel.git.setCheckpointSync(remoteKey, snapshotId, {
	              status: "imported",
	              at: Date.now(),
	              source: registryUrl,
	              hash: importHash,
	            }).catch(() => {})
	            autoInstall = { remoteKey, snapshotId, hash: importHash }
	          } catch (err) {
	            importError = err && err.message ? err.message : String(err)
	          }
	        }
	      }

      const apps = history && history.apps ? history.apps : {}
      const apiRoot = this.kernel.path("api")
      const checkpointsDir = (this.kernel && this.kernel.git && typeof this.kernel.git.checkpointsDir === "function")
        ? this.kernel.git.checkpointsDir()
        : null
      const foldersByRemote = {}
      try {
        const entries = await fs.promises.readdir(apiRoot, { withFileTypes: true })
        for (const entry of entries) {
          if (!entry || !entry.isDirectory()) continue
          const folderName = entry.name
          const workspaceRoot = this.kernel.path("api", folderName)
          let remote = null
          try {
            remote = await git.getConfig({
              fs,
              http,
              dir: workspaceRoot,
              path: 'remote.origin.url'
            })
          } catch (_) {}
          if (!remote) continue
          let headHash = null
          try {
            const head = await this.kernel.git.getHead(workspaceRoot)
            headHash = head && head.hash ? head.hash : null
          } catch (_) {}
          const remoteKey = this.kernel.git.normalizeRemote(remote)
          if (!remoteKey) continue
          if (!foldersByRemote[remoteKey]) foldersByRemote[remoteKey] = []
          foldersByRemote[remoteKey].push({ name: folderName, head: headHash })
        }
      } catch (_) {}
      const items = []
      for (const [remoteKey, entry] of Object.entries(apps)) {
        const folders = Array.isArray(foldersByRemote[remoteKey])
          ? foldersByRemote[remoteKey].slice().sort((a, b) => a.name.localeCompare(b.name))
          : []
        const snapshots = await this.kernel.git.listSnapshotsForRemote(remoteKey)
        const installedBySnapshot = {}
        for (const snap of snapshots) {
          const mainRepo = snap.repos.find((repo) => repo && repo.path === ".")
          if (!mainRepo || !mainRepo.commit) continue
          const matches = folders.filter((f) => f.head && f.head === mainRepo.commit).map((f) => f.name)
          if (matches.length > 0) {
            installedBySnapshot[snap.id] = matches
          }
        }
        let icon = null
        let title = null
        let description = ""
        if (this.kernel && this.kernel.api && typeof this.kernel.api.meta === "function") {
          for (const snap of snapshots) {
            const installedFolders = installedBySnapshot[snap.id]
            if (installedFolders && installedFolders.length > 0) {
              const folderName = installedFolders[0]
              try {
                const meta = await this.kernel.api.meta(folderName)
                if (meta && typeof meta === "object") {
                  if (meta.icon) {
                    icon = meta.icon
                  }
                  if (typeof meta.title === "string" && meta.title.trim()) {
                    title = meta.title.trim()
                  }
                  if (typeof meta.description === "string" && meta.description.trim()) {
                    description = meta.description.trim()
                  }
                }
              } catch (_) {}
              break
            }
          }
        }
        items.push({
          remoteKey,
          remoteUrl: entry.remote || remoteKey,
          displayName: entry.remote || remoteKey,
          folders,
          snapshots,
          installedBySnapshot,
          icon,
          title,
          description,
        })
      }
      items.sort((a, b) => a.displayName.localeCompare(b.displayName))
      res.render("checkpoints", {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        history,
        items,
        autoInstall,
        importError,
        checkpointsDir,
        registryEnabled,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        list,
      })
    }))
    this.app.get("/checkpoints/registry", ex(async (req, res) => {
      res.status(404).send("Not found")
    }))
    this.app.post("/checkpoints/registry", ex(async (req, res) => {
      res.status(404).json({ ok: false, error: "Not found" })
    }))
    this.app.get("/registry/checkin", ex(async (req, res) => {
      const repoUrl = typeof req.query.repo === 'string' ? req.query.repo.trim() : ''
      const returnRaw = typeof req.query.return === 'string' ? req.query.return.trim() : ''
      const successRaw = typeof req.query.success === 'string' ? req.query.success.trim() : ''
      const appSlug = typeof req.query.app === 'string' ? req.query.app.trim() : ''
      const registryRaw = typeof req.query.registry === 'string' ? req.query.registry.trim() : ''
      const registryEnabled = await this.isRegistryEnabled().catch(() => false)

      let returnUrl = null
      if (returnRaw) {
        try {
          const u = new URL(returnRaw)
          if (u.protocol === 'http:' || u.protocol === 'https:') returnUrl = u.toString()
        } catch (_) {}
      }
      let successUrl = null
      if (successRaw) {
        try {
          const u = new URL(successRaw)
          if (u.protocol === 'http:' || u.protocol === 'https:') successUrl = u.toString()
        } catch (_) {}
      }

      const normalizeHttpUrl = (value) => {
        if (!value) return null
        try {
          const u = new URL(String(value))
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
          u.hash = ''
          return u.toString().replace(/\/$/, '')
        } catch (_) {
          return null
        }
      }
      const isLocalHost = (hostname) => ['localhost', '127.0.0.1', '0.0.0.0'].includes(String(hostname || '').toLowerCase())
      const hostMatches = (a, b) => a && b && a.protocol === b.protocol && a.hostname === b.hostname
      const baseDomain = (hostname) => {
        const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean)
        if (parts.length <= 2) return parts.join('.')
        return parts.slice(-2).join('.')
      }
      const sameBaseDomain = (a, b) => {
        const ha = String(a || '').toLowerCase()
        const hb = String(b || '').toLowerCase()
        if (!ha || !hb) return false
        if (isLocalHost(ha) && isLocalHost(hb)) return true
        return baseDomain(ha) === baseDomain(hb)
      }

      const registryRawPresent = !!registryRaw
      let registryOverride = normalizeHttpUrl(registryRaw)
      if (returnUrl) {
        try {
          const returnHost = new URL(returnUrl)
          const returnOrigin = returnHost.origin
          if (registryOverride) {
            const regHost = new URL(registryOverride)
            const ok = hostMatches(regHost, returnHost)
              || sameBaseDomain(regHost.hostname, returnHost.hostname)
            if (!ok) registryOverride = null
          }
          if (!registryOverride && !registryRawPresent && returnOrigin) {
            registryOverride = returnOrigin
          }
        } catch (_) {}
      } else {
        registryOverride = null
      }
      let candidates = []
      if (repoUrl && this.kernel && this.kernel.git) {
        const apiRoot = this.kernel.path('api')
        const normalizeKey = (value) => {
          const key = this.kernel.git.normalizeRemote(value)
          return key ? String(key).toLowerCase() : ''
        }
        const targetKey = normalizeKey(repoUrl)
        const seen = new Set()
        if (targetKey) {
          let entries = []
          try {
            entries = await fs.promises.readdir(apiRoot, { withFileTypes: true })
          } catch (_) {
            entries = []
          }
          for (const entry of entries || []) {
            if (!entry || !entry.isDirectory()) continue
            const folder = entry.name
            if (!folder || folder.includes('/') || folder.includes('\\\\')) continue
            const workspace = path.join(apiRoot, folder)
            let remote = null
            try {
              remote = await git.getConfig({
                fs,
                http,
                dir: workspace,
                path: 'remote.origin.url'
              })
            } catch (_) {}
            if (!remote) continue
            const key = normalizeKey(remote)
            if (!key || key !== targetKey) continue
            if (seen.has(folder)) continue
            seen.add(folder)
            candidates.push({ folder })
          }
        }
      }

      const data = {
        repoUrl,
        appSlug,
        returnUrl,
        successUrl,
        registryEnabled: !!registryEnabled,
        registryOverride,
        candidates,
      }
      const dataJson = JSON.stringify(data).replace(/</g, '\\u003c')

      res.render("registry_checkin", { returnUrl, dataJson })
    }))

		    this.app.post("/checkpoints/publish", ex(async (req, res) => {
      res.status(404).json({ ok: false, error: "Not found" })
	    }))

	    this.app.post("/checkpoints/decision", ex(async (req, res) => {
      const registryEnabled = await this.isRegistryEnabled().catch(() => false)
      if (!registryEnabled) {
        res.status(404).json({ ok: false, error: "Not found" })
        return
      }
	      const snapshotRaw = typeof req.query.snapshotId === 'string' || typeof req.query.snapshotId === 'number' ? req.query.snapshotId : ''
	      const snapshotId = snapshotRaw === 'latest' ? 'latest' : String(snapshotRaw || '')
	      const decisionRaw = typeof req.query.decision === 'string' ? req.query.decision.trim().toLowerCase() : ''
	      if (!snapshotId || !decisionRaw) {
	        res.status(400).json({ ok: false, error: "Missing parameters" })
	        return
	      }
	      if (decisionRaw !== "later") {
	        res.status(400).json({ ok: false, error: "Invalid decision" })
	        return
	      }
	      const payload = await this.kernel.git.readCheckpointPayload(snapshotId)
	      if (!payload || !payload.app) {
	        res.status(404).json({ ok: false, error: "Snapshot not found" })
	        return
	      }
	      const ok = await this.kernel.git.setCheckpointDecision(payload.app, snapshotId, decisionRaw)
	      res.json({ ok: !!ok })
	    }))

	    this.app.post("/checkpoints/snapshot", ex(async (req, res) => {
      const name = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
      if (!name) {
        res.json({ ok: false })
        return
      }
      const normalizeHttpUrl = (value) => {
        if (!value) return null
        try {
          const u = new URL(String(value))
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
          u.hash = ''
          return u.toString().replace(/\/$/, '')
        } catch (_) {
          return null
        }
      }
      const registryOverride = normalizeHttpUrl(typeof req.query.registry === 'string' ? req.query.registry.trim() : '')
      const registryToken = typeof req.get("x-registry-token") === "string" ? String(req.get("x-registry-token")).trim() : ""
      const registryEnabled = await this.isRegistryEnabled().catch(() => false)
      const publishRaw = typeof req.query.publish === 'string' ? req.query.publish.trim().toLowerCase() : ''
      const wantPublish = registryEnabled && (publishRaw === '1' || publishRaw === 'true' || publishRaw === 'cloud')
      const root = this.kernel.path("api", name)
	      const repos = await this.kernel.git.repos(root)
	      const created = await this.kernel.git.appendWorkspaceSnapshot(name, repos)
	      if (registryEnabled && created && created.remoteKey && created.id) {
	        const existingDecision = this.kernel.git.getCheckpointDecision(created.remoteKey, created.id)
	        if (!existingDecision) {
	          await this.kernel.git.setCheckpointDecision(created.remoteKey, created.id, "pending").catch(() => {})
	        }
	      }
	      if (created && created.remoteKey && created.id && created.hash) {
	        if (wantPublish) {
	          const registry = await this.getRegistryConfig()
	          const baseUrl = registryOverride || (registry && registry.url ? String(registry.url).replace(/\/$/, '') : null)
	          if (!baseUrl || !registryToken) {
	            await this.kernel.git.setCheckpointSync(created.remoteKey, created.id, { status: "needs_token", at: Date.now() }).catch(() => {})
	            res.json({ ok: true, created: created || null, publish: { ok: false, code: "missing_token" } })
	            return
	          }
          try {
            await this.kernel.git.setCheckpointSync(created.remoteKey, created.id, { status: "syncing", at: Date.now() })
            const snapshot = await this.kernel.git.readCheckpointPayload(created.id)
            const filePath = this.kernel.git.checkpointFilePath(created.hash)
            const checkpoint = filePath ? JSON.parse(await fs.promises.readFile(filePath, "utf8")) : null
            const system = snapshot && snapshot.system && typeof snapshot.system === "object" ? snapshot.system : null
	            const response = await axios.post(
	              `${baseUrl}/checkpoints`,
	              {
	                hash: String(created.hash),
	                visibility: "public",
	                checkpoint,
	                system,
	              },
	              { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${registryToken}` } }
	            )
	            const remoteId = response && response.data
	              ? (response.data.checkpoint && response.data.checkpoint.id ? response.data.checkpoint.id : (response.data.id ? response.data.id : null))
	              : null
              const viewUrl = await this.getRegistryViewUrl(created.hash)
	            await this.kernel.git.setCheckpointSync(created.remoteKey, created.id, { status: "published", at: Date.now(), remoteId })
	            await this.kernel.git.setCheckpointDecision(created.remoteKey, created.id, "published").catch(() => {})
	            res.json({ ok: true, created: created || null, publish: { ok: true, remoteId, hash: created.hash, url: viewUrl } })
	            return
	          } catch (error) {
	            const status = error && error.response && error.response.status ? Number(error.response.status) : null
	            const message = error && error.message ? error.message : String(error)
	            if (status === 401 || status === 403) {
	              await this.kernel.git.setCheckpointSync(created.remoteKey, created.id, { status: "invalid_token", at: Date.now(), error: message }).catch(() => {})
	              res.json({ ok: true, created: created || null, publish: { ok: false, code: "invalid_token" } })
	              return
	            }
	            await this.kernel.git.setCheckpointSync(created.remoteKey, created.id, { status: "error", at: Date.now(), error: message }).catch(() => {})
	            res.json({ ok: true, created: created || null, publish: { ok: false, code: "error", error: message } })
	            return
	          }
	        }
	      }
      res.json({ ok: true, created: created || null })
    }))
    this.app.post("/checkpoints/install", ex(async (req, res) => {
      const remote = typeof req.body.remote === 'string' ? req.body.remote.trim() : ''
      const folder = typeof req.body.folder === 'string' ? req.body.folder.trim() : ''
      const snapshotRaw = typeof req.body.snapshotId === 'string' || typeof req.body.snapshotId === 'number' ? req.body.snapshotId : ''
      const snapshotId = snapshotRaw === 'latest' ? 'latest' : String(snapshotRaw)
      if (!remote || !folder || (!snapshotRaw && snapshotRaw !== 0)) {
        res.status(400).json({ ok: false, error: "Missing parameters" })
        return
      }
      if (folder.includes('/') || folder.includes('\\')) {
        res.status(400).json({ ok: false, error: "Invalid folder name" })
        return
      }
      const apiRoot = this.kernel.path("api")
      const targetPath = this.kernel.path("api", folder)
      let exists = false
      try {
        await fs.promises.access(targetPath, fs.constants.F_OK)
        exists = true
      } catch (_) {}
      if (exists) {
        res.json({ ok: false, code: "exists", error: "Folder already exists" })
        return
      }
      await fs.promises.mkdir(apiRoot, { recursive: true }).catch(() => {})
      if (snapshotId === 'latest') {
        const safeRemote = remote.replace(/"/g, '\\"')
        try {
          await this.kernel.exec({
            message: [`git clone "${safeRemote}" "${folder}"`],
            path: apiRoot,
            env: { ...NON_INTERACTIVE_GIT_ENV }
          }, () => {})
        } catch (err) {
          await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
          res.json({ ok: false, error: err && err.message ? err.message : 'Clone failed' })
          return
        }
        await this.refreshTopLevelAppInventory()
        res.json({ ok: true, redirect: `/p/${encodeURIComponent(folder)}` })
        return
      }
      if (snapshotId !== 'latest' && String(snapshotId).trim() === "") {
        res.status(400).json({ ok: false, error: "Invalid snapshot" })
        return
      }
      const found = await this.kernel.git.findSnapshotByRemote(remote, snapshotId)
      if (!found || !found.snapshot) {
        res.status(404).json({ ok: false, error: "Snapshot not found" })
        return
      }
      const { remoteKey, snapshot } = found
      let addedSnapshot = false
      let ok = false
      try {
        ok = await this.kernel.git.downloadMainFromSnapshot(folder, snapshot.id, remote)
      } catch (_) {
        ok = false
      }
      if (!ok) {
        await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
        res.json({ ok: false, error: "Failed to download snapshot" })
        return
      }
      if (this.kernel.git && this.kernel.git.activeSnapshot) {
        this.kernel.git.activeSnapshot[folder] = { id: snapshot.id, remoteKey }
      }
      await this.refreshTopLevelAppInventory()
      res.json({ ok: true, redirect: `/p/${encodeURIComponent(folder)}` })
    }))
    this.app.post("/checkpoints/delete", ex(async (req, res) => {
      const remoteRaw = typeof req.body.remote === 'string'
        ? req.body.remote.trim()
        : (typeof req.query.remote === 'string' ? req.query.remote.trim() : '')
      const remoteKeyRaw = typeof req.body.remoteKey === 'string'
        ? req.body.remoteKey.trim()
        : (typeof req.query.remoteKey === 'string' ? req.query.remoteKey.trim() : '')
      const snapshotRaw = Object.prototype.hasOwnProperty.call(req.body || {}, "snapshotId")
        ? req.body.snapshotId
        : (Object.prototype.hasOwnProperty.call(req.query || {}, "snapshotId") ? req.query.snapshotId : "")
      const snapshotId = snapshotRaw === 'latest'
        ? ''
        : (snapshotRaw == null ? '' : String(snapshotRaw))
      const remoteKey = remoteKeyRaw || (remoteRaw ? this.kernel.git.normalizeRemote(remoteRaw) : '')
      if (!snapshotId || !remoteKey) {
        res.status(400).json({ ok: false, error: "Missing parameters" })
        return
      }
      const result = await this.kernel.git.deleteCheckpoint(remoteKey, snapshotId)
      if (!result || !result.ok) {
        res.status(404).json({ ok: false, error: "Snapshot not found" })
        return
      }
      res.json({
        ok: true,
        deleted: {
          id: snapshotId,
          hash: result.hash || null,
          fileDeleted: !!result.fileDeleted
        }
      })
    }))
    this.app.get("/checkpoints/restore/:workspace/:snapshotId", ex(async (req, res) => {
      const workspace = typeof req.params.workspace === 'string' ? req.params.workspace : ''
      const snapshotId = req.params.snapshotId
      const ok = await this.kernel.git.downloadMainFromSnapshot(workspace, snapshotId)
      if (ok) {
        // Mark this workspace as being in "restore from snapshot" mode so that
        // as the install script clones additional repos, they can be pinned to
        // the commits recorded in checkpoints.json. Then send the user to the
        // normal workspace page so installation happens through the usual UI.
        if (this.kernel.git && this.kernel.git.activeSnapshot) {
          const found = await this.kernel.git.findSnapshotForFolder(workspace, snapshotId)
          const remoteKey = found && found.remoteKey ? found.remoteKey : null
          this.kernel.git.activeSnapshot[workspace] = { id: snapshotId, remoteKey }
        }
        res.redirect(`/p/${workspace}`)
      } else {
        res.redirect("/backups")
      }
    }))
    this.app.post("/checkpoints/restore/:workspace/:snapshotId", ex(async (req, res) => {
      const workspace = typeof req.params.workspace === 'string' ? req.params.workspace : ''
      const snapshotId = req.params.snapshotId
      const ok = await this.kernel.git.downloadMainFromSnapshot(workspace, snapshotId)
      let meta = null
      if (ok) {
        try {
          meta = await this.kernel.api.meta(workspace)
        } catch (_) {
          meta = null
        }
      }
      res.json({ ok: !!ok, meta })
    }))
    const buildPluginSidebarContext = async (req) => {
      const peerAccess = await this.composePeerAccessPayload()
      return {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        list: this.getPeers(),
      }
    }
    const normalizePluginPath = (value) => {
      return PluginSources.normalizePluginPath(value)
    }
    const normalizePluginLookupKey = (value) => {
      const normalized = normalizePluginPath(value)
      if (!normalized) {
        return ""
      }
      const trimmed = normalized.replace(/^\/+/, "")
      if (!trimmed) {
        return ""
      }
      return trimmed.endsWith("pinokio.js")
        ? trimmed
        : `${trimmed.replace(/\/+$/, "")}/pinokio.js`
    }
    const loadBundledPluginMenu = async () => this.getBundledPluginMenu()
    const evaluatePluginInstalled = async (pluginItem) => {
      if (!PluginSources.isInstalledCheck(pluginItem && pluginItem.installed)) {
        return null
      }
      try {
        const result = await Promise.race([
          Promise.resolve(pluginItem.installed(this.kernel, this.kernel.info || {})),
          new Promise((resolve) => setTimeout(() => resolve(null), 1000))
        ])
        return typeof result === "boolean" ? result : null
      } catch (error) {
        console.warn("Failed to evaluate plugin installed state", pluginItem && pluginItem.title, error)
        return null
      }
    }
    const classifyPluginMenuItem = (pluginItem) => {
      const runs = Array.isArray(pluginItem && pluginItem.run) ? pluginItem.run : []
      const hasExec = runs.some((step) => step && step.method === "exec")
      const hasShellRun = runs.some((step) => step && step.method === "shell.run")
      const hasAppLaunch = runs.some((step) => step && step.method === "app.launch")
      const launchType = typeof pluginItem?.launch_type === "string"
        ? pluginItem.launch_type.trim().toLowerCase()
        : ""
      if (launchType === "desktop" || hasExec || hasAppLaunch) {
        return "ide"
      }
      if (launchType === "terminal" || hasShellRun) {
        return "cli"
      }
      return "cli"
    }
    const serializePluginMenuItem = async (pluginItem, index) => {
      const hrefValue = typeof pluginItem?.href === "string" ? pluginItem.href : ""
      let pluginPath = typeof pluginItem?.src === "string" ? pluginItem.src : ""
      const extraParams = []
      if (hrefValue) {
        try {
          const parsed = new URL(hrefValue.startsWith("http") ? hrefValue : `http://localhost${hrefValue}`)
          if (!pluginPath) {
            pluginPath = PluginSources.isSystemRunPath(parsed.pathname)
              ? parsed.pathname
              : (parsed.pathname.replace(/^\/run/, "") || "")
          }
          parsed.searchParams.forEach((value, key) => {
            if (key === "cwd") {
              return
            }
            extraParams.push([key, value])
          })
        } catch (err) {
          console.warn("Failed to parse plugin href for serialization", hrefValue, err)
        }
      }
      const normalizedPluginPath = normalizePluginPath(pluginPath)
      const category = classifyPluginMenuItem(pluginItem)
      const title = pluginItem?.title || pluginItem?.text || pluginItem?.name || "Plugin"
      const hasInstalledCheck = PluginSources.isInstalledCheck(pluginItem?.installed)
      const installed = null
      return {
        index,
        title,
        description: pluginItem?.description || "",
        href: hrefValue,
        link: pluginItem?.link || "",
        image: pluginItem?.image || null,
        icon: pluginItem?.icon || null,
        source: pluginItem?.source || "",
        system: pluginItem?.system === true,
        default: pluginItem?.default === true,
        pluginPath: normalizedPluginPath,
        pluginKey: normalizePluginLookupKey(normalizedPluginPath),
        extraParams,
        defaultCwd: typeof pluginItem?.defaultCwd === "string" ? pluginItem.defaultCwd : "",
        ownerApp: pluginItem && pluginItem.ownerApp && typeof pluginItem.ownerApp === "object"
          ? {
            name: typeof pluginItem.ownerApp.name === "string" ? pluginItem.ownerApp.name : "",
            title: typeof pluginItem.ownerApp.title === "string" ? pluginItem.ownerApp.title : "",
            cwd: typeof pluginItem.ownerApp.cwd === "string" ? pluginItem.ownerApp.cwd : "",
          }
          : null,
        hasInstall: PluginSources.isAction(pluginItem?.install),
        hasUninstall: PluginSources.isAction(pluginItem?.uninstall),
        hasUpdate: PluginSources.isAction(pluginItem?.update),
        hasInstalledCheck,
        installed,
        category,
        categoryTitle: category === "ide" ? "Desktop Plugin" : "Terminal Plugin",
        categorySubtitle: category === "ide" ? "Launch externally" : "Launch in Pinokio",
        detailUrl: normalizedPluginPath
          ? `/plugin?path=${encodeURIComponent(normalizedPluginPath)}`
          : "",
      }
    }
    const loadSerializedPlugins = async () => {
      let pluginMenu = []
      try {
        if (!this.kernel.plugin.config) {
          await this.kernel.plugin.init()
        } else {
          await this.kernel.plugin.setConfig()
        }
        if (this.kernel.plugin && this.kernel.plugin.config && Array.isArray(this.kernel.plugin.config.menu)) {
          pluginMenu = this.kernel.plugin.config.menu
        }
      } catch (err) {
        console.warn("Failed to initialize plugins", err)
      }
      let bundledPluginMenu = []
      try {
        bundledPluginMenu = await loadBundledPluginMenu()
      } catch (bundledError) {
        console.warn("Failed to load bundled plugins", bundledError)
      }
      const mergedPluginMenu = pluginMenu.concat(bundledPluginMenu)
      return Promise.all(mergedPluginMenu.map((pluginItem, index) => serializePluginMenuItem(pluginItem, index)))
    }
    const buildPluginCategories = (plugins) => {
      const buckets = { ide: [], cli: [] }
      plugins.forEach((plugin) => {
        if (plugin && plugin.category === "ide") {
          buckets.ide.push(plugin)
        } else {
          buckets.cli.push(plugin)
        }
      })
      return [
        { key: "cli", title: "Terminal Plugins", subtitle: "Launch in Pinokio", items: buckets.cli },
        { key: "ide", title: "Desktop Plugins", subtitle: "Launch externally", items: buckets.ide },
      ]
    }
    const resolveProjectShellWorkspace = (value) => {
      const requestedWorkspace = typeof value === "string" ? value.trim() : ""
      if (!requestedWorkspace) {
        return ""
      }
      try {
        return path.resolve(this.kernel.api.filePath(requestedWorkspace))
      } catch (error) {
        return ""
      }
    }
    const serializeProjectShellMenu = async (workspacePath) => {
      if (!workspacePath) {
        return null
      }
      try {
        const stat = await fs.promises.stat(workspacePath)
        if (!stat.isDirectory()) {
          return null
        }
      } catch (error) {
        return null
      }
      try {
        const terminal = await this.devTerminals(workspacePath)
        const items = []
        const addShellOption = (item, group = {}) => {
          if (!item || typeof item !== "object") {
            return
          }
          if (Array.isArray(item.menu) && item.menu.length > 0) {
            item.menu.forEach((child) => addShellOption(child, item))
            return
          }
          const href = typeof item.href === "string" ? item.href.trim() : ""
          if (!href || !href.startsWith("/shell/")) {
            return
          }
          const title = typeof item.title === "string" && item.title.trim()
            ? item.title.trim()
            : (typeof item.text === "string" && item.text.trim() ? item.text.trim() : "Shell")
          items.push({
            title,
            text: typeof item.text === "string" ? item.text : title,
            subtitle: typeof item.subtitle === "string" ? item.subtitle : "",
            icon: typeof item.icon === "string" && item.icon ? item.icon : (group.icon || terminal.icon || "fa-solid fa-terminal"),
            href,
            target: `@${href}`,
            shellId: typeof item.shell_id === "string" ? item.shell_id : "",
          })
        }
        ;(Array.isArray(terminal.menu) ? terminal.menu : []).forEach((item) => addShellOption(item))
        if (items.length === 0) {
          return null
        }
        return {
          title: "Project Shell",
          subtitle: typeof terminal.subtitle === "string" ? terminal.subtitle : "",
          items,
        }
      } catch (error) {
        console.warn("Failed to load project shell menu for Ask AI", error)
        return null
      }
    }
    const findPluginByPath = (plugins, targetPath) => {
      const targetKey = normalizePluginLookupKey(targetPath)
      if (!targetKey) {
        return null
      }
      const exact = plugins.find((plugin) => plugin && plugin.pluginKey === targetKey)
      if (exact) {
        return exact
      }
      return findSystemPluginFallbackByPath(plugins, targetPath, targetKey)
    }
    const findSystemPluginFallbackByPath = (plugins, targetPath, targetKey = "") => {
      const systemFallbackKey = normalizePluginLookupKey(PluginSources.systemPluginPathForLocalPath(targetPath))
      if (!systemFallbackKey || systemFallbackKey === targetKey) {
        return null
      }
      return plugins.find((plugin) => plugin && plugin.system === true && plugin.pluginKey === systemFallbackKey) || null
    }
    const buildSerializedPluginFromValidation = (validation) => {
      const context = validation && validation.context && typeof validation.context === "object"
        ? validation.context
        : null
      if (!context || !context.pluginPath) {
        return null
      }
      const normalizedPluginPath = normalizePluginPath(context.pluginPath)
      if (!normalizedPluginPath) {
        return null
      }
      const config = context.config && typeof context.config === "object" ? context.config : {}
      const category = classifyPluginMenuItem(config)
      return {
        index: -1,
        title: context.title || "Plugin",
        description: typeof config.description === "string" ? config.description : "",
        href: PluginSources.pluginRunHrefForPath(normalizedPluginPath),
        link: typeof config.link === "string" ? config.link : "",
        image: context.image || null,
        icon: null,
        default: false,
        pluginPath: normalizedPluginPath,
        pluginKey: normalizePluginLookupKey(normalizedPluginPath),
        extraParams: [],
        defaultCwd: "",
        ownerApp: null,
        hasInstall: !!context.hasInstall,
        hasUninstall: !!context.hasUninstall,
        hasUpdate: !!context.hasUpdate,
        hasInstalledCheck: !!context.hasInstalledCheck,
        installed: null,
        category,
        categoryTitle: category === "ide" ? "Desktop Plugin" : "Terminal Plugin",
        categorySubtitle: category === "ide" ? "Launch externally" : "Launch in Pinokio",
        detailUrl: `/plugin?path=${encodeURIComponent(normalizedPluginPath)}`,
      }
    }
    const isPathInsideRoot = (candidatePath, rootPath) => {
      const relative = path.relative(rootPath, candidatePath)
      return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
    }
    const resolvePluginLocalState = async (plugin) => {
      const pluginRoot = path.resolve(this.kernel.path("plugin"))
      const managedRoot = path.resolve(pluginRoot, "code")
      const normalizedPath = normalizePluginPath(plugin && plugin.pluginPath ? plugin.pluginPath : "")
      const isSystemPlugin = Boolean(plugin && (plugin.system === true || plugin.source === "system"))
      const systemPluginPath = PluginSources.isSystemPluginPath(normalizedPath)
        ? normalizedPath
        : (isSystemPlugin ? PluginSources.systemPluginPathForLocalPath(normalizedPath) : "")
      const emptyState = {
        ownership: "bundled",
        manageable: false,
        canOpenFolder: false,
        pluginRoot,
        managedRoot,
        pluginFilePath: "",
        pluginDir: "",
        relativeDir: "",
        relativeFile: "",
        localLabel: "",
        managedPrefix: "",
      }
      if (isSystemPlugin || systemPluginPath) {
        const relativeSystemPath = (systemPluginPath || normalizedPath).replace(/^\/pinokio\/run\/+/, "")
        return {
          ...emptyState,
          ownership: "system",
          localLabel: relativeSystemPath,
        }
      }
      if (!normalizedPath.startsWith("/plugin/")) {
        return emptyState
      }
      if (PluginSources.isLegacyPluginCodePath(normalizedPath)) {
        return emptyState
      }
      const pluginFilePath = path.resolve(this.kernel.path(normalizedPath.slice(1)))
      if (!isPathInsideRoot(pluginFilePath, pluginRoot)) {
        return emptyState
      }
      const pluginDir = path.dirname(pluginFilePath)
      let pluginFileExists = false
      let pluginDirExists = false
      try {
        const fileStats = await fs.promises.stat(pluginFilePath)
        pluginFileExists = fileStats.isFile()
      } catch (_) {
      }
      try {
        const dirStats = await fs.promises.stat(pluginDir)
        pluginDirExists = dirStats.isDirectory()
      } catch (_) {
      }
      const relativeFile = path.relative(pluginRoot, pluginFilePath).split(path.sep).join("/")
      const relativeDir = path.relative(pluginRoot, pluginDir).split(path.sep).join("/")
      const isManaged = isPathInsideRoot(pluginFilePath, managedRoot)
      const managedPrefix = isManaged
        ? path.relative(managedRoot, pluginDir).split(path.sep).join("/")
        : ""
      return {
        ownership: isManaged ? "managed" : "local",
        manageable: Boolean(pluginFileExists && pluginDirExists && !isManaged),
        canOpenFolder: Boolean(pluginFileExists && pluginDirExists),
        pluginRoot,
        managedRoot,
        pluginFilePath,
        pluginDir,
        relativeDir,
        relativeFile,
        localLabel: relativeDir ? `plugin/${relativeDir}` : "plugin",
        managedPrefix,
      }
    }
    const collectPluginApps = async (boundAppName = "") => {
      const apps = []
      try {
        const appList = await this.kernel.api.listApps()
        for (const app of appList) {
          if (boundAppName && app.name !== boundAppName) {
            continue
          }
          const absolutePath = app.workspace_path || this.kernel.path("api", app.name)
          let displayPath = absolutePath
          if (this.kernel.homedir && absolutePath.startsWith(this.kernel.homedir)) {
            const relative = path.relative(this.kernel.homedir, absolutePath)
            if (!relative || relative === "." || relative === "") {
              displayPath = "~"
            } else if (!relative.startsWith("..")) {
              const normalized = relative.split(path.sep).join("/")
              displayPath = `~/${normalized}`
            }
          }
          apps.push({
            name: app.name,
            title: app.title || app.name,
            description: app.description || "",
            icon: app.icon || "/pinokio-black.png",
            cwd: absolutePath,
            displayPath
          })
        }
      } catch (enumerationError) {
        console.warn("Failed to enumerate api apps for plugin modal", enumerationError)
      }

      apps.sort((a, b) => {
        const at = (a.title || a.name || "").toLowerCase()
        const bt = (b.title || b.name || "").toLowerCase()
        if (at < bt) return -1
        if (at > bt) return 1
        return (a.name || "").localeCompare(b.name || "")
      })
      return apps
    }
    const buildPluginShareState = async (plugin) => {
      const localState = await resolvePluginLocalState(plugin)
      if (localState.ownership === "bundled") {
        return {
          ownership: "bundled",
          manageable: false,
          canOpenFolder: false,
          dir: "",
          localLabel: "",
          remoteUrl: "",
          remoteWebUrl: "",
          githubConnected: false,
          gitInitialized: false,
          hasCommit: false,
          changeCount: 0,
          changes: [],
          branch: "HEAD",
          commitUrl: "",
          createUrl: "",
          pushUrl: "",
        }
      }

      if (localState.ownership === "system") {
        return {
          ownership: "system",
          manageable: false,
          canOpenFolder: false,
          dir: "",
          localLabel: localState.localLabel,
          remoteUrl: "",
          remoteWebUrl: "",
          githubConnected: false,
          gitInitialized: false,
          hasCommit: false,
          changeCount: 0,
          changes: [],
          branch: "HEAD",
          commitUrl: "",
          createUrl: "",
          pushUrl: "",
        }
      }

      if (localState.ownership === "managed") {
        let changes = []
        try {
          const headStatus = await this.getRepoHeadStatusByDir(localState.managedRoot)
          const allChanges = Array.isArray(headStatus && headStatus.changes) ? headStatus.changes : []
          const managedPrefix = typeof localState.managedPrefix === "string" ? localState.managedPrefix.trim() : ""
          changes = allChanges
            .filter((change) => {
              const file = change && typeof change.file === "string" ? change.file : ""
              if (!managedPrefix) {
                return true
              }
              return file === managedPrefix || file.startsWith(`${managedPrefix}/`)
            })
            .map((change) => {
              const file = change && typeof change.file === "string" ? change.file : ""
              if (!managedPrefix || !file) {
                return change
              }
              const relativeFile = file === managedPrefix
                ? path.posix.basename(managedPrefix)
                : file.slice(managedPrefix.length + 1)
              return {
                ...change,
                file: relativeFile || file
              }
            })
        } catch (_) {
        }
        return {
          ownership: "managed",
          manageable: false,
          canOpenFolder: Boolean(localState.canOpenFolder),
          dir: localState.pluginDir,
          localLabel: localState.localLabel,
          relativeDir: localState.relativeDir,
          relativeFile: localState.relativeFile,
          remoteUrl: "",
          remoteWebUrl: "",
          githubConnected: false,
          gitInitialized: false,
          hasCommit: false,
          changeCount: changes.length,
          changes,
          branch: "HEAD",
          commitUrl: "",
          createUrl: "",
          pushUrl: "",
        }
      }

      let gitInfo = await this.getGitByDir("HEAD", localState.pluginDir).catch(() => ({
        connected: false,
        gitDirExists: false,
        hasHead: false,
        remote: null,
        remotes: [],
        branch: "HEAD",
      }))
      let changes = []
      try {
        const headStatus = await this.getRepoHeadStatusByDir(localState.pluginDir)
        changes = Array.isArray(headStatus && headStatus.changes) ? headStatus.changes : []
        if (!gitInfo.gitDirExists && headStatus && typeof headStatus.gitDirExists === "boolean") {
          gitInfo.gitDirExists = headStatus.gitDirExists
        }
        if (!gitInfo.hasHead && headStatus && typeof headStatus.hasHead === "boolean") {
          gitInfo.hasHead = headStatus.hasHead
        }
      } catch (_) {
      }

      const remoteUrl = typeof gitInfo.remote === "string" && gitInfo.remote.trim()
        ? gitInfo.remote.trim()
        : ""
      const branch = typeof gitInfo.branch === "string" && gitInfo.branch.trim() ? gitInfo.branch.trim() : "HEAD"
      const hasRemoteRepo = Boolean(remoteUrl)
      const remoteSyncState = hasRemoteRepo && Boolean(gitInfo && gitInfo.hasHead)
        ? await detectRemoteSyncState({ dir: localState.pluginDir, branch, remoteUrl })
        : { hasPublished: false, aheadCount: 0 }
      const hasPublished = Boolean(remoteSyncState && remoteSyncState.hasPublished)
      const aheadCount = Number.isFinite(Number(remoteSyncState && remoteSyncState.aheadCount))
        ? Number(remoteSyncState.aheadCount)
        : 0

      return {
        ownership: "local",
        manageable: true,
        canOpenFolder: Boolean(localState.canOpenFolder),
        dir: localState.pluginDir,
        localLabel: localState.localLabel,
        relativeDir: localState.relativeDir,
        relativeFile: localState.relativeFile,
        remoteUrl,
        remoteWebUrl: buildGithubRemoteWebUrl(remoteUrl),
        hasRemoteRepo,
        hasPublished,
        aheadCount,
        githubConnected: Boolean(gitInfo && gitInfo.connected),
        gitInitialized: Boolean(gitInfo && gitInfo.gitDirExists),
        hasCommit: Boolean(gitInfo && gitInfo.hasHead),
        changeCount: changes.length,
        changes,
        branch,
        commitUrl: `/run/scripts/git/commit.json?cwd=${encodeURIComponent(localState.pluginDir)}`,
        createUrl: `/run/scripts/git/create.json?cwd=${encodeURIComponent(localState.pluginDir)}`,
        pushUrl: `/run/scripts/git/push.json?cwd=${encodeURIComponent(localState.pluginDir)}`,
      }
    }
    const buildPluginPresentationState = (plugin, shareState) => {
      const changes = Array.isArray(shareState && shareState.changes) ? shareState.changes : []
      const ownership = shareState && typeof shareState.ownership === "string"
        ? shareState.ownership
        : "bundled"
      const remoteCandidate = shareState && (shareState.remoteWebUrl || shareState.remoteUrl)
        ? (shareState.remoteWebUrl || shareState.remoteUrl)
        : ""
      const remoteLabel = summarizeTaskRemoteLabel(remoteCandidate)
      const badges = []
      if (ownership === "local") {
        badges.push({
          label: "Local plugin",
          tone: "accent"
        })
      } else if (ownership === "system") {
        badges.push({
          label: "Built-in plugin",
          tone: "neutral"
        })
      } else if (ownership === "managed") {
        badges.push({
          label: "Managed by Pinokio",
          tone: "neutral"
        })
      } else {
        badges.push({
          label: "Bundled plugin",
          tone: "neutral"
        })
      }
      badges.push({
        label: plugin && plugin.category === "ide" ? "Desktop plugin" : "Terminal plugin",
        tone: "neutral"
      })
      if (plugin && plugin.installed === true) {
        badges.push({
          label: "Installed",
          tone: "accent"
        })
      } else if (plugin && plugin.installed === false) {
        badges.push({
          label: "Not installed",
          tone: "warning"
        })
      }
      if (remoteLabel) {
        badges.push({
          label: "Remote linked",
          tone: "neutral"
        })
      }
      if (shareState && shareState.gitInitialized) {
        badges.push({
          label: "Version tracked",
          tone: "neutral"
        })
      }
      if (changes.length > 0) {
        badges.push({
          label: "Modified locally",
          tone: "warning"
        })
      }
      let sourceLabel = "Plugin source"
      let sourceValue = plugin && plugin.pluginPath ? plugin.pluginPath.replace(/^\//, "") : "Plugin menu item"
      let statusValue = "Not managed in local plugin workspace"
      let githubPanelTitle = "Bundled plugin"
      let githubPanelCopy = "This plugin is available in Pinokio, but its source is not managed inside your local <code>plugin</code> workspace yet."
      let localChangesCopy = "Review the modified plugin files before you commit or publish."
      if (ownership === "local") {
        sourceLabel = "Local folder"
        sourceValue = shareState.localLabel
        statusValue = changes.length > 0
          ? pluralizeTaskFiles(changes.length)
          : (shareState.gitInitialized ? "No local changes" : "Not version tracked yet")
        githubPanelTitle = "GitHub"
        githubPanelCopy = ""
      } else if (ownership === "managed") {
        sourceLabel = "Managed folder"
        sourceValue = shareState.localLabel
        statusValue = changes.length > 0 ? pluralizeTaskFiles(changes.length) : "Updated with Pinokio"
        githubPanelTitle = "Managed by Pinokio"
        githubPanelCopy = "This plugin lives inside Pinokio-managed source. Open the folder if you need to inspect it, but don&apos;t treat it as your own publishable repo."
        localChangesCopy = "These edits live inside Pinokio-managed source and may be overwritten by future Pinokio updates."
      } else if (ownership === "system") {
        sourceLabel = "System plugin"
        sourceValue = shareState.localLabel || sourceValue
        statusValue = "Read-only"
        githubPanelTitle = "Built in to Pinokio"
        githubPanelCopy = "This plugin ships with Pinokio and is not editable from the local plugin workspace."
      }
      const changePreview = changes.slice(0, 6).map((change) => ({
        file: change && change.file ? change.file : "",
        status: change && change.status ? change.status : "changed"
      })).filter((change) => change.file)
      return {
        badges,
        sourceLabel,
        sourceValue,
        statusLabel: "Status",
        statusValue,
        hasChanges: changes.length > 0,
        changePreview,
        extraChangeCount: Math.max(changes.length - changePreview.length, 0),
        canManageSource: ownership === "local",
        showSidebar: ownership !== "system",
        canOpenFolder: Boolean(shareState && shareState.canOpenFolder && shareState.dir),
        openFolderPath: shareState && shareState.canOpenFolder ? shareState.dir : "",
        isManagedSource: ownership === "managed",
        githubPanelTitle,
        githubPanelCopy,
        localChangesCopy,
        remoteLabel,
        launchSummary: plugin && plugin.category === "ide" ? "Launches externally" : "Launches inside Pinokio",
      }
    }
    this.app.get("/plugins", ex(async (req, res) => {
      const requestedPath = typeof req.query.path === "string" ? req.query.path.trim() : ""
      if (requestedPath) {
        res.redirect(`/plugin?path=${encodeURIComponent(requestedPath)}`)
        return
      }
      const plugins = await loadSerializedPlugins()
      const pluginCategories = buildPluginCategories(plugins)
      const sidebarContext = await buildPluginSidebarContext(req)
      res.render("plugins", {
        ...sidebarContext,
        plugins,
        pluginCategories,
      })
    }))
    this.app.get("/plugin", ex(async (req, res) => {
      const requestedPath = typeof req.query.path === "string" ? req.query.path.trim() : ""
      const requestedCwd = typeof req.query.cwd === "string" ? req.query.cwd.trim() : ""
      if (!requestedPath) {
        res.redirect("/plugins")
        return
      }
      let plugins = null
      const loadPluginsOnce = async () => {
        if (!plugins) {
          plugins = await loadSerializedPlugins()
        }
        return plugins
      }
      let plugin = null
      if (PluginSources.systemPluginPathForLocalPath(requestedPath)) {
        plugin = findPluginByPath(await loadPluginsOnce(), requestedPath)
      }
      if (!plugin) {
        const validation = await contentValidation.validatePluginByPath(requestedPath)
        if (!validation.valid) {
          await this.renderInvalidContentPage(req, res, validation, {
            sidebarSelected: "plugins",
            backHref: "/plugins",
            backLabel: "Back to Plugins",
          })
          return
        }
        plugin = findPluginByPath(await loadPluginsOnce(), requestedPath) || buildSerializedPluginFromValidation(validation)
      }
      if (!plugin) {
        res.status(404).send("Plugin not found.")
        return
      }
      if (plugin.hasInstalledCheck) {
        const validation = await contentValidation.validatePluginByPath(plugin.pluginPath)
        const config = validation.valid && validation.context ? validation.context.config : null
        plugin.installed = config ? await evaluatePluginInstalled(config) : null
      }
      const [apps, shareState, sidebarContext] = await Promise.all([
        collectPluginApps(),
        buildPluginShareState(plugin),
        buildPluginSidebarContext(req)
      ])
      const pluginUi = buildPluginPresentationState(plugin, shareState)
      res.render("plugin_detail", {
        ...sidebarContext,
        plugin,
        pluginUi,
        pluginCwd: requestedCwd,
        shareState,
        apps,
      })
    }))
    this.app.get("/plugin/share/state", ex(async (req, res) => {
      const requestedPath = typeof req.query.path === "string" ? req.query.path.trim() : ""
      if (!requestedPath) {
        res.status(400).json({
          ok: false,
          error: "Plugin path is required."
        })
        return
      }
      const plugins = await loadSerializedPlugins()
      const plugin = findPluginByPath(plugins, requestedPath)
      if (!plugin) {
        res.status(404).json({
          ok: false,
          error: "Plugin not found."
        })
        return
      }
      const shareState = await buildPluginShareState(plugin)
      res.json({
        ok: true,
        plugin: {
          title: plugin.title,
          description: plugin.description || "",
          pluginPath: plugin.pluginPath,
          category: plugin.category
        },
        share: shareState
      })
    }))
    this.app.post("/plugin/delete", ex(async (req, res) => {
      const requestedPath = typeof req.body.path === "string" ? req.body.path.trim() : ""
      if (!requestedPath) {
        res.status(400).json({
          ok: false,
          error: "Plugin path is required."
        })
        return
      }
      try {
        const plugins = await loadSerializedPlugins()
        let plugin = findPluginByPath(plugins, requestedPath)
        if (!plugin) {
          const validation = await contentValidation.validatePluginByPath(requestedPath)
          if (!validation.valid) {
            res.status(404).json({
              ok: false,
              error: validation.message || "Plugin not found."
            })
            return
          }
          plugin = buildSerializedPluginFromValidation(validation)
        }
        if (!plugin) {
          res.status(404).json({
            ok: false,
            error: "Plugin not found."
          })
          return
        }

        const target = await deletePluginFolder({ kernel: this.kernel, plugin })
        res.set("Cache-Control", "no-store")
        res.json({
          ok: true,
          redirect: "/plugins",
          deleted: {
            pluginPath: target.pluginPath,
            localLabel: target.localLabel,
          }
        })
      } catch (error) {
        res.status(error && error.status ? error.status : 500).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to delete plugin."
        })
      }
    }))
    this.app.get("/api/plugin/menu", ex(async (req, res) => {
      try {
        const workspacePath = resolveProjectShellWorkspace(req.query.workspace)
        const pluginMenu = await loadSerializedPlugins()
        const projectShell = await serializeProjectShellMenu(workspacePath)
        res.set("Cache-Control", "no-store")
        res.json({ menu: pluginMenu, projectShell })
      } catch (error) {
        console.warn('Failed to load plugin menu for create launcher modal', error)
        res.json({ menu: [] })
      }
    }))
    this.app.get("/api/plugin/install-state", ex(async (req, res) => {
      const requestedPath = typeof req.query.path === "string" ? req.query.path.trim() : ""
      if (!requestedPath) {
        res.status(400).json({
          ok: false,
          error: "Plugin path is required."
        })
        return
      }
      const validation = await contentValidation.validatePluginByPath(requestedPath)
      if (!validation.valid) {
        res.status(404).json({
          ok: false,
          error: validation.message || "Plugin not found."
        })
        return
      }
      const context = validation.context && typeof validation.context === "object" ? validation.context : {}
      const config = context.config && typeof context.config === "object" ? context.config : {}
      const normalizedPluginPath = normalizePluginPath(context.pluginPath || requestedPath)
      const hasInstall = PluginSources.isAction(config.install)
      const hasInstalledCheck = PluginSources.isInstalledCheck(config.installed)
      const installed = hasInstalledCheck ? await evaluatePluginInstalled(config) : null
      res.set("Cache-Control", "no-store")
      res.json({
        ok: true,
        title: context.title || "Plugin",
        pluginPath: normalizedPluginPath,
        detailUrl: `/plugin?path=${encodeURIComponent(normalizedPluginPath)}`,
        hasInstall,
        hasInstalledCheck,
        installed,
      })
    }))
    const redirectSkills = (res, params = {}) => {
      const query = new URLSearchParams()
      if (params.notice) query.set("notice", params.notice)
      if (params.error) query.set("error", params.error)
      res.redirect(`/skills${query.toString() ? `?${query.toString()}` : ""}`)
    }
    const requireSkillsHome = (res) => {
      if (this.kernel && this.kernel.homedir) {
        return true
      }
      res.redirect("/home?mode=settings")
      return false
    }
    this.app.get("/skills", ex(async (req, res) => {
      if (!requireSkillsHome(res)) {
        return
      }
      const peerAccess = await this.composePeerAccessPayload()
      const list = this.getPeers()
      let skills = []
      let indexError = ""
      try {
        skills = await ManagedSkills.listManagedSkills(this.kernel)
      } catch (error) {
        indexError = error && error.message ? error.message : "Failed to read managed skills index."
      }
      res.render("skills", {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        theme: this.theme,
        agent: req.agent,
        list,
        skills,
        skillsRootPath: ManagedSkills.skillsRoot(this.kernel),
        indexPath: ManagedSkills.indexPath(this.kernel),
        publishRoots: ManagedSkills.publishRoots(),
        notice: typeof req.query.notice === "string" ? req.query.notice : "",
        error: typeof req.query.error === "string" ? req.query.error : "",
        indexError
      })
    }))
    this.app.post("/skills/install", ex(async (req, res) => {
      if (!requireSkillsHome(res)) {
        return
      }
      try {
        const skill = await ManagedSkills.installSkillFromGit(this.kernel, {
          ref: typeof req.body.ref === "string" ? req.body.ref : ""
        })
        redirectSkills(res, {
          notice: skill && skill.valid
            ? `Downloaded ${skill.label || skill.id}.`
            : `Downloaded ${skill ? skill.id : "skill"}, but it is invalid.`
        })
      } catch (error) {
        redirectSkills(res, {
          error: error && error.message ? error.message : "Failed to download skill."
        })
      }
    }))
    this.app.post("/skills/:id/toggle", ex(async (req, res) => {
      if (!requireSkillsHome(res)) {
        return
      }
      const id = typeof req.params.id === "string" ? req.params.id : ""
      const enabled = req.body.enabled === "1" || req.body.enabled === "true"
      try {
        const skill = await ManagedSkills.setSkillEnabled(this.kernel, id, enabled)
        redirectSkills(res, {
          notice: `${skill && skill.label ? skill.label : id} ${enabled ? "turned on" : "turned off"}.`
        })
      } catch (error) {
        redirectSkills(res, {
          error: error && error.message ? error.message : "Failed to update skill."
        })
      }
    }))
    this.app.post("/skills/:id/publish-name", ex(async (req, res) => {
      if (!requireSkillsHome(res)) {
        return
      }
      const id = typeof req.params.id === "string" ? req.params.id : ""
      try {
        const skill = await ManagedSkills.setSkillPublishName(this.kernel, id, req.body.publishName)
        redirectSkills(res, {
          notice: `${skill && skill.label ? skill.label : id} syncs as ${skill.publishName}.`
        })
      } catch (error) {
        redirectSkills(res, {
          error: error && error.message ? error.message : "Failed to update sync folder name."
        })
      }
    }))
    this.app.post("/skills/:id/remove", ex(async (req, res) => {
      if (!requireSkillsHome(res)) {
        return
      }
      const id = typeof req.params.id === "string" ? req.params.id : ""
      try {
        await ManagedSkills.removeSkill(this.kernel, id)
        redirectSkills(res, {
          notice: `${id} removed.`
        })
      } catch (error) {
        redirectSkills(res, {
          error: error && error.message ? error.message : "Failed to remove skill."
        })
      }
    }))
    this.app.get("/api/tasks", ex(async (req, res) => {
      const query = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : ""
      const targetFilter = typeof req.query.target === "string"
        ? req.query.target.trim()
        : (typeof req.query.path === "string" ? req.query.path.trim() : "")
      const items = await taskPackages.listInstalledTasks()
      let taskLinkRegistry = null
      try {
        taskLinkRegistry = await taskWorkspaceLinks.readRegistry()
      } catch (_) {
      }
      const enrichedItems = items.map((item) => {
        const taskEntry = taskLinkRegistry && taskLinkRegistry.tasks && item && item.id
          ? taskLinkRegistry.tasks[item.id]
          : null
        const mostRecentWorkspace = taskEntry && Array.isArray(taskEntry.workspaces) && taskEntry.workspaces.length > 0
          ? taskEntry.workspaces[0]
          : null
        const lastUsedAt = mostRecentWorkspace && typeof mostRecentWorkspace.last_used_at === "string"
          ? mostRecentWorkspace.last_used_at
          : (mostRecentWorkspace && typeof mostRecentWorkspace.created_at === "string"
            ? mostRecentWorkspace.created_at
            : "")
        return {
          ...item,
          target: item && typeof item.target === "string" && item.target.trim()
            ? item.target.trim()
            : "workspaces",
          last_used_at: lastUsedAt
        }
      })
      const filteredItems = enrichedItems.filter((item) => {
        if (targetFilter && item.target !== targetFilter) {
          return false
        }
        if (!query) {
          return true
        }
        const haystack = [
          item.id,
          item.title,
          item.description,
          item.path,
          item.target,
          item.ref || "",
          ...(Array.isArray(item.inputs)
            ? item.inputs.flatMap((input) => [input && input.name ? input.name : "", input && input.label ? input.label : ""])
            : [])
        ].join(" ").toLowerCase()
        return haystack.includes(query)
      }).sort((a, b) => {
        const aLastUsed = Date.parse(a && a.last_used_at ? a.last_used_at : "")
        const bLastUsed = Date.parse(b && b.last_used_at ? b.last_used_at : "")
        const aHasRecent = Number.isFinite(aLastUsed)
        const bHasRecent = Number.isFinite(bLastUsed)
        if (aHasRecent && bHasRecent && aLastUsed !== bLastUsed) {
          return bLastUsed - aLastUsed
        }
        if (aHasRecent !== bHasRecent) {
          return aHasRecent ? -1 : 1
        }
        const aTitle = String(a && (a.title || a.id) ? (a.title || a.id) : "").toLowerCase()
        const bTitle = String(b && (b.title || b.id) ? (b.title || b.id) : "").toLowerCase()
        if (aTitle < bTitle) return -1
        if (aTitle > bTitle) return 1
        return String(a && a.id ? a.id : "").localeCompare(String(b && b.id ? b.id : ""))
      })
      res.json({
        items: filteredItems
      })
    }))
    this.app.get("/api/tasks/:id/workspaces", ex(async (req, res) => {
      const taskId = typeof req.params.id === "string" ? req.params.id.trim() : ""
      if (!taskPackages.normalizeTaskId(taskId)) {
        res.status(400).json({
          error: "Invalid task id."
        })
        return
      }
      const task = await taskPackages.resolveTaskPackage({ id: taskId })
      if (!task) {
        res.status(404).json({
          error: "Task not found."
        })
        return
      }
      if (!usesWorkspaceTaskTarget(task.config)) {
        res.status(400).json({
          error: "Only workspace tasks can list linked workspaces."
        })
        return
      }
      const links = await taskWorkspaceLinks.listTaskWorkspaces(task.id, {
        root: getTaskLaunchTarget(task.config),
        pruneMissing: true
      })
      const items = links.workspaces.map((workspace) => {
        const ref = workspace && workspace.ref ? workspace.ref : ""
        const refParts = ref.split("/")
        const root = refParts.shift() || ""
        const relative = refParts.join("/")
        return {
          ref,
          root,
          name: relative ? path.posix.basename(relative) : ref,
          relative,
          created_at: workspace && workspace.created_at ? workspace.created_at : "",
          last_used_at: workspace && workspace.last_used_at ? workspace.last_used_at : "",
          is_last_used: Boolean(ref && ref === links.lastUsedRef)
        }
      })
      res.json({
        task: {
          id: task.id,
          title: task.config.title,
          path: task.config.path,
          target: getTaskLaunchTarget(task.config)
        },
        last_used_ref: links.lastUsedRef || "",
        items
      })
    }))
    this.app.get("/terminals", (req, res) => {
      res.redirect(301, "/home?mode=terminals")
    })
    this.app.get("/screenshots", ex(async (req, res) => {
      const peerAccess = await this.composePeerAccessPayload()
      let list = this.getPeers()
      res.render("screenshots", {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        version: this.version,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        list,
      })
    }))
    this.app.get("/logs", ex(async (req, res) => {
      const peerAccess = await this.composePeerAccessPayload()
      const list = this.getPeers()
      const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
      const embedded = req.query.embed === '1' || req.query.embed === 'true'
      const requestedView = typeof req.query.view === 'string' ? req.query.view.trim().toLowerCase() : ''
      const initialView = workspace && requestedView !== 'raw' ? 'latest' : 'raw'
      let context
      const downloadUrl = workspace ? `/pinokio/logs.zip?workspace=${encodeURIComponent(workspace)}` : '/pinokio/logs.zip'
      const reportUrl = workspace ? `/apps/logs/${encodeURIComponent(workspace)}/report` : ''
      const draftUrl = workspace ? `/apps/logs/${encodeURIComponent(workspace)}/drafts` : ''
      try {
        context = await this.resolveLogsRoot({ workspace })
      } catch (error) {
        res.status(404).render("logs", {
          current_host: this.kernel.peer.host,
          ...peerAccess,
          portal: this.portal,
          logo: this.logo,
          theme: this.theme,
          agent: req.agent,
          list,
          logsRootDisplay: '',
          logsWorkspace: workspace || null,
          logsTitle: workspace || null,
          logsError: error && error.message ? error.message : 'Workspace not found',
          logsDownloadUrl: downloadUrl,
          logsReportUrl: reportUrl,
          logsDraftUrl: draftUrl,
          logsEmbedded: embedded,
          logsInitialView: initialView,
          logsWorkspaceCwd: '',
        })
        return
      }
      if (!workspace) {
        await logRedaction.writeCurrentLogSnapshot(this.kernel, this.version)
      }
      res.render("logs", {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        list,
        logsRootDisplay: context.displayPath,
        logsWorkspace: workspace || null,
        logsTitle: context.title,
        logsError: null,
        logsDownloadUrl: downloadUrl,
        logsReportUrl: reportUrl,
        logsDraftUrl: draftUrl,
        logsEmbedded: embedded,
        logsInitialView: initialView,
        logsWorkspaceCwd: context.workspacePath || '',
      })
    }))
    this.app.get("/api/logs/tree", ex(async (req, res) => {
      const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
      let context
      try {
        context = await this.resolveLogsRoot({ workspace })
      } catch (error) {
        res.status(404).json({ error: error && error.message ? error.message : 'Workspace not found' })
        return
      }
      const logsRoot = context.logsRoot
      let descriptor
      try {
        descriptor = this.resolveLogsAbsolutePath(logsRoot, req.query.path || '')
      } catch (_) {
        res.status(400).json({ error: "Invalid path" })
        return
      }
      let stats
      try {
        stats = await fs.promises.stat(descriptor.absolutePath)
      } catch (error) {
        res.status(404).json({ error: "Path not found" })
        return
      }
      if (!stats.isDirectory()) {
        res.status(400).json({ error: "Path is not a directory" })
        return
      }
      let dirents
      try {
        dirents = await fs.promises.readdir(descriptor.absolutePath, { withFileTypes: true })
      } catch (error) {
        res.status(500).json({ error: "Failed to read directory", detail: error.message })
        return
      }
      const entries = []
      for (const dirent of dirents) {
        if (dirent.name === '.' || dirent.name === '..') {
          continue
        }
        const entryPath = path.join(descriptor.absolutePath, dirent.name)
        let entryStats
        try {
          entryStats = await fs.promises.stat(entryPath)
        } catch (error) {
          continue
        }
        const relativePath = path.relative(logsRoot, entryPath)
        entries.push({
          name: dirent.name,
          path: this.formatLogsRelativePath(relativePath),
          type: entryStats.isDirectory() ? "directory" : "file",
          size: entryStats.isDirectory() ? null : entryStats.size,
          modified: entryStats.mtime
        })
      }
      entries.sort((a, b) => {
        if (a.type === b.type) {
          return a.name.localeCompare(b.name)
        }
        return a.type === "directory" ? -1 : 1
      })
      res.set("Cache-Control", "no-store")
      res.json({
        path: this.formatLogsRelativePath(descriptor.relativePath),
        entries
      })
    }))
    this.app.get("/pinokio/privacy-filter/status", ex(async (req, res) => {
      const payload = await privacyFilterCache.status(this.kernel, {
        dtype: req.query.dtype
      })
      res.set("Cache-Control", "no-store")
      res.json(payload)
    }))
    this.app.post("/pinokio/privacy-filter/ensure", ex(async (req, res) => {
      if (!privacyFilterCache.isInstallRequestAllowed(req)) {
        res.status(403).json({ error: "Privacy filter cache install requires a same-origin request" })
        return
      }
      const payload = await privacyFilterCache.ensure(this.kernel, {
        dtype: req.query.dtype
      })
      res.set("Cache-Control", "no-store")
      res.json(payload)
    }))
    this.app.get("/pinokio/logs/file", ex(logRedaction.createTopLevelLogFileHandler(this)))
    this.app.get("/api/logs/stream", ex(async (req, res) => {
      const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
      let context
      try {
        context = await this.resolveLogsRoot({ workspace })
      } catch (error) {
        res.status(404).json({ error: error && error.message ? error.message : 'Workspace not found' })
        return
      }
      const logsRoot = context.logsRoot
      let descriptor
      try {
        descriptor = this.resolveLogsAbsolutePath(logsRoot, req.query.path || '')
      } catch (_) {
        res.status(400).json({ error: "Invalid path" })
        return
      }
      let stats
      try {
        stats = await fs.promises.stat(descriptor.absolutePath)
      } catch (error) {
        res.status(404).json({ error: "File not found" })
        return
      }
      if (!stats.isFile()) {
        res.status(400).json({ error: "Path is not a file" })
        return
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive"
      })
      if (res.flushHeaders) {
        res.flushHeaders()
      }
      if (req.socket && req.socket.setKeepAlive) {
        req.socket.setKeepAlive(true)
      }
      if (req.socket && req.socket.setNoDelay) {
        req.socket.setNoDelay(true)
      }

      const sendEvent = (eventName, payload) => {
        if (res.writableEnded) {
          return
        }
        res.write(`event: ${eventName}
`)
        res.write(`data: ${JSON.stringify(payload)}

`)
      }
      res.write(`retry: 2000

`)

      let watcher
      let keepAliveTimer
      let closed = false
      const cleanup = () => {
        if (closed) {
          return
        }
        closed = true
        if (keepAliveTimer) {
          clearInterval(keepAliveTimer)
        }
        if (watcher) {
          watcher.close()
        }
        if (!res.writableEnded) {
          res.end()
        }
      }

      req.on("close", cleanup)
      req.on("error", cleanup)

      keepAliveTimer = setInterval(() => {
        if (!res.writableEnded) {
          res.write(`: keep-alive ${Date.now()}

`)
        }
      }, LOG_STREAM_KEEPALIVE_MS)

      const streamRange = (start, end) => {
        return new Promise((resolve, reject) => {
          if (end <= start) {
            resolve()
            return
          }
          const reader = fs.createReadStream(descriptor.absolutePath, {
            encoding: "utf8",
            start,
            end: end - 1
          })
          reader.on("data", (chunk) => {
            sendEvent("chunk", { data: chunk })
          })
          reader.on("error", reject)
          reader.on("end", resolve)
        })
      }

      const initialStart = Math.max(0, stats.size - LOG_STREAM_INITIAL_BYTES)
      sendEvent("snapshot", {
        path: this.formatLogsRelativePath(descriptor.relativePath),
        size: stats.size,
        truncated: initialStart > 0
      })
      try {
        await streamRange(initialStart, stats.size)
      } catch (error) {
        sendEvent("server-error", { message: error.message || "Failed to read log file" })
        cleanup()
        return
      }
      let cursor = stats.size
      sendEvent("ready", { cursor })

      try {
        watcher = fs.watch(descriptor.absolutePath, async (eventType) => {
          if (eventType === "rename") {
            sendEvent("rotate", { message: "File rotated or removed" })
            cleanup()
            return
          }
          try {
            const nextStats = await fs.promises.stat(descriptor.absolutePath)
            if (nextStats.size < cursor) {
              cursor = 0
              sendEvent("reset", { reason: "truncate" })
            }
            if (nextStats.size > cursor) {
              await streamRange(cursor, nextStats.size)
              cursor = nextStats.size
            }
          } catch (error) {
            sendEvent("server-error", { message: error.message || "Streaming stopped" })
            cleanup()
          }
        })
      } catch (error) {
        sendEvent("server-error", { message: error.message || "Unable to watch file" })
        cleanup()
      }
    }))
    this.app.get("/columns", ex(async (req, res) => {
      const originSrc = req.query.origin || req.get('Referrer') || '/';
      const targetSrc = req.query.target || originSrc;
      res.render("columns", {
        theme: this.theme,
        agent: req.agent,
        originSrc,
        targetSrc,
        src: originSrc
      })
    }))
    this.app.get("/rows", ex(async (req, res) => {
      const originSrc = req.query.origin || req.get('Referrer') || '/';
      const targetSrc = req.query.target || originSrc;
      res.render("rows", {
        theme: this.theme,
        agent: req.agent,
        originSrc,
        targetSrc,
        src: originSrc
      })
    }))


    this.app.get("/container", ex(async (req, res) => {
      res.render("container", {
        theme: this.theme,
        agent: req.agent,
        src: req.query.url
      })
    }))

    this.app.get("/bookmarklet", ex(async (req, res) => {
      const protocol = (req.$source && req.$source.protocol) || req.protocol || 'http';
      const host = req.get('host') || `localhost:${this.port}`;
      const baseUrl = `${protocol}://${host}`;
      const targetBase = `${baseUrl}/create?prompt=`;
      const safeTargetBase = targetBase.replace(/'/g, "\\'");
      const bookmarkletHref = `javascript:(()=>{window.open('${safeTargetBase}'+encodeURIComponent(window.location.href),'_blank');})();`;

      res.render("bookmarklet", {
        theme: this.theme,
        agent: req.agent,
        baseUrl,
        targetBase,
        bookmarkletHref
      });
    }))

    const handleTaskShareStateRequest = ex(async (req, res) => {
      const requestedId = typeof req.query.id === "string" ? req.query.id.trim() : ""
      const requestedRef = typeof req.query.ref === "string" ? req.query.ref.trim() : ""
      if (!requestedId && !requestedRef) {
        res.status(400).json({
          ok: false,
          error: "Task id or ref is required."
        })
        return
      }
      const task = await taskPackages.resolveTaskPackage({
        id: requestedId,
        ref: requestedRef
      })
      if (!task) {
        res.status(404).json({
          ok: false,
          error: "Task not found."
        })
        return
      }
      const shareState = await buildTaskShareState(req, task)
      res.json({
        ok: true,
        task: {
          id: task.id,
          title: task.config.title,
          description: task.config.description || "",
          path: task.config.path,
          target: getTaskLaunchTarget(task.config),
          ref: shareState.remoteRef || ""
        },
        share: shareState
      })
    })
    this.app.get("/task/share/state", handleTaskShareStateRequest)

    //let home = this.kernel.homedir
    //let home = this.kernel.store.get("home")
    this.app.get("/launch", ex(async (req, res) => {
      // parse the url
      /*
      is it https://<name>.localhost ?
        - is <name> already installed?
          - yes: display
          - no: 404
      else: 404
      */
      let url = req.query.url
      let u = new URL(url)
      let host = u.host
      let env = await Environment.get(this.kernel.homedir, this.kernel)
      let autolaunch = false
      if (env && env.PINOKIO_ONDEMAND_AUTOLAUNCH === "1") {
        autolaunch = true
      }
      let chunks = host.split(".")
      if (chunks[chunks.length-1] === "localhost") {
        // if <...>.<kernel.peer.name>.localhost
        let nameChunks


        // if <app_name>.<host_name>.localhost
        // if <app_name>.localhost
        // otherwise => redirect

        console.log("Chunks", chunks)

        if (chunks.length >= 2) {

          let apipath = this.kernel.path("api")
          let files = await fs.promises.readdir(apipath, { withFileTypes: true })
          let folders = []
          for(let file of files) {
            let type = await Util.file_type(apipath, file)
            if (type.directory) {
              folders.push(file.name)
            } 
          }

          let matched = false
          for(let folder of folders) {
            let pattern1 = `${folder}.${this.kernel.peer.name}.localhost`
            let pattern2 = `${folder}.localhost`
            if (pattern1 === chunks.join(".")) {
              matched = true
              nameChunks = chunks.slice(0, -2)
              break
            } else if (pattern2 === chunks.join(".")) {
              matched = true
              nameChunks = chunks.slice(0, -1)
              break
            }
          }
          if (!matched) {
            let peer_names = Array.from(this.kernel.peer.peers).filter((host) => {
              return host !== this.kernel.peer.host
            }).map((host) => {
              return this.kernel.peer.info[host].name
            })

            // look for any matching peer names
            // if exists, redirect to that host
            for(let name of peer_names) {
              if (host.endsWith(`.${name}.localhost`)) {
                res.redirect(`https://pinokio.${name}.localhost/launch?url=${url}`)
                return
              }
            }
          }
        } else {
          nameChunks = chunks
        }
        if (nameChunks) {
          let name = nameChunks.join(".")
          let api_path = this.kernel.path("api", name)
          let exists = await this.exists(api_path)
          if (exists) {
            let meta = await this.kernel.api.meta(name)
            let launcher = await this.kernel.api.launcher(name)
            let pinokio = launcher.script
            let launchable = false
            if (pinokio && pinokio.menu && pinokio.menu.length > 0) {
              launchable = true
            }
            res.render("start", {
              url,
              launchable,
              autolaunch,
              logo: this.logo,
              theme: this.theme,
              agent: req.agent,
              name: meta.title,
              image: meta.icon,
              link: `/p/${name}?autolaunch=${autolaunch ? "1" : "0"}`,
            })
            return
          }
        }
      }
      res.render("start", {
        url,
        launchable: false,
        autolaunch,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        name: "Does not exist",
        image: "/pinokio-black.png",
        link: null
      })
    }))
    const terminalSessionHelpers = createTerminalSessionHelpers({
      kernel: this.kernel,
      fs,
      path,
      os,
      crypto
    })
    const launcherInstructionBootstrap = createLauncherInstructionBootstrap({
      kernel: this.kernel,
      fs,
      path,
      os
    })
    const {
      getTerminalStarterProviders,
      normalizeTerminalLaunchMode,
      buildTerminalStartCommand,
      getTerminalWorkspacesRoot,
      isValidTerminalWorkspaceName,
      listTerminalWorkspaceFolders,
      generateTerminalWorkspaceFolderName,
      ensureTerminalWorkspaceGitignoreEntries,
      readTerminalWorkspaceUpdatedAt,
      parseSessionTimestamp,
      listTerminalSkills,
      materializeTerminalSkillContext,
      forkGeminiSessionFile,
      buildTerminalSessions,
      getTerminalSessionDiscoverySnapshotVersion,
      coerceTerminalRegistryItems,
      readTerminalSessionRegistry,
      writeTerminalSessionRegistry,
      updateTerminalSessionRegistrySummary,
      upsertTerminalSessionRegistryEntry
	    } = terminalSessionHelpers
	    const {
	      bootstrapLauncherInstructionFiles,
	      writeLauncherPromptContextFiles
	    } = launcherInstructionBootstrap
    const initializeTerminalWorkspaceGitRepository = async (workspacePath) => {
      await git.init({
        fs,
        dir: workspacePath,
        defaultBranch: "main"
      })
      await ensureTerminalWorkspaceGitignoreEntries(workspacePath)
    }
    const initializeLauncherTargetGitRepository = async (workspacePath) => {
      await git.init({
        fs,
        dir: workspacePath,
        defaultBranch: "main"
      })
    }
    const resolveLauncherUploadCopyTarget = async (dir, filename) => {
      const safe = path.basename(filename || "file")
      const ext = path.extname(safe)
      const base = ext ? safe.slice(0, -ext.length) : safe
      let index = 0
      while (true) {
        const candidateName = index === 0 ? `${base}${ext}` : `${base}-${index}${ext}`
        const candidatePath = path.resolve(dir, candidateName)
        if (!candidatePath.startsWith(dir + path.sep)) {
          throw new Error("Invalid upload target")
        }
        try {
          await fs.promises.access(candidatePath, fs.constants.F_OK)
          index += 1
        } catch (_) {
          return candidatePath
        }
      }
    }
    const copyLauncherUploadsToDir = async (uploadToken, targetDir) => {
      const requestedUploadToken = typeof uploadToken === "string" ? uploadToken.trim().toLowerCase() : ""
      if (!requestedUploadToken) {
        return []
      }
      if (!/^[a-f0-9]{32}$/.test(requestedUploadToken)) {
        const error = new Error("Invalid upload token")
        error.status = 400
        throw error
      }
      const uploadDir = path.resolve(this.kernel.path("tmp", "create", requestedUploadToken))
      const uploadStat = await fs.promises.stat(uploadDir).catch(() => null)
      if (!uploadStat || !uploadStat.isDirectory()) {
        const error = new Error("Uploaded files not found. Please add files again.")
        error.status = 400
        throw error
      }
      const copied = []
      try {
        const uploadEntries = await fs.promises.readdir(uploadDir, { withFileTypes: true })
        for (let i = 0; i < uploadEntries.length; i++) {
          const entry = uploadEntries[i]
          if (!entry || !entry.isFile()) {
            continue
          }
          const sourceName = path.basename(entry.name || "")
          if (!sourceName) {
            continue
          }
          const sourcePath = path.resolve(uploadDir, sourceName)
          if (!sourcePath.startsWith(uploadDir + path.sep)) {
            continue
          }
          const targetPath = await resolveLauncherUploadCopyTarget(targetDir, sourceName)
          await fs.promises.copyFile(sourcePath, targetPath)
          copied.push(path.basename(targetPath))
        }
      } finally {
        await fs.promises.rm(uploadDir, { recursive: true, force: true }).catch(() => {})
      }
      return copied
    }
    const shellQuote = (value) => JSON.stringify(String(value))
    const createLauncherTargetFolder = async (rootDir, folderName, options = {}) => {
      if (!isValidTerminalWorkspaceName(folderName)) {
        const error = new Error("Invalid folder name.")
        error.status = 400
        throw error
      }
      const normalizedRoot = path.resolve(rootDir)
      await fs.promises.mkdir(normalizedRoot, { recursive: true })
      const targetPath = path.resolve(normalizedRoot, folderName)
      if (!isPathWithin(targetPath, normalizedRoot)) {
        const error = new Error("Invalid target path.")
        error.status = 400
        throw error
      }
      const alreadyExists = await fs.promises.access(targetPath, fs.constants.F_OK).then(() => true).catch(() => false)
      if (alreadyExists) {
        const error = new Error("Folder already exists.")
        error.status = 409
        throw error
      }
      const shouldCreateDirectory = options.createDirectory !== false
      if (shouldCreateDirectory) {
        await fs.promises.mkdir(targetPath, { recursive: false })
      }
      if (shouldCreateDirectory && options.initializeGit !== false) {
        try {
          await initializeLauncherTargetGitRepository(targetPath)
        } catch (error) {
          await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
          const nextError = new Error(error && error.message ? error.message : "Failed to initialize folder.")
          nextError.status = 500
          throw nextError
        }
      }
      return targetPath
    }
    const resolveUniversalLauncherPluginHref = PluginSources.resolveLauncherPluginHref
	    const persistLauncherPromptContext = async (targetPath, options = {}) => {
	      const prompt = typeof options.prompt === "string" ? options.prompt.trim() : ""
	      if (!prompt) {
	        return { ok: true, files: [] }
	      }
	      const includeSpec = options.includeSpec !== false
	      const includeRequest = options.includeRequest === true
	      return writeLauncherPromptContextFiles(targetPath, {
	        spec: includeSpec ? prompt : "",
	        request: includeRequest ? prompt : ""
	      })
	    }
	    const normalizeLauncherDownloadRef = (value) => {
      const rawValue = typeof value === "string" ? value.trim() : ""
      if (!rawValue) {
        return ""
      }
      return rawValue
    }
    const cloneLauncherRemoteRepo = async ({ rootDir, folderName, ref }) => {
      const normalizedRef = normalizeLauncherDownloadRef(ref)
      if (!normalizedRef) {
        const error = new Error("Git URL is required.")
        error.status = 400
        throw error
      }
      const targetPath = await createLauncherTargetFolder(rootDir, folderName, {
        createDirectory: false,
        initializeGit: false
      })
      try {
        await this.kernel.exec({
          message: [`git clone --depth 1 --single-branch ${shellQuote(normalizedRef)} ${shellQuote(targetPath)}`],
          path: path.resolve(rootDir),
          env: { ...NON_INTERACTIVE_GIT_ENV }
        }, () => {})
        let cloned = false
        try {
          const stat = await fs.promises.stat(targetPath)
          cloned = stat.isDirectory()
        } catch (_) {}
        if (!cloned) {
          const cloneError = new Error("Failed to clone repository.")
          cloneError.status = 500
          throw cloneError
        }
        return targetPath
      } catch (error) {
        await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
        const nextError = new Error(error && error.message ? error.message : "Failed to clone repository.")
        nextError.status = error && Number.isInteger(error.status) ? error.status : 500
        throw nextError
      }
    }
    const prepareLauncherDownload = async ({ intent, ref, name }) => {
      const normalizedIntent = typeof intent === "string" ? intent.trim().toLowerCase() : ""
      if (normalizedIntent !== "create_app" && normalizedIntent !== "create_plugin" && normalizedIntent !== "ask") {
        const error = new Error("Unsupported download target.")
        error.status = 400
        throw error
      }
      if (normalizedIntent === "ask") {
        const preparedTask = await taskPackages.prepareRemoteTaskPackageInstall({ ref })
        if (preparedTask.existing) {
          return {
            existing: true,
            url: buildTaskPath({ id: preparedTask.id })
          }
        }
        return {
          existing: false,
          clone: {
            message: `git clone --depth 1 --single-branch ${shellQuote(ref)} ${shellQuote(preparedTask.dir)}`,
            path: taskPackages.tasksRoot(),
            env: { ...NON_INTERACTIVE_GIT_ENV }
          },
          finalize: {
            intent: normalizedIntent,
            id: preparedTask.id,
            ref: preparedTask.ref
          }
        }
      }

      const folderName = typeof name === "string" ? name.trim() : ""
      const normalizedRef = normalizeLauncherDownloadRef(ref)
      if (!normalizedRef) {
        const error = new Error("Git URL is required.")
        error.status = 400
        throw error
      }
      if (!folderName) {
        const error = new Error("Folder name is required.")
        error.status = 400
        throw error
      }

      const rootDir = normalizedIntent === "create_plugin"
        ? path.resolve(this.kernel.path("plugin"))
        : path.resolve(this.kernel.path("api"))
      const targetPath = await createLauncherTargetFolder(rootDir, folderName, {
        createDirectory: false,
        initializeGit: false
      })
        return {
          existing: false,
          clone: {
          message: `git clone --depth 1 --single-branch ${shellQuote(normalizedRef)} ${shellQuote(targetPath)}`,
          path: path.resolve(rootDir),
          env: { ...NON_INTERACTIVE_GIT_ENV }
        },
        finalize: {
          intent: normalizedIntent,
          name: folderName
        }
      }
    }
    const finalizeLauncherDownload = async ({ intent, ref, name, id }) => {
      const normalizedIntent = typeof intent === "string" ? intent.trim().toLowerCase() : ""
      if (normalizedIntent === "ask") {
        const task = await taskPackages.finalizeRemoteTaskPackageInstall({ id, ref })
        return {
          url: buildTaskPath({ id: task.id })
        }
      }
      if (normalizedIntent !== "create_app" && normalizedIntent !== "create_plugin") {
        const error = new Error("Unsupported download target.")
        error.status = 400
        throw error
      }
      const folderName = typeof name === "string" ? name.trim() : ""
      if (!folderName) {
        const error = new Error("Folder name is required.")
        error.status = 400
        throw error
      }
      const rootDir = normalizedIntent === "create_plugin"
        ? path.resolve(this.kernel.path("plugin"))
        : path.resolve(this.kernel.path("api"))
      const targetPath = path.resolve(rootDir, folderName)
      let cloned = false
      try {
        const stat = await fs.promises.stat(targetPath)
        cloned = stat.isDirectory()
      } catch (_) {}
      if (!cloned) {
        const error = new Error("Failed to clone repository.")
        error.status = 500
        throw error
      }
      if (normalizedIntent === "create_app") {
        return {
          url: `/initialize/${encodeURIComponent(folderName)}`
        }
      }
      const relativePluginPath = `plugin/${folderName}`
      return {
        url: `/plugin?path=${encodeURIComponent(relativePluginPath)}&downloaded=1`
      }
    }
    const createUniversalLauncherSessionId = () => {
      if (typeof crypto.randomUUID === "function") {
        return crypto.randomUUID()
      }
      return [
        Date.now().toString(16),
        Math.random().toString(16).slice(2),
        Math.random().toString(16).slice(2)
      ].join("-")
    }
    const prepareUniversalLauncherTarget = async ({ type, name, prompt, tool, uploadToken }) => {
      const normalizedType = typeof type === "string" ? type.trim().toLowerCase() : ""
      if (normalizedType !== "ask" && normalizedType !== "create_plugin") {
        const error = new Error("Unsupported launcher type.")
        error.status = 400
        throw error
      }

      const pluginHref = resolveUniversalLauncherPluginHref(tool)
      let folderName = typeof name === "string" ? name.trim() : ""
      if (normalizedType === "ask" && !folderName) {
        folderName = await generateTerminalWorkspaceFolderName()
      }
      if (!folderName) {
        const error = new Error("Folder name is required.")
        error.status = 400
        throw error
      }

      const rootDir = normalizedType === "ask"
        ? path.resolve(getTerminalWorkspacesRoot())
        : path.resolve(this.kernel.path("plugin"))
      const targetPath = await createLauncherTargetFolder(rootDir, folderName)
      try {
        await copyLauncherUploadsToDir(uploadToken, targetPath)
      } catch (error) {
        await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
        throw error
      }
      try {
        await bootstrapLauncherInstructionFiles(targetPath)
      } catch (error) {
        await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
        throw error
      }
      try {
        await persistLauncherPromptContext(targetPath, {
          prompt,
          includeSpec: true,
          includeRequest: normalizedType === "ask"
        })
      } catch (error) {
        await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
        throw error
      }

      const params = new URLSearchParams()
      params.set("cwd", targetPath)
      params.set("chrome", "full")
      if (prompt) {
        params.set("prompt", prompt)
      }

      return {
        ok: true,
        type: normalizedType,
        name: folderName,
        cwd: targetPath,
        url: `${pluginHref}?${params.toString()}`
      }
    }
    const prepareUniversalCreateApp = async ({ name, prompt, tool, uploadToken }) => {
      const folderName = typeof name === "string" ? name.trim() : ""
      if (!folderName) {
        const error = new Error("Folder name is required.")
        error.status = 400
        throw error
      }
      if (!isValidTerminalWorkspaceName(folderName)) {
        const error = new Error("Invalid folder name.")
        error.status = 400
        throw error
      }
      const selectedTool = typeof tool === "string" ? tool.trim().replace(/^\/+|\/+$/g, "") : ""
      if (!selectedTool) {
        const error = new Error("A plugin must be selected.")
        error.status = 400
        throw error
      }
      const normalizedPrompt = typeof prompt === "string" ? prompt.trim() : ""
      const targetPath = path.resolve(this.kernel.path("api"), folderName)
      const alreadyExists = await fs.promises.access(targetPath, fs.constants.F_OK).then(() => true).catch(() => false)
      if (alreadyExists) {
        const error = new Error("Folder already exists.")
        error.status = 409
        throw error
      }
      const response = await this.kernel.proto.create({
        cwd: this.kernel.path("api"),
        params: {
          name: folderName,
          startType: "new",
          projectType: "default",
          aiPrompt: normalizedPrompt,
          tool: selectedTool,
          uploadToken: typeof uploadToken === "string" ? uploadToken.trim() : ""
        }
      }, () => {})
      if (!response || typeof response !== "object" || !response.success) {
        const error = new Error(response && response.error ? response.error : "Failed to create app.")
        error.status = 500
        throw error
      }
      return {
        ok: true,
        type: "create_app",
        name: folderName,
        cwd: path.resolve(this.kernel.path("api"), folderName),
        url: PluginSources.normalizeLauncherSuccessPlugin(response.success, selectedTool)
      }
    }
    const taskPackages = createTaskPackageService({
      kernel: this.kernel
    })
    const contentValidation = createContentValidationService({
      kernel: this.kernel
    })
    this.contentValidation = contentValidation
    const taskWorkspaceLinks = createTaskWorkspaceLinkService({
      kernel: this.kernel
    })
    const TASK_INPUT_NAME_PATTERN = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/
    const suggestTaskFolderName = async (rootDir, preferredName) => {
      const normalizedRoot = path.resolve(rootDir)
      const baseName = taskPackages.slugify(preferredName, "task")
      let attempt = 0
      while (attempt < 1000) {
        const suffix = attempt === 0 ? "" : `-${attempt + 1}`
        const candidate = `${baseName}${suffix}`
        const candidatePath = path.resolve(normalizedRoot, candidate)
        const exists = await fs.promises.access(candidatePath, fs.constants.F_OK).then(() => true).catch(() => false)
        if (!exists) {
          return candidate
        }
        attempt += 1
      }
      return `${baseName}-${Date.now()}`
    }
    const suggestTaskWorkspaceName = async (task) => {
      const baseName = taskPackages.slugify(
        task && task.config ? task.config.title : (task && task.id ? task.id : "task"),
        "task"
      )
      let links = { workspaces: [] }
      try {
        links = await taskWorkspaceLinks.listTaskWorkspaces(task && task.id ? task.id : "", {
          root: "workspaces",
          pruneMissing: true
        })
      } catch (_) {
      }
      const existingNames = new Set(
        (Array.isArray(links.workspaces) ? links.workspaces : [])
          .map((workspace) => {
            const ref = workspace && typeof workspace.ref === "string" ? workspace.ref.trim() : ""
            if (!ref) {
              return ""
            }
            const relative = ref.split("/").slice(1).join("/")
            return relative ? path.posix.basename(relative).toLowerCase() : ""
          })
          .filter(Boolean)
      )
      let attempt = 0
      while (attempt < 1000) {
        const suffix = attempt === 0 ? "" : `-${attempt + 1}`
        const maxBaseLength = Math.max(1, 80 - suffix.length)
        const candidateBase = baseName.slice(0, maxBaseLength) || "task"
        const candidate = `${candidateBase}${suffix}`
        if (!existingNames.has(candidate.toLowerCase())) {
          return candidate
        }
        attempt += 1
      }
      return `${baseName}-${Date.now()}`
    }
    const getTaskLaunchTarget = (taskConfig) => {
      const validatedTaskConfig = taskPackages.validateTaskConfig(taskConfig)
      return validatedTaskConfig.target
    }
    const usesWorkspaceTaskTarget = (taskConfig) => {
      return getTaskLaunchTarget(taskConfig) === "workspaces"
    }
    const getTaskLaunchRoot = (taskConfig) => {
      const launchTarget = getTaskLaunchTarget(taskConfig)
      if (launchTarget === "workspaces") {
        return path.resolve(getTerminalWorkspacesRoot())
      }
      return path.resolve(this.kernel.path(launchTarget))
    }
    const extractTaskInputValuesFromPayload = (payload) => {
      const legacyValues = taskPackages.extractInputValues(payload)
      if (Object.keys(legacyValues).length > 0) {
        return legacyValues
      }
      const inputSource = payload && typeof payload === "object" && payload.inputs && typeof payload.inputs === "object" && !Array.isArray(payload.inputs)
        ? payload.inputs
        : {}
      const values = {}
      Object.entries(inputSource).forEach(([key, value]) => {
        const name = typeof key === "string" ? key.trim() : ""
        if (!TASK_INPUT_NAME_PATTERN.test(name)) {
          return
        }
        if (Array.isArray(value)) {
          values[name] = value.length > 0 ? String(value[0] || "") : ""
        } else if (value != null) {
          values[name] = String(value)
        } else {
          values[name] = ""
        }
      })
      return values
    }
    const filterFilledTaskInputValues = (values) => {
      const source = values && typeof values === "object" ? values : {}
      const nextValues = {}
      Object.entries(source).forEach(([name, value]) => {
        if (!name || value == null) {
          return
        }
        const normalizedValue = String(value)
        if (!normalizedValue.trim()) {
          return
        }
        nextValues[name] = normalizedValue
      })
      return nextValues
    }
    const buildTaskPath = ({ id, ref, tool, folderName, inputValues } = {}) => {
      const params = new URLSearchParams()
      if (typeof id === "string" && id.trim()) {
        params.set("id", id.trim())
      } else if (typeof ref === "string" && ref.trim()) {
        params.set("ref", ref.trim())
      }
      if (typeof tool === "string" && tool.trim()) {
        params.set("tool", tool.trim())
      }
      if (typeof folderName === "string" && folderName.trim()) {
        params.set("folderName", folderName.trim())
      }
      if (inputValues && typeof inputValues === "object") {
        Object.entries(inputValues).forEach(([name, value]) => {
          if (!name || value == null || value === "") {
            return
          }
          params.set(`input.${name}`, String(value))
        })
      }
      const query = params.toString()
      return query ? `/task?${query}` : "/task"
    }
    const parseTaskBuilderInputs = (value) => {
      if (typeof value !== "string" || !value.trim()) {
        return []
      }
      const nextInputs = JSON.parse(value)
      return Array.isArray(nextInputs) ? nextInputs : []
    }
    const normalizeTaskBuilderSourceWorkspace = (value) => {
      const raw = typeof value === "string" ? value.trim() : ""
      if (!raw) {
        return {
          cwd: "",
          label: ""
        }
      }
      const workspacesRoot = path.resolve(this.kernel.path("workspaces"))
      const normalizedPath = path.resolve(raw)
      const relative = path.relative(workspacesRoot, normalizedPath)
      if (!relative || relative === "." || relative.startsWith("..") || path.isAbsolute(relative)) {
        return {
          cwd: "",
          label: ""
        }
      }
      return {
        cwd: normalizedPath,
        label: path.basename(normalizedPath) || relative.split(path.sep).pop() || "workspace"
      }
    }
    const buildTaskBuilderDefaults = (body, inputs, options = {}) => {
      const sourceWorkspace = options.sourceWorkspace && typeof options.sourceWorkspace === "object"
        ? options.sourceWorkspace
        : normalizeTaskBuilderSourceWorkspace(body?.sourceWorkspaceCwd)
      return {
        title: typeof body?.title === "string" ? body.title : "",
        description: typeof body?.description === "string" ? body.description : "",
        path: "tasks",
        target: typeof body?.target === "string" && body.target.trim()
          ? body.target.trim()
          : "workspaces",
        template: typeof body?.template === "string" ? body.template : "",
        inputs: Array.isArray(inputs) ? inputs : [],
        sourceWorkspaceCwd: sourceWorkspace.cwd || "",
        sourceWorkspaceLabel: sourceWorkspace.label || "",
        rememberCurrentWorkspace: body?.rememberCurrentWorkspace === "1" || body?.rememberCurrentWorkspace === "on" || body?.rememberCurrentWorkspace === true,
        lockTargetSelection: body?.lockTargetSelection === "1" || body?.lockTargetSelection === "on" || body?.lockTargetSelection === true
      }
    }
    const summarizeTaskRemoteLabel = (value) => {
      const raw = typeof value === "string" ? value.trim() : ""
      if (!raw) {
        return ""
      }
      const githubWebMatch = raw.match(/^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/i)
      if (githubWebMatch && githubWebMatch[1]) {
        return githubWebMatch[1]
      }
      const githubSshMatch = raw.match(/^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?$/i)
      if (githubSshMatch && githubSshMatch[1]) {
        return githubSshMatch[1]
      }
      const githubSshUrlMatch = raw.match(/^ssh:\/\/git@github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/i)
      if (githubSshUrlMatch && githubSshUrlMatch[1]) {
        return githubSshUrlMatch[1]
      }
      return raw.replace(/^https?:\/\//i, "").replace(/\.git$/i, "")
    }
    const pluralizeTaskFiles = (count) => {
      const value = Number.isFinite(Number(count)) ? Number(count) : 0
      return `${value} changed file${value === 1 ? "" : "s"}`
    }
    const buildTaskPresentationState = (task, shareState) => {
      const changes = Array.isArray(shareState && shareState.changes) ? shareState.changes : []
      const remoteCandidate = (shareState && (shareState.remoteWebUrl || shareState.remoteRef || shareState.remoteUrl)) || task.ref || ""
      const remoteLabel = summarizeTaskRemoteLabel(remoteCandidate)
      const relativeTaskDir = path.relative(taskPackages.tasksRoot(), task.dir) || task.id
      const taskTitle = task && task.config && task.config.title
        ? task.config.title
        : (task && task.title ? task.title : task.id)
      const badges = []
      badges.push({
        label: remoteLabel ? "Remote linked" : "Local",
        tone: remoteLabel ? "accent" : "neutral"
      })
      if (shareState && shareState.gitInitialized) {
        badges.push({
          label: "Version tracked",
          tone: "neutral"
        })
      }
      if (changes.length > 0) {
        badges.push({
          label: "Modified locally",
          tone: "warning"
        })
      }
      const statusCopy = changes.length > 0
        ? `${pluralizeTaskFiles(changes.length)}`
        : (shareState && shareState.gitInitialized)
          ? "No local changes"
          : "Not version tracked yet"
      const changePreview = changes.slice(0, 6).map((change) => ({
        file: change && change.file ? change.file : "",
        status: change && change.status ? change.status : "changed"
      })).filter((change) => change.file)
      const deleteConfirm = changes.length > 0
        ? `Delete "${taskTitle}" from your library? ${pluralizeTaskFiles(changes.length)} will be lost. This removes the local task folder from this machine.`
        : `Delete "${taskTitle}" from your library? This removes the local task folder from this machine.`
      return {
        badges,
        sourceLabel: remoteLabel ? "Remote repository" : "Local folder",
        sourceValue: remoteLabel || `tasks/${relativeTaskDir}`,
        statusLabel: "Status",
        statusValue: statusCopy,
        changePreview,
        extraChangeCount: Math.max(changes.length - changePreview.length, 0),
        hasChanges: changes.length > 0,
        editUrl: `/tasks/${encodeURIComponent(task.id)}/edit`,
        deleteUrl: `/tasks/${encodeURIComponent(task.id)}/delete`,
        deleteConfirm,
      }
    }
    const buildTaskSidebarContext = async () => {
      const peerAccess = await this.composePeerAccessPayload()
      return {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        portal: this.portal,
        logo: this.logo,
        list: this.getPeers(),
      }
    }
    const resolveTaskForOpen = async ({ id, ref }) => {
      const normalizedId = typeof id === "string" ? taskPackages.normalizeTaskId(id) : ""
      if (normalizedId) {
        const index = await taskPackages.readTaskIndex()
        const existsInIndex = Array.isArray(index && index.items) && index.items.some((entry) => entry && entry.id === normalizedId)
        if (!existsInIndex) {
          return { missing: true }
        }
        const validation = await contentValidation.validateTaskById(normalizedId)
        if (!validation.valid) {
          return { invalid: validation }
        }
        const task = await taskPackages.readTaskPackageById(normalizedId)
        return {
          task: {
            ...task,
            ref: ""
          }
        }
      }

      const normalizedRef = typeof ref === "string" ? taskPackages.normalizeTaskRef(ref) : ""
      if (!normalizedRef) {
        return { missing: true }
      }
      const match = await taskPackages.findTaskIndexEntryByRef(normalizedRef)
      if (!match || !match.entry) {
        return { missing: true }
      }
      const validation = await contentValidation.validateTaskById(match.entry.id)
      if (!validation.valid) {
        return {
          invalid: {
            ...validation,
            detailUrl: buildTaskPath({ ref: match.ref })
          }
        }
      }
      const task = await taskPackages.readTaskPackageById(match.entry.id)
      return {
        task: {
          ...task,
          ref: match.ref
        }
      }
    }
    const renderTaskBuilderPage = async (req, res, options = {}) => {
      const defaults = options.defaults && typeof options.defaults === "object" ? options.defaults : {}
      const sidebarContext = await buildTaskSidebarContext()
      res.render("task_builder", {
        ...sidebarContext,
        theme: this.theme,
        agent: req.agent,
        defaults,
        allowTargetSelection: options.allowTargetSelection !== false,
        error: options.error || "",
        mode: options.mode === "edit" ? "edit" : "create",
        pageTitle: options.pageTitle || "Create Task",
        titleText: options.titleText || "Create a reusable task.",
        descriptionText: options.descriptionText || "Write the prompt template once, mark any <code>{{variable}}</code> placeholders, and Pinokio turns them into structured inputs automatically.",
        formAction: options.formAction || "/tasks",
        submitLabel: options.submitLabel || "Save task",
        backHref: options.backHref || "/tasks",
        backLabel: options.backLabel || "Tasks"
      })
    }
    const sanitizeLocalRedirectPath = (value, fallback) => {
      const normalizedFallback = typeof fallback === "string" && fallback.startsWith("/") ? fallback : "/tasks"
      const normalized = typeof value === "string" ? value.trim() : ""
      if (!normalized || !normalized.startsWith("/") || normalized.startsWith("//")) {
        return normalizedFallback
      }
      return normalized
    }
    const renderTaskInstallPage = async (req, res, options = {}) => {
      const ref = typeof options.ref === "string" ? options.ref : ""
      const returnTo = sanitizeLocalRedirectPath(
        typeof options.returnTo === "string" ? options.returnTo : "",
        buildTaskPath({ ref })
      )
      const sidebarContext = await buildTaskSidebarContext()
      res.render("task_install", {
        ...sidebarContext,
        theme: this.theme,
        agent: req.agent,
        ref,
        returnTo,
        tasksRootPath: taskPackages.tasksRoot(),
        selectedTool: typeof options.selectedTool === "string" ? options.selectedTool : "",
        inputValues: options.inputValues && typeof options.inputValues === "object" ? options.inputValues : {},
        error: options.error || ""
      })
    }
    const renderTaskLaunchPage = async (req, res, task, options = {}) => {
      const selectedTool = typeof options.selectedTool === "string" ? options.selectedTool : ""
      const inputValues = options.inputValues && typeof options.inputValues === "object" ? options.inputValues : {}
      const folderName = typeof options.folderName === "string" ? options.folderName : ""
      const promptValues = filterFilledTaskInputValues(inputValues)
      const shareState = await buildTaskShareState(req, task)
      const taskUi = buildTaskPresentationState(task, shareState)
      const sidebarContext = await buildTaskSidebarContext()
      const suggestedFolderName = task && task.config && usesWorkspaceTaskTarget(task.config)
        ? await suggestTaskWorkspaceName(task)
        : taskPackages.slugify(task && task.config ? task.config.title : task.id, task && task.id ? task.id : "task")
      const renderedPrompt = taskPackages.applyTemplateValues(task.template, promptValues)
      const protocol = (req.$source && req.$source.protocol) || req.protocol || "http"
      const host = req.get("host") || `localhost:${this.port}`
      const baseUrl = `${protocol}://${host}`
      const permalinkRef = shareState.remoteRef || (task && task.ref ? task.ref : "")
      const permalinkUrl = new URL(buildTaskPath({
        ref: permalinkRef,
        id: permalinkRef ? "" : task.id,
        inputValues
      }), baseUrl).toString()
      res.render("task_launch", {
        ...sidebarContext,
        theme: this.theme,
        agent: req.agent,
        task,
        selectedTool,
        inputValues,
        folderName,
        shareState,
        taskUi,
        suggestedFolderName,
        renderedPrompt,
        permalinkUrl,
        error: options.error || ""
      })
    }
    const buildGithubRemoteWebUrl = (value) => {
      const raw = typeof value === "string" ? value.trim() : ""
      if (!raw) {
        return ""
      }
      if (/^https?:\/\/github\.com\//i.test(raw)) {
        return raw.replace(/\.git$/i, "")
      }
      const sshMatch = raw.match(/^git@github\.com:(.+?)(?:\.git)?$/i)
      if (sshMatch && sshMatch[1]) {
        return `https://github.com/${sshMatch[1]}`
      }
      const sshUrlMatch = raw.match(/^ssh:\/\/git@github\.com\/(.+?)(?:\.git)?$/i)
      if (sshUrlMatch && sshUrlMatch[1]) {
        return `https://github.com/${sshUrlMatch[1]}`
      }
      return ""
    }
    const detectRemoteSyncState = async ({ dir, branch, remoteUrl }) => {
      const repoDir = typeof dir === "string" ? dir.trim() : ""
      const branchName = typeof branch === "string" ? branch.trim() : ""
      const remote = typeof remoteUrl === "string" ? remoteUrl.trim() : ""
      if (!repoDir || !branchName || !remote || branchName === "HEAD") {
        return {
          hasPublished: false,
          aheadCount: 0,
        }
      }
      try {
        const env = this.kernel && this.kernel.envs
          ? this.kernel.envs
          : (this.kernel && this.kernel.bin && typeof this.kernel.bin.envs === "function"
              ? this.kernel.bin.envs(process.env)
              : process.env)
        const stdout = await new Promise((resolve) => {
          execFile(
            "git",
            ["ls-remote", "--heads", "origin", branchName],
            {
              cwd: repoDir,
              env,
              maxBuffer: 1024 * 1024,
              timeout: 8000,
            },
            (error, out) => {
              if (error) {
                resolve("")
                return
              }
              resolve(out || "")
            }
          )
        })
        const remoteHeadLine = stdout.trim().split(/\r?\n/).find((line) => line && line.trim().length > 0) || ""
        const remoteHeadOid = remoteHeadLine ? remoteHeadLine.split(/\s+/)[0] : ""
        if (!remoteHeadOid) {
          return {
            hasPublished: false,
            aheadCount: 0,
          }
        }
        const localHeadOid = await new Promise((resolve) => {
          execFile(
            "git",
            ["rev-parse", "HEAD"],
            {
              cwd: repoDir,
              env,
              maxBuffer: 1024 * 1024,
              timeout: 8000,
            },
            (error, out) => {
              if (error) {
                resolve("")
                return
              }
              resolve((out || "").trim())
            }
          )
        })
        let aheadCount = 0
        if (localHeadOid && localHeadOid !== remoteHeadOid) {
          aheadCount = await new Promise((resolve) => {
            execFile(
              "git",
              ["rev-list", "--count", `${remoteHeadOid}..HEAD`],
              {
                cwd: repoDir,
                env,
                maxBuffer: 1024 * 1024,
                timeout: 8000,
              },
              (error, out) => {
                if (error) {
                  resolve(0)
                  return
                }
                const count = Number.parseInt(String(out || "").trim(), 10)
                resolve(Number.isFinite(count) && count > 0 ? count : 0)
              }
            )
          })
        }
        return {
          hasPublished: true,
          aheadCount,
        }
      } catch (_) {
        return {
          hasPublished: false,
          aheadCount: 0,
        }
      }
    }
    const buildTaskShareState = async (req, task, options = {}) => {
      const protocol = (req.$source && req.$source.protocol) || req.protocol || "http"
      const host = req.get("host") || `localhost:${this.port}`
      const baseUrl = `${protocol}://${host}`
      let gitInfo = await this.getGitByDir("HEAD", task.dir).catch(() => ({
        connected: false,
        gitDirExists: false,
        hasHead: false,
        remote: null,
        remotes: [],
        branch: "HEAD",
      }))
      let changeCount = 0
      let changes = []
      try {
        const headStatus = await this.getRepoHeadStatusByDir(task.dir)
        changes = Array.isArray(headStatus && headStatus.changes) ? headStatus.changes : []
        changeCount = changes.length
        if (!gitInfo.gitDirExists && headStatus && typeof headStatus.gitDirExists === "boolean") {
          gitInfo.gitDirExists = headStatus.gitDirExists
        }
        if (!gitInfo.hasHead && headStatus && typeof headStatus.hasHead === "boolean") {
          gitInfo.hasHead = headStatus.hasHead
        }
      } catch (_) {
      }

      const remoteUrl = typeof gitInfo.remote === "string" && gitInfo.remote.trim()
        ? gitInfo.remote.trim()
        : ""
      const branch = typeof gitInfo.branch === "string" && gitInfo.branch.trim() ? gitInfo.branch.trim() : "HEAD"
      const hasRemoteRepo = Boolean(remoteUrl)
      const remoteSyncState = hasRemoteRepo && Boolean(gitInfo && gitInfo.hasHead)
        ? await detectRemoteSyncState({ dir: task.dir, branch, remoteUrl })
        : { hasPublished: false, aheadCount: 0 }
      const hasPublished = Boolean(remoteSyncState && remoteSyncState.hasPublished)
      const aheadCount = Number.isFinite(Number(remoteSyncState && remoteSyncState.aheadCount))
        ? Number(remoteSyncState.aheadCount)
        : 0
      let remoteRef = hasPublished ? (task.ref || "") : ""
      if (remoteUrl && hasPublished) {
        const normalizedRemoteRef = taskPackages.normalizeTaskRef(remoteUrl)
        if (normalizedRemoteRef) {
          remoteRef = normalizedRemoteRef
          if (task.id && remoteRef !== task.ref) {
            await taskPackages.upsertTaskRef(task.id, remoteRef).catch(() => {})
          }
        }
      }

      const launchUrl = new URL(buildTaskPath({
        ref: remoteRef || "",
        id: remoteRef ? "" : task.id
      }), baseUrl)

      return {
        shareUrl: remoteRef ? launchUrl.toString() : "",
        remoteRef,
        remoteUrl,
        remoteWebUrl: buildGithubRemoteWebUrl(remoteUrl),
        hasRemoteRepo,
        hasPublished,
        aheadCount,
        githubConnected: Boolean(gitInfo && gitInfo.connected),
        gitInitialized: Boolean(gitInfo && gitInfo.gitDirExists),
        hasCommit: Boolean(gitInfo && gitInfo.hasHead),
        changeCount,
        changes,
        branch,
        commitUrl: `/run/scripts/git/commit.json?cwd=${encodeURIComponent(task.dir)}`,
        createUrl: `/run/scripts/git/create.json?cwd=${encodeURIComponent(task.dir)}`,
        pushUrl: `/run/scripts/git/push.json?cwd=${encodeURIComponent(task.dir)}`,
      }
    }
    const normalizeWorkspacePathForExistenceCheck = (value) => {
      if (typeof value !== "string" || value.trim().length === 0) {
        return ""
      }
      return path.resolve(value.trim())
    }
    const createExistingDirectoryResolver = () => {
      const cache = new Map()
      return async (candidatePath) => {
        const normalizedPath = normalizeWorkspacePathForExistenceCheck(candidatePath)
        if (!normalizedPath) {
          return null
        }
        const cacheKey = process.platform === "win32" ? normalizedPath.toLowerCase() : normalizedPath
        if (!cache.has(cacheKey)) {
          cache.set(cacheKey, (async () => {
            try {
              const stats = await fs.promises.stat(normalizedPath)
              return stats && stats.isDirectory() ? normalizedPath : null
            } catch (error) {
              return null
            }
          })())
        }
        return cache.get(cacheKey)
      }
    }

    const renderHomePage = ex(async (req, res) => {
      const home = this.kernel.store.get("home") || process.env.PINOKIO_HOME
      const isTerminalsMode = req.query.mode === "terminals"
      const isTerminalsFetch = isTerminalsMode && (req.query.fetch === "1" || req.query.format === "json")

      if (isTerminalsMode && !isTerminalsFetch) {
        let { install_required, requirements_pending } = await this.kernel.bin.check({
          bin: this.kernel.bin.preset("dev"),
        })
        if (!requirements_pending && install_required) {
          res.redirect(`/setup/dev?callback=${encodeURIComponent(req.originalUrl)}`)
          return
        }
      }

      if (req.query.mode === "terminals" && (req.query.fetch === "1" || req.query.format === "json")) {
        const includeSkills = req.query.skills === "1"
        const hasLimitParam = Object.prototype.hasOwnProperty.call(req.query, "limit")
        const parsedLimit = Number.parseInt(req.query.limit, 10)
        const pageLimit = hasLimitParam && Number.isFinite(parsedLimit)
          ? Math.min(Math.max(parsedLimit, 1), 500)
          : null
        const parsedCursor = Number.parseInt(req.query.cursor, 10)
        const pageCursor = pageLimit !== null && Number.isFinite(parsedCursor) && parsedCursor > 0
          ? parsedCursor
          : 0
        const searchQuery = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : ""
        let serializedSkills = null
        if (includeSkills) {
          const terminalSkills = await listTerminalSkills()
          serializedSkills = terminalSkills.map((skill) => ({
            id: skill.id,
            label: skill.label,
            description: skill.description || "",
            tags: Array.isArray(skill.tags) ? skill.tags : [],
            provider: skill.provider || "",
            author: skill.author || "",
            version: skill.version || "",
            source: skill.source || ""
          }))
        }
        const workspaceFolders = await listTerminalWorkspaceFolders()
        const rootWorkspaces = await Promise.all(workspaceFolders.map(async (folder) => {
          const cwd = path.resolve(getTerminalWorkspacesRoot(), folder)
          return {
            name: folder,
            cwd,
            updated_at: await readTerminalWorkspaceUpdatedAt(cwd)
          }
        }))
        if (req.query.mode !== "settings" && !home) {
          const errorPayload = {
            error: "Home not configured",
            items: [],
            providers: getTerminalStarterProviders().map((provider) => ({ key: provider.key, label: provider.label })),
            workspaces: rootWorkspaces
          }
          if (includeSkills) {
            errorPayload.skills = Array.isArray(serializedSkills) ? serializedSkills : []
          }
          res.status(400).json(errorPayload)
          return
        }
        const syncRequested = req.query.sync === "1" || req.query.sync === "true"
        const discoveredItemsRaw = await buildTerminalSessions(syncRequested, { cacheOnly: false }).catch(() => [])
        const snapshotVersion = getTerminalSessionDiscoverySnapshotVersion()
        const resolveExistingWorkspacePath = createExistingDirectoryResolver()
        const normalizeTerminalId = (value) => typeof value === "string" ? value.trim() : ""
        const normalizeProviderKey = (value) => {
          const normalized = typeof value === "string" ? value.trim().toLowerCase() : ""
          if (!normalized) {
            return ""
          }
          if (normalized.includes("codex")) return "codex"
          if (normalized.includes("claude")) return "claude"
          if (normalized.includes("gemini")) return "gemini"
          return normalized
        }
        const inferProviderFromItem = (item) => {
          if (!item || typeof item !== "object") {
            return ""
          }
          const directProvider = normalizeProviderKey(item.provider)
          if (directProvider) {
            return directProvider
          }
          const uri = typeof item.uri === "string" ? item.uri.trim() : ""
          if (uri.includes(":")) {
            return normalizeProviderKey(uri.split(":")[0])
          }
          return normalizeProviderKey(item.provider_label || item.name || "")
        }
        const discoveredItems = (await Promise.all(Array.from(discoveredItemsRaw || [])
          .filter((item) => item && typeof item === "object")
          .map(async (item, index) => {
            const normalized = {
              ...item
            }
            const normalizedProvider = normalizeProviderKey(normalized.provider) || inferProviderFromItem(normalized)
            if (normalizedProvider) {
              normalized.provider = normalizedProvider
            }
            const normalizedTerminalId = normalizeTerminalId(normalized.terminal_id)
            if (normalizedTerminalId) {
              normalized.terminal_id = normalizedTerminalId
            }
            const workspacePath = typeof normalized.workspace_path === "string" && normalized.workspace_path.trim().length > 0
              ? normalized.workspace_path
              : (typeof normalized.cwd === "string" ? normalized.cwd : "")
            const existingWorkspacePath = await resolveExistingWorkspacePath(workspacePath)
            if (!existingWorkspacePath) {
              return null
            }
            normalized.cwd = existingWorkspacePath
            normalized.workspace_path = existingWorkspacePath
            const existingIndex = typeof normalized.index === "string" || typeof normalized.index === "number"
              ? String(normalized.index).trim()
              : ""
            if (!existingIndex) {
              const uri = typeof normalized.uri === "string" ? normalized.uri.trim() : ""
              normalized.index = uri || `session:${index}`
            }
            return normalized
          }))).filter(Boolean)
        const normalizeWorkspaceFilterKey = (value) => {
          if (typeof value !== "string") {
            return ""
          }
          const trimmed = value.trim()
          if (!trimmed) {
            return ""
          }
          const resolved = path.resolve(trimmed)
          return process.platform === "win32" ? resolved.toLowerCase() : resolved
        }
        const workspaceFilterRaw = typeof req.query.workspace === "string" ? req.query.workspace.trim() : ""
        let scopedItems = discoveredItems
        if (workspaceFilterRaw) {
          const workspaceFilterKey = normalizeWorkspaceFilterKey(workspaceFilterRaw)
          if (workspaceFilterKey) {
            scopedItems = discoveredItems.filter((item) => {
              const itemWorkspacePath = item && typeof item.workspace_path === "string" && item.workspace_path.trim().length > 0
                ? item.workspace_path
                : (item && typeof item.cwd === "string" ? item.cwd : "")
              if (!itemWorkspacePath) {
                return false
              }
              return normalizeWorkspaceFilterKey(itemWorkspacePath) === workspaceFilterKey
            })
          } else {
            scopedItems = []
          }
        }
        const normalizeWorkspaceEntryKey = (value) => {
          if (typeof value !== "string") {
            return ""
          }
          const trimmed = value.trim()
          if (!trimmed) {
            return ""
          }
          const resolved = path.resolve(trimmed)
          return process.platform === "win32" ? resolved.toLowerCase() : resolved
        }
        const resolveWorkspaceName = (nameValue, workspacePath) => {
          if (typeof nameValue === "string") {
            const trimmedName = nameValue.trim()
            if (trimmedName) {
              return trimmedName
            }
          }
          if (typeof workspacePath === "string" && workspacePath.trim().length > 0) {
            return path.basename(path.resolve(workspacePath))
          }
          return "workspace"
        }
        const normalizeWorkspaceTimestamp = (value) => {
          const num = Number(value)
          if (!Number.isFinite(num) || num <= 0) {
            return null
          }
          return num
        }
        const normalizeWorkspaceChatCount = (value) => {
          const parsed = Number.parseInt(value, 10)
          if (!Number.isFinite(parsed) || parsed < 0) {
            return null
          }
          return parsed
        }
        const readWorkspaceChatCount = async (workspacePath) => {
          if (typeof workspacePath !== "string" || workspacePath.trim().length === 0) {
            return null
          }
          const metadataPath = path.resolve(workspacePath, ".pinokio-terminal.json")
          try {
            const raw = await fs.promises.readFile(metadataPath, "utf8")
            const parsed = JSON.parse(raw)
            const explicitCount = normalizeWorkspaceChatCount(
              parsed && Object.prototype.hasOwnProperty.call(parsed, "chat_count")
                ? parsed.chat_count
                : (parsed && Object.prototype.hasOwnProperty.call(parsed, "chatCount")
                  ? parsed.chatCount
                  : "")
            )
            if (explicitCount !== null) {
              return explicitCount
            }
            if (parsed && Array.isArray(parsed.sessions)) {
              return parsed.sessions.length
            }
          } catch (_) {
          }
          return null
        }
        const managedWorkspacesRoot = path.resolve(getTerminalWorkspacesRoot())
        const managedWorkspaceFolderKeys = new Set(
          rootWorkspaces
            .map((workspace) => normalizeWorkspaceEntryKey(workspace && workspace.cwd ? workspace.cwd : ""))
            .filter(Boolean)
        )
        const inferWorkspaceManaged = (workspacePath, managedHint = null) => {
          const hinted = typeof managedHint === "boolean" ? managedHint : null
          const normalizedPath = normalizeWorkspaceEntryKey(workspacePath)
          const inferred = normalizedPath ? isPathWithin(normalizedPath, managedWorkspacesRoot) : false
          if (hinted === null) {
            return inferred
          }
          return hinted || inferred
        }
        const workspaceByPath = new Map()
        const registerWorkspace = (workspacePath, nameValue = "", updatedAtValue = null, managedHint = null) => {
          const key = normalizeWorkspaceEntryKey(workspacePath)
          if (!key) {
            return
          }
          const normalizedUpdatedAt = normalizeWorkspaceTimestamp(updatedAtValue)
          const managed = inferWorkspaceManaged(workspacePath, managedHint)
          if (!workspaceByPath.has(key)) {
            workspaceByPath.set(key, {
              name: resolveWorkspaceName(nameValue, workspacePath),
              cwd: path.resolve(workspacePath),
              updated_at: normalizedUpdatedAt,
              managed
            })
            return
          }
          const existing = workspaceByPath.get(key)
          if (existing && (!existing.name || existing.name === "workspace")) {
            existing.name = resolveWorkspaceName(nameValue, workspacePath)
          }
          if (existing && managed) {
            existing.managed = true
          }
          if (existing && normalizedUpdatedAt !== null) {
            const existingUpdatedAt = normalizeWorkspaceTimestamp(existing.updated_at)
            if (existingUpdatedAt === null || normalizedUpdatedAt > existingUpdatedAt) {
              existing.updated_at = normalizedUpdatedAt
            }
          }
        }
        for (let i = 0; i < rootWorkspaces.length; i++) {
          const workspace = rootWorkspaces[i]
          registerWorkspace(
            workspace && workspace.cwd ? workspace.cwd : "",
            workspace && workspace.name ? workspace.name : "",
            null,
            true
          )
        }
        for (let i = 0; i < discoveredItems.length; i++) {
          const item = discoveredItems[i]
          if (!item || typeof item !== "object") {
            continue
          }
          const workspacePath = typeof item.workspace_path === "string" && item.workspace_path.trim().length > 0
            ? item.workspace_path
            : (typeof item.cwd === "string" ? item.cwd : "")
          const workspacePathKey = normalizeWorkspaceEntryKey(workspacePath)
          if (workspacePathKey && isPathWithin(workspacePathKey, managedWorkspacesRoot) && !managedWorkspaceFolderKeys.has(workspacePathKey)) {
            // Drop stale managed-workspace references that only exist in session logs.
            continue
          }
          const workspaceName = typeof item.workspace_name === "string" ? item.workspace_name : ""
          registerWorkspace(workspacePath, workspaceName, item && item.timestamp ? item.timestamp : null)
        }
        const workspaceEntries = Array.from(workspaceByPath.values())
        await Promise.all(workspaceEntries.map(async (workspace) => {
          if (!workspace || !workspace.cwd) {
            return
          }
          const updatedAtFromFs = await readTerminalWorkspaceUpdatedAt(workspace.cwd)
          const normalizedUpdatedAt = normalizeWorkspaceTimestamp(updatedAtFromFs)
          const currentUpdatedAt = normalizeWorkspaceTimestamp(workspace.updated_at)
          // Canonical order uses latest session activity; filesystem mtime is only fallback.
          if (currentUpdatedAt === null && normalizedUpdatedAt !== null) {
            workspace.updated_at = normalizedUpdatedAt
          }
          const chatCount = await readWorkspaceChatCount(workspace.cwd)
          if (chatCount !== null) {
            workspace.chat_count = chatCount
          }
        }))
        const workspaces = workspaceEntries
          .sort((a, b) => {
            const aUpdatedAt = normalizeWorkspaceTimestamp(a && a.updated_at) || 0
            const bUpdatedAt = normalizeWorkspaceTimestamp(b && b.updated_at) || 0
            if (aUpdatedAt !== bUpdatedAt) {
              return bUpdatedAt - aUpdatedAt
            }
            const an = typeof a.name === "string" ? a.name : ""
            const bn = typeof b.name === "string" ? b.name : ""
            return an.localeCompare(bn)
          })
        let filteredItems = scopedItems
        if (searchQuery) {
          filteredItems = scopedItems.filter((item) => {
            const haystack = [
              item && item.name ? item.name : "",
              item && item.description ? item.description : "",
              item && item.provider_label ? item.provider_label : "",
              item && item.cwd ? item.cwd : "",
              item && item.uri ? item.uri : "",
              item && item.summary ? item.summary : "",
              item && item.workspace_name ? item.workspace_name : ""
            ].join(" ").toLowerCase()
            return haystack.includes(searchQuery)
          })
        }
        let responseItems = filteredItems
        let pagination = null
        if (pageLimit !== null) {
          const safeCursor = Math.max(0, Math.min(pageCursor, filteredItems.length))
          const sliceEnd = Math.min(filteredItems.length, safeCursor + pageLimit)
          responseItems = filteredItems.slice(safeCursor, sliceEnd)
          pagination = {
            cursor: safeCursor,
            limit: pageLimit,
            total: filteredItems.length,
            hasMore: sliceEnd < filteredItems.length,
            nextCursor: sliceEnd < filteredItems.length ? sliceEnd : null
          }
        }
        const responsePayload = {
          items: responseItems,
          providers: getTerminalStarterProviders().map((provider) => ({ key: provider.key, label: provider.label })),
          workspaces,
          snapshot_version: snapshotVersion
        }
        if (pagination) {
          responsePayload.pagination = pagination
        }
        if (includeSkills) {
          responsePayload.skills = Array.isArray(serializedSkills) ? serializedSkills : []
        }
        res.json(responsePayload)
        return
      }

      if (req.query.mode === "terminals") {
        if (req.query.mode !== "settings" && !home) {
          res.redirect("/home?mode=settings")
          return
        }
        const peerAccess = await this.composePeerAccessPayload()
        res.render("terminals", {
          ...peerAccess,
          logo: this.logo,
          theme: this.theme,
          agent: req.agent,
          query: req.query,
          uri: "/home?mode=terminals",
          items: [],
          providers: getTerminalStarterProviders().map((provider) => ({ key: provider.key, label: provider.label })),
          skills: [],
          defaultSkillIds: [],
          ishome: false
        })
        return
      }

      if (Object.prototype.hasOwnProperty.call(req.query, 'create')) {
        const protocol = (req.$source && req.$source.protocol) || req.protocol || 'http'
        const host = req.get('host') || `localhost:${this.port}`
        const baseUrl = `${protocol}://${host}`
        const target = new URL('/create', baseUrl)
        for (const [key, value] of Object.entries(req.query)) {
          if (key === 'create' || key === 'session') {
            continue
          }
          if (Array.isArray(value)) {
            value.forEach((val) => target.searchParams.append(key, val))
          } else if (value != null) {
            target.searchParams.set(key, value)
          }
        }
        res.redirect(target.pathname + target.search + target.hash)
        return
      }
      // check bin folder
//      let bin_path = this.kernel.path("bin/miniconda")
//      let bin_exists = await this.exists(bin_path)
//      if (!bin_exists) {
//        res.redirect("/setup")
//        return
//      }
      
//      if (!this.kernel.proto.config) {
//        await this.kernel.proto.init()
//      }
//      if (!this.kernel.plugin.config) {
//        await this.kernel.plugin.init()
//      }

      if (req.query.mode !== "settings" && !home) {
        res.redirect("/home?mode=settings")
        return
      }
      if (req.query.mode === "help") {
        let folders = {}
        if (this.kernel.homedir) {
          folders = {
            bin: path.resolve(this.kernel.homedir, "bin"),
            cache: path.resolve(this.kernel.homedir, "cache"),
            drive: path.resolve(this.kernel.homedir, "drive"),
          }
        }
        res.render("help", {
          version: this.version,
          logo: this.logo,
          theme: this.theme,
          agent: req.agent,
          ...folders
        })
        return
      }

      if (req.query.mode === 'settings') {

        let platform = os.platform()
        let _home
        if (platform === "win32") {
          _home = path.resolve(path.parse(os.homedir()).root, "pinokio");
        } else {
          _home = path.resolve(os.homedir(), "pinokio")
        }
        let system_env = {}
        if (this.kernel.homedir) {
          system_env = await Environment.get(this.kernel.homedir, this.kernel)
        }
        const hasHome = !!this.kernel.homedir
        let configArray = [{
          key: "home",
          val: this.kernel.homedir ? this.kernel.homedir : _home,
          placeholder: "Enter the absolute path to use as your Pinokio home folder (D\\pinokio, /Users/alice/pinokiofs, etc.)"
//        }, {
//          key: "drive",
//          val: path.resolve(this.kernel.homedir, "drive"),
//          description: ["Virtual drive folder (Don't change it unless you know what you're doing)"],
//          placeholder: "Pinokio virtual drives folder"
        }, {
          key: "theme",
          val: this.theme,
          options: ["light", "dark"]
        }, {
          key: "mode",
          val: this.mode,
          options: ["desktop", "background"]
        }, {
          key: "HTTP_PROXY",
          val: (system_env.HTTP_PROXY || ""),
          show_on_click: "#proxy",
          placeholder: "(Advanced) Only set if you are behind a proxy"
        }, {
          key: "HTTPS_PROXY",
          val: (system_env.HTTPS_PROXY || ""),
          show_on_click: "#proxy",
          placeholder: "(Advanced) Only set if you are behind a proxy"
        }, {
          key: "NO_PROXY",
          val: (system_env.NO_PROXY || ""),
          show_on_click: "#proxy",
          placeholder: "(Advanced) Only set if you are behind a proxy"
        }]
        let folders = {}
        if (this.kernel.homedir) {
          folders = {
            bin: path.resolve(this.kernel.homedir, "bin"),
            cache: path.resolve(this.kernel.homedir, "cache"),
            env: path.resolve(this.kernel.homedir, "ENVIRONMENT"),
            drive: path.resolve(this.kernel.homedir, "drive"),
          }
        }
        const peerAccess = await this.composePeerAccessPayload()
        let list = this.getPeers()
        res.render("settings", {
          current_host: this.kernel.peer.host,
          hasHome,
          ...peerAccess,
          list,
          platform,
          version: this.version,
          portal: this.portal,
          logo: this.logo,
          theme: this.theme,
          agent: req.agent,
          paths: [],
          config: configArray,
          query: req.query,
          ...folders
        })

        return
      }

      let apipath = this.kernel.path("api")
      let files = await fs.promises.readdir(apipath, { withFileTypes: true })

      let folders = []
      for(let file of files) {
        let type = await Util.file_type(apipath, file)
        if (type.directory) {
          folders.push(file.name)
        } 
      }
      let meta = {}
      for(let folder of folders) {
        meta[folder] = await this.kernel.api.meta(folder)
      }
      await this.render(req, res, [], meta)
    })

    this.app.get("/", ex(async (req, res) => {
      const protocol = (req.$source && req.$source.protocol) || req.protocol || 'http'
      const host = req.get('host') || `localhost:${this.port}`
      const baseUrl = `${protocol}://${host}`

      const wantsCreatePage = Object.prototype.hasOwnProperty.call(req.query, 'create')
      const initialUrl = new URL(wantsCreatePage ? '/create/page' : '/home', baseUrl)
      const defaultUrl = new URL('/home', baseUrl)

      for (const [key, value] of Object.entries(req.query)) {
        if (key === 'session' || key === 'create') {
          continue
        }
        if (Array.isArray(value)) {
          value.forEach((val) => {
            initialUrl.searchParams.append(key, val)
          })
        } else if (value != null) {
          initialUrl.searchParams.set(key, value)
        }
      }

      if (!home) {
        defaultUrl.searchParams.set('mode', 'settings')
      }

      const initialPath = initialUrl.pathname + initialUrl.search + initialUrl.hash
      const defaultPath = defaultUrl.pathname + defaultUrl.search + defaultUrl.hash

      res.render('layout', {
        platform: this.kernel.platform,
        theme: this.theme,
        agent: req.agent,
        initialPath,
        defaultPath,
        sessionId: typeof req.query.session === 'string' ? req.query.session : null
      })
    }))

    this.app.get("/create", ex(async (req, res) => {
      const protocol = (req.$source && req.$source.protocol) || req.protocol || 'http'
      const host = req.get('host') || `localhost:${this.port}`
      const baseUrl = `${protocol}://${host}`

      const initialUrl = new URL('/create/page', baseUrl)
      const defaultUrl = new URL('/home', baseUrl)

      for (const [key, value] of Object.entries(req.query)) {
        if (key === 'session' || key === 'create') {
          continue
        }
        if (Array.isArray(value)) {
          value.forEach((val) => initialUrl.searchParams.append(key, val))
        } else if (value != null) {
          initialUrl.searchParams.set(key, value)
        }
      }

      if (!home) {
        defaultUrl.searchParams.set('mode', 'settings')
      }

      res.render('layout', {
        platform: this.kernel.platform,
        theme: this.theme,
        agent: req.agent,
        initialPath: initialUrl.pathname + initialUrl.search + initialUrl.hash,
        defaultPath: defaultUrl.pathname + defaultUrl.search + defaultUrl.hash,
        sessionId: typeof req.query.session === 'string' ? req.query.session : null
      })
    }))

    this.app.get("/create/page", ex(async (req, res) => {
      const defaults = {}
      const templateDefaults = {}

      if (typeof req.query.prompt === 'string' && req.query.prompt.trim()) {
        defaults.prompt = req.query.prompt.trim()
      }
      if (typeof req.query.folder === 'string' && req.query.folder.trim()) {
        defaults.folder = req.query.folder.trim()
      }
      if (typeof req.query.tool === 'string' && req.query.tool.trim()) {
        defaults.tool = req.query.tool.trim()
      }

      for (const [key, value] of Object.entries(req.query)) {
        if ((key.startsWith('template.') || key.startsWith('template_')) && typeof value === 'string') {
          const name = key.replace(/^template[._]/, '')
          if (name) {
            templateDefaults[name] = value.trim()
          }
        }
      }

      if (Object.keys(templateDefaults).length > 0) {
        defaults.templateValues = templateDefaults
      }

      res.render('create', {
        theme: this.theme,
        agent: req.agent,
        logo: this.logo,
        portal: this.portal,
        paths: [],
        defaults,
      })
    }))

    this.app.get("/tasks", ex(async (req, res) => {
      const sidebarContext = await buildTaskSidebarContext()
      const allItems = await taskPackages.listInstalledTasks()
      const currentFilterRaw = typeof req.query.filter === "string" ? req.query.filter.trim() : ""
      const currentFilter = currentFilterRaw
      const filterOptions = ["workspaces", "api", "plugin"].filter((value) => {
        return allItems.some((item) => item && item.target === value)
      })
      let items = allItems
      if (currentFilter && filterOptions.includes(currentFilter)) {
        items = allItems.filter((item) => (item && item.target ? item.target : "") === currentFilter)
      }
      const summarizedItems = await Promise.all(items.map(async (item) => {
        let gitInfo = {
          remote: item && item.ref ? item.ref : "",
          gitDirExists: false
        }
        let headStatus = {
          changes: [],
          gitDirExists: false
        }
        try {
          gitInfo = await this.getGitByDir("HEAD", item.dir)
        } catch (_) {
        }
        try {
          headStatus = await this.getRepoHeadStatusByDir(item.dir)
        } catch (_) {
        }
        const remoteUrl = typeof gitInfo.remote === "string" && gitInfo.remote.trim()
          ? gitInfo.remote.trim()
          : (item.ref || "")
        const taskUi = buildTaskPresentationState(item, {
          remoteUrl,
          remoteWebUrl: buildGithubRemoteWebUrl(remoteUrl),
          gitInitialized: Boolean(gitInfo.gitDirExists || headStatus.gitDirExists),
          changes: Array.isArray(headStatus.changes) ? headStatus.changes : []
        })
        return {
          ...item,
          ui: {
            badges: taskUi.badges,
            sourceValue: taskUi.sourceValue,
            statusValue: taskUi.statusValue
          }
        }
      }))
      res.render("task_list", {
        ...sidebarContext,
        theme: this.theme,
        agent: req.agent,
        items: summarizedItems,
        filterOptions,
        currentFilter,
        tasksRootPath: taskPackages.tasksRoot(),
        error: typeof req.query.error === "string" ? req.query.error : ""
      })
    }))

    this.app.get("/tasks/new", ex(async (req, res) => {
      const sourceWorkspace = normalizeTaskBuilderSourceWorkspace(req.query.sourceWorkspaceCwd)
      const lockTargetSelection = req.query.lockTarget === "1" || req.query.lockTarget === "true"
      await renderTaskBuilderPage(req, res, {
        allowTargetSelection: !lockTargetSelection,
        defaults: {
          path: "tasks",
          target: typeof req.query.target === "string" && req.query.target.trim()
            ? req.query.target.trim()
            : "workspaces",
          title: typeof req.query.title === "string" ? req.query.title : "",
          description: typeof req.query.description === "string" ? req.query.description : "",
          template: typeof req.query.template === "string" ? req.query.template : "",
          inputs: [],
          sourceWorkspaceCwd: sourceWorkspace.cwd,
          sourceWorkspaceLabel: sourceWorkspace.label,
          rememberCurrentWorkspace: false,
          lockTargetSelection
        }
      })
    }))

    this.app.get("/tasks/:id/edit", ex(async (req, res) => {
      const taskId = typeof req.params.id === "string" ? req.params.id.trim() : ""
      if (!taskPackages.normalizeTaskId(taskId)) {
        res.status(400).send("Invalid task id.")
        return
      }
      const task = await taskPackages.resolveTaskPackage({ id: taskId })
      if (!task) {
        res.status(404).send("Task not found.")
        return
      }
      await renderTaskBuilderPage(req, res, {
        mode: "edit",
        allowTargetSelection: false,
        pageTitle: "Edit Task",
        titleText: "Edit task.",
        descriptionText: "Update the task metadata and prompt template. Changes are saved in place.",
        formAction: `/tasks/${encodeURIComponent(task.id)}`,
        submitLabel: "Save changes",
        backHref: buildTaskPath({ id: task.id }),
        backLabel: "Back to task",
        defaults: {
          title: task.config.title || "",
          description: task.config.description || "",
          path: task.config.path || "tasks",
          target: task.config.target || "workspaces",
          template: task.template || "",
          inputs: Array.isArray(task.inputs) ? task.inputs : []
        }
      })
    }))

    this.app.post("/tasks", ex(async (req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {}
      const sourceWorkspace = normalizeTaskBuilderSourceWorkspace(body.sourceWorkspaceCwd)
      let parsedInputs = []
      if (typeof body.inputsJson === "string" && body.inputsJson.trim()) {
        try {
          parsedInputs = parseTaskBuilderInputs(body.inputsJson)
        } catch (error) {
          const defaults = buildTaskBuilderDefaults(body, [], { sourceWorkspace })
          await renderTaskBuilderPage(req, res, {
            error: "Inputs JSON is invalid.",
            allowTargetSelection: !defaults.lockTargetSelection,
            defaults
          })
          return
        }
      }
      const defaults = buildTaskBuilderDefaults(body, parsedInputs, { sourceWorkspace })
      if (defaults.rememberCurrentWorkspace) {
        if (defaults.target !== "workspaces") {
          await renderTaskBuilderPage(req, res, {
            error: "Current workspace can only be remembered for workspace tasks.",
            allowTargetSelection: !defaults.lockTargetSelection,
            defaults
          })
          return
        }
        if (!sourceWorkspace.cwd) {
          await renderTaskBuilderPage(req, res, {
            error: "Current workspace is no longer available to remember.",
            allowTargetSelection: !defaults.lockTargetSelection,
            defaults
          })
          return
        }
        const sourceStats = await fs.promises.stat(sourceWorkspace.cwd).catch(() => null)
        if (!sourceStats || !sourceStats.isDirectory()) {
          await renderTaskBuilderPage(req, res, {
            error: "Current workspace could not be found.",
            allowTargetSelection: !defaults.lockTargetSelection,
            defaults
          })
          return
        }
      }

      try {
        const task = await taskPackages.createLocalTaskPackage({
          rawConfig: {
            title: typeof body.title === "string" ? body.title : "",
            description: typeof body.description === "string" ? body.description : "",
            path: "tasks",
            target: typeof body.target === "string" ? body.target : "",
            inputs: parsedInputs
          },
          template: typeof body.template === "string" ? body.template : ""
        })
        if (defaults.rememberCurrentWorkspace) {
          const workspaceRef = taskWorkspaceLinks.createWorkspaceRef("workspaces", sourceWorkspace.cwd)
          if (!workspaceRef) {
            await taskPackages.deleteTaskPackage(task.id).catch(() => {})
            throw new Error("Failed to remember current workspace.")
          }
          try {
            await taskWorkspaceLinks.touchTaskWorkspace(task.id, workspaceRef)
          } catch (error) {
            await taskPackages.deleteTaskPackage(task.id).catch(() => {})
            throw error
          }
        }
        res.redirect(buildTaskPath({ id: task.id }))
      } catch (error) {
        await renderTaskBuilderPage(req, res, {
          error: error && error.message ? error.message : "Failed to create task.",
          allowTargetSelection: !defaults.lockTargetSelection,
          defaults
        })
      }
    }))

    this.app.post("/tasks/:id", ex(async (req, res) => {
      const taskId = typeof req.params.id === "string" ? req.params.id.trim() : ""
      if (!taskPackages.normalizeTaskId(taskId)) {
        res.status(400).send("Invalid task id.")
        return
      }
      const body = req.body && typeof req.body === "object" ? req.body : {}
      let parsedInputs = []
      if (typeof body.inputsJson === "string" && body.inputsJson.trim()) {
        try {
          parsedInputs = parseTaskBuilderInputs(body.inputsJson)
        } catch (_) {
          await renderTaskBuilderPage(req, res, {
            mode: "edit",
            allowTargetSelection: false,
            pageTitle: "Edit Task",
            titleText: "Edit task.",
            descriptionText: "Update the task metadata and prompt template. Changes are saved in place.",
            formAction: `/tasks/${encodeURIComponent(taskId)}`,
            submitLabel: "Save changes",
            backHref: buildTaskPath({ id: taskId }),
            backLabel: "Back to task",
            error: "Inputs JSON is invalid.",
            defaults: buildTaskBuilderDefaults(body, [])
          })
          return
        }
      }

      try {
        const task = await taskPackages.updateTaskPackage({
          id: taskId,
          rawConfig: {
            title: typeof body.title === "string" ? body.title : "",
            description: typeof body.description === "string" ? body.description : "",
            path: "tasks",
            target: typeof body.target === "string" ? body.target : "",
            inputs: parsedInputs
          },
          template: typeof body.template === "string" ? body.template : ""
        })
        res.redirect(buildTaskPath({ id: task.id }))
      } catch (error) {
        await renderTaskBuilderPage(req, res, {
          mode: "edit",
          allowTargetSelection: false,
          pageTitle: "Edit Task",
          titleText: "Edit task.",
          descriptionText: "Update the task metadata and prompt template. Changes are saved in place.",
          formAction: `/tasks/${encodeURIComponent(taskId)}`,
          submitLabel: "Save changes",
          backHref: buildTaskPath({ id: taskId }),
          backLabel: "Back to task",
          error: error && error.message ? error.message : "Failed to save task changes.",
          defaults: buildTaskBuilderDefaults(body, parsedInputs)
        })
      }
    }))

    this.app.post("/tasks/:id/delete", ex(async (req, res) => {
      const taskId = typeof req.params.id === "string" ? req.params.id.trim() : ""
      if (!taskPackages.normalizeTaskId(taskId)) {
        res.status(400).send("Invalid task id.")
        return
      }
      try {
        await taskPackages.deleteTaskPackage(taskId)
        await taskWorkspaceLinks.removeTask(taskId).catch(() => {})
        res.redirect("/tasks")
      } catch (error) {
        const message = error && error.message ? error.message : "Failed to delete task."
        res.redirect(`/tasks?error=${encodeURIComponent(message)}`)
      }
    }))

    const handleTaskRunRequest = ex(async (req, res) => {
      const requestedId = typeof req.query.id === "string" ? req.query.id.trim() : ""
      const requestedRef = typeof req.query.ref === "string" ? req.query.ref.trim() : ""
      const selectedTool = typeof req.query.tool === "string" ? req.query.tool.trim() : ""
      const inputValues = taskPackages.extractInputValues(req.query)
      const folderName = typeof req.query.folderName === "string" ? req.query.folderName.trim() : ""

      if (!requestedId && !requestedRef) {
        res.redirect("/tasks")
        return
      }
      if (requestedId && !taskPackages.normalizeTaskId(requestedId)) {
        res.status(400).send("Invalid task id.")
        return
      }

      const resolvedTask = await resolveTaskForOpen({
        id: requestedId,
        ref: requestedRef
      })
      if (resolvedTask.invalid) {
        await this.renderInvalidContentPage(req, res, resolvedTask.invalid, {
          sidebarSelected: "tasks",
          backHref: "/tasks",
          backLabel: "Back to Tasks",
        })
        return
      }
      if (!resolvedTask.task) {
        if (requestedId && !requestedRef) {
          res.status(404).send("Task not found.")
          return
        }
        await renderTaskInstallPage(req, res, {
          ref: requestedRef,
          returnTo: req.originalUrl,
          selectedTool,
          inputValues
        })
        return
      }

      const task = resolvedTask.task
      await renderTaskLaunchPage(req, res, task, {
        selectedTool,
        inputValues,
        folderName
      })
    })
    this.app.get("/task", handleTaskRunRequest)

    const handleTaskInstallRequest = ex(async (req, res) => {
      const ref = typeof req.body?.ref === "string" ? req.body.ref.trim() : ""
      const returnTo = sanitizeLocalRedirectPath(
        typeof req.body?.returnTo === "string" ? req.body.returnTo.trim() : "",
        buildTaskPath({ ref })
      )
      try {
        const task = await taskPackages.installRemoteTaskPackage({ ref })
        if (returnTo) {
          res.redirect(returnTo)
          return
        }
        res.redirect(buildTaskPath({ id: task.id }))
      } catch (error) {
        await renderTaskInstallPage(req, res, {
          ref,
          returnTo,
          error: error && error.message ? error.message : "Failed to install task."
        })
      }
    })
    this.app.post("/task/install", handleTaskInstallRequest)

    const handleTaskStartRequest = ex(async (req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {}
      const requestedId = typeof body.id === "string" ? body.id.trim() : ""
      const requestedRef = typeof body.ref === "string" ? body.ref.trim() : ""
      const selectedTool = typeof body.tool === "string" ? body.tool.trim() : ""
      const inputValues = taskPackages.extractInputValues(body)
      const folderNameInput = typeof body.folderName === "string" ? body.folderName.trim() : ""
      if (requestedId && !taskPackages.normalizeTaskId(requestedId)) {
        res.status(400).send("Invalid task id.")
        return
      }

      const resolvedTask = await resolveTaskForOpen({
        id: requestedId,
        ref: requestedRef
      })
      if (resolvedTask.invalid) {
        await this.renderInvalidContentPage(req, res, resolvedTask.invalid, {
          sidebarSelected: "tasks",
          backHref: "/tasks",
          backLabel: "Back to Tasks",
        })
        return
      }
      if (!resolvedTask.task) {
        res.status(404).send("Task not found.")
        return
      }
      const task = resolvedTask.task

      const missingRequired = task.inputs.filter((input) => {
        if (!input.required) {
          return false
        }
        return !inputValues[input.name] || !inputValues[input.name].trim()
      })
      if (missingRequired.length > 0) {
        await renderTaskLaunchPage(req, res, task, {
          selectedTool,
          inputValues,
          folderName: folderNameInput,
          error: `Missing required input${missingRequired.length === 1 ? "" : "s"}: ${missingRequired.map((input) => input.label).join(", ")}.`
        })
        return
      }
      if (!selectedTool) {
        await renderTaskLaunchPage(req, res, task, {
          selectedTool,
          inputValues,
          folderName: folderNameInput,
          error: "A plugin must be selected."
        })
        return
      }

      const pluginHref = resolveUniversalLauncherPluginHref(selectedTool)
      const launchTarget = getTaskLaunchTarget(task.config)
      const launchRoot = getTaskLaunchRoot(task.config)
      let folderName = folderNameInput
      if (!folderName) {
        if (launchTarget === "workspaces") {
          folderName = await suggestTaskWorkspaceName(task)
        } else {
          await renderTaskLaunchPage(req, res, task, {
            selectedTool,
            inputValues,
            folderName: "",
            error: "Folder name is required."
          })
          return
        }
      }

      const prompt = taskPackages.applyTemplateValues(task.template, filterFilledTaskInputValues(inputValues)).trim()
      if (!prompt) {
        await renderTaskLaunchPage(req, res, task, {
          selectedTool,
          inputValues,
          folderName: folderNameInput || folderName,
          error: "The rendered task prompt is empty."
        })
        return
      }

      if (launchTarget === "api") {
        try {
          const payload = await prepareUniversalCreateApp({
            name: folderName,
            prompt,
            tool: selectedTool,
            uploadToken: ""
          })
          if (payload && payload.ok) {
            await this.refreshTopLevelAppInventory()
          }
          res.redirect(payload.url)
        } catch (error) {
          await renderTaskLaunchPage(req, res, task, {
            selectedTool,
            inputValues,
            folderName: folderNameInput || folderName,
            error: error && error.message ? error.message : "Failed to create app."
          })
        }
        return
      }

      if (launchTarget === "plugin") {
        try {
          const payload = await prepareUniversalLauncherTarget({
            type: "create_plugin",
            name: folderName,
            prompt,
            tool: selectedTool,
            uploadToken: ""
          })
          res.redirect(payload.url)
        } catch (error) {
          await renderTaskLaunchPage(req, res, task, {
            selectedTool,
            inputValues,
            folderName: folderNameInput || folderName,
            error: error && error.message ? error.message : "Failed to initialize task folder."
          })
        }
        return
      }

      let targetPath
      try {
        targetPath = await createLauncherTargetFolder(launchRoot, folderName)
      } catch (error) {
        await renderTaskLaunchPage(req, res, task, {
          selectedTool,
          inputValues,
          folderName: folderNameInput || folderName,
          error: error && error.message ? error.message : "Failed to create task folder."
        })
        return
      }

	      try {
	        await bootstrapLauncherInstructionFiles(targetPath)
	      } catch (error) {
	        await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
	        await renderTaskLaunchPage(req, res, task, {
	          selectedTool,
	          inputValues,
	          folderName: folderNameInput || folderName,
	          error: error && error.message ? error.message : "Failed to initialize task folder."
	        })
	        return
	      }
	      try {
	        await persistLauncherPromptContext(targetPath, {
	          prompt,
	          includeSpec: true,
	          includeRequest: usesWorkspaceTaskTarget(task.config)
	        })
	      } catch (error) {
	        await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
	        await renderTaskLaunchPage(req, res, task, {
	          selectedTool,
	          inputValues,
	          folderName: folderNameInput || folderName,
	          error: error && error.message ? error.message : "Failed to write task instructions."
	        })
	        return
	      }
	      if (launchTarget === "workspaces") {
	        const workspaceRef = taskWorkspaceLinks.createWorkspaceRef("workspaces", targetPath)
	        if (!workspaceRef) {
	          await renderTaskLaunchPage(req, res, task, {
	            selectedTool,
	            inputValues,
	            folderName: folderNameInput || folderName,
	            error: "Failed to remember the created workspace."
	          })
	          return
	        }
	        try {
	          await taskWorkspaceLinks.touchTaskWorkspace(task.id, workspaceRef)
	        } catch (error) {
	          await renderTaskLaunchPage(req, res, task, {
	            selectedTool,
	            inputValues,
	            folderName: folderNameInput || folderName,
	            error: error && error.message ? error.message : "Failed to remember the created workspace."
	          })
	          return
	        }
	      }

	      const params = new URLSearchParams()
      params.set("cwd", targetPath)
      params.set("chrome", "full")
      params.set("prompt", prompt)
      res.redirect(`${pluginHref}?${params.toString()}`)
    })
    this.app.post("/task/start", handleTaskStartRequest)

    this.app.get("/home", renderHomePage)

    const normalizePathForComparison = (value) => {
      if (typeof value !== "string" || value.trim().length === 0) {
        return ""
      }
      let resolved = path.resolve(value.trim())
      if (process.platform === "win32") {
        resolved = resolved.toLowerCase()
      }
      return resolved
    }
    const isPathWithin = (candidate, parent) => {
      const normalizedCandidate = normalizePathForComparison(candidate)
      const normalizedParent = normalizePathForComparison(parent)
      if (!normalizedCandidate || !normalizedParent) {
        return false
      }
      if (normalizedCandidate === normalizedParent) {
        return true
      }
      const withSep = normalizedParent.endsWith(path.sep) ? normalizedParent : `${normalizedParent}${path.sep}`
      return normalizedCandidate.startsWith(withSep)
    }
    const resolveTerminalGitPath = (inputPath) => {
      if (typeof inputPath !== "string") {
        return null
      }
      const trimmed = inputPath.trim()
      if (!trimmed) {
        return null
      }
      return path.resolve(trimmed)
    }
    const handleTerminalGitResetFiles = createTerminalGitResetHandler({
      kernel: this.kernel,
      git,
      fs,
      path,
      execFile,
      resolveRepoPath: resolveTerminalGitPath,
      isPathWithin,
      getTerminalWorkspacesRoot
    })

    this.app.post("/terminals/deploy/local", ex(async (req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {}
      const folderName = typeof body.folderName === "string" ? body.folderName.trim() : ""
      const sessionTerminalId = typeof body.terminal_id === "string" ? body.terminal_id.trim() : ""
      const sessionUri = typeof body.sessionUri === "string" ? body.sessionUri.trim().toLowerCase() : ""
      const sessionCwdHint = typeof body.sessionCwd === "string" ? body.sessionCwd.trim() : ""

      if (!folderName) {
        res.status(400).json({
          ok: false,
          error: "folderName is required"
        })
        return
      }
      if (folderName === "." || folderName === ".." || /[\\/]/.test(folderName) || folderName.includes("\0")) {
        res.status(400).json({
          ok: false,
          error: "Invalid folder name"
        })
        return
      }

      const registryPath = this.kernel.path("cache", "terminals", "sessions.json")
      let registryItems = []
      try {
        const rawRegistry = await fs.promises.readFile(registryPath, "utf8")
        const parsedRegistry = JSON.parse(rawRegistry)
        if (parsedRegistry && Array.isArray(parsedRegistry.items)) {
          registryItems = parsedRegistry.items
        }
      } catch (error) {
      }

      let sourcePath = ""
      if (sessionTerminalId) {
        for (let i = 0; i < registryItems.length; i++) {
          const entry = registryItems[i]
          const entryTerminalId = entry && typeof entry.terminal_id === "string" ? entry.terminal_id.trim() : ""
          const entryCwd = entry && typeof entry.cwd === "string" ? entry.cwd.trim() : ""
          if (entryTerminalId && entryCwd && entryTerminalId === sessionTerminalId) {
            sourcePath = entryCwd
            break
          }
        }
      }

      if (sessionUri) {
        for (let i = 0; i < registryItems.length; i++) {
          const entry = registryItems[i]
          const entryUri = entry && typeof entry.uri === "string" ? entry.uri.trim().toLowerCase() : ""
          const entryCwd = entry && typeof entry.cwd === "string" ? entry.cwd.trim() : ""
          if (entryUri && entryCwd && entryUri === sessionUri) {
            sourcePath = entryCwd
            break
          }
        }
      }

      if (!sourcePath && sessionCwdHint) {
        const normalizedHint = normalizePathForComparison(sessionCwdHint)
        for (let i = 0; i < registryItems.length; i++) {
          const entry = registryItems[i]
          const entryCwd = entry && typeof entry.cwd === "string" ? entry.cwd.trim() : ""
          if (entryCwd && normalizePathForComparison(entryCwd) === normalizedHint) {
            sourcePath = entryCwd
            break
          }
        }
        if (!sourcePath) {
          const workspacesRoot = this.kernel.path("workspaces")
          if (isPathWithin(normalizedHint, workspacesRoot)) {
            sourcePath = normalizedHint
          }
        }
      }

      if (!sourcePath) {
        res.status(400).json({
          ok: false,
          error: "Current session folder not found."
        })
        return
      }

      let sourceStats = null
      try {
        sourceStats = await fs.promises.stat(sourcePath)
      } catch (error) {
      }
      if (!sourceStats || !sourceStats.isDirectory()) {
        res.status(400).json({
          ok: false,
          error: "Current session folder not found."
        })
        return
      }

      const apiRoot = this.kernel.path("api")
      await fs.promises.mkdir(apiRoot, { recursive: true })
      const targetPath = this.kernel.path("api", folderName)
      const normalizedSourcePath = normalizePathForComparison(sourcePath)
      const normalizedTargetPath = normalizePathForComparison(targetPath)
      if (!normalizedTargetPath || !isPathWithin(normalizedTargetPath, apiRoot)) {
        res.status(400).json({
          ok: false,
          error: "Invalid destination path."
        })
        return
      }
      if (isPathWithin(normalizedTargetPath, normalizedSourcePath)) {
        res.status(400).json({
          ok: false,
          error: "Invalid deployment target."
        })
        return
      }

      const targetExists = await fs.promises.access(targetPath, fs.constants.F_OK).then(() => true).catch(() => false)
      if (targetExists) {
        res.json({
          ok: false,
          code: "exists",
          error: "Folder already exists"
        })
        return
      }

      try {
        await fs.promises.cp(sourcePath, targetPath, { recursive: true })
      } catch (error) {
        res.status(500).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to copy folder."
        })
        return
      }

      await this.refreshTopLevelAppInventory()
      res.json({
        ok: true,
        folder: folderName,
        path: targetPath
      })
    }))

    this.app.get("/terminals/workspaces/suggest", ex(async (req, res) => {
      const folderName = await generateTerminalWorkspaceFolderName()
      res.json({
        ok: true,
        folder: folderName,
        root: path.resolve(getTerminalWorkspacesRoot())
      })
    }))

    this.app.post("/terminals/workspaces/create", ex(async (req, res) => {
      const requestedFolderName = typeof req.body?.folderName === "string"
        ? req.body.folderName.trim()
        : ""
      const folderName = requestedFolderName || await generateTerminalWorkspaceFolderName()
      if (!isValidTerminalWorkspaceName(folderName)) {
        res.status(400).json({
          ok: false,
          error: "Invalid workspace name."
        })
        return
      }
      const workspacesRoot = path.resolve(getTerminalWorkspacesRoot())
      await fs.promises.mkdir(workspacesRoot, { recursive: true })
      const workspacePath = path.resolve(workspacesRoot, folderName)
      if (!isPathWithin(workspacePath, workspacesRoot)) {
        res.status(400).json({
          ok: false,
          error: "Invalid workspace path."
        })
        return
      }
      const alreadyExists = await fs.promises.access(workspacePath, fs.constants.F_OK).then(() => true).catch(() => false)
      if (alreadyExists) {
        res.status(409).json({
          ok: false,
          code: "exists",
          error: "Workspace already exists."
        })
        return
      }
      await fs.promises.mkdir(workspacePath, { recursive: false })
      try {
        await initializeTerminalWorkspaceGitRepository(workspacePath)
      } catch (error) {
        await fs.promises.rm(workspacePath, { recursive: true, force: true }).catch(() => {})
        res.status(500).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to initialize workspace."
        })
        return
      }
      res.json({
        ok: true,
        folder: folderName,
        cwd: workspacePath
      })
    }))
    this.app.post("/launcher/prepare-task", ex(async (req, res) => {
      try {
        const body = req.body && typeof req.body === "object" ? req.body : {}
        const taskId = typeof body.taskId === "string" ? body.taskId.trim() : ""
        const workspaceMode = typeof body.workspaceMode === "string" ? body.workspaceMode.trim().toLowerCase() : "new"
        const requestedWorkspaceRef = typeof body.workspaceRef === "string" ? body.workspaceRef.trim() : ""
        const requestedWorkspaceName = typeof body.workspaceName === "string" ? body.workspaceName.trim() : ""
        const selectedTool = typeof body.tool === "string" ? body.tool.trim() : ""
        const uploadToken = typeof body.uploadToken === "string" ? body.uploadToken.trim() : ""

        if (!taskPackages.normalizeTaskId(taskId)) {
          res.status(400).json({
            ok: false,
            error: "Invalid task id."
          })
          return
        }
        if (!selectedTool) {
          res.status(400).json({
            ok: false,
            error: "A plugin must be selected."
          })
          return
        }

        const task = await taskPackages.resolveTaskPackage({ id: taskId })
        if (!task) {
          res.status(404).json({
            ok: false,
            error: "Task not found."
          })
          return
        }
        if (!usesWorkspaceTaskTarget(task.config)) {
          res.status(400).json({
            ok: false,
            error: "Only workspace tasks can launch from Ask Pinokio."
          })
          return
        }

        const inputValues = extractTaskInputValuesFromPayload(body)
        const missingRequired = task.inputs.filter((input) => {
          if (!input.required) {
            return false
          }
          return !inputValues[input.name] || !inputValues[input.name].trim()
        })
        if (missingRequired.length > 0) {
          res.status(400).json({
            ok: false,
            error: `Missing required input${missingRequired.length === 1 ? "" : "s"}: ${missingRequired.map((input) => input.label).join(", ")}.`
          })
          return
        }

        const prompt = taskPackages.applyTemplateValues(task.template, filterFilledTaskInputValues(inputValues)).trim()
        if (!prompt) {
          res.status(400).json({
            ok: false,
            error: "The rendered task prompt is empty."
          })
          return
        }

        const pluginHref = resolveUniversalLauncherPluginHref(selectedTool)
        const launchRoot = getTaskLaunchRoot(task.config)
        let targetPath = ""
        let workspaceRef = ""
        let createdTarget = false

        if (workspaceMode === "reuse") {
          const links = await taskWorkspaceLinks.listTaskWorkspaces(task.id, {
            root: getTaskLaunchTarget(task.config),
            pruneMissing: true
          })
          workspaceRef = requestedWorkspaceRef
            ? taskWorkspaceLinks.normalizeWorkspaceRef(requestedWorkspaceRef)
            : (links.lastUsedRef || "")
          if (!workspaceRef) {
            res.status(400).json({
              ok: false,
              error: "No linked workspace is available for this task."
            })
            return
          }
          const linkedRefs = new Set(links.workspaces.map((workspace) => workspace.ref))
          if (!linkedRefs.has(workspaceRef)) {
            res.status(400).json({
              ok: false,
              error: "Workspace is not linked to this task."
            })
            return
          }
          targetPath = taskWorkspaceLinks.resolveWorkspaceRef(workspaceRef)
          const stats = await fs.promises.stat(targetPath).catch(() => null)
          if (!stats || !stats.isDirectory()) {
            res.status(404).json({
              ok: false,
              error: "Workspace not found."
            })
            return
          }
          if (!isPathWithin(targetPath, launchRoot)) {
            res.status(400).json({
              ok: false,
              error: "Invalid workspace path."
            })
            return
          }
        } else {
          const folderName = requestedWorkspaceName || await suggestTaskFolderName(launchRoot, task.config.title)
          targetPath = await createLauncherTargetFolder(launchRoot, folderName)
          createdTarget = true
          workspaceRef = taskWorkspaceLinks.createWorkspaceRef(getTaskLaunchTarget(task.config), targetPath)
          if (!workspaceRef) {
            throw new Error("Failed to create workspace link.")
          }
          if (uploadToken) {
            try {
              await copyLauncherUploadsToDir(uploadToken, targetPath)
            } catch (error) {
              await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
              throw error
            }
          }
        }

	        try {
	          await bootstrapLauncherInstructionFiles(targetPath)
	        } catch (error) {
	          if (createdTarget) {
	            await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
	          }
	          throw error
	        }
	        try {
	          await persistLauncherPromptContext(targetPath, {
	            prompt,
	            includeSpec: createdTarget,
	            includeRequest: true
	          })
	        } catch (error) {
	          if (createdTarget) {
	            await fs.promises.rm(targetPath, { recursive: true, force: true }).catch(() => {})
	          }
	          throw error
	        }

	        await taskWorkspaceLinks.touchTaskWorkspace(task.id, workspaceRef)

        const params = new URLSearchParams()
        params.set("cwd", targetPath)
        params.set("chrome", "full")
        params.set("session", createUniversalLauncherSessionId())
        params.set("prompt", prompt)

        res.json({
          ok: true,
          taskId: task.id,
          workspaceRef,
          created: createdTarget,
          cwd: targetPath,
          url: `${pluginHref}?${params.toString()}`
        })
      } catch (error) {
        const status = Number.isInteger(error && error.status) ? error.status : 500
        res.status(status).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to prepare task launcher."
        })
      }
    }))
    this.app.post("/launcher/prepare", ex(async (req, res) => {
      try {
        const body = req.body && typeof req.body === "object" ? req.body : {}
        const type = typeof body.type === "string" ? body.type.trim().toLowerCase() : ""
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : ""

        if (type !== "ask" && type !== "create_plugin") {
          res.status(400).json({
            ok: false,
            error: "Unsupported launcher type."
          })
          return
        }
        const payload = await prepareUniversalLauncherTarget({
          type,
          name: typeof body.name === "string" ? body.name : "",
          prompt,
          tool: typeof body.tool === "string" ? body.tool : "",
          uploadToken: typeof body.uploadToken === "string" ? body.uploadToken : ""
        })
        res.json(payload)
      } catch (error) {
        const status = Number.isInteger(error && error.status) ? error.status : 500
        res.status(status).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to prepare launcher target."
        })
      }
    }))
    this.app.post("/launcher/download", ex(async (req, res) => {
      try {
        const body = req.body && typeof req.body === "object" ? req.body : {}
        const intent = typeof body.intent === "string" ? body.intent.trim().toLowerCase() : ""
        const ref = typeof body.ref === "string" ? body.ref.trim() : ""
        const requestedFolderName = typeof body.name === "string" ? body.name.trim() : ""

        if (intent !== "create_app" && intent !== "create_plugin" && intent !== "ask") {
          res.status(400).json({
            ok: false,
            error: "Unsupported download target."
          })
          return
        }

        if (intent === "ask") {
          if (!ref) {
            res.status(400).json({
              ok: false,
              error: "Git URL is required."
            })
            return
          }
          const task = await taskPackages.installRemoteTaskPackage({ ref })
          res.json({
            ok: true,
            url: buildTaskPath({ id: task.id })
          })
          return
        }

        if (!requestedFolderName) {
          res.status(400).json({
            ok: false,
            error: "Folder name is required."
          })
          return
        }

        const rootDir = intent === "create_plugin"
          ? path.resolve(this.kernel.path("plugin"))
          : path.resolve(this.kernel.path("api"))
        const targetPath = await cloneLauncherRemoteRepo({
          rootDir,
          folderName: requestedFolderName,
          ref
        })

        if (intent === "create_app") {
          await this.refreshTopLevelAppInventory()
          res.json({
            ok: true,
            url: `/initialize/${encodeURIComponent(requestedFolderName)}`
          })
          return
        }

        const relativePluginPath = `plugin/${requestedFolderName}`
        res.json({
          ok: true,
          url: `/plugin?path=${encodeURIComponent(relativePluginPath)}&downloaded=1`
        })
      } catch (error) {
        const status = Number.isInteger(error && error.status) ? error.status : 500
        res.status(status).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to download from Git URL."
        })
      }
    }))
    this.app.post("/launcher/download/prepare", ex(async (req, res) => {
      try {
        const body = req.body && typeof req.body === "object" ? req.body : {}
        const prepared = await prepareLauncherDownload({
          intent: typeof body.intent === "string" ? body.intent : "",
          ref: typeof body.ref === "string" ? body.ref : "",
          name: typeof body.name === "string" ? body.name : ""
        })
        res.json({
          ok: true,
          ...prepared
        })
      } catch (error) {
        const status = Number.isInteger(error && error.status) ? error.status : 500
        res.status(status).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to prepare download."
        })
      }
    }))
    this.app.post("/launcher/download/finalize", ex(async (req, res) => {
      try {
        const body = req.body && typeof req.body === "object" ? req.body : {}
        const finalized = await finalizeLauncherDownload({
          intent: typeof body.intent === "string" ? body.intent : "",
          ref: typeof body.ref === "string" ? body.ref : "",
          name: typeof body.name === "string" ? body.name : "",
          id: typeof body.id === "string" ? body.id : ""
        })
        const intent = typeof body.intent === "string" ? body.intent.trim().toLowerCase() : ""
        if (intent === "create_app") {
          await this.refreshTopLevelAppInventory()
        }
        res.json({
          ok: true,
          ...finalized
        })
      } catch (error) {
        const status = Number.isInteger(error && error.status) ? error.status : 500
        res.status(status).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to finalize download."
        })
      }
    }))
    this.app.post("/launcher/create-app", ex(async (req, res) => {
      try {
        const body = req.body && typeof req.body === "object" ? req.body : {}
        const payload = await prepareUniversalCreateApp({
          name: body.name,
          prompt: body.prompt,
          tool: body.tool,
          uploadToken: body.uploadToken
        })
        if (payload && payload.ok) {
          await this.refreshTopLevelAppInventory()
        }
        res.json(payload)
      } catch (error) {
        const status = Number.isInteger(error && error.status) ? error.status : 500
        res.status(status).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to create app."
        })
      }
    }))

    this.app.get("/terminals/git/status", ex(async (req, res) => {
      const workspacePath = resolveTerminalGitPath(req.query && req.query.workspace ? String(req.query.workspace) : "")
      if (!workspacePath) {
        res.status(400).json({
          ok: false,
          error: "Valid workspace path is required."
        })
        return
      }
      const stats = await fs.promises.stat(workspacePath).catch(() => null)
      if (!stats || !stats.isDirectory()) {
        res.status(404).json({
          ok: false,
          error: "Workspace not found."
        })
        return
      }
      try {
        const status = await this.computeTerminalWorkspaceGitStatusByPath(workspacePath)
        res.json({
          ok: true,
          workspace: workspacePath,
          ...status
        })
      } catch (error) {
        console.error("[terminals git] status compute error", workspacePath, error)
        res.status(500).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to load git status.",
          totalChanges: 0,
          repos: [],
        })
      }
    }))

    this.app.post("/terminals/git/init", ex(async (req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {}
      const workspacePath = resolveTerminalGitPath(typeof body.workspacePath === "string" ? body.workspacePath : "")
      if (!workspacePath) {
        res.status(400).json({
          ok: false,
          error: "Valid workspace path is required."
        })
        return
      }
      const stats = await fs.promises.stat(workspacePath).catch(() => null)
      if (!stats || !stats.isDirectory()) {
        res.status(404).json({
          ok: false,
          error: "Workspace not found."
        })
        return
      }
      let alreadyInitialized = false
      try {
        const gitStats = await fs.promises.stat(path.join(workspacePath, ".git"))
        alreadyInitialized = gitStats.isDirectory() || gitStats.isFile()
      } catch (_) {
        alreadyInitialized = false
      }
      if (!alreadyInitialized) {
        try {
          await initializeTerminalWorkspaceGitRepository(workspacePath)
        } catch (error) {
          res.status(500).json({
            ok: false,
            error: error && error.message ? error.message : "Failed to initialize git."
          })
          return
        }
      }
      const status = await this.computeTerminalWorkspaceGitStatusByPath(workspacePath).catch(() => ({ totalChanges: 0, repos: [] }))
      res.json({
        ok: true,
        workspace: workspacePath,
        alreadyInitialized,
        ...status
      })
    }))

    this.app.get("/terminals/git/info", ex(async (req, res) => {
      const repoPath = resolveTerminalGitPath(req.query && req.query.repo ? String(req.query.repo) : "")
      if (!repoPath) {
        res.status(400).json({
          ok: false,
          error: "Valid repository path is required."
        })
        return
      }
      const stats = await fs.promises.stat(repoPath).catch(() => null)
      if (!stats || !stats.isDirectory()) {
        res.status(404).json({
          ok: false,
          error: "Repository not found."
        })
        return
      }
      const ref = req.query && typeof req.query.ref === "string" && req.query.ref.trim().length > 0
        ? req.query.ref.trim()
        : "HEAD"
      const summary = await this.getGitByDir(ref, repoPath)
      if (ref === "HEAD") {
        try {
          const headStatus = await this.getRepoHeadStatusByDir(repoPath)
          summary.changes = Array.isArray(headStatus.changes) ? headStatus.changes : []
          summary.git_commit_url = headStatus.git_commit_url || null
        } catch (error) {
          summary.changes = []
        }
      } else {
        const commitChanges = await this.getRepoCommitChangesByDir(repoPath, ref)
        summary.changes = Array.isArray(commitChanges.changes) ? commitChanges.changes : []
      }
      if (!summary.git_commit_url) {
        summary.git_commit_url = `/run/scripts/git/commit.json?cwd=${encodeURIComponent(repoPath)}&callback_target=parent&callback=$location.href`
      }
      summary.dir = repoPath
      res.json(summary)
    }))

    this.app.get("/terminals/git/commit", ex(async (req, res) => {
      const repoPath = resolveTerminalGitPath(req.query && req.query.repo ? String(req.query.repo) : "")
      if (!repoPath) {
        res.status(400).json({
          ok: false,
          error: "Valid repository path is required."
        })
        return
      }
      const stats = await fs.promises.stat(repoPath).catch(() => null)
      if (!stats || !stats.isDirectory()) {
        res.status(404).json({
          ok: false,
          error: "Repository not found."
        })
        return
      }
      const ref = req.query && typeof req.query.ref === "string" && req.query.ref.trim().length > 0
        ? req.query.ref.trim()
        : "HEAD"
      const payload = await this.getRepoCommitChangesByDir(repoPath, ref)
      res.json(payload)
    }))

    this.app.get("/terminals/git/diff", ex(async (req, res) => {
      const repoPath = resolveTerminalGitPath(req.query && req.query.repo ? String(req.query.repo) : "")
      if (!repoPath) {
        res.status(400).json({
          ok: false,
          error: "Valid repository path is required."
        })
        return
      }
      const stats = await fs.promises.stat(repoPath).catch(() => null)
      if (!stats || !stats.isDirectory()) {
        res.status(404).json({
          ok: false,
          error: "Repository not found."
        })
        return
      }
      const ref = req.query && typeof req.query.ref === "string" && req.query.ref.trim().length > 0
        ? req.query.ref.trim()
        : "HEAD"
      const repoRelativePath = req.query && typeof req.query.file === "string" ? req.query.file : ""
      if (!repoRelativePath || !repoRelativePath.trim()) {
        res.status(400).json({
          ok: false,
          error: "File path is required."
        })
        return
      }
      try {
        const payload = await this.getGitDiffByDir(repoPath, ref, repoRelativePath)
        res.json(payload)
      } catch (error) {
        res.status(400).json({
          ok: false,
          error: error && error.message ? error.message : "Failed to generate diff."
        })
      }
    }))

    this.app.post("/terminals/git/reset-files", ex(handleTerminalGitResetFiles))

    this.app.post("/terminals/sessions/summary", ex(async (req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {}
      const terminalId = typeof body.terminal_id === "string" ? body.terminal_id.trim() : ""
      const summary = typeof body.summary === "string" ? body.summary.trim() : ""
      const name = typeof body.name === "string" ? body.name.trim() : ""
      const requestedSessionId = typeof body.session === "string" ? body.session.trim() : ""
      const refreshRequested = body.refresh === true
        || body.refresh === 1
        || body.refresh === "1"
        || body.refresh === "true"
      const clearSessionRequested = body.clear_session === true
        || body.clear_session === 1
        || body.clear_session === "1"
        || body.clear_session === "true"
      const timestampRaw = body && Object.prototype.hasOwnProperty.call(body, "timestamp")
        ? String(body.timestamp || "").trim()
        : ""
      if (!terminalId) {
        res.status(400).json({
          ok: false,
          error: "terminal_id is required."
        })
        return
      }

      let resolvedSummary = summary
      let resolvedName = name || summary
      let resolvedTimestamp = timestampRaw

      const registry = await readTerminalSessionRegistry()
      const registryItems = coerceTerminalRegistryItems(registry.items)
      const registryEntry = registryItems.find((entry) => {
        const entryTerminalId = entry && typeof entry.terminal_id === "string" ? entry.terminal_id.trim() : ""
        return entryTerminalId === terminalId
      })
      if (!registryEntry) {
        res.status(404).json({
          ok: false,
          error: "Session not found in registry."
        })
        return
      }

      const existingRegistrySummary = typeof registryEntry.summary === "string" ? registryEntry.summary.trim() : ""
      const existingRegistryName = typeof registryEntry.name === "string" ? registryEntry.name.trim() : ""
      if (!resolvedSummary && existingRegistrySummary) {
        resolvedSummary = existingRegistrySummary
        resolvedName = existingRegistryName || existingRegistrySummary
        resolvedTimestamp = typeof registryEntry.timestamp === "string" ? registryEntry.timestamp : resolvedTimestamp
      }

      const mappedSessionIdFromRegistry = typeof registryEntry.provider_session_id === "string" && registryEntry.provider_session_id.trim().length > 0
        ? registryEntry.provider_session_id.trim()
        : ""
      let mappedSessionId = requestedSessionId || mappedSessionIdFromRegistry
      if (clearSessionRequested) {
        mappedSessionId = ""
        await upsertTerminalSessionRegistryEntry({
          terminal_id: terminalId,
          provider_session_id: null
        }).catch(() => {})
      }
      if (mappedSessionId && mappedSessionId !== mappedSessionIdFromRegistry) {
        await upsertTerminalSessionRegistryEntry({
          terminal_id: terminalId,
          provider_session_id: mappedSessionId
        }).catch(() => {})
      }

      if (!resolvedSummary) {
        res.status(404).json({
          ok: false,
          error: "No summary found for terminal session."
        })
        return
      }

      if (resolvedTimestamp) {
        const parsedTimestamp = parseSessionTimestamp(resolvedTimestamp)
        if (!(parsedTimestamp > 0)) {
          res.status(400).json({
            ok: false,
            error: "timestamp must be a valid date/time."
          })
          return
        }
      }
      const result = await updateTerminalSessionRegistrySummary({
        terminal_id: terminalId,
        summary: resolvedSummary,
        name: resolvedName,
        timestamp: resolvedTimestamp
      })
      res.json({
        ok: true,
        terminal_id: terminalId,
        provider_session_id: mappedSessionId || null,
        name: result && typeof result.name === "string" ? result.name : resolvedName,
        summary: result && typeof result.summary === "string" ? result.summary : resolvedSummary,
        timestamp: result && result.timestamp ? result.timestamp : new Date().toISOString(),
        matched: Boolean(result && result.matched),
        updated: Boolean(result && result.updated),
        refreshed: refreshRequested || !summary
      })
    }))

    const createManagedTerminalSession = async (body = {}) => {
      const failStart = (status, message) => {
        const error = new Error(message)
        error.status = status
        throw error
      }
      const providers = getTerminalStarterProviders()
      const providerMap = new Map(providers.map((provider) => [provider.key, provider]))
      const providerKey = typeof body.provider === "string" ? body.provider.trim().toLowerCase() : ""
      if (!providerMap.has(providerKey)) {
        failStart(400, "Unsupported provider")
      }

      const provider = providerMap.get(providerKey)
      const launchMode = normalizeTerminalLaunchMode(
        body && typeof body === "object"
          ? (body.launchMode || body.launch_mode)
          : "",
        provider && provider.defaultLaunchMode ? provider.defaultLaunchMode : "guarded"
      )
      const startCommand = buildTerminalStartCommand(provider, launchMode) || provider.startCommand || provider.command
      if (typeof startCommand !== "string" || startCommand.trim().length === 0) {
        failStart(500, `No start command configured for ${provider.label || provider.key || "provider"}.`)
      }
      const managedLaunchOverrides = {
        shell: null,
        env: {}
      }
      const isWindowsPlatform = (this.kernel && typeof this.kernel.platform === "string"
        ? this.kernel.platform
        : process.platform) === "win32"
      if (provider.key === "codex" || provider.key === "claude" || provider.key === "gemini") {
        managedLaunchOverrides.conda = { skip: true }
      }
      if (isWindowsPlatform && (provider.key === "codex" || provider.key === "claude")) {
        const gitBashPath = this.kernel.path("bin/miniforge/Library/bin/bash.exe")
        const bashExists = await fs.promises.access(gitBashPath, fs.constants.F_OK).then(() => true).catch(() => false)
        if (bashExists) {
          if (provider.key === "claude") {
            managedLaunchOverrides.env.CLAUDE_CODE_GIT_BASH_PATH = gitBashPath
          }
        }
      }
      const now = new Date()
      const pad = (value) => String(value).padStart(2, "0")
      const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      const shortId = Math.random().toString(36).slice(2, 8)
      const runId = `${timestamp}-${shortId}`
      const requestedWorkspacePath = typeof body.workspacePath === "string"
        ? body.workspacePath.trim()
        : ""
      const requestedWorkspaceName = typeof body.workspaceName === "string"
        ? body.workspaceName.trim()
        : ""
      const workspacesRoot = path.resolve(getTerminalWorkspacesRoot())
      await fs.promises.mkdir(workspacesRoot, { recursive: true })
      let sessionCwd = ""
      let workspaceFolderName = ""
      let createdWorkspaceForSession = false
      if (requestedWorkspacePath) {
        const resolvedWorkspacePath = path.resolve(requestedWorkspacePath)
        const stat = await fs.promises.stat(resolvedWorkspacePath).catch(() => null)
        if (!stat || !stat.isDirectory()) {
          failStart(400, "Workspace not found.")
        }
        sessionCwd = resolvedWorkspacePath
        workspaceFolderName = path.basename(resolvedWorkspacePath)
      } else {
        let selectedName = requestedWorkspaceName || await generateTerminalWorkspaceFolderName()
        if (!isValidTerminalWorkspaceName(selectedName)) {
          failStart(400, "Invalid workspace name.")
        }
        let candidatePath = path.resolve(workspacesRoot, selectedName)
        if (!isPathWithin(candidatePath, workspacesRoot)) {
          failStart(400, "Invalid workspace path.")
        }
        if (!requestedWorkspaceName) {
          let attempts = 0
          while (attempts < 64) {
            const exists = await fs.promises.access(candidatePath, fs.constants.F_OK).then(() => true).catch(() => false)
            if (!exists) {
              break
            }
            selectedName = await generateTerminalWorkspaceFolderName()
            candidatePath = path.resolve(workspacesRoot, selectedName)
            attempts += 1
          }
        }
        const exists = await fs.promises.access(candidatePath, fs.constants.F_OK).then(() => true).catch(() => false)
        if (exists) {
          failStart(409, "Workspace already exists.")
        }
        await fs.promises.mkdir(candidatePath, { recursive: false })
        sessionCwd = candidatePath
        workspaceFolderName = selectedName
        createdWorkspaceForSession = true
      }
      const terminalId = `${provider.key}:${workspaceFolderName}:${runId}`

      const availableSkills = await listTerminalSkills()
      const availableSkillMap = new Map(availableSkills.map((skill) => [skill.id, skill]))
      const requestedSkillIds = Array.isArray(body.skills) ? body.skills : []
      const requestedUploadToken = typeof body.uploadToken === "string" ? body.uploadToken.trim().toLowerCase() : ""
      const selectedSkills = []
      const selectedSkillSet = new Set()
      for (let i = 0; i < requestedSkillIds.length; i++) {
        const requested = typeof requestedSkillIds[i] === "string" ? requestedSkillIds[i].trim() : ""
        if (!requested || selectedSkillSet.has(requested)) {
          continue
        }
        if (!availableSkillMap.has(requested)) {
          continue
        }
        selectedSkillSet.add(requested)
        selectedSkills.push(availableSkillMap.get(requested))
      }

      if (requestedUploadToken && !/^[a-f0-9]{32}$/.test(requestedUploadToken)) {
        failStart(400, "Invalid upload token")
      }

      const resolveUploadCopyTarget = async (dir, filename) => {
        const safe = path.basename(filename || "file")
        const ext = path.extname(safe)
        const base = ext ? safe.slice(0, -ext.length) : safe
        let index = 0
        while (true) {
          const candidateName = index === 0 ? `${base}${ext}` : `${base}-${index}${ext}`
          const candidatePath = path.resolve(dir, candidateName)
          // session cwd is trusted and generated server-side; keep all uploads rooted to it.
          if (!candidatePath.startsWith(dir + path.sep)) {
            throw new Error("Invalid upload target")
          }
          try {
            await fs.promises.access(candidatePath, fs.constants.F_OK)
            index += 1
          } catch (_) {
            return candidatePath
          }
        }
      }

      await fs.promises.mkdir(sessionCwd, { recursive: true })
      if (createdWorkspaceForSession) {
        try {
          await initializeTerminalWorkspaceGitRepository(sessionCwd)
        } catch (error) {
          await fs.promises.rm(sessionCwd, { recursive: true, force: true }).catch(() => {})
          failStart(500, error && error.message ? error.message : "Failed to initialize workspace.")
        }
      }
      const copiedUploads = []
      if (requestedUploadToken) {
        const uploadDir = path.resolve(this.kernel.path("tmp", "create", requestedUploadToken))
        const uploadStat = await fs.promises.stat(uploadDir).catch(() => null)
        if (!uploadStat || !uploadStat.isDirectory()) {
          failStart(400, "Uploaded files not found. Please add files again.")
        }
        try {
          const uploadEntries = await fs.promises.readdir(uploadDir, { withFileTypes: true })
          for (let i = 0; i < uploadEntries.length; i++) {
            const entry = uploadEntries[i]
            if (!entry || !entry.isFile()) {
              continue
            }
            const sourceName = path.basename(entry.name || "")
            if (!sourceName) {
              continue
            }
            const sourcePath = path.resolve(uploadDir, sourceName)
            if (!sourcePath.startsWith(uploadDir + path.sep)) {
              continue
            }
            const targetPath = await resolveUploadCopyTarget(sessionCwd, sourceName)
            await fs.promises.copyFile(sourcePath, targetPath)
            const targetStat = await fs.promises.stat(targetPath).catch(() => null)
            copiedUploads.push({
              name: path.basename(targetPath),
              size: targetStat && Number.isFinite(targetStat.size) ? targetStat.size : 0
            })
          }
        } finally {
          await fs.promises.rm(uploadDir, { recursive: true, force: true }).catch(() => {})
        }
      }

      const skillContext = await materializeTerminalSkillContext(sessionCwd, provider.key, selectedSkills)
      const metadataPath = path.resolve(sessionCwd, ".pinokio-terminal.json")
      let existingMetadata = {}
      try {
        const rawMetadata = await fs.promises.readFile(metadataPath, "utf8")
        const parsedMetadata = JSON.parse(rawMetadata)
        if (parsedMetadata && typeof parsedMetadata === "object") {
          existingMetadata = parsedMetadata
        }
      } catch (_) {
      }
      const previousSessions = Array.isArray(existingMetadata.sessions)
        ? existingMetadata.sessions.filter((entry) => entry && typeof entry === "object")
        : []
      const currentSessionRecord = {
        provider: provider.key,
        label: provider.label,
        terminal_id: terminalId,
        created_at: now.toISOString(),
        launch_mode: launchMode,
        command: startCommand,
        skill_context: skillContext && skillContext.activePath ? skillContext.activePath : null,
        skills: skillContext && Array.isArray(skillContext.selected) ? skillContext.selected : [],
        uploaded_files: copiedUploads
      }
      const nextSessions = previousSessions.concat([currentSessionRecord]).slice(-256)
      await fs.promises.writeFile(metadataPath, JSON.stringify({
        workspace: workspaceFolderName,
        cwd: sessionCwd,
        updated_at: now.toISOString(),
        sessions: nextSessions
      }, null, 2), "utf8")

      const params = new URLSearchParams()
      params.set("path", sessionCwd)
      params.set("cwd", sessionCwd)
      params.set("terminal_id", terminalId)
      params.set("message", startCommand)
      params.set("input", "1")
      if (managedLaunchOverrides.shell) {
        params.set("shell", managedLaunchOverrides.shell)
      }
      const managedLaunchEnvEntries = Object.entries(managedLaunchOverrides.env)
      for (let i = 0; i < managedLaunchEnvEntries.length; i++) {
        const [key, value] = managedLaunchEnvEntries[i]
        if (typeof key !== "string" || typeof value !== "string" || !key || !value) {
          continue
        }
        params.set(`env.${key}`, value)
      }
      if (managedLaunchOverrides.conda && typeof managedLaunchOverrides.conda === "object") {
        const managedLaunchCondaEntries = Object.entries(managedLaunchOverrides.conda)
        for (let i = 0; i < managedLaunchCondaEntries.length; i++) {
          const [key, value] = managedLaunchCondaEntries[i]
          if (typeof key !== "string" || !key) {
            continue
          }
          params.set(`conda.${key}`, String(value))
        }
      }
      const safeWorkspaceName = workspaceFolderName && workspaceFolderName.trim().length > 0
        ? workspaceFolderName.replace(/[^A-Za-z0-9._-]+/g, "-")
        : "workspace"
      const route = `/shell/start-${provider.key}-${safeWorkspaceName}-${runId}`
      const url = `${route}?${params.toString()}`

      // Persist an optimistic registry row immediately so list identity is canonical.
      const optimisticUri = `${provider.key}:launch:${terminalId}`
      const optimisticEntry = {
        name: `${provider.label} · ${workspaceFolderName}`,
        description: `${provider.label} · ${sessionCwd || "cwd unavailable"}`,
        provider: provider.key,
        uri: optimisticUri,
        index: `launch:${terminalId}`,
        url,
        browser_url: url,
        resume_capable: true,
        resume_disabled_reason: null,
        fork_url: "",
        fork_capable: false,
        fork_disabled_reason: "Fork disabled in workspace mode.",
        filepath: sessionCwd || "",
        provider_label: provider.label || provider.key || "Session",
        cwd: sessionCwd || "",
        workspace_name: workspaceFolderName || "",
        workspace_path: sessionCwd || "",
        summary: null,
        timestamp: now.toISOString(),
        terminal_id: terminalId,
        launch_mode: launchMode,
        command: startCommand
      }
      await upsertTerminalSessionRegistryEntry(optimisticEntry)
      return {
        ok: true,
        provider: provider.key,
        label: provider.label,
        cwd: sessionCwd,
        workspace: workspaceFolderName,
        workspace_path: sessionCwd,
        name: `${provider.label} · ${workspaceFolderName}`,
        terminal_id: terminalId,
        index: `launch:${terminalId}`,
        uri: `${provider.key}:launch:${terminalId}`,
        timestamp: now.toISOString(),
        launch_mode: launchMode,
        url,
        skills: skillContext && Array.isArray(skillContext.selected)
          ? skillContext.selected.map((skill) => ({ id: skill.id, label: skill.label }))
          : [],
        files: copiedUploads
      }
    }

    this.app.post("/terminals/start", ex(async (req, res) => {
      try {
        const payload = await createManagedTerminalSession(req.body && typeof req.body === "object" ? req.body : {})
        res.json(payload)
      } catch (error) {
        const status = Number.isInteger(error && error.status) ? error.status : 500
        res.status(status).json({
          error: error && error.message ? error.message : "Failed to start terminal session."
        })
      }
    }))


    this.app.get("/bundle/:name", ex(async (req, res) => {
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset(req.params.name),
      })
      if (!requirements_pending && install_required) {
        res.json({
          available: false,
        })
      } else {
        res.json({
          available: true,
        })
      }
    }))

    this.app.get("/init", ex(async (req, res) => {
      /*
        option 1: new vs. clone
        - new|clone
        
        option 2: type
          - empty
          - cli app
          - documentation
          - nodejs project
          - python project
            - gradio + torch

        option 3: ai vs. empty
          - prompt

      */

      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("dev"),
      })
      if (!requirements_pending && install_required) {
        res.redirect(`/setup/dev?callback=${req.originalUrl}`)
        return
      }

      const peerAccess = await this.composePeerAccessPayload()
      let list = this.getPeers()
      let ai = await this.kernel.proto.ai()
      ai = [{
        title: "Use your own AI recipe",
        description: "Enter your own markdown instruction for AI",
        placeholder: "(example: 'build a launcher for https://github.com/comfyanonymous/ComfyUI)",
        meta: {},
        content: ""
      }].concat(ai)
      res.render("init/index", {
        list,
        ai,
        current_host: this.kernel.peer.host,
        ...peerAccess,
        cwd: this.kernel.path("api"),
        name: null,
//        name: req.params.name,
        portal: this.portal,
//        items,
        logo: this.logo,
        platform: this.kernel.platform,
        theme: this.theme,
        agent: req.agent,
        kernel: this.kernel,
      })
      /*
      let config = safeStructuredClone(this.kernel.proto.config)
      console.log(config)
      config = this.renderMenu2(config, {
        cwd: req.query.path,
        href: "/prototype/show",
        path: this.kernel.path("prototype/system"),
        web_path: "/asset/prototype/system"
      })
      res.render("prototype/index", {
        config,
        path: req.query.path,
        portal: this.portal,
//        items,
        logo: this.logo,
        platform: this.kernel.platform,
        theme: this.theme,
        agent: this.agent,
        kernel: this.kernel,
      })
      */
    }))
    this.app.get("/check_router_up", ex(async (req, res) => {
      let response = await this.check_router_up()
      res.json(response)
    }))

    /*
    GET /connect => display connection options
    - huggingface
    - github
    */
    registerConnectRoutes(this.app, {
      getPageContext: (req) => ({
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent
      }),
      getGithubConnection: (options) => this.get_github_connection(options),
      getProviderConnection: (provider, options) => this.kernel.connect.connected(provider, options)
    })
    /*
    *  GET /connect/x
    *  GET /connect/discord
    */
    this.app.get("/connect/:provider", ex(async (req, res) => {
      const providerUsesDeviceLogin = req.params.provider === "huggingface"
      const setupMode = providerUsesDeviceLogin ? "connect" : "network"

      // check if all the connect related modules are installed
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset(setupMode),
      })
      if (!requirements_pending && install_required) {
        console.log("REDIRECT", req.params.provider)
        res.redirect(`/setup/${setupMode}?callback=/connect/${req.params.provider}`)
        return
      }

      if (!providerUsesDeviceLogin) {
        let https_running = false
        try {
          let res = await axios.get(`http://127.0.0.1:2019/config/`, {
            timeout: 2000
          })
          let test = /pinokio\.localhost/.test(JSON.stringify(res.data))
          if (test) {
            https_running = true
          }
        } catch (e) {
          console.log(e)
        }
        if (!https_running) {
//        res.json({ error: "pinokio.host not yet available" })
          res.redirect(`/setup/${setupMode}?callback=/connect/${req.params.provider}`)
          return
        }

        // check if pinokio.localhost router is running
        let router_running = false
        let router = this.kernel.router.published()
        for(let ip in router) {
          let domains = router[ip]
          if (domains.includes("pinokio.localhost")) {
            router_running = true
            break
          }
        }
        if (!router_running) {
//        res.json({ error: "pinokio.localhost not yet available" })
          res.redirect(`/setup/${setupMode}?callback=/connect/${req.params.provider}`)
          return
        }
      }


      let readme = ""
      let id = ""
      try {
        readme = await this.kernel.connect[req.params.provider].readme()
        id = this.kernel.connect[req.params.provider].id
      } catch (e) {
      }
      //res.render(`connect/${req.params.provider}`, {
      const config = this.kernel.connect.config[req.params.provider]
      const isPinokioHost = req.hostname === 'pinokio.localhost'
      const renderProtocol = isPinokioHost ? 'https' : 'http'
      res.render(providerUsesDeviceLogin ? `connect/huggingface` : `connect/index`, {
        protocol: renderProtocol,
        name: req.params.provider,
        config,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        id,
        readme
      })
    }))

    this.app.get("/connect/:provider/profile", ex(async (req, res) => {
      let response = await this.kernel.connect.profile(req.params.provider, req.body)
      res.send(response)
    }))
    /*
    *  POST /connect/x/login    => login and acquire auth token
    *  POST /connect/x/logout   => loout
    *  POST /connect/x/keys     => return the up-to-date token
    *  POST /connect/x/api      => make request
    *
    */
    this.app.post("/connect/:provider/login", ex(async (req, res) => {
      try {
        let response = await this.kernel.connect.login(req.params.provider, req.body)
        res.json(response)
      } catch (e) {
        res.json({ error: e.message })
      }
    }))
    this.app.post("/connect/:provider/logout", ex(async (req, res) => {
      try {
        await this.kernel.connect.logout(req.params.provider, req.body)
        res.json({ success: true })
      } catch (e) {
        res.json({ error: e.message })
      }
    }))
    this.app.post("/connect/:provider/keys", ex(async (req, res) => {
      try {
        let response = await this.kernel.connect.keys(req.params.provider)
        res.json(response)
      } catch (e) {
        res.json({ error: e.message })
      }
    }))
    this.app.post("/connect/:provider/api/:method", this.upload.any(), ex(async (req, res) => {
      try {
        let response = await this.kernel.connect.request(req.params.provider, req.params.method, req)
        res.json(response)
      } catch (e) {
        console.log("ERROR", e)
        res.json({ error: e.message })
      }
    }))
    this.app.post("/clipboard", ex(async (req, res) => {
      try {
        let r = await Util.clipboard(req.body)
        if (r) {
          res.json({ text: r })
        } else {
          res.json({ success: true })
        }
      } catch (e) {
        res.json({ error: e.stack })
      }
    }))
    this.app.post("/terminal/url-upload", ex(async (req, res) => {
      const payload = req.body || {}
      const id = typeof payload.id === 'string' ? payload.id.trim() : ''
      const cwd = typeof payload.cwd === 'string' ? payload.cwd : null
      const inputUrls = Array.isArray(payload.urls) ? payload.urls : []
      if (!id) {
        res.status(400).json({ error: 'terminal id is required' })
        return
      }
      if (inputUrls.length === 0) {
        res.status(400).json({ error: 'at least one url is required' })
        return
      }
      const normalized = []
      const hostHeader = typeof req.get === 'function' ? req.get('host') : null
      const baseOrigin = hostHeader ? `${req.protocol || 'http'}://${hostHeader}` : null
      const seen = new Set()
      for (const entry of inputUrls) {
        const rawHref = (entry && typeof entry === 'object') ? entry.href : entry
        const nameHint = entry && typeof entry === 'object' && typeof entry.name === 'string' ? entry.name : undefined
        if (typeof rawHref !== 'string') {
          continue
        }
        const trimmed = rawHref.trim()
        if (!trimmed) {
          continue
        }
        let resolved
        try {
          resolved = baseOrigin ? new URL(trimmed, baseOrigin) : new URL(trimmed)
        } catch (_) {
          try {
            resolved = new URL(trimmed)
          } catch (_) {
            continue
          }
        }
        if (!resolved || !/^https?:$/i.test(resolved.protocol)) {
          continue
        }
        const href = resolved.href
        if (seen.has(href)) {
          continue
        }
        seen.add(href)
        const item = { url: href }
        if (nameHint && nameHint.trim()) {
          item.name = nameHint.trim()
        }
        normalized.push(item)
      }
      if (normalized.length === 0) {
        res.status(400).json({ error: 'no valid urls' })
        return
      }
      const terminalApi = new TerminalApi()
      const requestPayload = {
        params: {
          id,
          cwd,
          files: normalized,
          buffers: {}
        }
      }
      try {
        const result = await terminalApi.upload(requestPayload, () => {}, this.kernel)
        const files = result && Array.isArray(result.files) ? result.files : []
        const errors = result && Array.isArray(result.errors) ? result.errors : []
        const shellEmit = result && typeof result.shellEmit === 'boolean' ? result.shellEmit : false
        const shellEmitAttempted = result && typeof result.shellEmitAttempted === 'boolean' ? result.shellEmitAttempted : false
        res.json({ files, errors, shellEmit, shellEmitAttempted })
      } catch (error) {
        res.status(500).json({ error: error && error.message ? error.message : 'remote upload failed' })
      }
    }))
    this.app.post("/push", ex(async (req, res) => {
      try {
        const payload = { ...(req.body || {}) }
        // Normalise audience and device targeting
        if (typeof payload.audience === 'string') {
          payload.audience = payload.audience.trim() || undefined
        }
        if (typeof payload.device_id === 'string') {
          payload.device_id = payload.device_id.trim() || undefined
        }
        const resolveAssetPath = (raw) => {
          if (typeof raw !== 'string') {
            return null
          }
          const trimmed = raw.trim()
          if (!trimmed) {
            return null
          }
          let candidate = trimmed
          if (/^https?:\/\//i.test(trimmed)) {
            try {
              const parsed = new URL(trimmed)
              candidate = parsed.pathname
            } catch (_) {
              return null
            }
          }
          if (!candidate.startsWith('/asset/')) {
            return null
          }
          const pathPart = candidate.split('?')[0].split('#')[0]
          const rel = pathPart.replace(/^\/asset\/+/, '')
          if (!rel) {
            return null
          }
          const parts = rel.split('/').filter(Boolean)
          if (!parts.length || parts.some((part) => part === '..')) {
            return null
          }
          try {
            return this.kernel.path(...parts)
          } catch (_) {
            return null
          }
        }
        const resolvePublicAsset = async (raw) => {
          if (typeof raw !== 'string') {
            return null
          }
          const trimmed = raw.trim()
          if (!trimmed || !trimmed.startsWith('/')) {
            return null
          }
          const relative = trimmed.replace(/^\/+/, '')
          if (!relative) {
            return null
          }
          const publicRoot = path.resolve(__dirname, 'public')
          const candidate = path.resolve(publicRoot, relative)
          if (!candidate.startsWith(publicRoot)) {
            return null
          }
          try {
            await fs.promises.access(candidate, fs.constants.R_OK)
            return candidate
          } catch (_) {
            return null
          }
        }
        const normaliseNotificationAsset = async (raw) => {
          const asset = resolveAssetPath(raw)
          if (asset) {
            return asset
          }
          const fallback = await resolvePublicAsset(raw)
          if (fallback) {
            return fallback
          }
          return null
        }
        if (typeof payload.image === 'string' && payload.image.trim()) {
          const resolvedImage = await normaliseNotificationAsset(payload.image)
          if (resolvedImage) {
            payload.image = resolvedImage
          }
        }
        if (typeof payload.sound === 'string') {
          const trimmedSound = payload.sound.trim()
          payload.sound = trimmedSound || undefined
        }
        delete payload.soundUrl
        delete payload.soundPath
        // For device-scoped notifications, suppress host OS notifier for remote origins,
        // but allow it when the request originates from the local machine
        if (payload.audience === 'device' && typeof payload.device_id === 'string' && payload.device_id) {
          try {
            if (this.socket && typeof this.socket.isLocalDevice === 'function') {
              payload.host = !!this.socket.isLocalDevice(payload.device_id)
            } else {
              payload.host = false
            }
          } catch (_) {
            payload.host = false
          }
        }
        Util.push(payload)
        res.json({ success: true })
      } catch (e) {
        res.json({ error: e.stack })
      }
    }))
    this.app.post("/runcmd", ex(async (req, res) => {
      //Util.openfs(req.body.path, req.body.mode)
      let cwd = req.body.cwd
      let cmd = req.body.run
      Util.run(cmd, cwd, this.kernel)
      res.json({ success: true })
    }))
    this.app.post("/go", ex(async (req, res) => {
      Util.openURL(req.body.url)
      res.json({ success: true })
    }))
    this.app.post("/pinokio/open", ex(async (req, res) => {
      const url = typeof req.body.url === 'string' ? req.body.url.trim() : ''
      if (!url) {
        res.status(400).json({ error: 'Missing url' })
        return
      }
      const normalizeSurface = (value) => {
        return String(value || '').trim().toLowerCase() === 'browser' ? 'browser' : 'popup'
      }
      const normalizePreset = (value) => {
        const normalized = String(value || '').trim().toLowerCase()
        if (normalized === 'center-small' || normalized === 'center-medium' || normalized === 'center-large' || normalized === 'fullscreen') {
          return normalized
        }
        return 'center-medium'
      }
      const defaultPeerPort = () => {
        const rawPort = Number.parseInt(String(this.kernel?.peer?.default_port || this.kernel?.server_port || this.port || DEFAULT_PORT), 10)
        return Number.isFinite(rawPort) && rawPort > 0 ? rawPort : DEFAULT_PORT
      }
      const currentPeerHost = () => {
        return this.kernel && this.kernel.peer && this.kernel.peer.host
          ? String(this.kernel.peer.host).trim()
          : ''
      }
      const currentPeerName = () => {
        return this.kernel && this.kernel.peer && this.kernel.peer.name
          ? String(this.kernel.peer.name).trim()
          : ''
      }
      const isLocalPeerToken = (value) => {
        const normalized = String(value || '').trim().toLowerCase()
        return !!normalized && (LOOPBACK_HOSTS.has(normalized) || normalized === currentPeerHost().toLowerCase() || normalized === currentPeerName().toLowerCase())
      }
      const resolvePeerTarget = (rawValue) => {
        const localHost = currentPeerHost() || '127.0.0.1'
        const localName = currentPeerName() || localHost
        const fallbackPort = defaultPeerPort()
        if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
          return {
            local: true,
            host: localHost,
            port: fallbackPort,
            name: localName
          }
        }
        const trimmed = String(rawValue).trim()
        let hostOrName = trimmed
        let port = fallbackPort
        const separatorIndex = trimmed.lastIndexOf(':')
        if (separatorIndex > 0 && separatorIndex < trimmed.length - 1) {
          const possiblePort = trimmed.slice(separatorIndex + 1).trim()
          if (/^\d+$/.test(possiblePort)) {
            hostOrName = trimmed.slice(0, separatorIndex).trim()
            const explicitPort = Number.parseInt(possiblePort, 10)
            if (Number.isFinite(explicitPort) && explicitPort > 0) {
              port = explicitPort
            }
          }
        }
        if (!hostOrName) {
          return {
            error: 'Invalid peer'
          }
        }
        if (isLocalPeerToken(hostOrName)) {
          return {
            local: true,
            host: localHost,
            port,
            name: localName
          }
        }
        if (this.kernel && this.kernel.peer && this.kernel.peer.info && typeof this.kernel.peer.info === 'object') {
          for (const [host, info] of Object.entries(this.kernel.peer.info)) {
            const peerName = info && info.name ? String(info.name).trim() : ''
            if (host === hostOrName || (peerName && peerName === hostOrName)) {
              return {
                local: host === localHost,
                host,
                port,
                name: peerName || host
              }
            }
          }
        }
        if (LOOPBACK_HOSTS.has(hostOrName.toLowerCase())) {
          return {
            local: true,
            host: localHost,
            port,
            name: localName
          }
        }
        if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostOrName)) {
          return {
            local: false,
            host: hostOrName,
            port,
            name: hostOrName
          }
        }
        return {
          error: `Unknown peer: ${trimmed}`
        }
      }
      const requestedSurface = normalizeSurface(req.body.surface)
      const requestedPreset = normalizePreset(req.body.preset)
      const peerTarget = resolvePeerTarget(req.body.peer)
      if (peerTarget.error) {
        res.status(400).json({ error: peerTarget.error })
        return
      }
      if (!peerTarget.local) {
        try {
          const response = await axios.post(`http://${peerTarget.host}:${peerTarget.port}/pinokio/open`, {
            url,
            surface: requestedSurface,
            preset: requestedPreset
          }, {
            timeout: 5000,
            headers: {
              'x-pinokio-peer': '1'
            }
          })
          res.json({
            ...(response.data && typeof response.data === 'object' ? response.data : { success: true }),
            peer: {
              host: peerTarget.host,
              port: peerTarget.port,
              name: peerTarget.name || peerTarget.host,
              local: false
            }
          })
          return
        } catch (error) {
          const remoteMessage = error && error.response && error.response.data && error.response.data.error
            ? error.response.data.error
            : (error && error.message ? error.message : 'Peer open failed')
          res.status(502).json({
            error: remoteMessage,
            peer: {
              host: peerTarget.host,
              port: peerTarget.port,
              name: peerTarget.name || peerTarget.host,
              local: false
            }
          })
          return
        }
      }
      let result
      if (this.browser && typeof this.browser.open === 'function') {
        result = await Promise.resolve(this.browser.open({
          url,
          surface: requestedSurface,
          preset: requestedPreset
        }))
      }
      if (!result || result.ok === false) {
        Util.openURL(url)
        result = {
          ok: true,
          surface_used: 'browser'
        }
      }
      const surfaceUsed = typeof result.surface_used === 'string' && result.surface_used
        ? result.surface_used
        : 'browser'
      res.json({
        success: true,
        url,
        requested_surface: requestedSurface,
        surface_used: surfaceUsed,
        preset_used: surfaceUsed === 'popup'
          ? (typeof result.preset_used === 'string' && result.preset_used ? result.preset_used : requestedPreset)
          : null,
        peer: {
          host: peerTarget.host,
          port: peerTarget.port,
          name: peerTarget.name || peerTarget.host,
          local: true
        }
      })
    }))
    this.app.post("/openfs", ex(async (req, res) => {
      //Util.openfs(req.body.path, req.body.mode)
      if (req.body.name) {
        let filepath = this.kernel.path("api", req.body.name)
        Util.openfs(filepath, req.body, this.kernel)
      } else if (req.body.asset_path) {
        // asset_path : /asset/...
        // relpath : ...
        let relpath = req.body.asset_path.split("/").filter((x) => { return x }).slice(1).join("/")
        let filepath = this.kernel.path(relpath)
        Util.openfs(filepath, req.body, this.kernel)
      } else if (req.body.path) {
        Util.openfs(req.body.path, req.body, this.kernel)
      }
      res.json({ success: true })
    }))
    this.app.post("/keys", ex(async (req, res) => {
      let p = this.kernel.path("key.json")
      let keys  = (await this.kernel.loader.load(p)).resolved
      for(let host in req.body) {
        let updated = req.body[host]
        for(let indexStr in updated) {
          let index = parseInt(indexStr)
          keys[host][index] = updated[indexStr]
        }
      }
      await fs.promises.writeFile(p, JSON.stringify(keys, null, 2))
      res.json({ success: true })
    }))
    this.app.get("/keys", ex(async (req, res) => {
      let p = this.kernel.path("key.json")
      let keys  = (await this.kernel.loader.load(p)).resolved
      let items = []
      if (keys) {
        let sorted_keys = Object.keys(keys)
        sorted_keys.sort((a, b) => { return a > b })
        for(let key of sorted_keys) {
          items.push({
            host: key,
            vals: keys[key]
          })
        }
      }
      res.render("keys", {
        filepath: p,
        theme: this.theme,
        agent: req.agent,
        items
      })
    }))
    this.app.get("/settings/docs/:skill/download", ex(async (req, res) => {
      const skill = typeof req.params.skill === "string" ? req.params.skill.trim().toLowerCase() : ""
      if (!this.kernel || !this.kernel.homedir) {
        res.status(404).send("Pinokio home not configured")
        return
      }
      const managedSkill = await ManagedSkills.getManagedSkill(this.kernel, skill, { sync: false })
      if (!managedSkill || (skill !== "pinokio" && skill !== "gepeto")) {
        res.status(404).send("Unknown skill")
        return
      }
      const filepath = managedSkill.path
      try {
        await fs.promises.access(filepath, fs.constants.R_OK)
      } catch (error) {
        res.status(404).send("Skill document not found")
        return
      }
      res.download(filepath, `${skill}-SKILL.md`)
    }))
    this.app.get("/docs", ex(async (req, res) => {
      let url = req.query.url
      const possiblePaths = [
        '/openapi.json',
        '/swagger.json',
        '/v1/openapi.json',
        '/v1/swagger.json',
        '/docs/openapi.json',
        '/api-docs',
        '/api-docs.json',
      ];
      let selected = null
      if (req.query.url) {
        const localHosts = ['localhost', '127.0.0.1', '::1'];
        const urlObj = new URL(req.query.url)
        const baseOrigins = [urlObj.origin];
        if (urlObj.hostname === 'localhost' || urlObj.hostname === '::1' || urlObj.hostname.startsWith('127.')) {
          for (const host of localHosts) {
            const origin = urlObj.origin.replace(urlObj.hostname, host);
            if (!baseOrigins.includes(origin)) {
              baseOrigins.push(origin);
            }
          }
        }

        for (const origin of baseOrigins) {
          for (const possiblePath of possiblePaths) {
            try {
              const url = new URL(possiblePath, origin).href;
              const res = await axios.get(url, { timeout: 500 });
              const contentType = res.headers['content-type'];
              if (contentType?.includes('application/json')) {
                const json = res.data;
                if (json.openapi || json.swagger) {
                  selected = json
                  break
                }
              }
            } catch (e) {
              console.log("error", e)
              // ignore errors
            }
          }
          if (selected) break
        }
      }
      let type = "redoc" // "swaggerui"
      if (req.query.type) {
        type = req.query.type
      }
      if (selected) {
        res.render(type, {
          spec: JSON.stringify(selected)
        })
      } else {
        res.render(type, {
          spec: null
        })
      }
    }))
    this.app.get("/github", ex(async (req, res) => {
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("connect"),
      })
      if (!requirements_pending && install_required) {
        res.redirect("/setup/connect?callback=/github")
        return
      }
      let md = await fs.promises.readFile(path.resolve(__dirname, "..", "kernel/connect/providers/github/README.md"), "utf8")
      let readme = marked.parse(md)

      const githubConnection = await this.get_github_connection()
      let hosts = githubConnection.display

      let items
      if (githubConnection.connected) {
        // logged in => display logout
        items = [{
          icon: "fa-solid fa-circle-xmark",
          title: "Logout",
          description: "Log out of Github",
          url: "/github/logout"
        }]
      } else {
        // logged out => display login
        items = [{
          icon: "fa-solid fa-key",
          title: "Login",
          description: "Log into Github",
          url: "/github/login"
        }]
      }

      const gitConfigPath = this.kernel.path("gitconfig")
      const content = await fs.promises.readFile(gitConfigPath, 'utf-8');
      const gitconfig = ini.parse(content);
      res.render("github", {
        gitconfig,
        hosts,
        readme,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        items
//        items: [{
//          icon: "fa-solid fa-key",
//          title: "Login",
//          description: "Log into Github",
//          url: "/github/login"
////        }, {
////          icon: "fa-solid fa-check",
////          title: "Status",
////          description: "Check Github login status",
////          url: "/github/status"
//        }, {
//          icon: "fa-solid fa-circle-xmark",
//          title: "Logout",
//          description: "Log out of Github",
//          url: "/github/logout"
//        }]
      })
    }))
    this.app.post("/github/config", ex(async (req, res) => {
      const gitConfigPath = this.kernel.path("gitconfig")
      const content = await fs.promises.readFile(gitConfigPath, 'utf-8');
      const gitconfig = ini.parse(content);
      function set(obj, path, value) {
        const keys = path.split('.');
        let current = obj;
        for (let i = 0; i < keys.length - 1; i++) {
          const k = keys[i];
          if (!(k in current) || typeof current[k] !== 'object') {
            current[k] = {};
          }
          current = current[k];
        }
        current[keys[keys.length - 1]] = value;
      }
      for(let key in req.body) {
        set(gitconfig, key, req.body[key])
      }
      let text = ini.stringify(gitconfig)
      await fs.promises.writeFile(gitConfigPath, text)
      res.json({ success: true })

    }))
    this.app.get("/github/status", ex(async (req, res) => {
      let id = "gh_status"
      let params = new URLSearchParams()
      let message = "git credential-manager github list"
      params.set("message", encodeURIComponent(message))
      params.set("path", this.kernel.homedir)
//      params.set("kill", "/Logged in/i")
      params.set("kill_message", "Click to return home")
      params.set("callback", encodeURIComponent("/github"))
      params.set("target", "_top")
      params.set("id", id)
      let url = `/shell/${id}?${params.toString()}`
      res.redirect(url)
    }))
    this.app.get("/github/logout", ex(async (req, res) => {
      let id = "gh_logout"
      let params = new URLSearchParams()
      const githubConnection = await this.get_github_connection()
      let { hadLegacyAuth, message } = await this.github_logout_params(githubConnection)
      if (!message && hadLegacyAuth) {
        res.redirect("/github")
        return
      }
      if (!message) {
        message = "git credential-manager github list"
      }
      params.set("message", encodeURIComponent(message))
      params.set("path", this.kernel.homedir)
//      params.set("kill", "/Logged in/i")
//      params.set("kill_message", "Click to return home")
      params.set("callback", encodeURIComponent("/github"))
      params.set("id", id)
      params.set("target", "_top")
      let url = `/shell/${id}?${params.toString()}`
      res.redirect(url)
    }))
    this.app.get("/github/login", ex(async (req, res) => {
      let id = "gh_login"
      this.kernel.shell.kill({ id: `shell/${id}` })
      let params = new URLSearchParams()
      const { doneMarker, message } = this.github_login_params()
      params.set("message", encodeURIComponent(message))
      params.set("input", true)
      params.set("path", this.kernel.homedir)
      params.set("kill", `/${doneMarker}/`)
      params.set("callback", encodeURIComponent("/github"))
      params.set("id", id)
      params.set("target", "_top")
      let url = `/shell/${id}?${params.toString()}`
      res.redirect(url)
    }))
    this.app.get("/terminals/gemini/fork", ex(async (req, res) => {
      const source = typeof req.query.source === "string" ? req.query.source.trim() : ""
      const expectedSessionId = typeof req.query.expected_session_id === "string" ? req.query.expected_session_id.trim() : ""
      const resumeCommand = typeof req.query.resume_command === "string" ? req.query.resume_command.trim() : ""
      const cwd = typeof req.query.cwd === "string" ? req.query.cwd.trim() : ""
      const terminalId = typeof req.query.terminal_id === "string" ? req.query.terminal_id.trim() : ""
      const routeIdRaw = typeof req.query.route_id === "string" ? req.query.route_id.trim() : ""
      const routeId = /^[A-Za-z0-9:_-]+$/.test(routeIdRaw) ? routeIdRaw : ""
      if (!source || !expectedSessionId || !resumeCommand || !cwd || !routeId) {
        res.status(400).send("Gemini fork failed: missing required parameters.")
        return
      }
      const forkedSessionId = await forkGeminiSessionFile(source, expectedSessionId)
      const message = `${resumeCommand} --resume ${JSON.stringify(forkedSessionId)}`
      const params = new URLSearchParams()
      params.set("path", cwd)
      params.set("cwd", cwd)
      params.set("session", forkedSessionId)
      if (terminalId) {
        params.set("terminal_id", terminalId)
      }
      params.set("message", encodeURIComponent(message))
      params.set("input", "1")
      params.set("fork", "1")
      if (typeof req.query.fork_nonce === "string" && req.query.fork_nonce.trim().length > 0) {
        params.set("fork_nonce", req.query.fork_nonce.trim())
      }
      res.redirect(`/shell/${encodeURIComponent(routeId)}?${params.toString()}`)
    }))
    this.app.get("/shell/:id", ex(async (req, res) => {
      /*
        req.query := {
          path (required),    // api, bin, prototype, network, api/
          message (optional), // if not specified, start an empty shell
          venv,
          callback,
          kill,               // regex for killing
          on.<regex1>: <key>,
          on.<regex2>: <key>,
          env.<key1>,
          env.<key2>,
          ...
        }
      */

      // create a new term from cwd

      /*
      GET /shell/:unix_path => shell id: 'shell/:unix_path'
      */

      const decodedRouteId = decodeURIComponent(req.params.id)
      let baseShellId = decodedRouteId.startsWith("shell/")
        ? decodedRouteId
        : `shell/${decodedRouteId}`
      const sessionId = typeof req.query.session === "string" && req.query.session.length > 0 ? req.query.session : null
      let terminalId = typeof req.query.terminal_id === "string" && req.query.terminal_id.length > 0 ? req.query.terminal_id : null
      const isForkRequest = req.query.fork === "1"
      const normalizeTerminalId = (value) => {
        return typeof value === "string" ? value.trim() : ""
      }
      const parseTerminalIdFromShellId = (shellId) => {
        if (typeof shellId !== "string" || shellId.length === 0) {
          return ""
        }
        const separatorIndex = shellId.indexOf("?")
        if (separatorIndex < 0) {
          return ""
        }
        const queryString = shellId.slice(separatorIndex + 1).replace(/&amp;/g, "&")
        try {
          const params = new URLSearchParams(queryString)
          return normalizeTerminalId(params.get("terminal_id"))
        } catch (error) {
          return ""
        }
      }
      const parseSessionIdFromShellId = (shellId) => {
        if (typeof shellId !== "string" || shellId.length === 0) {
          return ""
        }
        const separatorIndex = shellId.indexOf("?")
        if (separatorIndex < 0) {
          return ""
        }
        const queryString = shellId.slice(separatorIndex + 1).replace(/&amp;/g, "&")
        try {
          const params = new URLSearchParams(queryString)
          const sessionValue = params.get("session")
          return typeof sessionValue === "string" ? sessionValue.trim() : ""
        } catch (error) {
          return ""
        }
      }
      if (!terminalId) {
        const parsedTerminalId = parseTerminalIdFromShellId(decodedRouteId) || parseTerminalIdFromShellId(baseShellId)
        if (parsedTerminalId) {
          terminalId = parsedTerminalId
        }
      }
      const isLiveShell = (candidate) => {
        return Boolean(candidate && candidate.done !== true && candidate.ptyProcess)
      }
      let id = baseShellId
      if (sessionId || terminalId) {
        const idParams = new URLSearchParams()
        if (sessionId) {
          idParams.set("session", sessionId)
        }
        if (terminalId) {
          idParams.set("terminal_id", terminalId)
        }
        id = `${baseShellId}?${idParams.toString()}`
      }
      const allShells = this.kernel && this.kernel.shell && Array.isArray(this.kernel.shell.shells)
        ? this.kernel.shell.shells
        : []
      const liveShells = allShells.filter((candidate) => isLiveShell(candidate))

      let shell = null
      const exactIds = [id]
      if (!sessionId && !terminalId) {
        exactIds.push(baseShellId)
        if (decodedRouteId !== baseShellId) {
          exactIds.push(decodedRouteId)
        }
        const rawShellId = baseShellId.startsWith("shell/") ? baseShellId.slice(6) : baseShellId
        if (rawShellId) {
          exactIds.push(rawShellId)
        }
      }
      for (let i = 0; i < exactIds.length; i++) {
        const candidateId = exactIds[i]
        if (!candidateId) {
          continue
        }
        const candidate = this.kernel.shell.get(candidateId)
        if (isLiveShell(candidate)) {
          shell = candidate
          break
        }
      }
      if (!shell) {
        shell = liveShells.find((candidate) => {
          const group = typeof candidate.group === "string" ? candidate.group : ""
          if (!group) {
            return false
          }
          return group === decodedRouteId || group === baseShellId
        }) || null
      }
      if (!shell && terminalId) {
        const normalizedRequestedTerminalId = normalizeTerminalId(terminalId)
        shell = liveShells.find((candidate) => {
          const candidateTerminalId = normalizeTerminalId(candidate.terminal_id) || parseTerminalIdFromShellId(candidate.id)
          return Boolean(candidateTerminalId && candidateTerminalId === normalizedRequestedTerminalId)
        }) || null
      }

      if (shell) {
        id = typeof shell.id === "string" && shell.id.trim().length > 0 ? shell.id : id
      }

      const isManagedStartRoute = /(?:^|\/)start-/.test(decodedRouteId)
      const isManagedTerminalRoute = /(?:^|\/)(?:start-|terminals-)/.test(decodedRouteId)
      if (!shell && isManagedStartRoute && !terminalId) {
        res.status(400).send("terminal_id is required for managed terminal routes.")
        return
      }
      const normalizeProviderKey = (value) => {
        const normalized = typeof value === "string" ? value.trim().toLowerCase() : ""
        if (!normalized) {
          return ""
        }
        if (normalized.includes("codex")) return "codex"
        if (normalized.includes("claude")) return "claude"
        if (normalized.includes("gemini")) return "gemini"
        return normalized
      }
      const extractProviderFromRouteId = (routeId) => {
        if (typeof routeId !== "string") {
          return ""
        }
        const match = /(?:^|\/)(?:start-|terminals-)([A-Za-z0-9_-]+)-/.exec(routeId.trim())
        if (!match || !match[1]) {
          return ""
        }
        return normalizeProviderKey(match[1])
      }
      const effectiveSessionId = (sessionId && sessionId.trim().length > 0)
        ? sessionId.trim()
        : (shell ? parseSessionIdFromShellId(shell.id) : "")
      if (isManagedTerminalRoute && terminalId && effectiveSessionId) {
        await upsertTerminalSessionRegistryEntry({
          terminal_id: terminalId,
          provider_session_id: effectiveSessionId
        }).catch(() => {})
      }

      let target = req.query.target ? req.query.target : null
      const rawPathParam = typeof req.query.path === "string" && req.query.path.length > 0
        ? decodeURIComponent(req.query.path)
        : ""
      const rawCwdParam = typeof req.query.cwd === "string" && req.query.cwd.length > 0
        ? decodeURIComponent(req.query.cwd)
        : ""
      const shellPath = shell && typeof shell.path === "string" && shell.path.length > 0
        ? shell.path
        : ""
      const resolvedPath = rawPathParam || rawCwdParam || shellPath
      let cwd = resolvedPath
        ? this.kernel.path(this.kernel.api.filePath(resolvedPath))
        : this.kernel.homedir
      let message = null
      if (typeof req.query.message === "string" && req.query.message.length > 0) {
        try {
          message = decodeURIComponent(req.query.message)
        } catch (error) {
          message = req.query.message
        }
      }
      if (!message && shell && typeof shell.source_message !== "undefined" && shell.source_message !== null && !isForkRequest) {
        message = shell.source_message
      }
      let restartMessage = message
      const routeProviderKey = extractProviderFromRouteId(decodedRouteId)
      const hasExplicitRestartMessage = typeof restartMessage === "string" && restartMessage.trim().length > 0
      if (routeProviderKey && !hasExplicitRestartMessage) {
        const restartProvider = getTerminalStarterProviders().find((provider) => normalizeProviderKey(provider && provider.key) === routeProviderKey)
        if (restartProvider) {
          const restartCandidate = buildTerminalStartCommand(
            restartProvider,
            restartProvider && restartProvider.defaultLaunchMode ? restartProvider.defaultLaunchMode : "guarded"
          )
          if (restartCandidate) {
            restartMessage = restartCandidate
          }
        }
      }
      //let message = req.query.message ? req.query.message : null
      let venv = req.query.venv ? decodeURIComponent(req.query.venv) : null
      let launchShell = null
      if (typeof req.query.shell === "string" && req.query.shell.length > 0) {
        try {
          launchShell = decodeURIComponent(req.query.shell)
        } catch (error) {
          launchShell = req.query.shell
        }
      }
      let input = req.query.input ? true : false
      let callback = req.query.callback ? decodeURIComponent(req.query.callback) : null
      let callback_target = req.query.callback_target ? decodeURIComponent(req.query.callback_target) : null
      let kill_message = req.query.kill_message ? decodeURIComponent(req.query.kill_message) : null
      let done_message = req.query.done_message ? decodeURIComponent(req.query.done_message) : null
      let kill = req.query.kill ? decodeURIComponent(req.query.kill) : null
      let done = req.query.done ? decodeURIComponent(req.query.done) : null
      let env = {}
      for(let env_key in req.query) {
        if (env_key.startsWith("env.")) {
          let chunks = env_key.split(".")
          let key = chunks.slice(1).join(".")
          env[key] = req.query[env_key]
        }
      }
      let conda = {}
      let conda_exists = false
      for(let conda_key in req.query) {
        if (conda_key.startsWith("conda.")) {
          let chunks = conda_key.split(".")
          let key = chunks.slice(1).join(".")
          conda[key] = req.query[conda_key]
          conda_exists = true
        }
      }
//      let pattern = {}
//      for(let pattern_key in req.query) {
//        if (pattern_key.startsWith("pattern.")) {
//          let chunks = pattern_key.split(".")
//          let key = chunks.slice(1).join(".")
//          pattern[key] = req.query[pattern_key]
//        }
//      }
      res.render("shell", {
        target,
        filepath: cwd,
        theme: this.theme,
        agent: req.agent,
        id,
        cwd,
        message,
        restart_message: restartMessage,
        venv,
        launch_shell: launchShell,
        conda: (conda_exists ? conda: null),
        env,
//        pattern,
        input,
        kill,
        kill_message,
        done,
        done_message,
        callback,
        callback_target,
        running: (shell ? true : false),
        taskSaveWorkspacesRoot: this.kernel.path("workspaces")
      })
    }))
    this.app.get("/pro", ex(async (req, res) => {
      let target = req.query.target ? req.query.target : null
      let cwd = this.kernel.path("api")
      res.render("pro", {
        target,
        cwd,
        theme: this.theme,
        agent: req.agent,
      })
    }))
//    this.app.get("/terminal/:api/:id", ex(async (req, res) => {
//      res.render("shell", {
//        theme: this.theme,
//        agent: this.agent,
//        cwd: this.kernel.path("api/" + req.params.api),
//        id: req.params.id
//      })
//    }))
    this.app.get("/peer_check", ex(async (req, res) => {
      if (this.kernel.peer.refreshing) {
        res.json({ updated: false })
      } else {
        let list = this.getPeerInfo()
        if (JSON.stringify(this.last_list) !== JSON.stringify(list)) {
          this.last_list = list
          res.json({ updated: true })
        } else {
          res.json({ updated: false })
        }
      }
    }))
    this.app.get("/setup", ex(async (req, res) => {
      let items = []
      for(let id in Setup) {
        let item = Setup[id](this.kernel)
        items.push({
          id,
          ...item
        })
      }
      res.render("setup_home", {
        filepath: path.resolve(this.kernel.homedir, "api"),
        items,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
      })
    }))
    this.app.get("/setup/:mode", ex(async (req, res) => {
      /*
      1. mode:ai => all
      2. mode:coding => conda, nodejs, git
      3. mode:network => conda, git, caddy
      4. mode:connect => conda, git, huggingface
      */

      let bin = this.kernel.bin.preset(req.params.mode)

      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin
      })
      // set dependencies for conda
      let cr = new Set()
      for(let i=0; i<requirements.length; i++) {
        let r = requirements[i]
        if (r.name === "conda") {
          requirements[i].dependencies = bin.conda_requirements
          if (bin.conda_requirements) {
            for(let r of bin.conda_requirements) {
              cr.add(r)
            }
          }
        }
      }

      // if the setup mode includes caddy, wait
      let wait = null
      if (cr.has("caddy")) {
        wait = "caddy"
      }

      let current = req.query.callback || req.originalUrl
      const peerAccess = await this.composePeerAccessPayload()

//      console.log("2", { requirements_pending, install_required })
//      if (!requirements_pending && !install_required) {
//        console.log("redirect", current)
//        res.redirect(current)
//        return
//      }
//
      res.render("setup", {
        current_host: this.kernel.peer.host,
        ...peerAccess,
        list: this.getPeers(),
        mode: req.params.mode,
        wait,
        error,
        current,
        install_required,
        requirements,
        requirements_pending,
        portal: this.portal,
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
      })
    }))
    this.app.post("/plugin/update_spec", ex(async (req, res) => {
      try {
        let filepath = req.body.filepath
        let content = req.body.spec
        let spec_path = path.resolve(filepath, "SPEC.md")
        await fs.promises.writeFile(spec_path, content)
        res.json({
          success: true
        })
      } catch (e) {
        res.error({
          error: e.stack
        })
      }
    }))
    this.app.post("/network/reset", ex(async (req, res) => {
      let caddy_path = this.kernel.path("cache/XDG_DATA_HOME/caddy")
      await rimraf(caddy_path)
      let caddy_path2 = this.kernel.path("cache/XDG_CONFIG_HOME/caddy")
      await rimraf(caddy_path2)

      let custom_network_path = path.resolve(home, "network/system")
      await fse.remove(custom_network_path)

      res.json({ success: true })
    }))
    this.app.get("/requirements_check/:name", ex(async (req, res) => {
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset(req.params.name)
      })
      res.json({
        requirements,
        install_required,
        requirements_pending,
      })
    }))
    this.app.get("/net/:name/routes", ex(async (req, res) => {
      const protocol = req.get('X-Forwarded-Proto') || "http"
      await this.kernel.peer.check_peers()

      const list = this.kernel.peer.info ? this.getPeers() : []
      let processes = []
      let host
      let peer
      for (let item of list) {
        if (item.name === req.params.name) {
          processes = item.processes
          host = item.host
          peer = item
        }
      }

      let peer_info = host && this.kernel.peer.info ? this.kernel.peer.info[host] : null
      if (!peer_info && req.params.name === this.kernel.peer.name) {
        try {
          await this.kernel.peer.refresh_host(this.kernel.peer.host)
        } catch (e) {
        }
        host = this.kernel.peer.host
        peer_info = this.kernel.peer.info && this.kernel.peer.info[host] ? this.kernel.peer.info[host] : null
        if (peer_info) {
          peer = peer_info
        }
      }

      if (peer_info) {
        processes = peer_info.router_info || []
      }
      for (let i = 0; i < processes.length; i++) {
        if (!processes[i].icon) {
          if (protocol === "https") {
            processes[i].icon = processes[i].https_icon
          } else {
            processes[i].icon = processes[i].http_icon
          }
        }
      }

      const installed = peer_info ? peer_info.installed : []
      const serverless_mapping = peer_info ? peer_info.rewrite_mapping : {}
      const serverless = Object.keys(serverless_mapping).map((name) => {
        return serverless_mapping[name]
      })
      const static_routes = this.kernel.router && this.kernel.router.rewrite_mapping
        ? Object.keys(this.kernel.router.rewrite_mapping).map((key) => this.kernel.router.rewrite_mapping[key])
        : []
      const current_host = this.kernel.peer.host
      const showStaticRoutes = false
      const visibleStaticRoutes = showStaticRoutes ? static_routes : []
      const routeCount = current_host === host
        ? processes.length + visibleStaticRoutes.length
        : processes.length + installed.length + serverless.length
      const allow_dns_creation = !!peer_info && req.params.name === this.kernel.peer.name
      const locals = {
        static_routes,
        visibleStaticRoutes,
        showStaticRoutes,
        processes,
        installed,
        serverless,
        host,
        peer,
        protocol,
        current_host,
        allow_dns_creation,
        routeCount,
      }
      const fingerprintPayload = current_host === host
        ? { current_host, host, processes, visibleStaticRoutes }
        : { current_host, host, processes, installed, serverless }
      const fingerprint = crypto
        .createHash('sha256')
        .update(JSON.stringify(fingerprintPayload))
        .digest('hex')
      const renderPartial = (name) => {
        return new Promise((resolve, reject) => {
          this.app.render(name, locals, (err, html) => {
            if (err) {
              reject(err)
            } else {
              resolve(html)
            }
          })
        })
      }
      const routes_html = await renderPartial("partials/net_route_list")
      const summary_html = await renderPartial("partials/net_summary")
      res.json({
        success: true,
        fingerprint,
        routes_html,
        summary_html,
      })
    }))
    this.app.get("/net/:name/diff", ex(async (req, res) => {
      try {
        let processes = this.kernel.peer.info[this.kernel.peer.host].router_info
        let last_proc = JSON.stringify(this.kernel.last_processes)
        let current_proc = JSON.stringify(processes)
        this.kernel.last_processes = processes
        res.json({ diff: last_proc !== current_proc })
      } catch (e) {
        console.log("ERROR", e)
        res.json({ diff: true })
      }
    }))
    this.app.get("/net/:name", ex(async (req, res) => {
      let protocol = req.get('X-Forwarded-Proto') || "http"
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("network"),
      })

      if (!requirements_pending && install_required) {
        console.log("redirect to /setup/network")
        res.redirect("/setup/network?callback=/network")
        return
      }

      await this.kernel.peer.check_peers()

      let list = this.kernel.peer.info ? this.getPeers() : []

//      let list = this.getPeerInfo()
      let processes = []
      let host
      let peer
      for(let item of list) {
        if (item.name === req.params.name) {
          processes = item.processes
          host = item.host
          peer = item
        }
      }
      let peer_info = host && this.kernel.peer.info ? this.kernel.peer.info[host] : null
      if (!peer_info && req.params.name === this.kernel.peer.name) {
        try {
          await this.kernel.peer.refresh_host(this.kernel.peer.host)
        } catch (e) {
        }
        host = this.kernel.peer.host
        peer_info = this.kernel.peer.info && this.kernel.peer.info[host] ? this.kernel.peer.info[host] : null
        if (peer_info) {
          peer = peer_info
        }
      }
      try {
        if (peer_info) {
          processes = peer_info.router_info
        }
        for(let i=0; i<processes.length; i++) {
          if (!processes[i].icon) {
            if (protocol === "https") {
              processes[i].icon = processes[i].https_icon
            } else {
              // http
              processes[i].icon = processes[i].http_icon
            }
          }
        }
      } catch (e) {
      }
      let installed = peer_info ? peer_info.installed : []
      let serverless_mapping = peer_info ? peer_info.rewrite_mapping : {}
      let serverless = Object.keys(serverless_mapping).map((name) => {
        return serverless_mapping[name]
      })
      let current_urls = await this.current_urls(req.originalUrl.slice(1))
      let static_routes = Object.keys(this.kernel.router.rewrite_mapping).map((key) => {
        return this.kernel.router.rewrite_mapping[key]
      })
      const peerAccess = await this.composePeerAccessPayload()
      const allow_dns_creation = !!peer_info && req.params.name === this.kernel.peer.name
      res.render("net", {
        static_routes,
        selected_name: req.params.name,
        current_urls,
        docs: this.docs,
        portal: this.portal,
        install: this.install,
        agent: req.agent,
        theme: this.theme,
        processes,
        installed,
        serverless,
        error: peer_info ? null : `Peer "${req.params.name}" is not ready yet. Try again in a moment.`,
        list,
        host,
        peer,
        protocol,
        current_host: this.kernel.peer.host,
        ...peerAccess,
        cwd: this.kernel.path("api"),
        allow_dns_creation,
      })
    }))
    this.app.get("/anywhere", ex(async (req, res) => {
      let { install_required, requirements_pending } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("anywhere"),
      })
      if (!requirements_pending && install_required) {
        res.redirect("/setup/anywhere?callback=/anywhere")
        return
      }
      const anywhere = this.kernel.anywhere
      // first visit after install: switch it on, the page then walks the user
      // through sign-in. Later visits respect the on/off switch.
      if (anywhere && !requirements_pending && !(await anywhere.configured())) {
        anywhere.enable().catch((err) => {
          console.log("[anywhere] enable failed", err && err.message ? err.message : err)
        })
      }
      const status = await this.composeAnywhereStatus()
      res.render("anywhere", {
        status,
        theme: this.theme,
        agent: req.agent,
      })
    }))
    this.app.get("/anywhere/status", ex(async (req, res) => {
      res.set("Cache-Control", "no-store")
      res.json(await this.composeAnywhereStatus({ light: req.query.light === "1" }))
    }))
    this.app.get("/anywhere/apps", ex(async (req, res) => {
      res.set("Cache-Control", "no-store")
      res.json(await this.composeAnywhereApps())
    }))
    // app actions change what runs on this computer: pinokio.co and this computer only
    const anywhereAppAction = (fn) => ex(async (req, res) => {
      res.set("Cache-Control", "no-store")
      if (!this.anywhereOriginAllowed(req.get("Origin"))) {
        res.status(403).json({ error: "Allowed only from pinokio.co or this computer" })
        return
      }
      try {
        const { status, body } = await fn(req.body || {})
        res.status(status).json(body)
      } catch (error) {
        res.status(500).json({ error: error && error.message ? error.message : String(error) })
      }
    })
    this.app.post("/anywhere/apps/launch", anywhereAppAction((body) => this.composeAnywhereLaunch(body)))
    this.app.post("/anywhere/apps/stop", anywhereAppAction((body) => this.composeAnywhereStop(body)))
    const anywhereAction = (label, fn) => ex(async (req, res) => {
      const anywhere = this.kernel.anywhere
      if (!anywhere) {
        res.status(500).json({ success: false, error: "Pinokio Anywhere is not available" })
        return
      }
      try {
        await fn(anywhere)
        res.json({ success: true, status: await this.composeAnywhereStatus() })
      } catch (error) {
        console.log(`[anywhere] ${label} failed`, error)
        res.status(500).json({ success: false, error: error && error.message ? error.message : String(error) })
      }
    })
    this.app.post("/anywhere/start", anywhereAction("start", (anywhere) => anywhere.enable()))
    this.app.post("/anywhere/stop", anywhereAction("stop", (anywhere) => anywhere.disable()))
    this.app.post("/anywhere/logout", anywhereAction("logout", (anywhere) => anywhere.logout()))
    this.app.get("/network", ex(async (req, res) => {
      let protocol = req.get('X-Forwarded-Proto') || "http"
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("network"),
      })

      if (!requirements_pending && install_required) {
        console.log("redirect to /setup/network")
        res.redirect("/setup/network?callback=/network")
        return
      }

//      let list = this.getPeerInfo()
//      console.log("peeerInfo", JSON.stringify(list, null, 2))
      await this.kernel.peer.check_peers()


      let peers = []
      for(let host in this.kernel.peer.info) {
        let peer_info = this.kernel.peer.info[host]
        peers.push({
          host,
          name: peer_info.name,
          domain: `https://pinokio.${peer_info.name}.localhost`,
          router: `https://pinokio.${peer_info.name}.localhost/proxy`
        })
      }

//      if (peers.length === 0) {
//        console.log("network not yet ready")
//        res.redirect("/")
//        return
//      }


      let live_proxies = this.kernel.api.proxies["/proxy"]
      if (!live_proxies) live_proxies = []
      let proxies = []
//      let proxies = [{
//        icon: "ollama.webp",
//        name: "Ollama",
//        target: 'http://127.0.0.1:11434',
//        port: 44002
//      }, {
//        icon: "lmstudio.jpg",
//        name: "LMStudio",
//        target: 'http://127.0.0.1:1234',
//        port: 44003
//      }]
      for(let i=0; i<proxies.length; i++) {
        proxies[i].running = false
        for(let live_proxy of live_proxies) {
          if (live_proxy.name === proxies[i].name) {
            proxies[i].running = true 
            proxies[i].proxy = live_proxy.proxy
            proxies[i].qr = await QRCode.toDataURL(live_proxy.proxy)
          }
        }
      }

      let pinokio_proxy = this.kernel.api.proxies["/"]
      let pinokio_cloudflare = this.cloudflare_pub

      let qr = null
      let qr_cloudflare = null
      let home_proxy = null
      if (pinokio_proxy && pinokio_proxy.length > 0) {
        qr = await QRCode.toDataURL(pinokio_proxy[0].proxy)
        home_proxy = pinokio_proxy[0]
      }

      let icon
      if (this.theme === "dark") {
        icon = "pinokio-white.png"
      } else {
        icon = "pinokio-black.png"
      }


      // App sharing
      let apipath = this.kernel.path("api")
      let files = await fs.promises.readdir(apipath, { withFileTypes: true })
      let folders = []
      for(let file of files) {
        let type = await Util.file_type(apipath, file)
        if (type.directory) {
          folders.push(file.name)
        } 
      }
      let apps = []
      for(let folder of folders) {
        let meta = await this.kernel.api.meta(folder)
//        meta.link = `/pinokio/browser/${folder}/browse#n1`,
//        meta.icon = meta.icon ? `/api/${folder}/${meta.icon}?raw=true` : null
//        meta.name = meta.title
        apps.push(meta)
      }


      let current_urls = await this.current_urls(req.originalUrl.slice(1))
      let current_peer = this.kernel.peer.info ? this.kernel.peer.info[this.kernel.peer.host] : null
      let host = this.kernel.peer.host
      if (current_peer && current_peer.host) {
        host = current_peer.host
      }
      let peer = current_peer || {
        host,
        name: this.kernel.peer.name
      }

      let processes = []
      try {
        if (current_peer) {
          processes = current_peer.router_info
          for(let i=0; i<processes.length; i++) {
            if (!processes[i].icon) {
              if (protocol === "https") {
                processes[i].icon = processes[i].https_icon
              } else {
                // http
                processes[i].icon = processes[i].http_icon
              }
            }
          }
        }
      } catch (e) {
        console.log("ERROR", e)
      }

  //      let processes = current_peer.processes

      let favicons = {}
      let titles = {}
      let descriptions = {}


      let list = this.getPeers()
      let installed = this.kernel.peer.info && this.kernel.peer.info[host] ? this.kernel.peer.info[host].installed : []
      let serverless_mapping = this.kernel.peer.info && this.kernel.peer.info[host] ? this.kernel.peer.info[host].rewrite_mapping : {}
      let serverless = Object.keys(serverless_mapping || {}).map((name) => {
        return serverless_mapping[name]
      })

      let static_routes = Object.keys(this.kernel.router.rewrite_mapping).map((key) => {
        return this.kernel.router.rewrite_mapping[key]
      })
      const showStaticRoutes = false
      const visibleStaticRoutes = showStaticRoutes ? static_routes : []
      const routeCount = processes.length + visibleStaticRoutes.length
      const allow_dns_creation = !!current_peer
      const peerAccess = await this.composePeerAccessPayload()
      res.render("network", {
        static_routes,
        visibleStaticRoutes,
        showStaticRoutes,
        routeCount,
        host,
        peer,
        favicons,
        titles,
        descriptions,
        processes,
        installed,
        serverless,
        error: null,


        current_urls,
        requirements_pending,
        install_required,
        docs: this.docs,
        portal: this.portal,
        install: this.install,
        current_host: this.kernel.peer.host,
        peers,
        list,
        selected_name: this.kernel.peer.name,
        name: this.kernel.peer.name,
        https_active: this.kernel.router.active,
        peer_active: this.kernel.peer.active,
        port_mapping: this.kernel.router.port_mapping,
//        port_mapping: this.kernel.caddy.port_mapping,
        ...peerAccess,
//        ip_mapping: this.kernel.caddy.ip_mapping,
        lan: this.kernel.router.local_network_mapping,
        agent: req.agent,
        theme: this.theme,
        items: proxies,
        qr,
        proxy: home_proxy,
        localhost: `http://localhost:${this.port}`,
        icon,
        apps,
        cwd: this.kernel.path("api"),
        protocol,
        allow_dns_creation,
      })
    }))
    this.app.get("/getlog", ex(async (req, res) => {
      let str = await fs.promises.readFile(req.query.logpath, "utf8")
      res.send(str)
    }))
    this.app.post("/mkdir", ex(async (req, res) => {
      let folder = req.body.folder
      let folder_path = path.resolve(this.kernel.api.userdir, req.body.folder)
      try {
        // mkdir
        await fs.promises.mkdir(folder_path)
        let default_icon_path = path.resolve(__dirname, "public/pinokio-black.png")
        let icon_path = path.resolve(folder_path, "icon.png")
        await fs.promises.cp(default_icon_path, icon_path)
        res.json({
          success: "/init/"+folder
        })
      } catch (e) {
        res.json({
          error: e.message
        })
      }
    }))
    this.app.post("/copy", ex(async (req, res) => {
      let src_path = path.resolve(this.kernel.api.userdir, req.body.src)
      let dest_path = path.resolve(this.kernel.api.userdir, req.body.dest)
      try {
        await fs.promises.cp(src_path, dest_path, { recursive: true })
        res.json({
          //success: "/pinokio/browser/"+ req.body.dest + "/dev"
          success: "/p/"+ req.body.dest + "/dev"
        })
      } catch (e) {
        res.json({
          error: e.message
        })
      }
    }))
    this.app.post("/proxy", ex(async (req, res) => {
      /*
        req.body := {
          action: "start"|"stop",
          name: <name>,
          target: <target url>,
          port: <proxy port>
        }
      */
      if (req.body && req.body.target && req.body.action && req.body.name) {
        //let port = new URL(req.body.target).port
        //let port = await this.kernel.port()
        if (req.body.action === "start") {
          let port = req.body.port
          console.log("start proxy")
          await this.kernel.api.startProxy("/proxy", req.body.target, req.body.name, { port })
          console.log(this.kernel.api.proxies)
        } else if (req.body.action === "stop") {
          await this.kernel.api.stopProxy({
            uri: req.body.target
          })
        }
      }
      res.json({ success: true })
    }))
    this.app.post("/unpublish", ex(async (req, res) => {
      /*
        req.body := {
          type: "local"|"cloudflare"
        }
      */
      if (req.body.type) {
        if (req.body.type === "local") {
          await this.kernel.api.stopProxy({
            uri: `http://127.0.0.1:${this.port}`
          })
        } else if (req.body.type === "cloudflare") {
          await this.cf.stop({
            params: {
              uri: `http://127.0.0.1:${this.port}`
            }
          }, (e) => {
            process.stdout.write(e.raw)
          }, this.kernel)
          this.cloudflare_pub = null
        }
        res.json({ success: true })
      } else {
        res.json({ error: "type must be 'local' or 'cloudflare'" })
      }
    }))
    this.app.post("/publish", ex(async (req, res) => {
      /*
        req.body := {
          type: "local"|"cloudflare"
        }
      */
      if (req.body.type) {
        if (req.body.type === "local") {
          let env = await Environment.get(this.kernel.homedir, this.kernel)
          if (env && env.PINOKIO_SHARE_LOCAL_PORT) {
            let port = env.PINOKIO_SHARE_LOCAL_PORT.trim()
            if (port.length > 0) {
              await this.kernel.api.startProxy("/", `http://127.0.0.1:${this.port}`, "/", { port })
            } else {
              await this.kernel.api.startProxy("/", `http://127.0.0.1:${this.port}`, "/")
            }
          } else {
            //await this.kernel.api.startProxy("/", `http://127.0.0.1:${this.port}`, "/", { port: 44001 })
            await this.kernel.api.startProxy("/", `http://127.0.0.1:${this.port}`, "/", { port: 42002 })
          }
          console.log("started proxy")
        } else if (req.body.type === "cloudflare") {
          let { uri } = await this.cf.tunnel({
            params: {
              uri: `http://127.0.0.1:${this.port}`
            }
          }, (e) => {
            process.stdout.write(e.raw)
          }, this.kernel)
          console.log("cloudflare started at " + uri)
          this.cloudflare_pub = uri
        }
        res.json({ success: true })
      } else {
        res.json({ error: "type must be 'local' or 'cloudflare'" })
      }
    }))
//    this.app.get("/prototype/run/*", ex(async (req, res) => {
//      let pathComponents = req.params[0].split("/").concat("pinokio.js")
//      let config = await this.kernel.api.meta({ path: req.query.path })
//      let pinokiojson_path = path.resolve(req.query.path, "pinokio.json")
//      let pinokiojson = await this.kernel.require(pinokiojson_path)
//      if (pinokiojson) {
//        if (pinokiojson.plugin) {
//          if (pinokiojson.plugin.menu) {
//          } else {
//            pinokiojson.plugin.menu = []
//            await fs.promises.writeFile(pinokiojson_path, JSON.stringify(pinokiojson, null, 2))
//          }
//        } else {
//          pinokiojson.plugin = { menu: [] }
//          await fs.promises.writeFile(pinokiojson_path, JSON.stringify(pinokiojson, null, 2))
//        }
//      } else {
//        pinokiojson = {
//          plugin: {
//            menu: []
//          }
//        }
//        await fs.promises.writeFile(pinokiojson_path, JSON.stringify(pinokiojson, null, 2))
//      }
//      req.base = this.kernel.path("prototype")
//      req.query.callback = config.ui
//      //req.query.callback = config.browse
//      req.query.cwd = req.query.path
//      await this.render(req, res, pathComponents, null)
//    }))
//    this.app.get("/prototype/show/*", ex(async (req, res) => {
//      let name = req.params[0].split("/").filter((x) => { return x }).join("/")
//
//      // print readme
//
//      
//
//
//      let paths = req.params[0].split("/")
//      let item
//      let config = this.kernel.proto.config
//      for(let key of paths) {
//        config = config.menu[key] 
//      }
//      console.log("config.shell", config.shell)
//      if (config.shell) {
//
//        let rendered = this.kernel.template.render(config.shell, {})
//        let params = new URLSearchParams()
//        if (rendered.path) params.set("path", encodeURIComponent(rendered.path))
//        if (rendered.message) params.set("message", encodeURIComponent(rendered.message))
//        if (rendered.venv) params.set("venv", encodeURIComponent(rendered.venv))
//        if (rendered.input) params.set("input", true)
//        if (rendered.callback) params.set("callback", encodeURIComponent(rendered.callback))
//        if (rendered.kill) params.set("kill", encodeURIComponent(rendered.kill))
//        if (rendered.done) params.set("done", encodeURIComponent(rendered.done))
//        if (rendered.env) {
//          for(let key in rendered.env) {
//            let env_key = "env." + key
//            params.set(env_key, rendered.env[key])
//          }
//        }
//        if (rendered.conda) {
//          for(let key in rendered.conda) {
//            let conda_key = "conda." + key
//            params.set(conda_key, rendered.conda[key])
//          }
//        }
//        let shell_id = Math.floor("SH_" + 1000000000000 * Math.random())
//        let href = "/shell/" + shell_id + "?" + params.toString()
//        res.redirect(href)
//      } else {
//        let run_path = "/run/prototype/system/" + config.href + "?cwd=" + req.query.path
//        let readme_path = this.kernel.path("prototype/system", config.readme)
//        let md = await fs.promises.readFile(readme_path, "utf8")
//        let baseUrl = "/asset/prototype/system/" + (config.readme.split("/").slice(0, -1).join("/")) + "/"
//        let readme = marked.parse(md, {
//          baseUrl
//        })
//        res.render("prototype/show", {
//          run_path,
//          portal: this.portal,
//          readme,
//          logo: this.logo,
//          theme: this.theme,
//          agent: this.agent,
//          kernel: this.kernel,
//        })
//      }
//
//    }))
//    this.app.get("/prototype", ex(async (req, res) => {
//      let title
//      let description
//      if (req.query.type === "init") {
//        title = "Initialize"
//        description = "Select an option to intitialize the project with. This may overwrite the folder if you already have existing files"
//      } else if (req.query.type === "extension") {
//        title = "Extensions"
//        description = "Add extension modules to the current folder"
//      }
//
//      let config = structuredClone(this.kernel.proto.config)
//      config = this.renderMenu2(config, {
//        cwd: req.query.path,
//        href: "/prototype/show",
//        path: this.kernel.path("prototype/system"),
//        web_path: "/asset/prototype/system"
//      })
//      res.render("prototype/index", {
//        title,
//        description,
//        config,
//        path: req.query.path,
//        portal: this.portal,
//        logo: this.logo,
//        platform: this.kernel.platform,
//        theme: this.theme,
//        agent: this.agent,
//        kernel: this.kernel,
//      })
//    }))
//    this.app.post("/prototype", this.upload.any(), ex(async (req, res) => {
//      try {
//        /*
//          {
//            title,
//            description,
//            path,
//            id
//          }
//        */
//        let formData = req.body
//        for(let key in req.files) {
//          let file = req.files[key]
//          formData[file.fieldname] = file.buffer
//        }
//        console.log({ formData })
//
//
//        // check if the path exists. if it does, return error
//        let api_path = this.kernel.path("api", formData.path)
//        let e = await this.exists(api_path)
//        if (e) {
//          console.log("e", e)
//          console.log("e.message", e.message)
//          res.status(500).json({ error: `The path ${api_path} already exists` })
//        } else {
//          await this.kernel.api.createMeta(formData)
//
//          // run 
//
//          res.json({ success: true })
//        }
//      } catch (e) {
//        console.log("e", e)
//        console.log("e.message", e.message)
//        res.status(500).json({ error: e.message })
//      }
//    }))
//    this.app.post("/new", this.upload.any(), ex(async (req, res) => {
//      try {
//        /*
//          {
//            title,
//            description,
//            path,
//            id
//          }
//        */
//        let formData = req.body
//        for(let key in req.files) {
//          let file = req.files[key]
//          formData[file.fieldname] = file.buffer
//        }
//        console.log({ formData })
//
//
//        // check if the path exists. if it does, return error
//        let api_path = this.kernel.path("api", formData.path)
//        let e = await this.exists(api_path)
//        if (e) {
//          console.log("e", e)
//          console.log("e.message", e.message)
//          res.status(500).json({ error: `The path ${api_path} already exists` })
//        } else {
//          await this.kernel.api.createMeta(formData)
//          res.json({ success: true })
//        }
//      } catch (e) {
//        console.log("e", e)
//        console.log("e.message", e.message)
//        res.status(500).json({ error: e.message })
//      }
//    }))
    this.app.post("/env", ex(async (req, res) => {
      let fullpath = path.resolve(await this.kernel.api.launcher_path(path.resolve(this.kernel.homedir, req.body.filepath)), "ENVIRONMENT")
      let updated = req.body.vals
      let hosts = req.body.hosts
      await Util.update_env(fullpath, updated)
      const normalizedFilepath = typeof req.body.filepath === "string"
        ? req.body.filepath.replace(/\\/g, "/")
        : ""
      if (
        this.appPreferences &&
        typeof this.appPreferences.updatePreference === "function" &&
        Object.prototype.hasOwnProperty.call(req.body || {}, "protection_enabled")
      ) {
        const segments = normalizedFilepath.split("/").filter(Boolean)
        const appId = segments[0] === "api" && segments[1] ? segments[1] : ""
        if (appId) {
          await this.appPreferences.updatePreference(appId, {
            protection_enabled: req.body.protection_enabled !== false
          })
        }
      }
      // for all environment variables that have hosts, save the key as well
      // hosts := { env_key: host }
      for(let env in hosts) {
        let host = hosts[env]
        let val = updated[env]
        await this.kernel.kv.set(host.value, val, host.index)
      }
      res.json({})
    }))
    this.app.get("/env", ex(async (req, res) => {
      await Environment.init({}, this.kernel)
      let filepath = path.resolve(this.kernel.homedir, "ENVIRONMENT")
      let editorpath = "/edit/ENVIRONMENT"

      const items = await Util.parse_env_detail(filepath)

      res.render("env_editor", {
        home: true,
        config: null,
        name: null,
        init: null,
        editorpath,
        items,
        theme: this.theme,
        filepath,
        agent: req.agent,
      })
    }))
    this.app.get("/env/*", ex(async (req, res) => {
      let env_path = req.params[0]
      let api_path
      if (env_path.startsWith("api/")) {
        api_path = env_path.slice(4) 
      }
      let config = await this.kernel.api.meta(api_path)
      let env_result
      if (config.run) {
        env_result = await Environment.init({
          name: api_path,
          no_inherit: true
        }, this.kernel)
      } else {
        env_result = await Environment.init({
          name: api_path,
        }, this.kernel)
      }


      let filepath = env_result.env_path

//      let pathComponents = req.params[0].split("/")
//      let filepath = path.resolve(this.kernel.homedir, req.params[0], "ENVIRONMENT")

      let items = []
      let e = await this.exists(filepath)
      if (e) {
        items = await Util.parse_env_detail(filepath)
      }

      let name
      if (env_path.startsWith("api")) {
        name = env_path.split("/")[1]
      }
      const protectionPreference = name && this.appPreferences && typeof this.appPreferences.getPreference === "function"
        ? await this.appPreferences.getPreference(name)
        : null

      let editorpath
      if (env_result.relpath) {
        editorpath = "/edit/" + req.params[0] + "/" + env_result.relpath + "/ENVIRONMENT"
      } else {
        editorpath = "/edit/" + req.params[0] + "/ENVIRONMENT"
      }
      if (config.run) {
        let configStr = await fs.promises.readFile(p, "utf8")
        res.render("task", {
          home: null,
          config,
          name,
          init: true,
//          init: req.query ? req.query.init : null,
          editorpath,
          items,
          theme: this.theme,
          filepath,
          agent: req.agent,
          path: "/api/" + name + "/pinokio.js",
          _path: "/_api/" + name,
          str: configStr
        })
      } else {

        let gitRemote = null
        try {
          //const repositoryPath = this.kernel.path(pathComponents[0], pathComponents[1])
          //const repositoryPath = this.kernel.path(pathComponents[0])
          const repositoryPath = path.resolve(this.kernel.api.userdir, api_path)
          gitRemote = await git.getConfig({
            fs,
            http,
            dir: repositoryPath,
            path: 'remote.origin.url'
          })
        } catch (e) {
          console.log("ERROR", e)
        }
        res.render("env_editor", {
          gitRemote,
          home: null,
          config,
          name,
          init: req.query ? req.query.init : null,
          editorpath,
          items,
          protection_enabled: protectionPreference ? protectionPreference.protection_enabled !== false : false,
          theme: this.theme,
          filepath,
          agent: req.agent,
        })
      }
      //res.render("env_editor", {
      //  home: null,
      //  config,
      //  name,
      //  init: req.query ? req.query.init : null,
      //  editorpath,
      //  items,
      //  theme: this.theme,
      //  filepath,
      //  agent: this.agent,
      //})
    }))
    this.app.get("/pre/api/:name", ex(async (req, res) => {
      let launcher = await Util.NestedLayout.preLauncher(this.kernel, await this.kernel.api.launcher(req.params.name))
      let config = launcher.script
      if (config && Array.isArray(config.pre)) {
        const items = config.pre.filter((item) => item && typeof item === "object")
        items.forEach((item) => {
          if (typeof item.icon === "string" && item.icon) {
            item.icon = `/api/${req.params.name}/${item.icon}?raw=true`
          } else {
            item.icon = "/pinokio-black.png"
          }
          if (typeof item.href === "string" && item.href && !item.href.startsWith("http")) {
            item.href = path.resolve(this.kernel.homedir, "api", req.params.name, item.href)
          }
        })
        let p2 = launcher.root
        let env = await Environment.get2(p2, this.kernel)
        res.render("pre", {
          name: req.params.name,
          theme: this.theme,
          agent: req.agent,
          name: req.params.name,
          items,
          env
        })
      } else {
        res.redirect("/env/" + req.params.name + "?init=true")
      }
    }))
    this.app.get("/initialize/:name", ex(async (req, res) => {
      if (this.contentValidation) {
        const validation = await this.contentValidation.validateAppByName(req.params.name)
        if (validation && !validation.valid) {
          await this.renderInvalidContentPage(req, res, validation, {
            sidebarSelected: "home",
            backHref: "/home",
            backLabel: "Back to Home",
          })
          return
        }
      }
      let launcher = await this.kernel.api.launcher(req.params.name)
      let config = launcher.script
      if (config) {
        // if pinokio.js exists
        if (config.pre && Array.isArray(config.pre)) {
          // if pre exists, redirect to /pre/:name
          res.redirect(`/pre/api/${req.params.name}`)
        } else {
          // if pre doesn't exist, redirect to /env/:name
          res.redirect(`/env/api/${req.params.name}?init=true`)
        }
      } else {
        // if pinokio.js doesn't exist, send to /browser/:name
        //res.redirect(`/pinokio/browser/${req.params.name}`)
        res.redirect(`/p/${req.params.name}`)
      }
    }))
    this.app.get("/share/:name", ex(async (req, res) => {
      let filepath = path.resolve(await this.kernel.api.launcher_path(req.params.name), "ENVIRONMENT")
      //let filepath = path.resolve(this.kernel.homedir, req.params[0])
      const config = await Util.parse_env(filepath)
      const keys = [
        "PINOKIO_SHARE_CLOUDFLARE",
        "PINOKIO_SHARE_LOCAL",
        "PINOKIO_SHARE_LOCAL_PORT"
      ]
      for(let key of keys) {
        if (!config[key]) {
          config[key] = ""
        }
      }
      // find urls in the current app
      let app_path = path.resolve(this.kernel.homedir, "api", req.params.name)
      let scripts = Object.keys(this.kernel.memory.local).filter((x) => {
        return x.startsWith(app_path)
      })
      let cloudflare_links = []
      let local_links = []
      for(let script in this.kernel.memory.local) {
        let mem = this.kernel.memory.local[script]
        if (mem.$share) {
          if (mem.$share.cloudflare) {
            for(let key in mem.$share.cloudflare) {
              let val = mem.$share.cloudflare[key]
              let qr = await QRCode.toDataURL(val)
              cloudflare_links.push({
                url: val,
                qr
              })
            }
          }
          if (mem.$share.local) {
            for(let key in mem.$share.local) {
              let val = mem.$share.local[key]
              let qr = await QRCode.toDataURL(val)
              local_links.push({
                url: val,
                qr
              })
            }
          }
        }
      }
      res.render("share_editor", {
        cloudflare_links,
        local_links,
        keys,
        config,
        theme: this.theme,
        filepath,
        agent: req.agent,
      })
    }))
    this.app.get("/xterm_config", ex(async (req, res) => {
      let exists = await fse.pathExists(this.kernel.path("web"))
      if (exists) {
        let config_exists = await fse.pathExists(this.kernel.path("web/config.json"))
        if (config_exists) {
          let config = (await this.kernel.loader.load(this.kernel.path("web/config.json"))).resolved
          if (config) {
            if (config.xterm) {
              this.xterm = config.xterm
            }
          }
        }
      }
      res.json({ config: this.xterm })
    }))
    this.app.get("/du/*", ex(async (req, res) => {
      let p = this.kernel.path("api", req.params[0])
      try {
        let d1 = await Util.du(p)
        res.json({ du: d1 })
      } catch (e) {
        console.log("disk usage error", e)
        res.json({ du: 0 })
      }
    }))
    this.app.post("/resource-usage/preferences", ex(async (req, res) => {
      const preferences = await this.resourceUsage.updatePreferences(req.body || {})
      res.json({ preferences })
    }))
    this.app.get("/resource-usage/workspace/:name", ex(async (req, res) => {
      const usage = await this.resourceUsage.getWorkspaceUsage(req.params.name)
      if (!usage.ok) {
        res.status(400).json(usage)
        return
      }
      res.json(usage)
    }))
    this.app.get("/edit/*", ex(async (req, res) => {
      let pathComponents = req.params[0].split("/")
      let filepath = path.resolve(this.kernel.homedir, req.params[0])
      const content = await fs.promises.readFile(filepath, "utf8")
      res.render("general_editor", {
        theme: this.theme,
        filepath,
        content,
        agent: req.agent,
      })
    }))
    this.app.get("/script/:name", ex((req, res) => {
      if (req.params.name === "start") {
        res.json(this.startScripts)
      }
    }))
    this.app.get("/gitcommit/:ref/*", ex(async (req, res) => {
      // return git log
      let dir = this.kernel.path("api", req.params[0])
      let d = Date.now()
      let changes = []
      if (req.params.ref === "HEAD") {
        const { changes: headChanges, git_commit_url } = await this.getRepoHeadStatus(req.params[0])
        return res.json({ git_commit_url, changes: headChanges })
      } else {
        try {
          let ref = req.params.ref
          const commitOid = await this.kernel.git.resolveCommitOid(dir, ref);
          const parentOid = await this.kernel.git.getParentCommit(dir, commitOid);
          let entries
          if (parentOid !== commitOid) {
            entries = await git.walk({
              fs,
              dir,
              trees: [git.TREE({ ref: parentOid }), git.TREE({ ref: commitOid })],
              map: async (filepath, [A, B]) => {
                if (filepath === ".") return; // skip root

                if (!A && B) return { filepath, type: "added" };
                if (A && !B) return { filepath, type: "deleted" };
                if (A && B) {
                  const Aoid = await A.oid();
                  const Boid = await B.oid();
                  if (Aoid !== Boid) return { filepath, type: "modified" };
                }
              },
            });
          } else {
            // First commit: treat all files as added
            entries = await git.walk({
              fs,
              dir,
              trees: [git.TREE({ ref: commitOid })],
              map: async (filepath, [B]) => {
                if (filepath === ".") return; // skip root
                return { filepath, type: "added" };
              },
            });

          }
          // Filter out undefined (unchanged files)
          const diffFiles = entries.filter(Boolean);
          // Load diffs only for changed files
          for (const { filepath, type } of diffFiles) {
            const fullPath = path.join(dir, filepath);
            const webpath = "/asset/" + path.relative(this.kernel.homedir, fullPath);
            let rel_filepath = path.relative(this.kernel.path("api"), fullPath)
            const stats = await fs.promises.stat(fullPath)
            if (stats.isDirectory()) {
              continue
            }
            changes.push({
              ref: req.params.ref,
              webpath,
              file: filepath,
              path: fullPath,
              diffpath: `/gitdiff/${req.params.ref}/${req.params[0]}/${filepath}`,
              status: type,
            });
          }
        } catch (err) {
          console.log("git diff error 2", err);
        }
      }
      let git_commit_url = `/run/scripts/git/commit.json?cwd=${dir}&callback_target=parent&callback=$location.href`
      res.json({ git_commit_url, changes })
    }))
    this.app.get("/gitdiff/:ref/*", ex(async (req, res) => {
      let fullpath = this.kernel.path("api", req.params[0])
      let dir = await this.kernel.git.findRepoRootForPath(fullpath)
      if (!dir) {
        res.status(404).json({ error: "Repository not found" })
        return
      }
      let filepath = path.relative(dir, fullpath)
      let binary = false;
      try {
        binary = await isBinaryFile(fullpath)
      } catch {
        binary = false; // fallback
      }

      let oldContent = "";
      let newContent = "";
      let change = null
      if (!binary) {
        if (req.params.ref === "HEAD") {
          try {
            const commitOid = await git.resolveRef({ fs, dir, ref: req.params.ref });
            const { blob } = await git.readBlob({ fs, dir, oid: commitOid, filepath });
            oldContent = Buffer.from(blob).toString("utf8");
          } catch (e) {
            oldContent = "";
          }

          // Working directory version
          try {
            newContent = await fs.promises.readFile(fullpath, "utf8");
          } catch (e) {
            newContent = "";
          }
          const diffs = diff.diffLines(normalize(oldContent), normalize(newContent));
          change = Util.diffLinesWithContext(diffs, 5);
        } else {
          const commitOid = await this.kernel.git.resolveCommitOid(dir, req.params.ref);
          const parentOid = await this.kernel.git.getParentCommit(dir, commitOid);
          if (commitOid === parentOid) {
            oldContent = ""
          } else {
            try {
              const { blob } = await git.readBlob({ fs, dir, oid: parentOid, filepath });
              oldContent = Buffer.from(blob).toString("utf8");
            } catch (e) {
              console.log("E1", e)
            } // File might not exist

          }
          try {
            const { blob } = await git.readBlob({ fs, dir, oid: commitOid, filepath });
            newContent = Buffer.from(blob).toString("utf8");
          } catch (e) {
            console.log("E1", e)
          } // File might not exist
          const diffs = diff.diffLines(normalize(oldContent), normalize(newContent));
          change = Util.diffLinesWithContext(diffs, 5);
        }
      }
      const relpath = path.relative(this.kernel.homedir, fullpath)
      const webpath = "/asset/" + relpath
      let response = {
        webpath,
        file: filepath,
        path: fullpath,
//        status: Util.classifyChange(head, workdir, stage),
        diff: change,
        binary,
      }
      res.json(response)
    }))
    this.app.get("/info/git/:ref/*", ex(async (req, res) => {
      const repoParam = req.params[0]
      const ref = req.params.ref || 'HEAD'
      const summary = await this.getGit(ref, repoParam)

      const repoDir = summary && summary.dir ? summary.dir : this.kernel.path('api', repoParam)

      if (ref === 'HEAD') {
        try {
          const { changes: headChanges, git_commit_url } = await this.getRepoHeadStatus(repoParam)
          summary.changes = headChanges || []
          summary.git_commit_url = git_commit_url || null
        } catch (error) {
          console.error('[git-info] head status error', repoParam, error)
          summary.changes = []
        }
      } else {
        let changes = []
        try {
          const commitOid = await this.kernel.git.resolveCommitOid(repoDir, ref)
          const parentOid = await this.kernel.git.getParentCommit(repoDir, commitOid)
          let entries
          if (parentOid !== commitOid) {
            entries = await git.walk({
              fs,
              dir: repoDir,
              trees: [git.TREE({ ref: parentOid }), git.TREE({ ref: commitOid })],
              map: async (filepath, [A, B]) => {
                if (filepath === '.') return
                if (!A && B) return { filepath, type: 'added' }
                if (A && !B) return { filepath, type: 'deleted' }
                if (A && B) {
                  const Aoid = await A.oid()
                  const Boid = await B.oid()
                  if (Aoid !== Boid) return { filepath, type: 'modified' }
                }
              },
            })
          } else {
            entries = await git.walk({
              fs,
              dir: repoDir,
              trees: [git.TREE({ ref: commitOid })],
              map: async (filepath, [B]) => {
                if (filepath === '.') return
                return { filepath, type: 'added' }
              },
            })
          }
          const diffFiles = (entries || []).filter(Boolean)
          for (const { filepath, type } of diffFiles) {
            const fullPath = path.join(repoDir, filepath)
            const stats = await fs.promises.stat(fullPath).catch(() => null)
            if (!stats || stats.isDirectory()) {
              continue
            }
            const relpath = path.relative(this.kernel.path('api'), fullPath)
            changes.push({
              ref,
              webpath: "/asset/" + path.relative(this.kernel.homedir, fullPath),
              file: filepath,
              path: fullPath,
              diffpath: `/gitdiff/${ref}/${repoParam}/${filepath}`,
              status: type,
              relpath,
            })
          }
        } catch (error) {
          console.error('[git-info] diff error', repoParam, ref, error)
        }
        summary.changes = changes
      }

      if (!summary.git_commit_url) {
        summary.git_commit_url = `/run/scripts/git/commit.json?cwd=${repoDir}&callback_target=parent&callback=$location.href`
      }
      summary.dir = repoDir

      res.json(summary)
    }))
    this.app.get("/info/gitstatus/:name", ex(async (req, res) => {
      try {
        const workspaceName = req.params.name
        const workspaceRoot = this.kernel.path("api", workspaceName)
        const forceRefresh = req.query && (req.query.force === '1' || req.query.force === 'true')

        if (forceRefresh && this.workspaceStatus && typeof this.workspaceStatus.markDirty === 'function') {
          this.workspaceStatus.markDirty(workspaceName)
        }

        if (forceRefresh) {
          const data = await this.computeWorkspaceGitStatus(workspaceName)
          if (this.workspaceStatus && this.workspaceStatus.cache instanceof Map) {
            this.workspaceStatus.cache.set(workspaceName, {
              dirty: false,
              inflight: null,
              data,
              updatedAt: Date.now()
            })
          }
          res.json(data)
          return
        }

        const data = await this.workspaceStatus.getStatus(
          workspaceName,
          () => this.computeWorkspaceGitStatus(workspaceName),
          workspaceRoot
        )
        res.json(data)
      } catch (error) {
        console.error('[git-status] compute error', req.params.name, error)
        res.status(500).json({ totalChanges: 0, repos: [], error: error ? String(error.message || error) : 'unknown' })
      }
    }))
    this.app.get("/git/:ref/*", ex(async (req, res) => {

      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("dev"),
      })
      if (!requirements_pending && install_required) {
        res.redirect(`/setup/dev?callback=${req.originalUrl}`)
        return
      }


      let response = await this.getGit(req.params.ref, req.params[0])

      res.render("git", {
        path: req.params[0],
//        changes,
        theme: this.theme,
        platform: this.kernel.platform,
        agent: req.agent,
        ...response
      })
    }))
    this.app.get("/d/*", ex(async (req, res) => {
      let filepath = Util.u2p(req.params[0])
      let terminal = await this.devTerminals(filepath, req.params[0])
      let plugin = await this.getPluginGlobal(req, this.kernel.plugin.config, { menu: [] }, filepath)
      let html = ""
      let plugin_menu
      try {
        plugin_menu = plugin.menu
        //plugin_menu = plugin.menu[0].menu
      } catch (e) {
        plugin_menu = []
      }
      let current_urls = await this.current_urls(req.originalUrl.slice(1))
      let retry = false
      // if plugin_menu is empty, try again in 1 sec
      if (plugin_menu.length === 0 && (!terminal.menu || terminal.menu.length === 0)) {
        retry = true
      }

      let exec_menus = []
      let shell_menus = []
      let href_menus = []
      const normalizeForSort = (value) => {
        if (typeof value !== 'string') {
          return ''
        }
        return value.trim().toLocaleLowerCase()
      }
      const compareMenuItems = (a = {}, b = {}) => {
        const titleDiff = normalizeForSort(a.title).localeCompare(normalizeForSort(b.title))
        if (titleDiff !== 0) {
          return titleDiff
        }
        const subtitleDiff = normalizeForSort(a.subtitle).localeCompare(normalizeForSort(b.subtitle))
        if (subtitleDiff !== 0) {
          return subtitleDiff
        }
        return normalizeForSort(a.href || a.link).localeCompare(normalizeForSort(b.href || b.link))
      }
      const sortMenuEntries = (menuArray) => {
        if (!Array.isArray(menuArray) || menuArray.length < 2) {
          return
        }
        menuArray.sort(compareMenuItems)
      }
      const sortNestedMenus = (menuArray) => {
        if (!Array.isArray(menuArray)) {
          return
        }
        sortMenuEntries(menuArray)
        for (const entry of menuArray) {
          if (entry && Array.isArray(entry.menu)) {
            sortNestedMenus(entry.menu)
          }
        }
      }
      if (plugin_menu.length > 0) {
        for(let item of plugin_menu) {
          // if shell.run method exists
          // if exec method exists 
          let mode
          if (item.run) {
            const launchType = typeof item.launch_type === "string" ? item.launch_type.trim().toLowerCase() : ""
            if (launchType === "desktop") {
              mode = "launch_type.desktop"
            } else if (launchType === "terminal") {
              mode = "launch_type.terminal"
            } else if (Array.isArray(item.run)) {
              for(let step of item.run) {
                if (step.method === "exec") {
                  mode = "exec" 
                  break
                }
                if (step.method === "shell.run") {
                  mode = "shell"
                  break
                }
                if (step.method === "app.launch") {
                  mode = "launch"
                  break
                }
              }
            } else if (typeof item.run === "function") {
              mode = "shell"
            }
            if (mode === "launch_type.desktop" || mode === "exec" || mode === "launch") {
              item.type = "Open"
              exec_menus.push(item)
            } else if (mode === "launch_type.terminal" || mode === "shell") {
              item.type = "Start"
              shell_menus.push(item)
            }
          } else {
            href_menus.push(item)
          }
        }
        sortNestedMenus(exec_menus)
        sortNestedMenus(shell_menus)
        sortNestedMenus(href_menus)
      }

//      let terminal = await this.terminals(filepath)
//      let online_terminal = await this.getPluginGlobal(req, terminal, filepath)
//      console.log("online_terminal", online_terminal)
      terminal.menus = href_menus
      sortNestedMenus(terminal.menus)
        let dynamic = [
        terminal,
        {
          icon: "fa-solid fa-plug-circle-bolt",
          title: "Terminal Apps",
          subtitle: "Terminal apps provided by your installed",
          subtitle_link_href: "/plugins",
          subtitle_link_label: "plugins",
          menu: shell_menus
        },
        {
          icon: "fa-solid fa-arrow-up-right-from-square",
          title: "Desktop Apps",
          subtitle: "Desktop apps provided by your installed",
          subtitle_link_href: "/plugins",
          subtitle_link_label: "plugins",
          menu: exec_menus
        },
      ]
      for (const item of dynamic) {
        if (item && Array.isArray(item.menu) && !item.skip_sort) {
          sortNestedMenus(item.menu)
        }
      }

      let spec = ""
      try {
        spec = await fs.promises.readFile(path.resolve(filepath, "SPEC.md"), "utf8")
      } catch (e) {
      }
      res.render("d", {
        filepath,
        spec,
        retry,
        current_urls,
        docs: this.docs,
        portal: this.portal,
        install: this.install,
        agent: req.agent,
        theme: this.theme,
        //dynamic: plugin_menu
        dynamic,
      })
    }))
    this.app.get("/dev/*", ex(async (req, res) => {
      let { requirements, install_required, requirements_pending, error } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("dev"),
      })
      if (!requirements_pending && install_required) {
        res.redirect(`/setup/dev?callback=${req.originalUrl}`)
        return
      }
      let platform = os.platform()
//      await this.kernel.plugin.init()
      let filepath = Util.u2p(req.params[0])
//      let plugin = await this.getPluginGlobal(filepath)
      let current_urls = await this.current_urls(req.originalUrl.slice(1))
//      let plugin_menu
//      try {
//        plugin_menu = plugin.menu[0].menu
//      } catch (e) {
//        plugin_menu = []
//      }
      const result = {
        current_urls,
        plugin_menu: null,
        portal: this.portal,
        install: this.install,
        port: this.port,
        platform,
        running:this.kernel.api.running,
        memory: this.kernel.memory,
        dynamic: "/pinokio/dynamic_global/" + req.params[0],
        dynamic_content: null,
        home: req.originalUrl,
        theme: this.theme,
        agent: req.agent,
      }
      res.render("mini", result)
    }))
    this.app.get("/raw/*", ex((req, res) => {
      let pathComponents = req.params[0].split("/")
      let filepath = this.kernel.path("api", ...pathComponents)
      try {
        if (req.query.frame) {
          let m = mime.lookup(filepath)
          res.type("text/plain")
        }
        //res.setHeader('Content-Disposition', 'inline');
        res.sendFile(filepath)
      } catch (e) {
        res.status(404).send(e.message);
      }
    }))
    this.app.get("/_api/*", ex(async (req, res) => {
      let pathComponents = req.params[0].split("/")
      req.query.mode = "source"
      try {
        await this.render(req, res, pathComponents)
      } catch (e) {
        res.status(404).send(e.message)
      }
    }))
    this.app.get("/action/:action/*", ex(async (req, res) => {
      const action = typeof req.params.action === 'string' ? req.params.action : ''
      const rawComponents = req.params[0] ? req.params[0].split("/").filter(Boolean) : []
      const actionTarget = PluginSources.normalizeActionPathComponents(rawComponents)
      const pathComponents = actionTarget.pathComponents
      req.base = actionTarget.system ? PluginSources.systemRoot(this.kernel) : this.kernel.homedir
      req.pinokioSystem = actionTarget.system
      req.action = action
      try {
        await this.render(req, res, pathComponents)
      } catch (e) {
        res.status(404).send(e.message)
      }
    }))
    this.app.get(`${PluginSources.SYSTEM_RUN_PREFIX}/*`, ex(async (req, res) => {
      const runPath = typeof req.params[0] === "string" ? req.params[0] : ""
      let pathComponents = runPath.split("/")
      req.base = PluginSources.systemRoot(this.kernel)
      req.pinokioSystem = true
      try {
        await this.render(req, res, pathComponents)
      } catch (e) {
        res.status(404).send(e.message)
      }
    }))
    this.app.get("/run/*", ex(async (req, res) => {
      const runPath = typeof req.params[0] === "string" ? req.params[0] : ""
      let pathComponents = runPath.split("/")
      req.base = this.kernel.homedir
      try {
        await this.render(req, res, pathComponents)
      } catch (e) {
        res.status(404).send(e.message)
      }
    }))
    this.app.get("/api/*", ex(async (req, res) => {
      let pathComponents = req.params[0].split("/")
      if (req.query && 'command' in req.query) {
        let full_filepath = this.kernel.path("api", ...pathComponents)
        Util.openfs(full_filepath, { command: req.query.command })
        res.render("fs", {
          path: full_filepath
        })
      } else if (req.query && 'fs' in req.query) {
        // open in file system
        let full_filepath = this.kernel.path("api", ...pathComponents)
        if (req.query.fs) {
          if (req.query.fs === 'open') {
            // open
            Util.openfs(full_filepath, { mode: "open" })
          } else if (req.query.fs === 'view') {
            // view
            Util.openfs(full_filepath, { mode: "view" })
          } else {
            // view
            Util.openfs(full_filepath, { mode: "view" })
          }
          res.render("fs", {
            path: full_filepath
          })
        }
      } else {
        try {
          await this.render(req, res, pathComponents)
        } catch (e) {
          res.status(404).send(e.message)
        }
      }
    }))
    this.app.get("/pinokio/dynamic_global/*", ex(async (req, res) => {
      let filepath = Util.u2p(req.params[0])
      let terminal = await this.terminals(filepath)
      let plugin = await this.getPluginGlobal(req, this.kernel.plugin.config, terminal, filepath)
      if (plugin) {
        let html = ""
        if (plugin && plugin.menu) {
          let plugin_menu
          try {
            plugin_menu = plugin.menu[0].menu
          } catch (e) {
            plugin_menu = []
          }
          html = await new Promise((resolve, reject) => {
            ejs.renderFile(path.resolve(__dirname, "views/partials/dynamic.ejs"), { dynamic: plugin_menu }, (err, html) => {
              resolve(html)
            })
          })
        }
        res.send(html)
      } else {
        res.send("")
      }
    }))
    this.app.get("/pinokio/d-terminal-options/*", ex(async (req, res) => {
      let filepath = Util.u2p(req.params[0])
      const shellKey = typeof req.query.shell === "string" ? req.query.shell.trim().toLowerCase() : ""
      let options = await this.devTerminalOptions(filepath, shellKey)
      const html = await new Promise((resolve, reject) => {
        ejs.renderFile(path.resolve(__dirname, "views/partials/d_terminal_options.ejs"), {
          options,
        }, (err, html) => {
          if (err) {
            reject(err)
            return
          }
          resolve(html)
        })
      })
      res.send(html)
    }))
    this.app.get("/pinokio/dynamic/:name", ex(async (req, res) => {
  //    await this.kernel.plugin.init()

      let plugin = await this.getPlugin(req, this.kernel.plugin.config, req.params.name)
      let html = ""
      let plugin_menu
      if (plugin) {
        if (plugin && plugin.menu && Array.isArray(plugin.menu)) {
          plugin = safeStructuredClone(plugin)
          let default_plugin_query
          if (req.query) {
            default_plugin_query = req.query
          }
          plugin_menu = this.running_dynamic(req.params.name, plugin.menu, default_plugin_query)
          html = await new Promise((resolve, reject) => {
            ejs.renderFile(path.resolve(__dirname, "views/partials/dynamic.ejs"), { dynamic: plugin_menu }, (err, html) => {
              resolve(html)
            })
          })
        }
      }
      res.send(html)
    }))
    this.app.get("/pinokio/ai/:name", ex(async (req, res) => {
      /*
        link to
          README.md
          AGENTS.md
          CLAUDE.md
          GEMINI.md
      */
      let filenames = [
          "README.md",
          "AGENTS.md",
          "CLAUDE.md",
          "GEMINI.md"
      ]
      let files = []
      for(let filename of filenames) {
        let c = this.kernel.path("api", req.params.name, filename)
        let exists = await this.exists(c)
        if (exists) {
          files.push(filename)
        }
      }
      files = await Util.NestedLayout.addAiFiles(this.kernel, this.kernel.path("api", req.params.name), filenames, files, this.exists.bind(this))

      let items = files.map((item) => {
        return {
          text: path.basename(item),
          href: `/_api/${req.params.name}/${item}`
        }
      })
      let html = await new Promise((resolve, reject) => {
        ejs.renderFile(path.resolve(__dirname, "views/partials/ai.ejs"), { items }, (err, html) => {
          resolve(html)
        })
      })
      res.send(html)
    }))
    this.app.get("/repos/:name", ex(async (req, res) => {
  //    await this.kernel.plugin.init()
      let c = this.kernel.path("api", req.params.name)
      let repos = await this.kernel.git.repos(c)
      let repos_with_remote = repos.filter((repo) => {
        return repo.url
      })
      res.json(repos_with_remote)
    }))
    this.app.get("/pinokio/repos/:name", ex(async (req, res) => {
  //    await this.kernel.plugin.init()
      let c = this.kernel.path("api", req.params.name)
      let repos = await this.kernel.git.repos(c)

//      await Util.ignore_subrepos(c, repos)

      // check if these are in the existing .git
      // 


      // add all the repos folder to .gitignore (except for the root)
      let html = await new Promise((resolve, reject) => {
        ejs.renderFile(path.resolve(__dirname, "views/partials/repos.ejs"), { repos, ref: "HEAD" }, (err, html) => {
          resolve(html)
        })
      })
      res.send(html)
    }))
    this.app.get("/pinokio/sidebar/:name", ex(async (req, res) => {

      let uri = this.kernel.path("api")
      let name = req.params.name
      let launcher = await this.kernel.api.launcher(name)
      let config = launcher.script
      try {
        let rawpath = "/api/" + name
        req.launcher_root = launcher.launcher_root
        config = await this.processMenu(name, config)
      } catch(e) {
        if (config) {
          config.menu = []
        } else {
          config = { menu: [] }
        }
      }
      await this.renderMenu(req, uri, name, config, [])
      const env = await this.kernel.env("api/" + name)
      await this.reserveDefaultAppLogSession(
        config && config.menu,
        env.PINOKIO_SCRIPT_DEFAULT && env.PINOKIO_SCRIPT_DEFAULT.toString().toLowerCase() === "true",
        { existingRoutineOnly: true }
      )

      ejs.renderFile(path.resolve(__dirname, "views/partials/menu.ejs"), { menu: config.menu }, (err, html) => {
        res.send(html)
      })


/*
      res.json({
        config,
        home: req.originalUrl,
//        paths,
        theme: this.theme,
        agent: this.agent,
        rawpath
      })
      */

    }))
    const handlePinokioEvent = ex(async (req, res) => {
      const result = await this.desktopEventRouter.handle(req && req.body && typeof req.body === "object" ? req.body : {})
      res.status(result.status).json(result.body)
    })
    const handlePinokioInject = ex(async (req, res) => {
      const result = await this.injectRouter.handle(req && req.body && typeof req.body === "object" ? req.body : {})
      res.status(result.status).json(result.body)
    })
    this.app.post("/pinokio/event", handlePinokioEvent)
    this.app.post("/pinokio/inject", handlePinokioInject)
    this.app.get("/pinokio/event/run/:token", ex(async (req, res) => {
      const token = req && req.params && typeof req.params.token === "string" ? req.params.token : ""
      const payload = this.desktopEventRouter.resolveRun(token)
      if (!payload) {
        res.status(404).json({
          ok: false,
          error: "Event run payload not found"
        })
        return
      }
      res.json({
        ok: true,
        ...payload
      })
    }))
    this.app.post("/pinokio/peer/announce_kill", ex(async (req, res) => {
      this.kernel.peer.kill(req.body.host)
    }))
    this.app.post("/pinokio/peer/refresh", ex(async (req, res) => {
      // refresh and broadcast
      let new_config = JSON.stringify(req.body)
      let old_config = JSON.stringify(this.kernel.peer.info[req.body.host])
      let changed
      if (old_config !== new_config) {
        changed = true
      } else {
        changed = false
      }
      this.kernel.peer.refresh_info(req.body)
      await this.kernel.refresh()
      // if the submitted info is the same, do not refresh
      if (changed) {
        await this.kernel.peer.notify_refresh()
      }
      res.json({ changed })
    }))
//    this.app.post("/pinokio/peer/refresh", ex(async (req, res) => {
//      // refresh and broadcast
//      await this.kernel.refresh()
//      res.json({ success: true })
//    }))


    // Automatic app-scan state is read separately so loading the shared
    // layout never creates Disk Saver storage.
    this.app.get("/info/vault/automatic-scans", ex(async (req, res) => {
      if (!privacyFilterCache.isSameOriginRequest(req)) {
        res.sendStatus(403)
        return
      }
      const vault = this.kernel.vault
      if (vault && vault.ready) await vault.ready
      if (!vault || !vault.enabled) {
        res.sendStatus(404)
        return
      }
      if (!vault.automaticScans.supported) {
        res.sendStatus(404)
        return
      }
      res.set("Cache-Control", "no-store")
      res.json(await vault.automaticScanStatus())
    }))

    this.app.get("/info/vault/automatic-scans/events", ex(async (req, res) => {
      if (!privacyFilterCache.isSameOriginRequest(req)) {
        res.sendStatus(403)
        return
      }
      let closed = false
      let heartbeat = null
      let unsubscribe = () => {}
      const disconnected = () => closed || req.destroyed || res.destroyed ||
        res.writableEnded
      const close = () => {
        if (closed) return
        closed = true
        if (heartbeat) clearInterval(heartbeat)
        unsubscribe()
      }
      const reconnect = () => {
        try {
          if (!disconnected()) res.end()
        } finally {
          close()
        }
      }
      req.once("close", close)
      res.once("close", close)
      const vault = this.kernel.vault
      if (vault && vault.ready) await vault.ready
      if (disconnected()) return
      if (!vault || !vault.enabled) {
        res.sendStatus(404)
        return
      }
      if (!vault.automaticScans.supported) {
        res.sendStatus(404)
        return
      }
      await vault.automaticScanStatus()
      if (disconnected()) return
      res.status(200)
      res.set({
        "Cache-Control": "no-cache, no-store",
        "Content-Type": "text/event-stream",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no"
      })
      if (typeof res.flushHeaders === "function") res.flushHeaders()
      const send = (snapshot) => {
        if (disconnected()) return
        res.write(`data: ${JSON.stringify(snapshot)}\n\n`)
      }
      unsubscribe = vault.automaticScans.subscribe(send, reconnect)
      if (disconnected()) {
        unsubscribe()
        return
      }
      heartbeat = setInterval(() => {
        if (!disconnected()) res.write(": keepalive\n\n")
      }, 25000)
      if (typeof heartbeat.unref === "function") heartbeat.unref()
    }))

    // Vault dashboard data: registry-backed with bounded per-blob stats,
    // never a discovery walk. Scans run ONLY via the explicit action below.
    this.app.get("/info/dedup", ex(async (req, res) => {
      if (!privacyFilterCache.isSameOriginRequest(req)) {
        res.sendStatus(403)
        return
      }
      const vault = this.kernel.vault
      if (vault && vault.ready) await vault.ready
      if (!vault || !vault.enabled) {
        res.sendStatus(404)
        return
      }
      await vault.ensureInitialized()
      res.set("Cache-Control", "no-store")
      const scopeId = req.query && typeof req.query.scope_id === "string"
        ? req.query.scope_id
        : null
      if (req.query && req.query.progress === "1") {
        res.json(await vault.progressStatus(scopeId))
        return
      }
      if (!scopeId && req.query &&
          typeof req.query.folder_discovery_parent === "string") {
        res.json(await vault.folderDiscoveryChildren(
          req.query.folder_discovery_parent,
          req.query.folder_discovery_child_page))
        return
      }
      const locationsPath = req.query &&
        typeof req.query.locations_path === "string"
        ? req.query.locations_path
        : null
      if (locationsPath) {
        res.json(await vault.fileLocations(scopeId, locationsPath, {
          cursor: req.query && req.query.cursor,
          page_size: req.query && req.query.page_size
        }))
        return
      }
      if (req.query && typeof req.query.tree_parent === "string") {
        res.json(await vault.treeEntries(scopeId, {
          location_id: req.query.location_id,
          parent: req.query.tree_parent,
          view: req.query.view,
          status_filter: req.query.status_filter,
          query: req.query.q,
          size_sort: req.query.size_sort,
          name_sort: req.query.name_sort,
          cursor: req.query.cursor,
          directory_offset: req.query.directory_offset,
          page_size: req.query.page_size
        }))
        return
      }
      const groupHash = req.query &&
        typeof req.query.group_hash === "string"
        ? req.query.group_hash
        : null
      if (req.query && req.query.group_page_select === "1") {
        res.json(await vault.duplicateGroupPageSelection(scopeId, {
          location_id: req.query.location_id,
          query: req.query.q,
          cursor: req.query.cursor,
          page_size: req.query.page_size,
          size_sort: req.query.size_sort
        }))
        return
      }
      if (groupHash) {
        const options = {
          location_id: req.query && req.query.location_id,
          query: req.query && req.query.q,
          cursor: req.query && req.query.cursor,
          page_size: req.query && req.query.page_size
        }
        res.json(req.query && req.query.group_select === "1"
          ? await vault.duplicateGroupSelection(
              scopeId, groupHash, options)
          : await vault.duplicateGroupChildren(
              scopeId, groupHash, options))
        return
      }
      res.json(await vault.status(scopeId, {
        view: req.query && req.query.view,
        location_id: req.query && req.query.location_id,
        query: req.query && req.query.q,
        status_filter: req.query && req.query.status_filter,
        size_sort: req.query && req.query.size_sort,
        name_sort: req.query && req.query.name_sort,
        display_mode: req.query && req.query.display_mode,
        folder_discovery_page:
          req.query && req.query.folder_discovery_page,
        page: req.query && req.query.page,
        cursor: req.query && req.query.cursor,
        page_size: req.query && req.query.page_size
      }))
    }))
    this.app.get("/vault", ex(async (req, res) => {
      if (!privacyFilterCache.isSameOriginRequest(req)) {
        res.sendStatus(403)
        return
      }
      const vault = this.kernel.vault
      if (vault && vault.ready) await vault.ready
      if (!vault || !vault.enabled) {
        res.sendStatus(404)
        return
      }
      const { install_required, requirements_pending } = await this.kernel.bin.check({
        bin: this.kernel.bin.preset("dev"),
      })
      if (requirements_pending || install_required) {
        res.redirect(`/setup/dev?callback=${encodeURIComponent(req.originalUrl)}`)
        return
      }
      await vault.openWorkspace()
      res.render("vault", {
        theme: this.theme,
        platform: this.kernel.platform,
        agent: req.agent,
        systemHome: path.resolve(os.homedir())
      })
    }))
    this.app.get("/vault/app/:name", ex(async (req, res) => {
      if (!privacyFilterCache.isSameOriginRequest(req)) {
        res.sendStatus(403)
        return
      }
      const vault = this.kernel.vault
      if (vault && vault.ready) await vault.ready
      if (!vault || !vault.enabled) {
        res.sendStatus(404)
        return
      }
      await vault.openWorkspace()
      const source = vault.sources().find((item) =>
        item.kind === "app" && item.app === req.params.name && item.available)
      if (!source) {
        res.sendStatus(404)
        return
      }
      res.render("vault_app", {
        theme: this.theme,
        platform: this.kernel.platform,
        agent: req.agent,
        app: source.app,
        scope_id: source.id
      })
    }))
    this.app.post("/vault/action", ex(async (req, res) => {
      if (!privacyFilterCache.isSameOriginRequest(req)) {
        res.sendStatus(403)
        return
      }
      const vault = this.kernel.vault
      if (vault && vault.ready) await vault.ready
      if (!vault || !vault.enabled) {
        res.sendStatus(404)
        return
      }
      const body = req.body || {}
      try {
        res.json(await vault.perform(body.action, body))
      } catch (e) {
        res.json({ error: e && e.message ? e.message : String(e) })
      }
    }))
    this.app.get("/info/scripts", ex(async (req, res) => {
    /*
      returns something like this by using the this.kernel.memory.local variable, extracting the api name and adding all running scripts in each associated array, setting the uri as the script path, and the local variables as the local attribute
      the api name in the following examples are "comfyui" and "gradio", therefore there are two top level attributes "comfyui" and "gradio", each of which has an array value made up of all scripts running under that api
      {
        “comfyui”: [{
          “uri”: “/data/pinokio/api/comfyui/start.js”,
          “local”: {
              "port": 42008,
              "url": "http://127.0.0.1:42008"	
          }
        }],
        “gradio”: [{
          “uri”: “/data/pinokio/api/gradio/start.js”,
          “local”: {
              "port": 7860,
              "url": "http://127.0.0.1:7860"
          }
        }]
      }
      */
      if (!this.kernel || !this.kernel.info || typeof this.kernel.info.scriptsByApi !== 'function') {
        res.json({})
        return
      }

      const scriptsByApi = this.kernel.info.scriptsByApi()
      res.json(scriptsByApi)
    }))
    this.app.get("/info/local", ex(async (req, res) => {
      if (this.kernel && this.kernel.memory && this.kernel.memory.local) {
        res.json(this.kernel.memory.local)
      } else {
        res.json({})
      }
    }))
    this.app.get("/info/procs", ex(async (req, res) => {
      await this.kernel.processes.refresh()

      const requestedProtocol = ((req.$source && req.$source.protocol) || req.protocol || '').toLowerCase()
      const preferHttps = requestedProtocol === 'https'

      const routerInfo = (preferHttps && this.kernel.router && this.kernel.router.info && this.kernel.peer)
        ? (this.kernel.router.info[this.kernel.peer.host] || {})
        : null

      const resolveHttpsHosts = (proc) => {
        if (!routerInfo) {
          return []
        }
        const possibleKeys = new Set()
        if (proc.ip) {
          possibleKeys.add(proc.ip)
        }
        if (proc.port) {
          possibleKeys.add(`127.0.0.1:${proc.port}`)
          possibleKeys.add(`localhost:${proc.port}`)
          possibleKeys.add(`0.0.0.0:${proc.port}`)
        }

        const hosts = new Set()
        for (const key of possibleKeys) {
          const matches = routerInfo[key]
          if (!matches || matches.length === 0) {
            continue
          }
          for (const match of matches) {
            if (typeof match === 'string' && match.trim().length > 0) {
              hosts.add(match.trim())
            }
          }
        }
        return Array.from(hosts)
      }

      const preferFriendlyHost = (hosts) => {
        if (!hosts || hosts.length === 0) {
          return null
        }
        for (const host of hosts) {
          if (!/^\d+\.localhost$/i.test(host)) {
            return host
          }
        }
        return hosts[0]
      }

      const processes = Array.isArray(this.kernel.processes.info) ? this.kernel.processes.info : []
      const serverPid = Number(process.pid)
      const filteredProcesses = Number.isFinite(serverPid)
        ? processes.filter((item) => Number(item && item.pid) !== serverPid)
        : processes.slice()

      let info = filteredProcesses.map((item) => {
        const httpUrl = item.ip ? `http://${item.ip}` : null
        let httpsHosts = []
        if (preferHttps) {
          httpsHosts = resolveHttpsHosts(item)
        }
        const httpsUrls = httpsHosts.map((host) => {
          if (!host) {
            return null
          }
          const trimmed = host.trim()
          if (/^https?:\/\//i.test(trimmed)) {
            return trimmed.replace(/^http:\/\//i, 'https://')
          }
          return `https://${trimmed}`
        }).filter(Boolean)

        const preferredHttpsUrl = preferFriendlyHost(httpsHosts)
        const displayHttpsUrl = preferredHttpsUrl
          ? (preferredHttpsUrl.startsWith('http') ? preferredHttpsUrl.replace(/^http:/i, 'https:') : `https://${preferredHttpsUrl}`)
          : (httpsUrls[0] || null)

        const selectedUrl = (preferHttps && displayHttpsUrl) ? displayHttpsUrl : httpUrl
        const protocol = (preferHttps && displayHttpsUrl) ? 'https' : 'http'

        return {
          online: true,
          host: {
            ip: this.kernel.peer.host,
            local: true,
            name: this.kernel.peer.name,
            platform: this.kernel.platform,
            arch: this.kernel.arch,
          },
          ...item,
          url: selectedUrl,
          protocol,
          urls: {
            http: httpUrl,
            https: httpsUrls
          }
        }
      })

      this.add_extra_urls(info)

      if (Array.isArray(this.kernel.selfOrigins) && this.kernel.selfOrigins.length > 0) {
        info = info.filter((entry) => {
          return !this.kernel.selfOrigins.includes(entry.ip)
        })
      }

      const toArray = (value) => {
        if (!value) return []
        return Array.isArray(value) ? value.filter(Boolean) : [value].filter(Boolean)
      }

      const uniqueUrls = (urls) => {
        const seen = new Set()
        const result = []
        for (const url of urls) {
          if (typeof url !== 'string') continue
          const trimmed = url.trim()
          if (!trimmed || seen.has(trimmed)) {
            continue
          }
          seen.add(trimmed)
          result.push(trimmed)
        }
        return result
      }

      const isLoopbackHost = (url) => {
        try {
          const hostname = new URL(url).hostname.toLowerCase()
          return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
        } catch (error) {
          return false
        }
      }

      const stripPeerFromHostname = (url, peerName) => {
        if (!url || !peerName) {
          return url
        }
        try {
          const parsed = new URL(url)
          const suffix = `.${peerName}.localhost`
          if (parsed.hostname.toLowerCase().endsWith(suffix.toLowerCase())) {
            const prefix = parsed.hostname.slice(0, -suffix.length)
            if (!prefix) {
              return url
            }
            const sanitizedHostname = `${prefix}.localhost`
            const portPart = parsed.port ? `:${parsed.port}` : ''
            return `${parsed.protocol}//${sanitizedHostname}${portPart}${parsed.pathname}${parsed.search}${parsed.hash}`
          }
          return url
        } catch (error) {
          return url
        }
      }

      const urlContainsPeerName = (url, peerName) => {
        if (!url || !peerName) {
          return false
        }
        try {
          const hostname = new URL(url).hostname.toLowerCase()
          const needle = `.${peerName.toLowerCase()}.`
          return hostname.includes(needle)
        } catch (error) {
          return false
        }
      }

      const selectPrimaryUrl = (entry) => {
        const hostMeta = entry.host || {}
        const isLocalHost = hostMeta.local === true
        const peerName = typeof hostMeta.name === 'string' ? hostMeta.name : ''

        const httpCandidates = toArray(entry.urls && entry.urls.http)
        const httpsCandidates = toArray(entry.urls && entry.urls.https)

        let sanitizedHttpsCandidates = httpsCandidates.slice()
        if (preferHttps && isLocalHost) {
          sanitizedHttpsCandidates = uniqueUrls(sanitizedHttpsCandidates.map((url) => {
            return stripPeerFromHostname(url, peerName)
          }))
        }

        let primaryUrl

        if (preferHttps) {
          let candidates = sanitizedHttpsCandidates.slice()

          if (!isLocalHost && peerName) {
            const withPeer = candidates.filter((url) => urlContainsPeerName(url, peerName))
            if (withPeer.length > 0) {
              candidates = withPeer
            }
          }

          primaryUrl = candidates[0]

          if (!primaryUrl && httpCandidates.length > 0) {
            primaryUrl = httpCandidates[0]
          }
        } else {
          let candidates = httpCandidates.slice()

          if (isLocalHost) {
            const loopbackCandidate = candidates.find((url) => isLoopbackHost(url))
            if (loopbackCandidate) {
              candidates = [loopbackCandidate]
            }
          } else {
            const nonLoopback = candidates.filter((url) => !isLoopbackHost(url))
            if (nonLoopback.length > 0) {
              candidates = nonLoopback
            }
          }

          primaryUrl = candidates[0]

          if (!primaryUrl) {
            let httpsFallback = sanitizedHttpsCandidates.slice()

            if (isLocalHost) {
              httpsFallback = uniqueUrls(httpsFallback.map((url) => stripPeerFromHostname(url, peerName)))
            } else if (peerName) {
              const withPeer = httpsFallback.filter((url) => urlContainsPeerName(url, peerName))
              if (withPeer.length > 0) {
                httpsFallback = withPeer
              }
            }

            primaryUrl = httpsFallback[0]
          }
        }

        if (!primaryUrl) {
          primaryUrl = entry.url || httpCandidates[0] || sanitizedHttpsCandidates[0] || httpsCandidates[0] || null
        }

        if (primaryUrl) {
          entry.url = primaryUrl
          entry.protocol = primaryUrl.startsWith('https://') ? 'https' : 'http'

          entry.urls = {
            http: primaryUrl.startsWith('http://') ? [primaryUrl] : [],
            https: primaryUrl.startsWith('https://') ? [primaryUrl] : []
          }
        } else {
          entry.urls = {
            http: [],
            https: []
          }
        }
      }

      for (const entry of info) {
        selectPrimaryUrl(entry)
      }

      res.json({
        info
      })
    }))

    this.app.get("/info/system", ex(async (req,res) => {
      let current_peer_info = await this.kernel.peer.current_host()
      res.json(current_peer_info)
    }))
    this.app.get("/info/router", ex(async (req, res) => {
      try {
        // Lightweight router mapping without favicon or installed scans
        const https_active = this.kernel.peer.https_active
        const router_info = await this.kernel.peer.router_info_lite()
        const rewrite_mapping = this.kernel.router.rewrite_mapping
        const router = this.kernel.router.published()
        res.json({ https_active, router_info, rewrite_mapping, router })
      } catch (err) {
        res.json({ https_active: false, router_info: [], rewrite_mapping: {}, router: {} })
      }
    }))
    this.app.get("/info/network-sharing", ex(async (req, res) => {
      res.set("Cache-Control", "no-store")
      res.json(await this.getNetworkSharingStatus())
    }))
    this.app.get("/info/home-server", ex(async (req, res) => {
      res.set("Cache-Control", "no-store")
      const network = await this.getNetworkSharingStatus()
      const status = this.homeServerStatusFromNetwork(network)
      let peerInfo = null
      try {
        peerInfo = await this.kernel.peer.current_host()
      } catch (_) {
        peerInfo = null
      }
      const shellUrl = status === "on" ? this.buildHomeServerShellUrl(peerInfo) : ""
      const apps = status === "on" ? await this.collectHomeServerApps() : []
      const routes = status === "on" ? this.collectHomeServerRoutes(peerInfo, apps, [shellUrl]) : []
      const machines = status === "on" ? this.collectHomeServerMachines(peerInfo) : []
      res.json({
        status,
        ...network,
        machine: peerInfo && peerInfo.name ? peerInfo.name : (this.kernel.peer && this.kernel.peer.name ? this.kernel.peer.name : ""),
        host: peerInfo && peerInfo.host ? peerInfo.host : "",
        shell: shellUrl ? {
          name: "Pinokio",
          url: shellUrl
        } : null,
        apps,
        routes,
        machines
      })
    }))
    this.app.get("/qr", ex(async (req, res) => {
      try {
        const data = typeof req.query.data === 'string' ? req.query.data : ''
        if (!data) {
          res.status(400).json({ error: 'Missing data parameter' })
          return
        }
        const scale = Math.max(2, Math.min(10, parseInt(req.query.s || '4', 10) || 4))
        const margin = Math.max(0, Math.min(4, parseInt(req.query.m || '0', 10) || 0))
        const buf = await QRCode.toBuffer(data, { type: 'png', scale, margin })
        res.setHeader('Content-Type', 'image/png')
        res.setHeader('Cache-Control', 'no-store')
        res.send(buf)
      } catch (err) {
        res.status(500).json({ error: 'Failed to generate QR' })
      }
    }))
    this.app.get("/info/api", ex(async (req,res) => {
      // api related info
      let repo = await this.findApiRepoByGitUrl(req.query.git)
      if (repo) {
        let repos = await this.kernel.git.repos(repo.path)
        repos = repos.filter((r) => {
          return r.main
        })
        let repos_with_remote = []
        let main_repo
        for(let repo of repos) {
          if (repo.url) {
            repo.commit = await this.kernel.git.getHead(repo.gitParentPath)
            let du = await Util.du(repo.gitParentPath)
            repo.du = du
            repos_with_remote.push(repo)
          }
          if (repo.main) {
            main_repo = repo
          }
        }
        res.json({
          repos: repos_with_remote
        })
      } else {
        res.json({
          repos: []
        })
      }
    }))
    this.app.get("/info/shells", ex(async (req,res) => {
      let shells = this.kernel.shell.info()
      res.json(shells)
    }))
    this.app.get("/info/api/:name", ex(async (req,res) => {
      // api related info
      let c = this.kernel.path("api", req.params.name)
      let repos = await this.kernel.git.repos(c)
      let repos_with_remote = []
      let main_repo
      for(let repo of repos) {
        if (repo.url) {
          repo.commit = await this.kernel.git.getHead(repo.gitParentPath)
          repos_with_remote.push(repo)
        }
        if (repo.main) {
          main_repo = repo
        }
      }
      res.json({
        repos: repos_with_remote
      })
    }))


    this.app.get("/pinokio/peer", ex(async (req, res) => {
      let current_peer_info = await this.kernel.peer.current_host()
      res.json(current_peer_info)
    }))
    this.app.get("/pinokio/memory", ex((req, res) => {
      let filepath = req.query.filepath
      let mem = this.getMemory(filepath)
      res.json(mem)
    }))
    this.app.post("/pinokio/tabs", ex(async (req, res) => {
      const workspaceName = typeof req.body.name === "string" ? req.body.name : ""
      const viewName = typeof req.body.view === "string" ? req.body.view : ""
      const storageKey = workspaceName && viewName ? `${workspaceName}:${viewName}` : workspaceName
      if (storageKey) {
        this.tabs[storageKey] = req.body.tabs
      }
      res.json({ success: true })
    }))
    this.app.get("/pinokio/browser", ex(async (req, res) => {
      if (req.query && req.query.uri) {
        let uri = req.query.uri
        let p = this.kernel.api.resolveBrowserPath(uri)
        res.redirect(p)
      } else {
        res.redirect("/")
      }
    }))
    this.app.get("/pinokio/launch/:name", ex(async (req, res) => {
      await this.chrome(req, res, "launch")
    }))
    this.app.get("/pinokio/browser/:name/dev", ex(async (req, res) => {
      await this.chrome(req, res, "browse")
    }))
    this.app.get("/pinokio/browser/:name/browse", ex(async (req, res) => {
      await this.chrome(req, res, "browse")
    }))
    this.app.get("/pinokio/browser/:name", ex(async (req, res) => {
      await this.chrome(req, res, "run")
    }))
    this.app.get("/v/:name", ex(async (req, res) => {
      await this.chrome(req, res, "run", { no_autoselect: true })
    }))

    this.app.get("/p/:name/review", ex(async (req, res) => {
      let gitRemote = null
      try {
        const repositoryPath = path.resolve(this.kernel.api.userdir, req.params.name)
        gitRemote = await git.getConfig({
          fs,
          http,
          dir: repositoryPath,
          path: 'remote.origin.url'
        })
      } catch (e) {
        console.log("ERROR", e)
      }
      let name = req.params.name
      let run_tab = "/p/" + name
      let dev_tab = "/p/" + name + "/dev"
      let review_tab = "/p/" + name + "/review"
      let files_tab = "/p/" + name + "/files"
      res.render("review", {
        run_tab,
        dev_tab,
        review_tab,
        files_tab,
        name: req.params.name,
        type: "review",
        title: name,
        url: gitRemote,
        //redirect_uri: "http://localhost:3001/apps/redirect?git=" + gitRemote,
        redirect_uri: `${this.portal}/resolve?url=${encodeURIComponent(gitRemote)}`,
        platform: this.kernel.platform,
        theme: this.theme,
        agent: req.agent,
      })
    }))
    this.app.get("/p/:name/dev", ex(async (req, res) => {
      await this.chrome(req, res, "browse")
    }))
    this.app.get("/p/:name/files", ex(async (req, res) => {
      res.redirect(`/p/${encodeURIComponent(req.params.name)}/dev?pinokio_dev_tab=files`)
    }))
    this.app.get("/p/:name/browse", ex(async (req, res) => {
      await this.chrome(req, res, "browse")
    }))
    this.app.get("/p/:name/snapshot_status", ex(async (req, res) => {
      let d = Date.now()
      console.time("/snapshot/" + req.params.name + "/" + d)
      const { hasSnapshots, pendingSnapshotId } = await this.getSnapshotStatus(req.params.name)
      res.json({
        ok: true,
        hasSnapshots: !!hasSnapshots,
        pendingSnapshotId: pendingSnapshotId ? String(pendingSnapshotId) : ""
      })
      console.timeEnd("/snapshot/" + req.params.name + "/" + d)
    }))
    this.app.get("/p/:name", ex(async (req, res) => {
      let d = Date.now()
      console.time("/p/" + req.params.name + "/" + d)
      await this.chrome(req, res, "run", { snapshotFooterEnabled: true, requestPermissions: true })
      console.timeEnd("/p/" + req.params.name + "/" + d)
    }))
    this.app.post("/pinokio/delete", ex(async (req, res) => {
      try {
        if (req.body.type === 'conda-runtime') {
          for (const runtimeName of ["miniconda", "miniforge"]) {
            const runtimePath = this.kernel.path("bin", runtimeName)
            await removePath(runtimePath)
          }
          res.json({ success: true })
        } else if (req.body.type === 'bin') {
          let folderPath = this.kernel.path("bin")
          const removalStartedAt = Date.now()
          console.log(`[fresh install] removing bin: start ${folderPath}`)
          await removePath(folderPath)
          console.log(`[fresh install] removing bin: complete (${((Date.now() - removalStartedAt) / 1000).toFixed(1)}s)`)
          await fs.promises.mkdir(folderPath, { recursive: true }).catch((e) => { })
          res.json({ success: true })
        } else if (req.body.type === 'cache') {
          let folderPath = this.kernel.path("cache")
          await removePath(folderPath)
          await fs.promises.mkdir(folderPath, { recursive: true }).catch((e) => { })
          await Environment.ensurePinokioCacheDirs(this.kernel, {
            throwOnFailure: true
          })
          res.json({ success: true })
        } else if (req.body.type === 'env') {
          let envpath = this.kernel.path("ENVIRONMENT")
          let str = await Environment.ENV("system", this.kernel.homedir, this.kernel)
          await fs.promises.writeFile(path.resolve(this.kernel.homedir, "ENVIRONMENT"), str)
          res.json({ success: true })
        } else if (req.body.type === 'browser-cache') {
          if (this.browser) {
            await this.browser.clearCache()
          }
          res.json({ success: true })
        } else if (req.body.name) {
          let folderPath = this.kernel.path("api", req.body.name)
          await removePath(folderPath)
//          await fs.promises.mkdir(folderPath, { recursive: true }).catch((e) => { })
          await new Promise((resolve, reject) => {
            setTimeout(() => {
              resolve()
            }, 2000)
          })
          await this.refreshTopLevelAppInventory()
          res.json({ success: true })
        }
      } catch(err) {
        if (isPathRemovalBlockedError(err)) {
          res.status(423).json({ success: false, error: err.toJSON() })
          return
        }
        res.json({ error: err.stack })
      }
    }))
    this.app.get("/pinokio/logs.zip", ex(async (req, res) => {
      const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
      if (workspace) {
        const safeName = this.sanitizeWorkspaceForFilename(workspace)
        const zipPath = this.kernel.path(`logs-${safeName}.zip`)
        try {
          await fs.promises.access(zipPath, fs.constants.F_OK)
        } catch (_) {
          res.status(404).send('Workspace archive not found. Generate a new archive and try again.')
          return
        }
        res.download(zipPath, `${safeName}-logs.zip`)
        return
      }
      let zipPath = this.kernel.path("logs.zip")
      res.download(zipPath)
    }))
    this.app.post("/pinokio/log", ex(async (req, res) => {
      const workspace = typeof req.query.workspace === 'string' ? req.query.workspace.trim() : ''
      if (workspace) {
        try {
          const context = await this.resolveLogsRoot({ workspace })
          const safeName = this.sanitizeWorkspaceForFilename(workspace)
          const zipPath = this.kernel.path(`logs-${safeName}.zip`)
          await fs.promises.rm(zipPath, { force: true }).catch(() => {})
          await compressing.zip.compressDir(context.logsRoot, zipPath)
          res.json({ success: true, download: `/pinokio/logs.zip?workspace=${encodeURIComponent(workspace)}` })
        } catch (error) {
          res.status(404).json({ error: error && error.message ? error.message : 'Workspace not found' })
        }
        return
      }
      const reviewedArchiveRequested = Boolean(req.body && (
        Object.prototype.hasOwnProperty.call(req.body, 'redacted_overrides') ||
        Object.prototype.hasOwnProperty.call(req.body, 'excluded_paths')
      ))
      const allowPartialOverrides = Boolean(req.body && (
        req.body.allow_partial_overrides === true ||
        req.body.allow_partial_overrides === 'true'
      ))
      let redactionOverrides = []
      let redactionExclusions = []
      try {
        redactionOverrides = logRedaction.normalizeLogRedactionOverrides(req.body || {})
        redactionExclusions = logRedaction.normalizeLogRedactionExclusions(req.body || {})
      } catch (error) {
        res.status(400).json({ error: error && error.message ? error.message : 'Invalid redaction request' })
        return
      }

      await logRedaction.writeCurrentLogSnapshot(this.kernel, this.version)


      await fs.promises.rm(this.kernel.path("exported_logs"), { recursive: true, force: true }).catch(() => {})
      await fs.promises.cp(
        this.kernel.path("logs"),
        this.kernel.path("exported_logs")
      , { recursive: true })
      await this.removeRouterSnapshots(this.kernel.path("exported_logs"))
      await this.kernel.shell.logs()


      let folder = this.kernel.path("exported_logs")
      let zipPath = this.kernel.path("logs.zip")
      if (reviewedArchiveRequested) {
        await fs.promises.rm(zipPath, { force: true }).catch(() => {})
      }
      let appliedRedactionOverrides = 0
      let appliedRedactionExclusions = 0
      try {
        if (reviewedArchiveRequested) {
          await logRedaction.assertCompleteLogRedactionOverrides(folder, redactionOverrides, redactionExclusions, {
            requireComplete: !allowPartialOverrides
          })
        }
        appliedRedactionExclusions = await logRedaction.applyLogRedactionExclusions(folder, redactionExclusions)
        appliedRedactionOverrides = await logRedaction.applyLogRedactionOverrides(folder, redactionOverrides)
      } catch (error) {
        res.status(400).json({ error: error && error.message ? error.message : 'Failed to apply redaction request' })
        return
      }
      await fs.promises.rm(zipPath, { force: true }).catch(() => {})
      await compressing.zip.compressDir(folder, zipPath)
      res.json({ success: true, download: '/pinokio/logs.zip', redacted_overrides: appliedRedactionOverrides, excluded_paths: appliedRedactionExclusions })
    }))
    this.app.get("/pinokio/version", ex(async (req, res) => {
      let version = this.version
      version.script = this.kernel.schema.replace(/[^0-9.]+/,'')
      res.json(version)
    }))
    this.app.get("/pinokio/info", ex(async (req, res) => {
      await this.kernel.getInfo(true)
      let info = Object.assign({}, this.kernel.i)
      info.launch_complete = this.kernel.launch_complete
      info.startup = this.getStartupStatus()
      console.log("kernel.launch_complete", this.kernel.launch_complete)
      delete info.vars
      delete info.shell_env
      delete info.memory
      res.json(info)
    }))
    this.app.get("/pinokio/home_status", ex((req, res) => {
      const runningMap = this.kernel && this.kernel.api && this.kernel.api.running
        ? this.kernel.api.running
        : {}
      const apiRoot = this.kernel.path("api")
      const runningApps = new Set()
      const runningScripts = []
      for (const key of Object.keys(runningMap)) {
        if (typeof key !== "string" || !path.isAbsolute(key) || !this.is_subpath(apiRoot, key)) {
          continue
        }
        const relativePath = path.relative(apiRoot, key)
        if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
          continue
        }
        const app = relativePath.split(path.sep)[0]
        if (!app) {
          continue
        }
        runningApps.add(app)
        runningScripts.push({
          id: key,
          app,
          path: relativePath,
          home_path: path.relative(this.kernel.homedir, key),
          script_path: path.relative(path.resolve(apiRoot, app), key),
          ...((this.kernel && typeof this.kernel.getScriptProgress === "function" && this.kernel.getScriptProgress(key)) || {})
        })
      }
      res.json({
        launch_complete: this.kernel.launch_complete,
        running_apps: Array.from(runningApps),
        running_scripts: runningScripts,
        autolaunch: this.kernel.autolaunch_status || { apps: {} },
        startup: this.getStartupStatus()
      })
    }))
    this.app.get("/pinokio/home", ex((req, res) => {
      res.json({
        path: this.kernel.homedir ? path.resolve(this.kernel.homedir) : null
      })
    }))
    this.app.get("/pinokio/path/:cmd", ex((req, res) => {
      const resolved = this.kernel.which(req.params.cmd)
      if (!resolved) {
        res.status(404).json({ error: "Not found" })
        return
      }
      res.json({ path: path.resolve(resolved) })
    }))
    this.app.get("/pinokio/debug/shell/env", ex((req, res) => {
      const shellId = typeof req.query.id === "string" ? req.query.id.trim() : ""
      if (!shellId) {
        res.status(400).json({ error: "id is required" })
        return
      }
      const shell = this.kernel && this.kernel.shell && typeof this.kernel.shell.get === "function"
        ? this.kernel.shell.get(shellId)
        : null
      if (!shell) {
        res.status(404).json({ error: "Shell not found" })
        return
      }
      const env = shell.env && typeof shell.env === "object" ? shell.env : {}
      const envEntries = Object.entries(env)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key, value == null ? "" : String(value)])
      res.json({
        shell: {
          id: shell.id,
          cmd: shell.cmd,
          path: shell.path,
          group: shell.group,
          done: shell.done
        },
        env: Object.fromEntries(envEntries)
      })
    }))
    this.app.get("/pinokio/port", ex(async (req, res) => {
      let port = await this.kernel.port()
      res.json({ result: port })
    }))
    this.app.get("/pinokio/download", ex((req, res) => {
      let queryStr = new URLSearchParams(req.query).toString()
      res.redirect("/home?mode=download&" + queryStr)
    }))
    this.app.post("/pinokio/install/exists", ex(async (req, res) => {
      if (!this.kernel || !this.kernel.homedir) {
        return res.status(500).json({ error: "Pinokio home directory not set" })
      }

      const body = req.body && typeof req.body === "object" ? req.body : {}
      const folderName = typeof body.folderName === "string" ? body.folderName.trim() : ""

      if (!folderName) {
        return res.status(400).json({ error: "folderName is required" })
      }

      if (folderName === "." || folderName === ".." || /[\\/]/.test(folderName) || folderName.includes("\0")) {
        return res.status(400).json({ error: "Invalid folderName" })
      }

      let sanitizedPath = null
      if (typeof body.relativePath === "string") {
        let trimmed = body.relativePath.trim()
        if (trimmed) {
          trimmed = trimmed.replace(/^~[\\/]?/, "").replace(/^[\\/]+/, "")
          if (trimmed) {
            const segments = trimmed.split(/[\\/]+/).filter(Boolean)
            if (segments.length > 0 && !segments.some((segment) => segment === "." || segment === "..")) {
              sanitizedPath = segments.join("/")
            }
          }
        }
      }

      if (!sanitizedPath) {
        sanitizedPath = "api"
      }

      const home = path.resolve(this.kernel.homedir)
      const target = path.resolve(home, sanitizedPath, folderName)
      const homeWithSep = home.endsWith(path.sep) ? home : home + path.sep

      if (!target.startsWith(homeWithSep)) {
        return res.status(400).json({ error: "Invalid install destination" })
      }

      const exists = await fs.promises
        .access(target, fs.constants.F_OK)
        .then(() => true)
        .catch(() => false)

      res.json({ exists })
    }))
    this.app.post("/pinokio/install", ex((req, res) => {
      req.session.requirements = req.body.requirements
      req.session.callback = req.body.callback
      res.redirect(req.query.fresh === "1" ? "/pinokio/install?fresh=1" : "/pinokio/install")
    }))
    this.app.post("/pinokio/install/validate", ex(async (req, res) => {
      res.json({
        ok: true
      })
    }))
    this.app.get("/pinokio/install", ex((req, res) => {
      res.set("Cache-Control", "no-store")
      let requirements = req.session.requirements
      let callback = req.session.callback
      req.session.requirements = null
      req.session.callback = null
      res.render("install", {
        logo: this.logo,
        theme: this.theme,
        agent: req.agent,
        userdir: this.kernel.api.userdir,
        display: ["form"],
//        query: req.query,
        requirements,
        callback
      })
    }))
    this.app.get("/pinokio", ex((req, res) => {
      // parse the uri & path
      let {uri, ...query} = req.query
      let querystring = new URLSearchParams(query).toString()
      let webpath = this.kernel.api.webPath(req.query.uri)
      if (querystring && querystring.length > 0) {
        webpath = webpath + "?" + querystring
      }
      res.redirect(webpath)
    }))
    this.app.post("/pinokio/upload", this.upload.any(), ex(async (req, res) => {
      try {


        /*
          1. edit
          2. copy
          3. copy + edit
          4. move
          5. move + edit
              
        */

        let formData = req.body
        let appInventoryChanged = false
        for(let key in req.files) {
          let file = req.files[key]
          formData[file.fieldname] = file.buffer
        }

        if (formData.edit) {
          if (formData.copy) {
            if (formData.old_path !== formData.new_path) {

              // 1. copy first
              let old_path = this.kernel.path("api", formData.old_path)
              let new_path = this.kernel.path("api", formData.new_path)

              await fs.promises.cp(old_path, new_path, { recursive: true })
              appInventoryChanged = true

              // 2. edit meta in the new_path
              await this.kernel.api.updateMeta(formData, formData.new_path)

            }
          } else if (formData.move) {

            // 1. move first
            if (formData.old_path !== formData.new_path) {
              let old_path = this.kernel.path("api", formData.old_path)
              let new_path = this.kernel.path("api", formData.new_path)
              await fs.promises.rename(old_path, new_path)
              appInventoryChanged = true
            }

            // 2. edit meta in the new_path
            await this.kernel.api.updateMeta(formData, formData.new_path)
          } else {
            // 1. edit only
            if (formData.old_path === formData.new_path) {
              await this.kernel.api.updateMeta(formData, formData.new_path)
            }
          }
        } else {
          if (formData.copy) {
            // 1. copy only
            let old_path = this.kernel.path("api", formData.old_path)
            let new_path = this.kernel.path("api", formData.new_path)
            await fs.promises.cp(old_path, new_path, { recursive: true })
            appInventoryChanged = true
          } else if (formData.move) {
            // 2. move only
            let old_path = this.kernel.path("api", formData.old_path)
            let new_path = this.kernel.path("api", formData.new_path)
            await fs.promises.rename(old_path, new_path)
            appInventoryChanged = true
          } else {
            // nothing
          }
        }
        if (appInventoryChanged) {
          await this.refreshTopLevelAppInventory()
        }
        res.json({
          success: true,
          reload: formData.new_path,
          new_path: formData.new_path,
        })
      } catch (e) {
        console.log("e", e)
        res.status(500).json({ error: e.message })
      }

    }))
    this.app.post("/create-upload", this.upload.any(), ex(async (req, res) => {
      try {
        const files = Array.isArray(req.files) ? req.files : [];
        if (!files.length) {
          return res.status(400).json({ error: "No files provided" });
        }
        const token = crypto.randomBytes(16).toString("hex");
        const baseDir = this.kernel.path("tmp", "create", token);
        await fs.promises.mkdir(baseDir, { recursive: true });
        const stored = [];
        for (const file of files) {
          if (!file || !file.buffer) continue;
          const filename = path.basename(file.originalname || "file");
          const target = path.resolve(baseDir, filename);
          await fs.promises.writeFile(target, file.buffer);
          stored.push({ name: filename, size: file.size });
        }
        if (!stored.length) {
          return res.status(400).json({ error: "No valid files provided" });
        }
        res.json({ uploadToken: token, files: stored });
      } catch (error) {
        console.log("create-upload error", error);
        res.status(500).json({ error: error.message || "Upload failed" });
      }
    }))
    /*
      SYNTAX
      fs.uri(<bin|api>, path)

      EXAMPLES
      fs.uri("api", "sfsdfs")
      fs.uri("api", "https://github.com/cocktailpeanut/llamacpp.pinokio.git/icon.png")
      fs.uri("bin", "python/bin")

      1. Git URI: http://localhost/pinokio/fs?drive=api&path=https://github.com/cocktailpeanut/llamacpp.pinokio.git/icon.png
      2. Local path: http://localhost/pinokio/fs?drive=api&path=test/icon.png
    */
    this.app.get("/pinokio/fs", ex((req, res) => {
      // serve reaw files
      if (req.query && req.query.drive && req.query.path) {
        let p
        if (req.query.drive === "bin") {
          p = path.resolve(this.kernel.homedir, "bin", req,query.path)
        } else if (req.query.drive === "api") {
          p = this.kernel.api.filePath(req.query.path, this.kernel.api.userdir)
        }
        try {
          if (p) {
            res.sendFile(p)
          } else {
            res.status(404).send("Path doesn't exist")
          }
        } catch (e) {
          console.log("ERROR" ,e)
          res.status(404).send(e.message);
        }
      } else {
        res.status(404).send("Missing attribute: path")
      }
    }))
    const ensureCaptureDir = async () => {
      await fs.promises.mkdir(this.kernel.path("screenshots"), { recursive: true }).catch(() => {});
    };

    const saveCaptureFiles = async (files, fallbackExt = '.png') => {
      await ensureCaptureDir();
      const saved = [];
      if (Array.isArray(files)) {
        for (const file of files) {
          if (!file || !file.buffer) continue;
          const origName = file.originalname || '';
          let ext = path.extname(origName);
          if (!ext && file.mimetype) {
            const mapped = mime.extension(file.mimetype);
            if (mapped) ext = `.${mapped}`;
          }
          if (!ext) ext = fallbackExt;
          const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
          await fs.promises.writeFile(this.kernel.path("screenshots", name), file.buffer);
          saved.push({ name, url: `/asset/screenshots/${name}` });
        }
      }
      return saved;
    };

    this.app.get("/snapshots", ex(async (req, res) => {
      let files = []
      try {
        files = await fs.promises.readdir(this.kernel.path("screenshots"))
        files = files.map((file) => {
          return `/asset/screenshots/${file}`
        })
      } catch (e) {
      }
      res.json({ files })
    }))
    
    this.app.post("/snapshots", ex(async (req, res) => {
      const { filename } = req.body
      
      if (!filename) {
        return res.status(400).json({ error: "Missing filename parameter" })
      }
      
      try {
        // Extract just the filename from the path (security measure)
        const baseFilename = path.basename(filename.replace('/asset/screenshots/', ''))
        const fullPath = this.kernel.path("screenshots", baseFilename)
        
        // Check if file exists before attempting to delete
        try {
          await fs.promises.access(fullPath)
        } catch (e) {
          return res.status(404).json({ error: "File not found" })
        }
        
        // Delete the file
        await fs.promises.unlink(fullPath)
        
        res.json({ success: true, message: "File deleted successfully" })
        
      } catch (e) {
        console.log("Error deleting screenshot:", e)
        res.status(500).json({ error: "Failed to delete file: " + e.message })
      }
    }))
    this.app.post("/capture", this.upload.any(), ex(async (req, res) => {
      const saved = await saveCaptureFiles(req.files);
      res.json({ saved });
    }))
    this.app.post("/screenshot", this.upload.any(), ex(async (req, res) => {
      const saved = await saveCaptureFiles(req.files);
      res.json({ saved });
    }))
    this.app.post("/pinokio/fs", this.upload.any(), ex(async (req, res) => {
      /*
        Packet format:
          types: <argument types>
          drive: <api|bin>,
          path: <file system path>,
          method: <method name>,
          "arg0": <arg0>
          "arg1": <arg1>
          ...


        Argument serialization
          array => JSON
          object => JSON
          primitive => string ("false", "null", etc)
          file,blob,uintarray,arraybuffer => blob

        types:
          file,blob,uintarray,arraybuffer => Blob
          array => Array
          object that's not (array, file, blob, uint8array, arraybuffer) => Object
          the rest => typeof(value)
      */
      let formData = req.body
      for(let key in req.files) {
        let file = req.files[key]
        formData[file.fieldname] = file.buffer
      }

      const drive = formData.drive
      const home = formData.path
      const method = formData.method
      const types = JSON.parse(formData.types)
      if (drive && home && types && method) {
        let deserializedArgs = []
        for(let i=0; i<types.length; i++) {
          let type = types[i]
          let arg = formData[`arg${i}`]
          // deserialize
          let val
          if (type === 'Blob') {
            //val = Buffer.from(arg.data) // blob => buffer
            val = arg
          } else if (type === "Array") {
            val = JSON.parse(arg)
          } else if (type === "Object") {
            val = JSON.parse(arg)
          } else {
            if (type === 'number') {
              val = Number(arg) 
            } else if (type === 'boolean') {
              val = Boolean(arg)
            } else if (type === 'string') {
              val = String(arg)
            } else if (type === 'function') {
              val = new Function(arg)
            } else if (type === 'null') {
              val = null
            } else if (type === 'undefined') {
              val = undefined
            } else {
              val = arg
            }
          }
          deserializedArgs.push(val)
        }

        let cwd
        if (drive === "api") {
          cwd = this.kernel.api.filePath(home, this.kernel.api.userdir)

          // 1. exists
          // 2. clone
          // 3. pull
          if (method === "clone") {
            // clone(dest)
            if (types.length === 1) {
              await this.kernel.bin.sh({
                message: `git clone ${home} "${formData.arg0}"`,
                path: this.kernel.api.userdir
              }, (stream) => {
              })
              await this.refreshTopLevelAppInventory()
              res.json({
                result: "success"
              })
            } else {
              res.json({
                error: "Required argument: clone destination folder name"
              })
            }
            return
          } else if (method === "pull") {
            // pull()
            if (cwd) {
              await this.kernel.bin.sh({
                message: `git pull`,
                path: cwd,
              }, (stream) => {
              })
            } else {
              res.json({
                error: "Couldn't resolve path"
              })
            }
            return
          } else if (method === "exists") {
            // exists()
            if (types.length === 0 || types.length === 1 && formData.arg0 === ".") {
              // fs.exists() or fs.exists(".")
              if (!cwd) {
                // doesn't exist
                res.json({ result: false })
                return
              }
            }
          }

          if (!cwd) {
            res.json({ error: `file system for ${home} does not exist yet. try fs.clone(<desired_folder_name>)` })
          }

        } else if (drive === "bin") {
          cwd = path.resolve(this.kernel.homedir, "bin", home)
        }


        if (cwd) {
          try {
            let result = await new Promise((resolve, reject) => {
              const child = fork(path.resolve(__dirname, "..", "worker.js"), null, { cwd })
              child.on('message', (message) => {
                if (message.hasOwnProperty("error")) {
                  reject(message.error)
                } else {
                  resolve(message.result);
                }
                child.kill()
              });
              child.send({
                method,
                args: deserializedArgs,
              })
            })
            res.json({result})
          } catch (e) {
            console.log("### e", e)
            res.json({ error: e })
          }
        } else {
          res.json({ error: "Missing attribute: drive" })
        }
      } else {
        res.json({ error: "Required attributes: path, method, types" })
      }

    }))
    this.app.get("/pinokio/startup_status", ex((req, res) => {
      res.json(this.getStartupStatus())
    }))
    this.app.get("/pinokio/secure_router_debug", ex(async (req, res) => {
      res.json(await buildSecureRouterDebugSnapshot(this, this.secure_router_debug))
    }))
    this.app.get("/pinokio/requirements_ready", ex((req, res) => {
      res.json(this.getStartupStatus())
    }))
    this.app.get("/check_peer", ex((req, res) => {
      if (this.kernel.peer.active) {
        // if network is active, return success only if the router is up for all of its peers (including itself)
        let ready = true
        if (this.kernel.peer.info) {
          let info = this.kernel.peer.info[this.kernel.peer.host]
          if (info) {
            if (info.router && Object.keys(info.router).length > 0) {
              ready = true 
            } else {
              ready = false
            }
          } else {
            ready = false 
          }
        } else {
          ready = false;
        }
        if (ready) {
          res.json({ success: true, peer_name: this.kernel.peer.name  })
        } else {
          res.json({ success: false })
        }
      } else {
        // if network is not active, return success immediately (just checking if the server is up)
        res.json({ success: true })
      }
    }))
    this.app.get("/bin_ready", ex(async (req, res) => {
      if (this.kernel.bin && !this.kernel.bin.requirements_pending) {
        res.json({ success: true })
      } else {
        res.json({ success: false })
      }
    }))

    this.app.get("/check", ex((req, res) => {
      res.json({ success: true })
    }))
    this.app.post("/onrestart", ex(async (req, res) => {
      console.log("post /onrestart")
      if (this.onrestart) {
        console.log("onrestart exists")
        this.onrestart()
        res.json({ success: true })
      } else {
        await this.start({ debug: this.debug, browser: this.browser })
        res.json({ success: true })
      }
    }))
    this.app.post("/restart", ex(async (req, res) => {
      console.log("post /restart")
      this.start({ debug: this.debug, browser: this.browser }).catch((error) => {
        console.error("[Pinokiod] restart failed", error && error.stack ? error.stack : error)
      })
      res.json({ success: true })
    }))
    this.app.post("/network", ex(async (req, res) => {
      if (this.kernel.homedir) {
        let fullpath = path.resolve(this.kernel.homedir, "ENVIRONMENT")
        console.log("POST /network", req.body)
        await Util.update_env(fullpath, req.body)
        res.json({ success: true })
      } else {
        res.json({ error: "homedir doesn't exist" })
      }
    }))

    this.app.post("/config", ex(async (req, res) => {
      try {
        let message = await this.setConfig(req.body)
        res.json({ success: true, message })
      } catch (e) {
        res.json({ error: e && e.message ? e.message : e })
      }

      // update homedir
    }))

    this.app.use((err, req, res, next) => {
      process.stdout.write("\r\n>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>")
      process.stdout.write("\r\n> ERROR\r\n")
      process.stdout.write(err.stack)
      process.stdout.write("\r\n>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>\r\n")
      res.status(500).render("500", {
        install: this.install,
        stack: err.stack
      })
    });
    process.on('SIGINT', () => {
      this.shutdown('SigInt')
    })

    process.on('SIGTERM', () => {
      this.shutdown('SigTerm')
    })
//    process.on('exit', () => {
//      console.log("[Exit event]")
//      kill(process.pid, 'SIGKILL', true)
//      //let map = this.kernel.processes.map || {}
//      //kill(process.pid, map, 'SIGKILL', () => {
//      //  console.log("child procs killed for", process.pid)
//      //  process.exit()
//      //});
//    })
//    process.on('exit', () => {
//      console.log("exit Event")
//      if (this.kernel && this.kernel.shell) {
//        console.log("this.kernel.shell.reset")
//        this.kernel.shell.reset()
//      }
//      process.exit()
//    })



    // install
    this.server = httpserver.createServer(this.app);
    this.socket = new Socket(this)
    await new Promise((resolve, reject) => {
      this.listening = this.server.listen(this.port, () => {
        console.log(`Server listening on http://localhost:${this.port}`)
        this.kernel.server_running = true
        this.setStartupStatus({
          server_ready: true,
          phase: this.getStartupStatus().phase === "idle" ? "ready" : this.getStartupStatus().phase
        })
        resolve()
      });
      this.httpTerminator = createHttpTerminator({
        server: this.listening
      });
    })
//    this.kernel.peer.start(this.kernel)


  }
}
module.exports = Server

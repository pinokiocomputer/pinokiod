const fs = require('fs')
const os = require('os')
const path = require('path')
const _ = require('lodash')
const git = require('isomorphic-git')
const http = require('isomorphic-git/http/node')
const Lproxy = require('../lproxy')
//const { glob, globSync, globStream, globStreamSync, Glob, } = require('glob')
const { glob, sync, hasMagic } = require('glob-gitignore')
const fastq = require('fastq')
const Loader = require("../loader")
const Environment = require("../environment")
const Util = require('../util')
const ShellRunTemplate = require('./shell_run_template')
const PluginSources = require('../plugin_sources')
const AppLogSessions = require('../app_log_sessions')

const escapeHtml = (value) => String(value || "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;")

class Api {
  constructor(kernel) {
    this.kernel = kernel
    this.gitPath = {}
    this.loader = new Loader()
    this.queues = {}
    this.listeners = {}
    this.counter = 0;
    this.running = {}
    this.running_paths = {}
    this.done = {}
    // The running jobs, by id: the requests of Pinokio's job runner
    // (server/lib/agent_jobs.js). Only a request in here may run a plugin's
    // `job`. A job is kept by its id and by nothing else: see isJob.
    this.jobs = new Map()
    this.waiter = {}
    this.proxies = {}
    this.mods = {}
    this.child_procs = {}
    this.resolved_actions = {}
    this.logSessions = new AppLogSessions({ kernel })
    this.lproxy = new Lproxy()
  }
  async launcher_path(name) {
    let root_path = this.kernel.path("api", name)
    let primary_path = path.resolve(root_path, "pinokio.js")
    let exists = await this.exists(primary_path)
    if (exists) {
      return root_path
    } else {
      let secondary_path = path.resolve(root_path, "pinokio/pinokio.js")
      let exists = await this.exists(secondary_path)
      if (exists) {
        return path.resolve(root_path, "pinokio")
      }
    }
    // default is the 
    return root_path
  }
  async launcher(name) {
    /*
      look for:
      1. pinokio.js
      2. ./pinokio/pinokio.js
    */
    let root_path
    if (typeof name === "object") {
      if (name.name) {
        root_path = this.kernel.path("api", name.name)
      } else if (name.path) {
        root_path = name.path
      }
    } else {
      root_path = this.kernel.path("api", name)
    }
    let primary_path = path.resolve(root_path, "pinokio.js")
    let secondary_path = path.resolve(root_path, "pinokio/pinokio.js")
    let pinokio = (await this.kernel.loader.load(primary_path)).resolved
    let launcher_root = ""
    if (!pinokio) {
      pinokio = (await this.kernel.loader.load(secondary_path)).resolved
      if (pinokio) {
        launcher_root = "pinokio"
      }
    }
    return {
      script: pinokio,
      root: root_path,
      launcher_root
    }
  }
//  async createMeta(formData) {
//    let _path = this.kernel.path("api", formData.path)
//    await fs.promises.mkdir(_path, { recursive: true }).catch((e) => {})
//    let icon_path = this.kernel.path("api", formData.path, "icon.png")
//    await fs.promises.writeFile(icon_path, formData.avatar)
//
//    // write title/description to pinokio.json
//    let meta_path = this.kernel.path("api", formData.path, "pinokio.json")
//    let meta = {
//      title: formData.title,
//      description: formData.description,
//      icon: "icon.png",
//      plugin: {
//        menu: []
//      }
//    }
//    await fs.promises.writeFile(meta_path, JSON.stringify(meta, null, 2))
//  }
  async updateMeta(formData, app_path) {
    // write title/description to pinokio.json
    let dirty
    let launcher_path = await this.launcher_path(app_path)
    let meta_path = path.resolve(launcher_path, "pinokio.json")
    let meta = (await this.kernel.loader.load(meta_path)).resolved
    if (!meta) meta = {}
    if (formData.title) {
      meta.title = formData.title
      dirty = true
    }
    if (formData.description) {
      meta.description = formData.description
      dirty = true
    }
    if (!meta.plugin) {
      meta.plugin = {
        menu: []
      }
    }

    if (formData.icon_dirty) {
      // 
      // write icon file
      let icon_path = path.resolve(launcher_path, formData.icon_path)
      await fs.promises.writeFile(icon_path, formData.avatar)
      meta.icon = formData.icon_path
      dirty = true
    }
    if (dirty) {
      await fs.promises.writeFile(meta_path, JSON.stringify(meta, null, 2))
    }
  }
  async meta(name) {
    let p1
    let p2
    let p3
    let api_path
    let api_name
    let api_root_path
    const api_root = this.userdir || this.kernel.path("api")
    const isWithinApiRoot = (candidatePath) => {
      if (typeof candidatePath !== "string" || !candidatePath) {
        return false
      }
      const relativePath = path.relative(api_root, candidatePath)
      return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
    }
    if (typeof name === "object" && name) {
      if (name.name) {
        api_root_path = this.kernel.path("api", name.name)
        api_path = await this.launcher_path(name.name)
        api_name = name.name
      } else if (name.path) {
        const resolvedPath = path.resolve(name.path)
        const launcher = await this.launcher({ path: resolvedPath })
        api_path = (launcher && launcher.script && launcher.launcher_root)
          ? path.resolve(launcher.root, launcher.launcher_root)
          : resolvedPath
        if (isWithinApiRoot(resolvedPath)) {
          const relativeToApiRoot = path.relative(api_root, resolvedPath)
          const segments = relativeToApiRoot.split(path.sep).filter(Boolean)
          api_name = segments[0] || path.basename(resolvedPath)
          api_root_path = path.resolve(api_root, api_name)
        } else {
          api_name = path.basename(resolvedPath)
          api_root_path = resolvedPath
        }
      }
    } else {
      api_root_path = this.kernel.path("api", name)
      api_path = await this.launcher_path(name)
      api_name = name
    }
    if (!api_path) {
      api_path = api_root_path
    }
    if (!api_root_path) {
      api_root_path = api_path
    }
    p1 = path.resolve(api_path, "pinokio.js")
    p2 = path.resolve(api_path, "pinokio_meta.json")
    p3 = path.resolve(api_path, "pinokio.json")
    let pinokio = (await this.kernel.loader.load(p1)).resolved
    if (pinokio && pinokio.menu && !(Array.isArray(pinokio.menu) || typeof pinokio.menu === "function")) {
      delete pinokio.menu
    }
    let pinokio2 = (await this.kernel.loader.load(p2)).resolved
    if (pinokio2 && pinokio2.menu && !(Array.isArray(pinokio2.menu) || typeof pinokio2.menu === "function")) {
      delete pinokio2.menu
    }
    let pinokio3 = (await this.kernel.loader.load(p3)).resolved
    if (pinokio3 && pinokio3.menu && !(Array.isArray(pinokio3.menu) || typeof pinokio3.menu === "function")) {
      delete pinokio3.menu
    }
    let meta = Object.assign({}, pinokio, pinokio2, pinokio3)

    // create pinokio.json if it doesn't exist
//    if (!pinokio3) {
//      await fs.promises.writeFile(p3, JSON.stringify({
//        plugin: {
//          menu: []
//        }
//      }), null, 2)
//    } else {
//      if (!pinokio3.plugin) {
//        pinokio3.plugin.menu = []
//        await fs.promises.writeFile(p3, JSON.stringify(pinokio3, null, 2))
//      }
//    }

    meta.declared_path = typeof meta.path === "string" ? meta.path : ""
    meta.iconpath = meta.icon ? meta.icon : null
    //meta.iconpath = meta.icon ? path.resolve(api_path, meta.icon) : null
    meta.path = api_path
    meta.name = meta.title

    let relpath = path.relative(api_root_path, api_path)
    if (relpath === ".") {
      meta.icon = meta.icon ? `/asset/api/${api_name}/${meta.icon}` : "/pinokio-black.png"
      meta.link = `/p/${api_name}/dev#n1`
      meta.web_path = `/api/${api_name}`
      meta.ui = `/p/${api_name}`
      meta.browse = `/p/${api_name}/dev`
    } else {
      Util.NestedLayout.setMetaIcon(meta, api_name, api_root_path, relpath, isWithinApiRoot)
      meta.link = `/p/${api_name}/${relpath}/dev#n1`
      meta.web_path = `/api/${api_name}/${relpath}`
      meta.ui = `/p/${api_name}/${relpath}`
      meta.browse = `/p/${api_name}/dev/${relpath}`
    }
    if (!pinokio && !pinokio2 && !pinokio3 ) {
      meta.init_required = true
    }
    if (!pinokio2 && !pinokio3) {
      meta.meta_required = true
    }
    return meta
  }
  async listApps() {
    const apps = []
    const apiRoot = this.userdir || this.kernel.path("api")
    let entries
    try {
      entries = await fs.promises.readdir(apiRoot, { withFileTypes: true })
    } catch (enumerationError) {
      console.warn("Failed to enumerate api apps", enumerationError)
      return apps
    }

    for (const entry of entries) {
      let type
      try {
        type = await Util.file_type(apiRoot, entry)
      } catch (typeError) {
        console.warn("Failed to inspect api entry", entry.name, typeError)
        continue
      }
      if (!type || !type.directory) {
        continue
      }

      const workspacePath = path.resolve(apiRoot, entry.name)
      let meta
      try {
        meta = await this.meta(entry.name)
      } catch (metaError) {
        console.warn("Failed to load app metadata", entry.name, metaError)
        meta = null
      }

      const launcherPath = meta && meta.path ? meta.path : workspacePath
      const title = meta && meta.title ? meta.title : entry.name
      const description = meta && meta.description ? meta.description : ""
      const icon = meta && meta.icon ? meta.icon : "/pinokio-black.png"
      apps.push({
        id: entry.name,
        name: entry.name,
        title,
        description,
        icon,
        workspace_path: workspacePath,
        launcher_path: launcherPath,
        launcher_root: path.relative(workspacePath, launcherPath),
        meta: meta || {
          title,
          description,
          icon,
          path: launcherPath
        }
      })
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
  get_proxy_url(root, port) {
    if (this.proxies) {
      let proxies = this.proxies[root]
      if (proxies) {
        let filtered = proxies.filter((p) => {
          let re = new RegExp(":"+port+"$")
          return re.test(p.target)
        })
        if (filtered.length > 0) {
          return filtered[0].proxy
        }
      }
    }
    return `http://localhost:${port}`
  }
  checkProxy(config) {
    // if config.name exists, throw error
    // if config.uri exists, throw error
    for(let scriptPath in this.proxies) {
      let proxies = this.proxies[scriptPath]
      for(let p of proxies) {
        if (p.target === config.uri) {
          throw new Error(`A proxy for the uri ${config.uri} already exists`)
        }
      }
    }
  }
  async startProxy(scriptPath, uri, name, options) {
    this.checkProxy({ uri, name })
    // if the name exists, throw error
    // if the uri exists, throw error
    let proxy_uri = await this.lproxy.start(uri, options)
    if (this.proxies[scriptPath]) {
      this.proxies[scriptPath].push({ target: uri, proxy: proxy_uri, name})
    } else {
      this.proxies[scriptPath] = [{ target: uri, proxy: proxy_uri, name }]
    }
    return {
      target: uri,
      proxy: proxy_uri
    }
  }
  stopProxy(config) {
    if (config.script) {
      // stop all proxies for the script
      if (this.proxies[config.script]) {
        for(let p of this.proxies[config.script]) {
          this.stopProxy({ uri: p.target })
        }
      }
    } else if (config.uri) {

      // stop the proxy
      this.lproxy.stop(config.uri)

      // remove the uri from the proxies array
      for(let scriptPath in this.proxies) {
        let p = this.proxies[scriptPath]
        // iterate through p and find the one whose target matches config.uri
        // and remove it
        this.proxies[scriptPath] = this.proxies[scriptPath].filter((item) => {
          return item.target !== config.uri
        })
      }
    }
  }
  async init() {
    if (this.kernel.homedir) {
      this.userdir = path.resolve(this.kernel.homedir, "api")
      await fs.promises.mkdir(this.userdir, { recusrive: true, }).catch((e) => { })
      await this.linkGit()
    }
  }
  respond(req) {
    let requestPath
    try {
      requestPath = this.filePath(req.uri)
    } catch (_) {
      requestPath = req.uri
    }
    const candidates = [requestPath]
    if (req && req.uri && req.uri !== requestPath) {
      candidates.push(req.uri)
    }
    for (const key of candidates) {
      if (this.waiter[key]) {
        this.waiter[key].resolve(req.response)
        delete this.waiter[key]
        return
      }
    }
  }
  wait(scriptPath) {
    // need to reject if everything fails
    return new Promise((resolve, reject) => {
      this.waiter[scriptPath] = { resolve, reject }
    })
  }
  async run(endpoint, rpc, ondata) {
    let result = await endpoint(rpc, ondata, this.kernel)
    return result
  }
  requestId(request) {
    return request ? (request.id || request.path) : null
  }
  clearResolvedAction(requestOrId) {
    const id = typeof requestOrId === "string" ? requestOrId : this.requestId(requestOrId)
    if (id) {
      delete this.resolved_actions[id]
    }
  }
  clearRunning(requestOrId) {
    const id = typeof requestOrId === "string" ? requestOrId : this.requestId(requestOrId)
    if (!id) return
    delete this.running[id]
    delete this.running_paths[id]
  }
  // A job's request. A job is kept by its id: it does not answer a script that
  // waits for the plugin's file, and says and records nothing under the
  // plugin's path. Only process() lets a `job` in.
  isJob(request) {
    return !!request && request.action === "job"
  }
  // Ends a job: lets go of everything kept under its id, and says so once.
  // False when there is no such job any more.
  endJob(id) {
    if (!this.jobs.has(id)) {
      return false
    }
    try {
      this.kernel.shell.kill({ group: id }) // while the job is known: its shells keep no log (kernel.log)
    } finally {
      // whatever became of the kill, the job is let go of: no further step of it runs
      this.jobs.delete(id)
      this.forgetJob(id)
      this.ondata({ id, type: "disconnect" })
    }
    return true
  }
  // What is kept under a job's id.
  forgetJob(id) {
    this.clearResolvedAction(id)
    this.clearRunning(id)
    delete this.done[id]
    for (const kept of ["local", "global", "rpc", "args", "input"]) {
      delete this.kernel.memory[kept][id]
    }
  }
  setRunning(request, done) {
    const id = this.requestId(request)
    if (!id) {
      return
    }
    this.running[id] = true
    this.running_paths[id] = request.path || null
    this.done[id] = done
    if (this.kernel && typeof this.kernel.markAppLaunchStarted === "function") {
      this.kernel.markAppLaunchStarted(request.path)
    }
  }
  isActionCandidate(action) {
    return (Array.isArray(action) && action.length > 0) || typeof action === "function"
  }
  isPathInsideRoot(candidatePath, rootPath) {
    if (!candidatePath || !rootPath) {
      return false
    }
    const relative = path.relative(path.resolve(rootPath), path.resolve(candidatePath))
    return relative === "" || (!!relative && !relative.startsWith("..") && !path.isAbsolute(relative))
  }
  toPosixPath(value) {
    return String(value || "").split(path.sep).join("/")
  }
  pluginPathFromFilePath(filePath) {
    if (!filePath) {
      return ""
    }
    const candidatePath = path.resolve(filePath)
    const systemPluginRoot = PluginSources.systemPluginRoot(this.kernel)
    if (this.isPathInsideRoot(candidatePath, systemPluginRoot)) {
      const relativePath = this.toPosixPath(path.relative(systemPluginRoot, candidatePath))
      return PluginSources.normalizePluginPath(`${PluginSources.SYSTEM_PLUGIN_RUN_PREFIX}/${relativePath}`)
    }
    const localPluginRoot = this.kernel && typeof this.kernel.path === "function"
      ? this.kernel.path("plugin")
      : ""
    if (this.isPathInsideRoot(candidatePath, localPluginRoot)) {
      const relativePath = this.toPosixPath(path.relative(localPluginRoot, candidatePath))
      return PluginSources.normalizePluginPath(`/plugin/${relativePath}`)
    }
    return ""
  }
  pluginInstallDetailHref(request) {
    const uri = request && typeof request.uri === "string" ? request.uri : ""
    let pluginPath = ""
    if (uri && (PluginSources.isRunPath(uri) || uri.startsWith("/plugin/") || uri.startsWith("plugin/"))) {
      pluginPath = PluginSources.normalizePluginPath(uri)
    }
    if (!pluginPath) {
      pluginPath = this.pluginPathFromFilePath(request && request.path)
    }
    return pluginPath
      ? `/plugin?path=${encodeURIComponent(pluginPath)}&next=install`
      : "/plugins"
  }
  pluginInstallNoticeStep(request, script) {
    const title = escapeHtml(script && script.title ? script.title : "This plugin")
    return {
      method: "notify",
      params: {
        html: `${title} is not installed. Open the plugin page and click Install.`,
        href: this.pluginInstallDetailHref(request),
        target: "_parent",
        type: "warning",
      }
    }
  }
  async actionContext({ request, script, scriptDir, actionKey, input, args }) {
    const cwd = request.cwd || scriptDir
    const id = this.requestId(request)
    const env = await Environment.get2(request.path, this.kernel)
    this.kernel.template.update({ envs: env, env })
    const port = await this.kernel.port()
    const name = path.relative(this.kernel.path("api"), scriptDir)
    return {
      kernel: this.kernel,
      info: this.kernel.info,
      script: this.kernel.script,
      action: actionKey,
      input,
      args,
      global: (this.kernel.memory.global[id] || {}),
      local: (this.kernel.memory.local[id] || {}),
      key: this.kernel.memory.key,
      uri: request.uri,
      cwd,
      dirname: scriptDir,
      exists: (...args) => {
        return fs.existsSync(path.resolve(cwd, ...args))
      },
      running: (...args) => {
        let fullpath = path.resolve(cwd, ...args)
        return this.running[fullpath]
      },
      ready: (...args) => {
        let fullpath = path.resolve(cwd, ...args)
        return this.kernel.isScriptReady(fullpath)
      },
      name,
      self: script,
      port,
      env,
      envs: env,
      ...this.kernel.vars,
    }
  }
  async resolveActionSteps({ request, script, scriptDir, actionKey, input, args }) {
    const id = this.requestId(request)

    if ((actionKey === "run" || actionKey === "job") && script && typeof script.installed === "function" && this.isActionCandidate(script.install)) {
      let installed = null
      try {
        const context = await this.actionContext({ request, script, scriptDir, actionKey: "installed", input, args })
        installed = await script.installed.call(script, this.kernel, this.kernel.info, context)
      } catch (error) {
        console.warn("Plugin installed check failed", request && request.path, error)
      }
      if (installed === false) {
        // a job has no page to show the notice on: it prints it
        return [actionKey === "job"
          ? { method: "log", params: { raw: `${script.title || "This plugin"} is not installed. Open its plugin page in Pinokio and click Install.\n` } }
          : this.pluginInstallNoticeStep(request, script)]
      }
    }

    const cached = id ? this.resolved_actions[id] : null
    if (cached && cached.actionKey === actionKey && Array.isArray(cached.steps)) {
      return cached.steps
    }

    const action = script ? script[actionKey] : null
    let steps
    if (Array.isArray(action)) {
      steps = action
    } else if (typeof action === "function") {
      const context = await this.actionContext({ request, script, scriptDir, actionKey, input, args })
      steps = await action.call(script, this.kernel, this.kernel.info, context)
    } else {
      steps = null
    }

    if (id && Array.isArray(steps)) {
      this.resolved_actions[id] = { actionKey, steps }
    }
    return steps
  }
  async stop(req, ondata, options = {}) {
    if (req.params.id && this.jobs.has(req.params.id)) {
      return this.endJob(req.params.id)
    }
    // 1. set the "stop" flag for the uri, so the next execution in the queue for the uri will NOT queue another task
    // 2. stream a message closing the socket

    if (req.params.id) {
      // /Users/x/pinokio/prototype/system/aicode/template/claude.json?cwd=/Users/x/pinokio/api/MMAudio.git
      // take the first part only since the rest is the cwd
      req.params.uri = req.params.id.split("?")[0]
      this.clearResolvedAction(req.params.id)
    }

    // 1. if the scropt has 'on.stop', run it when stopping
    let requestPath = this.filePath(req.params.uri)
    this.clearResolvedAction(requestPath)
    let cwd
    let script
    try {
      const resolved = await this.resolveScript(requestPath)
      cwd = resolved.cwd
      script = resolved.script
    } catch (e) {
      if (!e || e.code !== "ENOENT") {
        throw e
      }
    }
    if (script && script.on) {
      if (script.on.stop) {
        await this.process(script.on.stop) 
      }
    }
    // reset modules
    if (cwd) {
      let modpath = this.resolvePath(cwd, req.params.uri)
      if (this.child_procs[modpath]) {
        let child_procs = Array.from(this.child_procs[modpath])
        for(let proc of child_procs) {
          delete this.mods[proc]
        }
        delete this.child_procs[modpath]
      }
    }


    // stop all shell processes connected to the uri
    const stopGroups = new Set()
    if (req.params.id) stopGroups.add(req.params.id)
    stopGroups.add(requestPath)
    for (const group of stopGroups) {
      this.kernel.shell.kill({ group })
    }

    // if any process is in a "wait" state, resume it
    this.kernel.resumeprocess(requestPath)

    // stop all proxies
    this.stopProxy({ script: requestPath })

    // stop all cloudflare tunnels

    await this.kernel.stopCloudflare({ path: requestPath })

    // if there are any pending waiters, delete them

    if (this.waiter[requestPath]) {
      this.waiter[requestPath].reject()
      delete this.waiter[requestPath]
    }
    const stoppedKeys = new Set()
    if (req.params.id) stoppedKeys.add(req.params.id)
    stoppedKeys.add(requestPath)
    for (const key of stoppedKeys) {
      this.clearRunning(key)
      delete this.kernel.memory.local[key]
    }
    if (this.kernel && typeof this.kernel.markAppLaunchStopped === "function") {
      this.kernel.markAppLaunchStopped(requestPath, {
        internal_completion: !!(options && options.internal_completion)
      })
    }
    if (this.logSessions) {
      await this.logSessions.finishRun({
        id: req.params.id,
        path: requestPath
      }, {
        internal_completion: !!(options && options.internal_completion)
      })
    }
    this.ondata({
      id: req.params.id || requestPath,
      type: "disconnect"
    })
//    console.log("kernel.refresh api.stop")
//    this.kernel.refresh(true)
    return true
  }
  async startScripts() {
    let startScripts = []
    let files
    try {
      files = await fs.promises.readdir(this.userdir, { withFileTypes: true })
    } catch (e) {
    }
    if (files) {
      let folders = []
      for(let file of files) {
        let type = await Util.file_type(this.userdir, file)
        if (type.directory) {
          folders.push(file.name)
        } 
      }
      for(let folder of folders) {
        try {
          let m = await this.launcher(folder)
          if (m && m.script) {
            if (m.script.start) {
              if (typeof m.script.start === "function") {
                if (m.script.start.constructor.name === "AsyncFunction") {
                  m.script.start = await m.script.start(this.kernel)
                } else {
                  m.script.start = m.script.start(this.kernel)
                }
              }
              // start script name => turn into hex to find the folder
              // and add the path to the start script array
              if (m.script.start) {
                let uri = folder
                startScripts.push({
                  name: folder,
                  path: "/api/" + folder,
                  uri,
                  script: m.script
                })
              }
            }
          } 
        } catch (e) {
//          console.log("E", e)
        }
      }
    }
    return startScripts
  }
  async linkGit() {
    // iterate through all userdir folders and check for gitconfig
    // if they exist, add to this.gitPath
    const gitPath = {}
    let files
    try {
      files = await fs.promises.readdir(this.userdir, { withFileTypes: true })
    } catch (e) {
    }
    if (files) {
      let folders = []
      for(let file of files) {
        let type = await Util.file_type(this.userdir, file)
        if (type.directory) {
          folders.push(file.name)
        } 
      }
      for(let folder of folders) {
        try {
          const repositoryPath = path.resolve(this.userdir, folder)
          let gitRemote = await git.getConfig({
            fs,
            http,
            dir: repositoryPath,
            path: 'remote.origin.url'
          })
          if (gitRemote) {
            gitPath[gitRemote] = repositoryPath
          }
        } catch (e) {
          //console.log("E", e)
        }
      }
    }
    this.gitPath = gitPath
  }
  denormalize(gitRemote) {
    let denormalized
    if (gitRemote.endsWith(".git")) {
      denormalized = gitRemote.slice(0, -4)
    } else {
      denormalized = gitRemote
    }
    return denormalized
  }
  normalize(gitRemote) {
    let normalized
    if (gitRemote.endsWith(".git")) {
      normalized = gitRemote
    } else {
      normalized = gitRemote + ".git"
    }
    return normalized
  }

  parentGitURI(requestPath) {
    for(let repo in this.gitPath) {
      let val = this.gitPath[repo] 
      if (requestPath.includes(val)) {
        return repo
      }
    }
    return null
  }
  resolveBrowserPath(uri) {
    let repos = Object.keys(this.gitPath)
    let matched_repo = repos.filter((repo) => {
      return uri.includes(repo)
    })
    if (matched_repo.length > 0) {
      let repo_uri = matched_repo[0]

      let relative_path = uri
        .replace(repo_uri, "")    // remove the git repo uri
        .slice(1)                 // remove the leading '/' for relative path

      let repopath = this.gitPath[repo_uri]
      let reponame = path.basename(repopath)

      return `/pinokio/browser/${reponame}/${relative_path}`
    } else {
      return null
    }
  }

  resolveWebPath(uri) {
    let repos = Object.keys(this.gitPath)
    let matched_repo = repos.filter((repo) => {
      return uri.includes(repo)
    })
    if (matched_repo.length > 0) {
      let repo_uri = matched_repo[0]

      let relative_path = uri
        .replace(repo_uri, "")    // remove the git repo uri
        .slice(1)                 // remove the leading '/' for relative path

      let repopath = this.gitPath[repo_uri]
      let reponame = path.basename(repopath)

      return `/api/${reponame}/${relative_path}`
    } else {
      return null
    }
  }
  getGitURI(uri) {
    // git url
    // test to see if any of the gitPaths match partially
    let chunks = uri.split("/")
    let collect = []
    for(let chunk of chunks) {
      collect.push(chunk) 
      if (chunk.endsWith(".git")) {
        break
      }
    }
    return collect.join("/")
  }

  resolveGitURI(uri) {
    // git url
    // test to see if any of the gitPaths match partially

    if (!uri.includes(".git")) {
      throw new Error("a git repository URI must end with .git")
    }

    let repos = Object.keys(this.gitPath)
    let matched_repo = repos.filter((repo) => {
      return uri.includes(repo)
    })

    let modpath
    if (matched_repo.length > 0) {
      let repo_uri = matched_repo[0]
      if (!repo_uri.endsWith(".git")) {
        repo_uri = repo_uri + ".git"
      }

      let repopath = this.gitPath[repo_uri]
      if (uri === repo_uri) {
        modpath = path.resolve(repopath)
      } else {
        let relative_path = uri
          .replace(repo_uri, "")    // remove the git repo uri
          .slice(1)                 // remove the leading '/' for relative path
        modpath = path.resolve(repopath, relative_path)
      }

    } else {
      //console.log("no matching gitpath")
    }
    return modpath
  }

  webPath(uri) {
    let modpath
    if (uri.startsWith("http")) {
      // git url
      // test to see if any of the gitPaths match partially
      modpath = this.resolveWebPath(uri)
    } else if (uri.startsWith("~/")) {
      // absolute path
      modpath = `/${uri.slice(2)}`
    } else {
      throw new Error("uri must be either an http uri or start with ~/")
    }
    return modpath
  }
  filePath(uri, cwd) {
    let modpath
    if (uri.startsWith("http")) {
      // git url
      // test to see if any of the gitPaths match partially
      modpath = this.resolveGitURI(uri)
    } else if (uri.startsWith("~/")) {
      // absolute path
      modpath = path.resolve(this.kernel.homedir, uri.slice(2))
    } else if (path.isAbsolute(uri)) {
      modpath = uri
    } else if (cwd) {
      modpath = path.resolve(cwd, uri)
    } else {
      throw new Error("uri must be either an http uri or start with ~/")
    }
    return modpath
  }
  ////////////////////////////////////////////////
  // uri to absolute path
  ////////////////////////////////////////////////
  resolvePath(cwd, uri) {
    let modpath;
    if (uri.startsWith("http")) {
      // git url
      // test to see if any of the gitPaths match partially
      modpath = this.resolveGitURI(uri)
    } else if (uri.startsWith("~/")) {
      // absolute path
      modpath = path.resolve(this.kernel.homedir, uri.slice(2))
    } else if (path.isAbsolute(uri)) {
      modpath = uri
    } else {
      if (cwd) {
        // relative path against the cwd (current execution path)
        modpath = path.resolve(cwd, uri)
      } else {
        throw new Error("resolving relative paths require an additional cwd argument")
      }
    }
    return modpath
  }
  async resolveMethod(req, cwd) {
    let modpath
    let method
    let dirname
    let mod
    if (req.method && typeof req.method === "function") {
      modpath = null
      method = req.method
      dirname = __dirname
      mod = null
    } else if (req.uri) {
      modpath = this.resolvePath(cwd, req.uri)
      let m = (await this.loader.load(modpath))
      const stats = await fs.promises.stat(modpath)
      if (!this.child_procs[req.parent.path]) {
        this.child_procs[req.parent.path] = new Set()
      }
      if (this.mods[modpath]) {
        // use the cached module if unchanged
        if (String(stats.mtime) === String(this.mods[modpath].updated)) {
          console.log("NOT UPDATED. Use the cached version")
          m = this.mods[modpath].mod
        } else {
          console.log("UPDATED. Use the Reloaded version")
          this.child_procs[req.parent.path].add(modpath)
          this.mods[modpath] = {
            mod: m,
            updated: String(stats.mtime),
          }
        }
      } else {
        console.log("NEW. Load for the first time")
        // cache the mods so the module can be stateful
        // the modules can set attributes on itself
        this.child_procs[req.parent.path].add(modpath)
        this.mods[modpath] = {
          mod: m,
          updated: String(stats.mtime),
        }
      }
      mod = m.resolved
      dirname = m.dirname
      method = mod[req.method].bind(mod)
    } else {
      // KERNEL
      let chunks = req.method.split(".")
      if (chunks[0] === "kernel") {
        // kernel call
        mod = this.kernel
        let modulePath = chunks.slice(1, -1)
        let methodName = chunks[chunks.length-1]
        for(let chunk of modulePath) {
          mod = mod[chunk]
        }
        method = mod[methodName].bind(mod)
      } else {
        if (chunks.length === 1) {
          let methodName = chunks[0]
          modpath = path.resolve(__dirname, methodName)
          mod = (await this.loader.load(modpath))
          method = mod.resolved
          dirname = mod.dirname
        } else if (chunks.length === 2) {
          let modName = chunks[0]
          let methodName = chunks[1]
          modpath = path.resolve(__dirname, modName)
          let m = (await this.loader.load(modpath))
          mod = m.resolved
          dirname = m.dirname
          method = mod[methodName].bind(mod)
        }
      }
    }
    return { modpath, method, dirname, mod }
  }
  async dirs(p) {
    const files = await fs.promises.readdir(p, { withFileTypes: true })
    let folders = []
    for(let file of files) {
      let type = await Util.file_type(this.userdir, file)
      if (type.directory) {
        folders.push({
          name: file.name,
          path: path.resolve(p, file.name)
        })
      } 
    }
    return folders
  }
  async files(p) {
    const files = await fs.promises.readdir(p, { withFileTypes: true })
    const res = []
    for(let file of files) {
      let type = await Util.file_type(this.userdir, file)
      if (type.file && !file.name.startsWith(".")) {
        res.push({
          name: file.name,
          path: path.resolve(p, file.name)
        })
      }
    }
    return res
  }
  exists(_path) {
    return new Promise(r=>fs.access(_path, fs.constants.F_OK, e => r(!e)))
  }
  async resolveFilename(modpath) {
    let filename
    let exists = await this.exists(modpath + "/index.json")
    if (exists) {
      filename = "index.json"
    } else {
      exists = await this.exists(modpath + "/index.js")
      if (exists) {
        filename = "index.js"
      }
    }
    if (exists) {
      throw new Error("module doesn't exist")
    } else {
      return filename
    }
  }
  async construct(cwd, includeFiles, { exclude, is_sub }) {
    let files = includeFiles.filter((filepath) => {
      let file = path.parse(filepath).base
      if (exclude && exclude.length > 0 && exclude.includes(file)) {
        return false
      } else {
        if (!file.startsWith("_") && !file.startsWith(".")) {    // index.json/index.js has been taken care of already in step 1
          if (file.endsWith(".js") || file.endsWith(".json")) {
            if (file !== "index.js" && file !== "index.json") {
              return true
            }
          }
        }
      }
      return false
    })

    let paths = []
    let mods = []
    for(let file of files) {
      let relativePath = file.replace(cwd, "") 
      let chunks = relativePath.split(path.sep).filter((x) => { return x })
      chunks[chunks.length-1] = path.parse(chunks[chunks.length-1]).name
      paths.push(chunks.join("."))

      let r = (await this.loader.load(file)).resolved
      mods.push(r)
    }
    let mod = _.zipObjectDeep(paths, mods)
    return mod

  }
  async step (request, rawrpc, input, i, total, args) {
    if (this.kernel.sysReady) {
      await this.kernel.sysReady
    }
    await Promise.all([this.init(), this.kernel.update_sysinfo()])

    // clear global regular expression object RegExp.lastMatch (memory leak prevention)
    let r = /\s*/g.exec("");

    let port = await this.kernel.port()

    let { cwd: scriptDir, script } = await this.resolveScript(request.path)
    const actionKey = request.action || 'run'
    const steps = await this.resolveActionSteps({ request, script, scriptDir, actionKey, input, args }) || []
    const totalSteps = steps.length

    let name = path.relative(this.kernel.path("api"), scriptDir)
    let cwd = scriptDir

    if (request.cwd) {
      cwd = request.cwd
    }

    let id = request.id || request.path

    if (!this.hasActiveRequest(request)) {
      return { cancelled: true, request }
    }

    let memory = {
      script: this.kernel.script,
      input,
      args,
      global: (this.kernel.memory.global[id] || {}),
      local: (this.kernel.memory.local[id] || {}),
      key: this.kernel.memory.key,
      current: i,
      uri: request.uri,
      cwd,
      dirname: scriptDir,
      exists: (...args) => {
        return fs.existsSync(path.resolve(cwd, ...args))
      },
      running: (...args) => {
        let fullpath = path.resolve(cwd, ...args)
        return this.running[fullpath]
      },
      ready: (...args) => {
        let fullpath = path.resolve(cwd, ...args)
        return this.kernel.isScriptReady(fullpath)
      },
      name,
      self: script,
      port,
      ...this.kernel.vars,
    }

    if (i < totalSteps - 1) {
      memory.next = i+1
    } else {
      memory.next = null
    }

    // snapshot minimal memory state before executing this step
    let sanitizedInput = input
    if (sanitizedInput && typeof sanitizedInput === "object") {
      const clone = Array.isArray(sanitizedInput) ? [...sanitizedInput] : { ...sanitizedInput }
      if ("stdout" in clone) delete clone.stdout
      if ("response" in clone) delete clone.response
      sanitizedInput = clone
    }

    const memoryLog = {
      ts: Date.now(),
      step: i,
      input: sanitizedInput,
      args,
      global: memory.global,
      local: memory.local,
      port
    }
    try {
      this.ondata({
        id,
        type: "memory",
        data: {
          raw: JSON.stringify(memoryLog) + "\r\n"
        },
        rpc: rawrpc,
        rawrpc
      })
      if (i === 0 && request.path && !this.isJob(request)) {
        // also emit using the script path id so it is guaranteed to hit disk logs
        this.ondata({
          id: request.path,
          type: "memory",
          data: {
            raw: JSON.stringify(memoryLog) + "\r\n"
          },
          rpc: rawrpc,
          rawrpc
        })
      }
    } catch (_) {}


    // what ran last, for a script. A job is kept by its id and by nothing else,
    // so nothing here goes on pointing at it once it has ended.
    if (!this.isJob(request)) {
      this.state = memory
      this.executing = request
    }
    // get fully resolved env
    let env = await Environment.get2(request.path, this.kernel)
    // set template
    this.kernel.template.update({ envs: env, env })
    this.kernel.memory.rpc[id] = rawrpc
    this.kernel.memory.args[id] = args
    this.kernel.memory.input[id] = input

    // render until `{{ }}` pattern does not exist
    // 1. render once
    let rpc = rawrpc
    let pass = 0;
    while(true) {
      rpc = this.kernel.template.render(rpc, memory)
      let test = this.kernel.template.istemplate(rpc)
      if (this.kernel.template.istemplate(rpc)) {
        pass++;
        if (pass >= 4) {
          // only try 4 times
          break;
        } else {
          continue;
        }
      } else {
        break;
      }
    }
    // replace {{{ }}} with {{ }}
    rpc = this.kernel.template.flatten(rpc)
    rpc = ShellRunTemplate.renderEnvArgs(this.kernel, rpc, memory)

    // 6. rpc must have method names
    if (rpc.method) {
      if (!this.hasActiveRequest(request)) {
        return { cancelled: true, request }
      }

      rpc.parent = {
        id: request.id,
        uri: request.uri,
        path: request.path,
        git: this.parentGitURI(request.path),
        cwd,
        origin: request.origin,
        caller: request.caller,
        action: request.action,
        protection_enabled: request.protection_enabled,
        args,
        client: request.client,
        body: script 
      }
      // 7. resolve the rpc
      let resolved = await this.resolveMethod(rpc, cwd)

      // 8. the endpoint must exist
      if (!resolved.method) {
        this.ondata({
          id: request.id || request.path,
          type: "error",
          data: "RPC endpoint doesn't exist: " + JSON.stringify(rpc),
          rpc,
          rawrpc
        })
      } else {
        if (!this.hasActiveRequest(request)) {
          return { cancelled: true, request }
        }

        // 9. set the dirname => the resolved module's path is the dirname
        rpc.dirname = resolved.dirname

        // 10. set the cwd => the original request modpath is the cwd
        rpc.cwd = cwd

        rpc.root = request.uri

//        rpc.parent = {
//          uri: request.uri,
//          path: request.path,
//          git: this.parentGitURI(request.path),
//          body: script 
//        }

        if (request.client) rpc.client = request.client

        rpc.current = i

        rpc.total = totalSteps

        rpc.input = input

        rpc.args = args

        this.kernel.memory.rpc[id].current = rpc.current
        this.kernel.memory.rpc[id].total = rpc.total
        if (!this.isJob(request) && this.kernel && typeof this.kernel.markAppLaunchProgress === "function") {
          this.kernel.markAppLaunchProgress(request.path, rpc.current, rpc.total)
        }

//        this.kernel.memory.rpc[request.path] = rpc
//        this.kernel.memory.args[request.path] = args

        if (rpc.hasOwnProperty("next")) {
          console.log("next already exists, don't touch", rpc.next)
          if (typeof rpc.next === "string") {
            let run = steps
            console.log("run", run)
            for(let i=0; i<run.length; i++) {
              let step = run[i]
              if (step && step.id === rpc.next) {
                rpc.next = i
                break
              }
            }
          }
        } else {
          if (i < totalSteps-1) {
            rpc.next = i+1
          } else {
            rpc.next = null
          }
        }

        if (rpc.hasOwnProperty("when")) {
          // if rpc.when is false, don't run this and go to the next step
          let should_run
          if (rpc.when) {
            // when { allow_undefined: true}, undefined is treated as falsy
            let h = this.kernel.template.render(rpc.when, memory, { allow_undefined: true })
            if (h) {
              should_run = true
            } else {
              should_run = false
            }
          } else {
            should_run = false
          }

          if (!should_run) {
            // the current step is skipped, therefore the next value should be ignored as well
            if (i < totalSteps-1) {
              rpc.next = i+1
            } else {
              rpc.next = null
            }


          //if (!rpc.when) {
            if (typeof rpc.next === "undefined" || rpc.next === null) {
              // last call
              if (script.daemon && !this.isJob(request)) {
                this.ondata({
                  id: request.id || request.path,
                  type: "start",
                  data: {
                    title: "Started",
                    description: "All scripts finished running. Running in daemon mode..."
                  }
                })
              } else {
                // no next rpc to execute. Finish
                this.kernel.memory.local[id] = {}
                this.kernel.memory.rpc[id] = null
                this.kernel.memory.input[id] = null
                this.kernel.memory.args[id] = null
                this.ondata({
                  id: request.id || request.path,
                  type: "event",
                  data: "stop",
                  rpc,
                  rawrpc
                })
                if (request.id) {
                  await this.stop({
                    params: {
                      id: request.id
                    }
                  }, null, { internal_completion: true })
                } else {
                  await this.stop({
                    params: {
                      uri: request.path
                    }
                  }, null, { internal_completion: true })
                }
              }
              return { request, input: null, step: rpc.next, total: totalSteps, args }
            } else {
              // still ongoing
              let next_rpc = steps[rpc.next]
              if (next_rpc) {
                return { request, rawrpc: next_rpc, input: null, step: rpc.next, total: totalSteps, args }
              }
            }
          }
        }

        try {
          this.ondata({
            id: request.id || request.path,
            type: "start",
            data: rpc
          })

          // DEPRECATED APIS
          // If deprecated, just ignore and move on
          const deprecated = [
            "proxy.start"
          ]


          let result
          if (deprecated.includes(rpc.method)) {
            const msg = `DEPRECATED API ${rpc.method}. Ignored`
            console.log(msg)
          } else {
            // 11. actually make the rpc call
            const runEndpoint = () => this.run(resolved.method, rpc, (stream, type) => {
              let m = {
                id: request.id || request.path,
                caller: request.caller,
                type: (type ? type : "stream"),
                index: i,
                total,
                data: stream,
                rpc,
                rawrpc
              }

  //            if (["input", "modal"].includes(m.type)) {
  //              // if a message requires user feedback, do not modify id
  //            } else {
  //              // if a message does not require user feedback
  //              // if the current session has a "caller" (parent process),
  //              // set the id to request.caller so the terminal prints the logs
  //              if (request.caller) {
  //                m.id = request.caller
  //              }
  //            }
              this.ondata(m)
            })
            result = this.logSessions
              ? await this.logSessions.withRunContext(request, runEndpoint)
              : await runEndpoint()
          }


          if (result && result.error) {
            this.clearResolvedAction(request)
            this.ondata({
              id: request.id || request.path,
              type: "error",
              data: result.response,
              event: result.error,
              rpc,
              rawrpc
            })
            if (this.logSessions) {
              await this.logSessions.finishRun(request, { internal_completion: true })
            }

            // if there's an error, set the PINOKIO_SCRIPT_DEFAULT to false

            /*
              req := {
                "method": "env.set",
                "params": {
                  <key>: <val>,
                  <key>: <val>,
                }
              }
            */
            // write to current app folder's ENVIRONMENT
            let api_path = Util.api_path(request.path, this.kernel)
            let env_path = path.resolve(api_path, "ENVIRONMENT")
//            await Util.update_env(env_path, {
//              PINOKIO_SCRIPT_DEFAULT: "false"
//            })
            return
          }



          if (result && rpc.returns) {
            // set the scope variable from the return value
            if (typeof rpc.returns === "object") {
              // destructuring return values into the local variable scope.
              // example:
              // returns: { var1: template1, var2: template2 },
              //
              // evaluate template1 and template2 from the return values
              // and set the local variables var1 and var2
              //
              // Example:
              //
              //    "returns": {
              //      "local.image": "{{images[0]}}"
              //    }
              const filled_returns = this.kernel.template.render(rpc.returns, result)
              for(let key in filled_returns) {
                let chunks = key.split(".")
                if (chunks.length === 2) {
                  let name = chunks[1]
                  if (chunks[0] === "local") {
                    this.kernel.memory.local[id][name] = filled_returns[name]
                  } else if (chunks[0] === "global") {
                    this.kernel.memory.global[id][name] = filled_returns[name]
                  }
                }
              }
            } else if (typeof rpc.returns === "string") {
              // plain assignment to the specified variable name
              // example:
              // returns: "location"
              //  => will set
              //  location = <return value>

              let chunks = rpc.returns.split(".")
              if (chunks.length === 2) {
                let name = chunks[1]
                if (chunks[0] === "local") {
                  if (!this.kernel.memory.local[id]) {
                    this.kernel.memory.local[id] = {}
                  }
                  this.kernel.memory.local[id][name] = result
                } else if (chunks[0] === "global") {
                  if (!this.kernel.memory.global[id]) {
                    this.kernel.memory.global[id] = {}
                  }
                  this.kernel.memory.global[id][name] = result
                }
              }
            }
          }

          this.ondata({
            id: request.id || request.path,
            index: i,
            total,
            type: "result",
            data: result
          })


          if (rpc.notify === true) {
            let html
            if (typeof i !== "undefined") {
              html = `<b>Step ${i} Finished</b><br>${rawrpc.uri ? '<b>uri</b> ' + rawrpc.uri + '<br>' : ''}<b>method</b> ${rawrpc.method}`
            } else {
              html = `<b>Run complete</b><br>${rawrpc.uri ? '<b>uri</b> ' + rawrpc.uri + '<br>' : ''}<b>method</b> ${rawrpc.method}`
            }
            this.ondata({
              id: request.id || request.path,
              type: "notify",
              data :{
                html,
              }
            })
          } else if (typeof rpc.notify === "object") {
            this.ondata({
              id: request.id || request.path,
              type: "notify",
              data: {
                html: rpc.notify.html,
                href: rpc.notify.href,
                target: rpc.notify.target,
                features: rpc.notify.features,
                type: rpc.notify.type
              }
            })
          }

          // if not running, don't progress any further
          // (can happen when the script made a request to a 3rd party module and the 3rd party module returns a response after the stop was triggered)
          if (request.id) {
            if (!this.running[request.id]) {
              console.log("The script was already canceled")
              return
            }
          } else if (!this.running[request.path]) {
            console.log("The script was already canceled")
            return
          }

          if (typeof rpc.next === "undefined" || rpc.next === null) {


            // kill all connected shells
            // if not daemon: a job ends when its steps are over, whatever the plugin's file says
            if (script.daemon && !this.isJob(request)) {
              this.ondata({
                id: request.id || request.path,
                type: "start",
                data: {
                  title: "Started",
                  description: "All scripts finished running. Running in daemon mode..."
                }
              })
              return { request, input: result, step: rpc.next, total: totalSteps, args }
            } else {
              // no next rpc to execute. Finish
              this.kernel.memory.local[id] = {}
              this.ondata({
                id: request.id || request.path,
                type: "event",
                data: "stop",
                rpc,
                rawrpc
              })
              if (request.id) {
                await this.stop({
                  params: {
                    id: request.id
                  }
                }, null, { internal_completion: true })
              } else {
                await this.stop({
                  params: {
                    uri: request.path
                  }
                }, null, { internal_completion: true })
              }
              return { request, input: result, step: rpc.next, total: totalSteps, args }
            }

          } else {
            // still going
            let next_rpc = steps[rpc.next]
            return { request, rawrpc: next_rpc, input: result, step: rpc.next, total: totalSteps, args }
          }

        } catch (e) {
          console.log("<>ERROR", e)
          this.clearResolvedAction(request)
          this.ondata({
            id: request.id || request.path,
            type: "error",
            data: e.stack,
            rpc,
            rawrpc
          })
          if (this.logSessions) {
            await this.logSessions.finishRun(request, { internal_completion: true })
          }
          return    // halt when there's an error
        }
      }
    } else {
      this.ondata({
        id: request.id || request.path,
        type: "error",
        data: "missing RPC attribute: method",
        rpc,
        rawrpc
      })
      return    // halt when there's an error
    }
  }
  ondata(packet) {
    for(let name in this.listeners) {
      this.listeners[name](packet)
    }
//    if (packet.type === 'error') {
//      this.stop({
//        params: {
//          uri: packet.id
//        }
//      })
//    }
  }
  listen(name, ondata) {
    this.listeners[name] = ondata
  }
  unlisten(name) {
    this.listeners[name] = undefined
  }
  hasActiveRequest(request) {
    if (!request) {
      return false
    }
    if (request.id) {
      return !!this.running[request.id]
    }
    if (request.path) {
      return !!this.running[request.path]
    }
    return false
  }
  createQueue(queue_id, concurrency) {
    this.queues[queue_id] = fastq.promise(async ({ request, rawrpc, input, step, total, cwd, args }) => {
      try {
        if (!this.hasActiveRequest(request)) {
          return
        }
        let response  = await this.step(request, rawrpc, input, step, total, args)
        if (response) {
          if (response.cancelled) {
            if (this.logSessions) {
              await this.logSessions.finishRun(response.request || request)
            }
            return
          }
          if (response.rawrpc) {
            this.queue(response.request, response.rawrpc, response.input, response.step, response.total, cwd, args)
          } else {
            let id = response.request.id || response.request.path
            if (this.kernel && typeof this.kernel.markAppLaunchReady === "function") {
              this.kernel.markAppLaunchReady(response.request.path)
            }
            if (response.request.caller) {
              if (this.done[response.request.path]) {
                this.done[response.request.path]({
                  global: (this.kernel.memory.global[id] || {}),
                  local: (this.kernel.memory.local[id] || {}),
                  //return: response.input
                  input: response.input
                })
              }
            }
          }
        } else {
          let id = request.id || request.path
          if (!this.isJob(request) && this.done[request.path]) {
            this.done[request.path]({
              global: (this.kernel.memory.global[id] || {}),
              local: (this.kernel.memory.local[id] || {}),
            })
          }
        }
//        console.log("kernel.refresh after step")
//        this.kernel.refresh(true)
      } catch (e) {
        this.clearResolvedAction(request)
        if (this.kernel && typeof this.kernel.markAppLaunchFailed === "function") {
          this.kernel.markAppLaunchFailed(request.path, e)
        }
        if (this.logSessions) {
          await this.logSessions.finishRun(request, { internal_completion: true })
        }
        this.ondata({
          id: request.id || request.path,
          type: "error",
          data: e && e.stack ? e.stack : String(e)
        })
      } finally {
        // a job that ended while this step was starting or working: what the
        // step put under its id goes too
        if (this.isJob(request) && !this.jobs.has(request.id)) {
          this.forgetJob(request.id)
        }
      }
    }, concurrency)
  }
  queue(request, rawrpc, input, step, total, cwd, args) {


    // 1. only run one queued task at a time (for each api method)
    // 2. each api method is identified by ${rpc.uri}/${rpc.method}

    // only queue one item per api.
    // after the task finishes, add the next in the queue
    // every id/method pair has its own queue, so only one process runs at a time

    /*
    {
      method
      params
      returns
      queue: true|false => if true, queue. otherwise immediately run (default: false)
    }
    */

    // concurrency
    let concurrency = (rawrpc.queue ? 1 : 1000);

    // queue_id

    let queue_id
    if (rawrpc.uri) {
      const rpc_path = this.resolvePath(cwd, rawrpc.uri)
      queue_id = `${rpc_path}/${rawrpc.method}`
    } else {
      queue_id = rawrpc.method
    }

    if (!this.queues[queue_id]) {
      this.createQueue(queue_id, concurrency)
    }
    this.queues[queue_id].push({
      request,
      rawrpc,
      input,
      step,
      total,
      cwd,
      args
    })
    let queueSize = this.queues[queue_id].length()

    if (queueSize > 0) {
      this.ondata({
        id: request.id || request.path,
        type: "info",
        data: `<b>Queued</b> waiting for ${queueSize} ${queueSize > 1 ? 'tasks' : 'task'} to finish<br><b>uri</b> ${rawrpc.uri}<br><b>method</b> ${rawrpc.method}`
      })
    }

  }
  call(request) {
    return new Promise((resolve, reject) => {
      this.process(request, resolve)
    })
  }
  async get_default(repo_path) {
    repo_path = await this.launcher_path(repo_path)
    let launcher = await this.launcher({
      path: repo_path
    })
    let config = launcher.script
    if (config && config.menu) {
      if (typeof config.menu === "function") {
        if (config.menu.constructor.name === "AsyncFunction") {
          config.menu = await config.menu(this.kernel, this.kernel.info)
        } else {
          config.menu = config.menu(this.kernel, this.kernel.info)
        }
      }
      let running = config.menu.filter((item) => {
        return item.default
      })
      if (running.length > 0) {
        let r = running[0]
        if (r.href) {
          if (r.href.startsWith("http")) {
            return r.href
          } else {
            let href = path.resolve(repo_path, r.href)
            return href
          }
        }
      }
    }
  }
  async process(request, done) {
    /**************************************************************
    *
    *   req := { uri: <relative path>|<absolute path>|<url> }   
    *
    *   1. "uri" exists => ALL requests have "uri"
    *     - ONLY used for API calls (apis are under ~/api)
    *       - starts with http => find path based on { git uri:  localpath } mapping
    *       - starts with / => absolute path
    *       - otherwise => relative path (relative to the ~/pinokio path)
    *   2. "uri" does NOT exist
    *     - ONLY used for calling kernel methods
    *       - must have the following attributes { method, params }
    *
    *   example:
    *
    *     1. App methods (under /api) => ONLY includes "uri"
    *     {
    *       uri: "https://github.com/malfunctionize/lla/install.js"
    *     }
    *
    *     or
    *
    *     2. Kernel methods (built into the kernel) => does NOT includ "uri"
    *     {
    *       method: "kernel.bin.bootstrap",
    *       params: { }
    *     }
    *
    *   1. first check if the repository exists
    *   2. if it exists, load the file and check if it contains "uri"
    *   3. if it does, start running.
    *
    **************************************************************/

//    request.uri = this.resolvePath(this.userdir, request.uri)

//    let keypath = path.resolve(this.kernel.homedir, "key.json")
//    this.kernel.keys = (await this.loader.load(keypath)).resolved

    // ensure gitconfig defaults before any shell commands run
    if (this.kernel.git) {
      if (typeof this.kernel.git.ensureDefaults === "function") {
        await this.kernel.git.ensureDefaults()
      }
    }
    // init shell before running just to make sure the environment variables are fresh
    await this.kernel.shell.init()

    if (request.uri){

      this.counter++;
      // API Call

      request.path = this.resolvePath(this.userdir, request.uri)


      // if the path is 
      let relative = path.relative(this.kernel.homedir, request.path)
      let chunks = relative.split(path.sep)
      if (chunks.length == 2) {
        // the script is requesting a uri of the git repo
        // look for pinokio.js
        let p = path.resolve(await this.launcher_path(request.path), "pinokio.js")
        let exists = await this.exists(p)
        if (exists) {
          await this.launch(request, p)
        } else {
          this.ondata({
            id: request.id || request.path,
            type: "error",
            data: "uri doesn't exist \r\n" + JSON.stringify(request, null, 2)
          })
        }
      } else {
        let { cwd, script } = await this.resolveScript(request.path)
        if (!request.cwd && this.isPathInsideRoot(cwd, PluginSources.systemPluginRoot(this.kernel))) {
          request.cwd = this.kernel.path("bin")
        }

        if (!script) {
          this.ondata({
            id: request.id || request.path,
            type: "error",
            data: "the endpoint does not exist: " + request.uri,
          })
        } else {
          const actionKey = request.action || 'run'
          request.action = actionKey
          const action = script ? script[actionKey] : null
          // a plugin's `job` runs only for the job runner's own request
          if (actionKey === "job" && this.jobs.get(request.id) !== request) {
            this.ondata({
              id: request.id || request.path,
              type: "error",
              data: "A plugin's job is started by Pinokio's job runner only."
            })
            return
          }

          // 3. Check if the resolved endpoint has the requested action attribute and resolve it to steps.
          if (this.isActionCandidate(action)) {
            const emitLaunchRequirementsControl = (result) => {
              if (!result || !result.action || result.action === "continue") {
                return
              }
              this.ondata({
                id: request.id || request.path,
                type: "launch.requirements.control",
                data: result
              })
            }
            let launchOperation = null
            const releaseLaunchOperation = () => {
              if (launchOperation && this.kernel && typeof this.kernel.endLaunchOperation === "function") {
                this.kernel.endLaunchOperation(launchOperation)
              }
              launchOperation = null
            }
            const shouldCheckLaunchRequirements = !request.skip_requirements &&
              this.kernel &&
              typeof this.kernel.ensureLaunchRequirements === "function" &&
              (typeof this.kernel.hasLaunchRequirementConfig === "function"
                ? await this.kernel.hasLaunchRequirementConfig(request.path)
                : true)
            if (shouldCheckLaunchRequirements && request.path && this.kernel && typeof this.kernel.beginLaunchOperation === "function") {
              launchOperation = this.kernel.beginLaunchOperation(request.path, { request })
            }
            if (shouldCheckLaunchRequirements) {
              let requirementResult
              try {
                requirementResult = await this.kernel.ensureLaunchRequirements(request.path, {
                  request,
                  owner: launchOperation
                })
              } catch (e) {
                releaseLaunchOperation()
                if (e && (e.cancelled || e.blocked_reason)) {
                  const control = {
                    action: e.cancelled ? "cancelled" : "blocked",
                    app_id: e.app_id || "",
                    reason: e.blocked_reason || ""
                  }
                  emitLaunchRequirementsControl(control)
                  return {
                    request,
                    launch_requirements: control
                  }
                }
                this.ondata({
                  id: request.id || request.path,
                  type: "error",
                  data: e && e.stack ? e.stack : String(e || "Launch requirements failed"),
                })
                return
              }
              if (requirementResult && requirementResult.action && requirementResult.action !== "continue") {
                releaseLaunchOperation()
                emitLaunchRequirementsControl(requirementResult)
                return {
                  request,
                  launch_requirements: requirementResult
                }
              }
            }

            this.setRunning(request, done)
            releaseLaunchOperation()

            // set DNS

            if (request.path) {
              if (request.path.startsWith(this.kernel.path("api"))) {
                await this.kernel.dns({
                  path: request.path
                })
              }
            }

            const initialPayload = typeof request.input === "undefined" ? {} : request.input
            let steps
            try {
              steps = await this.resolveActionSteps({
                request,
                script,
                scriptDir: cwd,
                actionKey,
                input: initialPayload,
                args: initialPayload
              })
            } catch (e) {
              this.clearResolvedAction(request)
              this.clearRunning(request)
              if (this.kernel && typeof this.kernel.markAppLaunchFailed === "function") {
                this.kernel.markAppLaunchFailed(request.path, e)
              }
              this.ondata({
                id: request.id || request.path,
                type: "error",
                data: e.stack,
              })
              return
            }

            if (!Array.isArray(steps) || steps.length === 0) {
              this.clearResolvedAction(request)
              this.clearRunning(request)
              if (this.kernel && typeof this.kernel.markAppLaunchFailed === "function") {
                this.kernel.markAppLaunchFailed(request.path, new Error(`missing or invalid attribute: ${actionKey}`))
              }
              this.ondata({
                id: request.id || request.path,
                type: "error",
                data: `missing or invalid attribute: ${actionKey}`
              })
              return
            }

            if (this.logSessions) {
              await this.logSessions.startRun(request)
            }
            this.queue(request, steps[0], initialPayload, 0, steps.length, cwd, initialPayload)

          } else {
            this.ondata({
              id: request.id || request.path,
              type: "error",
              data: `missing or invalid attribute: ${actionKey}`
            })
          }
        }
      }

    } else if (request.method) {
      let pass = 0;
      while(true) {
        request = this.kernel.template.render(request, { kernel: this.kernel })
        if (this.kernel.template.istemplate(request)) {
          pass++;
          if (pass >= 4) {
            // only try 4 times
            break;
          } else {
            continue;
          }
        } else {
          break;
        }
      }
      if (request.method.startsWith("kernel")) {
        if (this.kernel.template.istemplate(request)) {
          console.log("something wrong with the request", request)
          return
        }
      }

      // replace {{{ }}} with {{ }}
      request = this.kernel.template.flatten(request)

      if (request.params && request.params.path) {
        request.params.path = this.resolvePath(this.userdir, request.params.path)
      }

      // Kernel Call
      let resolved = await this.resolveMethod(request)
      let id = request.id ? request.id : request.method 
      if (request.id) {
        this.running[request.id] = true
        delete this.running_paths[request.id]
      }
      try {
        resolved.dirname = resolved.dirname
        let result = await this.run(resolved.method, request, (stream, type) => {
          this.ondata({
            kernel: true,
            id,
            type: (type ? type : "stream"),
            data: stream,
            rpc: request,
            rawrpc: request
          })
        })
        this.ondata({
          kernel: true,
          id,
          type: "result",
          data: result,
          rpc: request,
          rawrpc: request
        })
      } catch (e) {
        console.log("E1112", e)
        this.ondata({
          kernel: true,
          id: request.method,
          type: "error",
          data: e.stack,
          rpc: request,
          rawrpc: request
        })
      }
    }
  }
  async resolveScript(scriptpath) {

    // load the module
    // first resolve all potential sub modules

    let stat = await fs.promises.stat(scriptpath)
    let cwd
    let filename
    if (stat.isDirectory()) {
      cwd = scriptpath
      filename = await this.resolveFilename(scriptpath)
    } else {
      cwd = path.dirname(scriptpath)
      filename = path.parse(scriptpath).base
    }


    // get the core script
    let script = (await this.loader.load(scriptpath)).resolved

    // if the sccript is a function, instantiate first
    if (typeof script === "function") {
      if (script.constructor.name === "AsyncFunction") {
        // pass kernel to instantiate
        script = await script(this.kernel)
      } else {
        script = script(this.kernel)
      }
    }
    // if it's an async function,
    // else if it's a normal function
    // otherwise don't do anything

    // require submodules

    // ignore the files in the gi

    // read gitignore
    let ignore = []
    try {
      const ignorepath = path.resolve(cwd, ".gitignore")
      const ignorestr = await fs.promises.readFile(ignorepath, "utf8")
      ignore = ignorestr.split(os.EOL).filter((x) => { return x })
    } catch (e) {
    }
    ignore.push("node_modules")

    //let includeFiles = (await glob('**/*.@(js|json)', { ignore, cwd })).map((x) => {
    let includeFiles = (await glob('*.{js,json}', { ignore, cwd })).map((x) => {
      return path.resolve(cwd, x)
    })

//    let merge = await this.construct(cwd, includeFiles, { exclude: [filename], is_sub: false })
//
//    // merge them into the original module
//    
//    //exclude "run" attributes
//
//    if (script.run) {
//      if (merge.run) {
//        delete merge.run
//      }
//    }
//    script = Object.assign(script, merge)

    return { cwd, script }
  }
}
module.exports = Api

// The app page has one mode, Run. What used to be its Dev mode is now two tabs in
// the Run sidebar: Files and Git. This module holds the two things the server
// needs for that:
//
//   chosen(req)                the tab a link asked for, if any
//       ?pinokio_tab=files|git   that tab
//       ?git_publish=1           the Git tab, on its Publish section
//       A link that asks for a tab opens the page without launching the app.
//   locals(req, type, config)  which tab the page should open on
//       the chosen tab; or, for a plain visit (an address with nothing after
//       it), Files when the folder has nothing of its own to show: no launcher
//       menu and no index.html, so the only thing Pinokio would open is its
//       plain listing of the folder
//   redirectDev(req, res, tab) sends an old Dev mode address to the Run page,
//       without launching the app (Dev mode never launched it), keeping its query
const TABS = new Set(["files", "git"])

const chosen = (req) => {
  const query = (req && req.query) || {}
  if (query.git_publish === "1") return "git"
  return TABS.has(query.pinokio_tab) ? query.pinokio_tab : ""
}

// the folder's default menu item is the plain listing of it that Pinokio falls back to
const onlyHasListing = (req, config) => {
  const menu = config && Array.isArray(config.menu) ? config.menu : []
  const first = menu.find((item) => item && item.default)
  return Boolean(first && req && req.params && first.href === `/files/api/${req.params.name}`)
}

const locals = (req, type, config) => {
  const query = (req && req.query) || {}
  let tab = ""
  if (type === "run") {
    // a link that carries anything else (Settings from Home, a plugin, a file to reveal) keeps its own destination
    tab = chosen(req) || (Object.keys(query).length === 0 && onlyHasListing(req, config) ? "files" : "")
  }
  return { run_initial_tab: tab, git_initial_publish: type === "run" && query.git_publish === "1" }
}

const redirectDev = (req, res, tab) => {
  const query = new URLSearchParams()
  let chosen = tab || ""
  for (const [key, value] of Object.entries(req.query || {})) {
    if (key === "pinokio_dev_tab") {
      if (value === "files") chosen = "files"
    } else if (key === "pinokio.publish") {
      if (value === "1") query.set("git_publish", "1")
    } else {
      // a value given more than once stays given more than once
      for (const item of [].concat(value)) {
        if (typeof item === "string") query.append(key, item)
      }
    }
  }
  if (chosen && !query.has("git_publish")) {
    query.set("pinokio_tab", chosen)
  }
  const search = query.toString()
  res.redirect(`/v/${encodeURIComponent(req.params.name)}${search ? `?${search}` : ""}`)
}

module.exports = { chosen, locals, redirectDev }

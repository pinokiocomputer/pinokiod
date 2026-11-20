// Loaded last on the app page (server/views/app.ejs), in Run mode.
//
// - Opens the sidebar tab a link asked for (Files or Git; the server passes it
//   in data-tab). This is a chosen tab, so it also applies when the page was
//   opened without launching the app.
// - Starts the plugin a link asked for (?plugin=...&prompt=...), as its own tab.
//   The page already knows how; it only did it in the old Dev mode.
(() => {
  const script = document.currentScript
  const tab = script && script.dataset ? script.dataset.tab : ''

  const link = tab === 'files' || tab === 'git' ? document.querySelector(`#${tab}-tab.frame-link`) : null
  if (link && typeof renderSelection === 'function') {
    renderSelection({ target: link, force: true })
    return
  }
  if (typeof maybeLaunchPluginFromQuery === 'function') {
    maybeLaunchPluginFromQuery()
  }
})()

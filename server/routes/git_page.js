// The app's Git page: every repository in the app's folder, with its changes,
// history, fork and publish, all on one page. Opened as a tab on the app page.
//
//   GET /pinokio/git/:name   ?publish=1 opens on the Publish section
const fs = require("fs")

module.exports = function registerGitPageRoutes(app, options = {}) {
  const kernel = options.kernel
  const getPageContext = options.getPageContext || (() => ({}))

  app.get("/pinokio/git/:name", async (req, res) => {
    const name = req.params.name
    const cwd = kernel.path("api", name)
    // an app is one folder directly inside the apps folder, nothing else
    const valid = name && name !== "." && name !== ".." && !/[\\/\0]/.test(name)
    const stat = valid ? await fs.promises.stat(cwd).catch(() => null) : null
    if (!stat || !stat.isDirectory()) {
      res.status(404).send("App not found")
      return
    }
    res.render("git_page", {
      ...getPageContext(req),
      name,
      cwd,
      publish: req.query && req.query.publish === "1",
    })
  })
}

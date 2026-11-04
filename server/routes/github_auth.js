// GitHub login routes (device flow), backed by kernel/github_auth.js.
//
//   GET  /github/login         login page: shows the device code and waits
//   POST /github/login/start   asks GitHub for a device code and starts polling
//   GET  /github/login/status  { connected, saved, login, display, source, session }
//   GET  /github/logout        removes the stored token and returns to /github
module.exports = function registerGithubAuthRoutes(app, options = {}) {
  const auth = options.auth
  const getPageContext = options.getPageContext || (() => ({}))
  const noStore = (res) => res.set("Cache-Control", "no-store")

  app.get("/github/login", (req, res) => {
    res.render("github_login", getPageContext(req))
  })

  app.post("/github/login/start", async (req, res) => {
    noStore(res)
    try {
      const session = await auth.startLogin()
      res.json({ status: "ok", login: session })
    } catch (error) {
      res.json({ status: "error", error: error && error.message ? error.message : String(error) })
    }
  })

  app.get("/github/login/status", async (req, res) => {
    noStore(res)
    try {
      res.json(await auth.status())
    } catch (error) {
      res.json({ connected: false, error: error && error.message ? error.message : String(error) })
    }
  })

  app.get("/github/logout", async (req, res) => {
    try {
      await auth.logout()
      res.redirect("/github")
    } catch (error) {
      res.status(500).type("text").send(`GitHub logout failed: ${error && error.message ? error.message : error}`)
    }
  })
}

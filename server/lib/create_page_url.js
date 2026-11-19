// The sidebar's Create page shows the registry's /create page in the same pane
// Explore uses. Its address is the Explore address with the path set to
// /create, so the host, the embed flag and the theme stay whatever the app was
// started with and no separate setting is needed.
const CREATE_PATH = "/create"

function createPageUrl(discoverUrl) {
  if (typeof discoverUrl !== "string" || !discoverUrl.trim()) return ""
  let url
  try {
    url = new URL(discoverUrl.trim())
  } catch (_) {
    return ""
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return ""
  url.pathname = CREATE_PATH
  url.hash = ""
  return url.toString()
}

module.exports = { createPageUrl }

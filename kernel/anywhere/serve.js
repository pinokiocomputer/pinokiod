/*
  Builds the ipn.ServeConfig that tailscaled needs so pinokiod and each running
  Pinokio app are reachable over HTTPS at a fixed address.

  MagicDNS has no subdomains, so routes are per port. The remote port is the
  app's stable port (see ports.js), the target is whatever local port the app
  has right now:

    https://pinokio.<tailnet>.ts.net         -> http://127.0.0.1:<pinokiod port>
    https://pinokio.<tailnet>.ts.net:43000   -> http://127.0.0.1:7860   (comfy)
    https://pinokio.<tailnet>.ts.net:43001   -> http://127.0.0.1:8188   (forge)

  Serve-only: no AllowFunnel entries are ever emitted, so nothing is public.
*/

const DEFAULT_HTTPS_PORT = 443
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]'])
const { isDeepStrictEqual } = require('util')

function normalizePort(value) {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null
  }
  return port
}

/*
  options:
    dnsName    "pinokio.tail1234.ts.net" (no trailing dot)
    serverPort pinokiod's own port (mapped to :443)
    targets    [{ listen, target, origin? }]: remote port -> local port/origin
*/
function buildServeConfig({ dnsName, serverPort, targets = [] } = {}) {
  const host = String(dnsName || '').replace(/\.$/, '')
  if (!host) {
    throw new Error('buildServeConfig requires dnsName')
  }
  const config = { TCP: {}, Web: {} }
  const add = (listenPort, targetPort, origin) => {
    config.TCP[String(listenPort)] = { HTTPS: true }
    config.Web[`${host}:${listenPort}`] = {
      Handlers: {
        '/': { Proxy: origin || `http://127.0.0.1:${targetPort}` }
      }
    }
  }
  const server = normalizePort(serverPort)
  if (server) {
    add(DEFAULT_HTTPS_PORT, server)
  }
  const seen = new Set([DEFAULT_HTTPS_PORT])
  const entries = []
  for (const raw of targets) {
    const listen = normalizePort(raw && raw.listen)
    const target = normalizePort(raw && raw.target)
    if (!listen || !target || seen.has(listen)) continue
    seen.add(listen)
    entries.push({ listen, target, origin: raw.origin })
  }
  // deterministic key order so unchanged mappings compare equal
  for (const entry of entries.sort((a, b) => a.listen - b.listen)) {
    add(entry.listen, entry.target, entry.origin)
  }
  return config
}

// Lists what a serve config exposes: [{ port, local, target, url, name }]
// `names` maps a remote port to the app name it was assigned to.
function describeServeConfig(config, dnsName, names = {}) {
  const host = String(dnsName || '').replace(/\.$/, '')
  const out = []
  if (!config || !config.Web) return out
  for (const key of Object.keys(config.Web)) {
    const match = key.match(/^(.*):(\d+)$/)
    if (!match) continue
    const port = Number(match[2])
    const handlers = config.Web[key].Handlers || {}
    const root = handlers['/'] || {}
    const local = root.Proxy ? Number((String(root.Proxy).match(/:(\d+)$/) || [])[1]) || null : null
    out.push({
      port,
      local,
      target: root.Proxy || null,
      url: port === DEFAULT_HTTPS_PORT ? `https://${host || match[1]}` : `https://${host || match[1]}:${port}`,
      name: names[port] || null,
    })
  }
  out.sort((a, b) => a.port - b.port)
  return out
}

function sameServeConfig(a, b) {
  return isDeepStrictEqual(a || null, b || null)
}

function rewriteHref(href, routes) {
  let url
  try { url = new URL(String(href)) } catch (_) { return href }
  if (!/^https?:$/.test(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname) || !url.port) return href
  const route = routes.find((entry) => entry.local === Number(url.port))
  return route ? route.url + url.pathname + url.search + url.hash : href
}

module.exports = { buildServeConfig, describeServeConfig, sameServeConfig, rewriteHref, LOOPBACK_HOSTS, DEFAULT_HTTPS_PORT }

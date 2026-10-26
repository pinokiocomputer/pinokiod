/*
  Stable remote ports for Pinokio Anywhere.

  An app may bind a different local port from one launch to the next, but its
  Tailscale address must not move: bookmarks, home-screen icons and links all
  point at https://<node>.<tailnet>.ts.net:<port>. So every app is given a
  remote port once, kept in ~/pinokio/anywhere/ports.json, and Serve maps that
  fixed port to whatever local port the app has right now.

  Remote ports live inside tailscaled's own network stack, so they never need
  to be free on the machine itself.
*/
const fs = require('fs')
const writeJson = require('./state')

const FIRST_PORT = 43000
const LAST_PORT = 43999

async function loadPortMap(file) {
  try {
    const map = JSON.parse(await fs.promises.readFile(file, 'utf8'))
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('Invalid saved Anywhere port map')
    return map
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    return {}
  }
}

// Returns a copy of `map` with a port for every key, giving new keys the
// lowest port not already taken. Existing assignments are never changed.
function assignPorts(map, keys) {
  const out = Object.assign({}, map)
  const used = new Set(Object.values(out).map(Number))
  let next = FIRST_PORT
  let changed = false
  for (const key of keys) {
    if (Number.isInteger(out[key])) continue
    while (used.has(next)) next += 1
    if (next > LAST_PORT) throw new Error('Pinokio Anywhere has no free remote ports left')
    out[key] = next
    used.add(next)
    changed = true
  }
  return { map: out, changed }
}

module.exports = { loadPortMap, savePortMap: writeJson, assignPorts, FIRST_PORT, LAST_PORT }

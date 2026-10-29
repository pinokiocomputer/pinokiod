(() => {
  const trigger = document.querySelector('[data-remote-nav]')
  if (!trigger || trigger.dataset.initialized) return
  trigger.dataset.initialized = 'true'

  let payload = null
  let revision = 0
  let inFlight = false
  const labels = {
    ready: 'Connected',
    off: 'Off',
    setup: 'Setup required',
    starting: 'Connecting',
    login: 'Sign-in required',
    machine_auth: 'Device approval required',
    https: 'HTTPS approval required',
    error: 'Connection error'
  }
  const render = (data) => {
    const phase = data && data.phase
    const label = labels[phase] || 'Connection status unavailable'
    const pending = ['starting', 'login', 'machine_auth', 'https', 'setup'].includes(phase)
    trigger.dataset.remoteStatus = phase === 'ready' ? 'ready' : phase === 'error' ? 'error' : pending ? 'pending' : phase === 'off' ? 'off' : 'unknown'
    const description = `Remote — ${label}`
    trigger.setAttribute('title', description)
    trigger.setAttribute('aria-label', description)
    trigger.setAttribute('data-tippy-content', description)
    if (trigger._tippy) trigger._tippy.setContent(description)

    const tab = document.querySelector('[data-main-sidebar-anywhere-tab]')
    const badge = document.querySelector('[data-main-sidebar-anywhere-status]')
    if (!tab || !badge) return
    tab.setAttribute('title', description)
    tab.setAttribute('aria-label', description)
    badge.hidden = !labels[phase] || phase === 'setup'
    badge.textContent = phase === 'ready' ? 'ON' : phase === 'off' || phase === 'error' ? 'OFF' : '…'
    badge.dataset.state = phase === 'ready' ? 'on' : 'off'
  }
  document.addEventListener('pinokio:anywhere-status', (event) => {
    revision += 1
    const detail = event.detail || {}
    payload = detail.payload || detail
    render(payload)
  })

  const refresh = async () => {
    if (inFlight || document.hidden) return
    inFlight = true
    const requestRevision = revision
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10000)
    try {
      const response = await fetch('/anywhere/status?light=1', { cache: 'no-store', signal: controller.signal })
      if (!response.ok) throw new Error(`Remote status failed: ${response.status}`)
      const data = await response.json()
      if (revision === requestRevision) {
        payload = data
        render(payload)
      }
    } catch (_) {
      if (revision === requestRevision) {
        payload = {}
        render(payload)
      }
    } finally {
      clearTimeout(timeout)
      inFlight = false
    }
  }
  const init = () => {
    if (payload) render(payload)
    // The Remote page already polls and broadcasts its full status.
    if (document.getElementById('anywhere-root')) return
    refresh()
    setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true })
  } else {
    init()
  }
})()

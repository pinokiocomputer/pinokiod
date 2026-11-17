// Terminal input that the terminal library (xterm.js) does not send to the
// shell by itself. Every page with a terminal you can type in calls, once per
// terminal, after it is opened:
//
//   PinokioTerminalInput.attach(term, () => socket, () => shell_id)
//
// 1. Bytes. Typing and pastes come as text (onData), which the pages already
//    send. Mouse reports in the old format, used when a program tracks the
//    mouse without asking for the SGR format, come as bytes on a second channel
//    (onBinary), one byte per character. They are sent marked "binary", so the
//    server writes them to the program as bytes.
//
// 2. Finger scrolling of full-screen programs. Under a finger the library
//    scrolls only its own scrollback. When the program owns the screen
//    (alternate screen) or tracks the mouse there is no scrollback to move, so
//    a drag is replayed as wheel steps, one per row. The library turns those
//    into what the program reads, exactly as it does for a real wheel: mouse
//    reports, or arrow keys.
//
// The socket and shell id are read each time: pages create both after the terminal.
(function (window) {
  'use strict'

  if (window.PinokioTerminalInput) return

  function attach(term, getSocket, getShellId) {
    // The shell that input goes to right now, or null. It must exist, and the
    // connection must already be open: a send while it is still connecting (a
    // reconnect) throws, and nothing here opens one.
    const target = () => {
      const socket = getSocket()
      return (socket && socket.ws && socket.ws.readyState === window.WebSocket.OPEN && getShellId()) || null
    }

    term.onBinary((data) => {
      const id = target()
      if (id) getSocket().emit({ key: data, id, binary: true })
    })

    const programScrolls = () => term.buffer.active.type === 'alternate' || term.modes.mouseTrackingMode !== 'none'
    // A drag belongs to the shell and program it started on. Any other touch is
    // left to the library, which scrolls its scrollback.
    let drag = null
    term.element.addEventListener('touchstart', (event) => {
      const shell = event.touches.length === 1 && programScrolls() && target()
      drag = shell ? { shell, y: event.touches[0].clientY, pending: 0 } : null
    }, { passive: true })
    term.element.addEventListener('touchmove', (event) => {
      if (!drag) return
      const rowHeight = term.element.querySelector('.xterm-screen').clientHeight / term.rows
      // Dropped if anything changed while the finger was down: a second finger,
      // the program exited, the terminal was hidden (no row height), or the
      // shell was replaced or its connection lost.
      if (event.touches.length !== 1 || !programScrolls() || !rowHeight || target() !== drag.shell) {
        drag = null
        return
      }
      // from the first move on, or the browser takes the drag to pan the page
      if (event.cancelable) event.preventDefault()
      const touch = event.touches[0]
      drag.pending += drag.y - touch.clientY
      drag.y = touch.clientY
      const rows = Math.trunc(drag.pending / rowHeight)
      drag.pending -= rows * rowHeight
      for (let i = 0; i < Math.abs(rows); i++) {
        term.element.dispatchEvent(new window.WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaMode: 1, // lines
          deltaY: Math.sign(rows),
          clientX: touch.clientX,
          clientY: touch.clientY
        }))
      }
    }, { passive: false })
  }

  window.PinokioTerminalInput = { attach }
})(window)

// The File Explorer button on the Files page (server/views/file_browser.ejs).
//
// Opens a folder in the system's file explorer:
//   a folder was clicked in the file list  -> that folder
//   otherwise                              -> the folder of the file being edited
//   nothing is open                        -> the app's own folder
//
// The file list itself only highlights the open file; clicking a folder just
// expands it. So this highlights the clicked folder too, to show which folder
// the button will open, and the button's tooltip names it. Opening or switching
// to a file afterwards takes over again.
(() => {
  const button = document.getElementById('files-app-open-explorer')
  const tree = document.getElementById('files-app-tree')
  if (!button || !tree) {
    return
  }
  const root = button.dataset.root || ''
  const editedFile = () => (window.FilesApp && window.FilesApp.state && window.FilesApp.state.activePath) || ''
  let clicked = null   // the clicked folder: { path, row, edited: the file being edited at that moment }

  const forget = () => {
    if (clicked && clicked.row.isConnected) {
      clicked.row.dataset.selected = 'false'
    }
    clicked = null
  }

  // the folder to open, relative to the app's folder; '' is the app's folder
  const target = () => {
    if (clicked && !clicked.row.isConnected) {
      // the list was redrawn: the folder is still the target if it is still listed
      const row = Array.from(tree.querySelectorAll('.files-app__tree-row'))
        .find((item) => item.dataset.type === 'directory' && item.dataset.path === clicked.row.dataset.path)
      if (row) {
        row.dataset.selected = 'true'
        clicked.row = row
      } else {
        clicked = null
      }
    }
    if (clicked && clicked.edited !== editedFile()) {
      forget()
    }
    if (clicked) {
      return clicked.path
    }
    return editedFile().split('/').filter(Boolean).slice(0, -1).join('/')
  }

  tree.addEventListener('click', (event) => {
    const row = event.target.closest('.files-app__tree-row')
    // the row's own buttons (open, rename, delete, more) are not a selection
    if (!row || event.target.closest('.files-app__tree-actions, .files-app__tree-more')) {
      return
    }
    forget()
    if (row.dataset.type === 'directory') {
      row.dataset.selected = 'true'
      clicked = { path: (row.dataset.path || '').split('/').filter(Boolean).join('/'), row, edited: editedFile() }
    }
  })

  const describe = () => {
    const label = `Open ${target() || 'the app folder'} in File Explorer`
    button.title = label
    button.setAttribute('aria-label', label)
  }
  button.addEventListener('pointerenter', describe)
  button.addEventListener('focus', describe)
  // switching to another open file takes over from a clicked folder right away
  const tabs = document.getElementById('files-app-tabs')
  if (tabs) {
    tabs.addEventListener('click', () => setTimeout(describe, 0))
  }

  button.addEventListener('click', () => {
    if (!root) {
      return
    }
    const folder = target()
    const separator = root.includes('\\') ? '\\' : '/'
    fetch('/openfs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: folder ? `${root.replace(/[\\/]+$/, '')}${separator}${folder.split('/').join(separator)}` : root,
        command: 'open',
      }),
    }).catch(() => {})
  })

  describe()
})()

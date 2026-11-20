// The app's Git page (server/views/git_page.ejs), opened as a tab on the app page.
//
// Repositories on the left, with their status. The selected repository's four
// sections on the right: Changes, History, Fork, Publish. Everything is drawn on
// the page: forms, confirmations and the terminal of a running git script all
// appear in the section itself. Nothing opens as a popup.
//
// The status is checked when the page opens, each time its tab is brought to the
// front, when Refresh is pressed, and around every action. Never on a timer, and
// never by watching files.
//
// One thing at a time. Reading is always possible. Every action (commit,
// discard, checkout, fork, create, publish) goes through act(): the page is
// blocked, the status is read again, and the action only goes ahead if the
// repository still looks the way it did when the button was pressed. The page
// stays blocked until the action is over and the status has been read once more.
(() => {
  const root = document.getElementById('git-page')
  if (!root) {
    return
  }
  const appName = root.dataset.name || ''
  const appCwd = root.dataset.cwd || ''
  const SECTIONS = ['changes', 'history', 'fork', 'publish']

  const state = {
    repos: [],            // from the last check
    checkedAt: 0,
    checking: null,       // the check in flight; resolves to whether the status could be read
    error: '',            // the repositories could not be loaded
    notice: '',           // what became of the last action, when it did not simply succeed
    repoKey: null,        // selected repository
    section: root.dataset.publish === '1' ? 'publish' : 'changes',
    info: new Map(),      // repoKey -> history data (commits, branches, remote, GitHub state)
    views: new Map(),     // repoKey -> its Changes section: { listed, ticked:Set|null, open:index, message, messageEdited, confirmReset: the look the discard was asked for }
    commit: null,         // the History section's open commit: { key, oid, title, changes, open }
    forms: new Map(),     // repoKey -> what was typed into its Fork and Publish forms
    consent: null,        // "Continue without committing", for one publish: { key, seen }
    diffs: new Map(),     // diff address -> its request, kept until the next check
    work: null,           // the action in progress: { title, note, url (a script's terminal), finished }
  }

  // ---------------------------------------------------------------- helpers
  const h = (tag, props, ...children) => {
    const node = document.createElement(tag)
    Object.entries(props || {}).forEach(([key, value]) => {
      if (value === false || value === null || value === undefined) return
      if (key === 'class') node.className = value
      else if (key === 'text') node.textContent = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      else if (key in node) node[key] = value
      else node.setAttribute(key, value)
    })
    children.flat().forEach((child) => {
      if (child === false || child === null || child === undefined) return
      node.append(child.nodeType ? child : document.createTextNode(String(child)))
    })
    return node
  }
  const icon = (name) => h('i', { class: name, 'aria-hidden': 'true' })
  const button = (label, onclick, options = {}) => h('button', {
    type: 'button',
    class: `git-btn${options.primary ? ' git-btn--primary' : ''}${options.danger ? ' git-btn--danger' : ''}`,
    disabled: Boolean(options.disabled),
    title: options.title || null,
    onclick,
  }, options.icon ? icon(options.icon) : null, label)
  const notice = (title, text, ...actions) => h('div', { class: 'git-notice' },
    h('div', { class: 'git-notice-title', text: title }),
    text ? h('div', { class: 'git-notice-text', text }) : null,
    actions.length ? h('div', { class: 'git-notice-actions' }, actions) : null)

  const encodeRepoPath = (value) => String(value || '').split('/').map(encodeURIComponent).join('/')
  const isOid = (value) => typeof value === 'string' && /^[0-9a-f]{7,40}$/i.test(value)
  const isUntracked = (status) => /new|add|untracked/i.test(status || '')
  const shellQuote = (value) => `"${String(value).replace(/(["`$\\])/g, '\\$1')}"`
  // a changed file's identity, a repository's list of them, and how the
  // repository looks: the same list with each file's status
  const keyOf = (change) => change.path || change.file
  const listedOf = (entry) => (Array.isArray(entry.changes) ? entry.changes : []).map(keyOf).join('\n')
  const lookOf = (entry) => (Array.isArray(entry.changes) ? entry.changes : []).map((change) => `${keyOf(change)}\t${change.status}`).join('\n')
  const formOf = (entry) => {
    if (!state.forms.has(entry.repoParam)) state.forms.set(entry.repoParam, {})
    return state.forms.get(entry.repoParam)
  }
  const getJson = async (url) => {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  }
  const repo = () => state.repos.find((entry) => entry.repoParam === state.repoKey) || null
  const hasRemote = (entry) => Boolean(entry && typeof entry.url === 'string' && entry.url.trim())
  const cwdOf = (entry) => {
    const info = entry ? state.info.get(entry.repoParam) : null
    if (info && info.dir) return info.dir
    const source = entry && (entry.git_push_url || entry.git_commit_url)
    if (source) {
      try {
        const cwd = new URL(source, window.location.origin).searchParams.get('cwd')
        if (cwd) return cwd
      } catch (_) {}
    }
    return appCwd
  }
  const scriptUrl = (name, cwd, params = {}) => {
    const query = new URLSearchParams({ cwd, ...params })
    return `/run/scripts/git/${name}.json?${query.toString()}`
  }
  // a script that tells the page when it is done
  const callbackUrl = (name, cwd, params = {}) => `${scriptUrl(name, cwd, params)}&callback_target=parent&callback=$location.href`

  const remoteWebUrl = (remoteUrl) => {
    const raw = typeof remoteUrl === 'string' ? remoteUrl.trim() : ''
    if (!raw) return ''
    if (/^https?:\/\//i.test(raw)) return raw.replace(/\.git$/i, '')
    const ssh = raw.match(/^(?:ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?$/i)
    if (ssh) return `https://${ssh[1]}/${ssh[2]}`
    const scp = raw.match(/^(?:[^@]+@)?([^:/]+):(.+?)(?:\.git)?$/)
    if (scp) return `https://${scp[1]}/${scp[2]}`
    return ''
  }
  const openExternal = (url) => {
    const agent = document.body.getAttribute('data-agent')
    window.open(url, '_blank', agent === 'electron' ? 'browser' : undefined)
  }
  const forkDefaultName = (entry) => {
    const web = remoteWebUrl(entry && entry.url)
    const fromRemote = web.split('/').filter(Boolean).pop()
    if (fromRemote) return fromRemote
    const fromName = String((entry && (entry.name || entry.repoParam)) || '').split('/').filter(Boolean).pop()
    return fromName || appName || 'fork'
  }
  const suggestMessage = (changes) => {
    if (!changes.length) return 'Update files'
    const groups = { Add: [], Update: [], Delete: [], Rename: [] }
    changes.forEach((change) => {
      const status = String(change.status || '').toLowerCase()
      if (status.includes('new') || status.includes('add')) groups.Add.push(change.file)
      else if (status.includes('delete') || status.includes('remove')) groups.Delete.push(change.file)
      else if (status.includes('rename') || status.includes('moved')) groups.Rename.push(change.file)
      else groups.Update.push(change.file)
    })
    return Object.entries(groups)
      .filter(([, files]) => files.length)
      .map(([verb, files]) => (files.length === 1 ? `${verb} ${files[0]}` : `${verb} ${files.length} files`))
      .join(', ')
  }

  // ------------------------------------------------------------------ data
  // A repository's commit draft is its ticks and its typed message. After every
  // read of the status each draft is brought in line with the files, whichever
  // section is showing. A draft carries over while there are files left to
  // commit; once there are none it starts over. Ticks are null until a tick is
  // changed or a message is typed, which means "every file". From then on they
  // are the files that were ticked, so a file that turns up later is never
  // ticked by itself.
  const syncDrafts = () => state.repos.forEach((entry) => {
    const changes = Array.isArray(entry.changes) ? entry.changes : []
    const listed = listedOf(entry)
    const before = state.views.get(entry.repoParam)
    if (before && before.listed === listed) return
    const draft = before && changes.length ? before : null
    const present = new Set(changes.map(keyOf))
    state.views.set(entry.repoParam, {
      listed,
      ticked: draft && draft.ticked ? new Set([...draft.ticked].filter((key) => present.has(key))) : null,
      open: changes.length ? 0 : -1,
      message: draft && draft.messageEdited ? draft.message : '',
      messageEdited: Boolean(draft && draft.messageEdited),
      confirmReset: '',
    })
  })
  const check = () => {
    if (state.checking) return state.checking
    state.checking = (async () => {
      let read = false
      try {
        const data = await getJson(`/info/gitstatus/${encodeURIComponent(appName)}?force=1`)
        let repos = Array.isArray(data.repos) ? data.repos : []
        if (repos.length === 0) {
          // a folder with no repository in it
          repos = [{ name: appName, main: true, repoParam: appName, changeCount: 0, changes: [], url: null, noRepo: true }]
        }
        repos.sort((a, b) => (a.main === b.main ? String(a.name).localeCompare(String(b.name)) : (a.main ? -1 : 1)))
        state.repos = repos
        state.error = ''
        if (!repos.some((entry) => entry.repoParam === state.repoKey)) {
          state.repoKey = repos[0] ? repos[0].repoParam : null
        }
        // a repository that is gone takes everything remembered about it with it,
        // so one that later turns up under the same name starts clean
        const present = new Set(repos.map((entry) => entry.repoParam))
        ;[state.views, state.forms].forEach((map) => [...map.keys()].forEach((key) => present.has(key) || map.delete(key)))
        if (state.consent && !present.has(state.consent.key)) state.consent = null
        if (state.commit && !present.has(state.commit.key)) state.commit = null
        read = true
      } catch (error) {
        try {
          // the scan of every repository failed: the app's own repository on its own, to look at
          const own = await getJson(`/gitcommit/HEAD/${encodeRepoPath(appName)}`)
          const changes = Array.isArray(own.changes) ? own.changes : []
          state.repos = [{ name: appName, main: true, repoParam: appName, changeCount: changes.length, changes, git_commit_url: own.git_commit_url || null, url: null }]
          state.repoKey = appName
          state.error = ''
        } catch (_) {
          // nothing could be read: what was on the page is no longer known to be true, so it goes
          state.repos = []
          state.error = 'Could not load the repositories.'
        }
      }
      syncDrafts()
      state.info.clear()
      state.diffs.clear()
      state.checkedAt = Date.now()
      state.checking = null
      render()
      return read
    })()
    render()
    return state.checking
  }

  // History data for a repository: commits, branches, remote and whether GitHub
  // is connected. Loaded when a section first needs it, null until it arrives,
  // kept until the next check.
  const infoOf = (key) => {
    const known = state.info.get(key)
    if (known) return known.pending ? null : known
    const marker = { pending: true }
    state.info.set(key, marker)
    getJson(`/info/git/HEAD/${encodeRepoPath(key)}`)
      .catch(() => ({ failed: true }))
      .then((data) => {
        // a check since then has thrown this request away
        if (state.info.get(key) === marker) {
          state.info.set(key, data)
          render()
        }
      })
    return null
  }

  // ------------------------------------------------------------ taking action
  // The status has been read again after an action; the page is released.
  const finish = async (problem) => {
    state.work = { title: state.work.title, note: 'Refreshing...' }
    render()
    await check()
    state.work = null
    state.consent = null
    state.notice = problem || ''
    render()
  }
  // The one way to do anything. `perform(entry)` gets the repository as it is
  // now. It returns, or resolves to, the address of a git script, which then
  // runs in Pinokio's terminal view in the section; or to nothing, when it made
  // its request directly. If it throws, nothing more is done and its message is shown.
  const act = async (title, entry, perform) => {
    if (state.work) return
    const key = entry.repoParam
    const seen = lookOf(entry)
    state.work = { title, note: 'Checking...' }
    state.notice = ''
    render()
    // a check already under way began before the button was pressed: it does not count
    await state.checking
    const read = await check()
    const now = state.repos.find((item) => item.repoParam === key)
    if (!read || !now || now.error || now.noRepo) {
      state.work = null
      state.notice = 'The repository could not be checked, so nothing was done.'
    } else if (lookOf(now) !== seen) {
      state.work = null
      state.consent = null
      state.notice = 'The files changed since this was shown, so nothing was done. Look again, then retry.'
    } else {
      state.work = { title, note: 'Working...' }
      render()
      let started
      try {
        started = await perform(now)
      } catch (error) {
        return finish(error.message)
      }
      if (typeof started !== 'string') return finish()
      state.work = { title, url: started, finished: false }
    }
    render()
  }
  // For publish and checkout: the history is read again, and the folder to run
  // in is the one it names. A folder whose repository cannot be read is refused,
  // because git would go on to use whatever repository contains it. Publish
  // also needs the current branch to have a commit; checkout does not, since it
  // is how a branch with none is left.
  const folderOf = async (now, needsCommit) => {
    const info = await getJson(`/info/git/HEAD/${encodeRepoPath(now.repoParam)}`).catch(() => null)
    const hasHead = info && (typeof info.hasHead === 'boolean' ? info.hasHead : Array.isArray(info.log) && info.log.length > 0)
    if (!info || info.gitDirExists === false || (needsCommit && !hasHead)) {
      throw new Error('This repository could not be read, so nothing was done.')
    }
    return info.dir || cwdOf(now)
  }
  window.addEventListener('message', (event) => {
    const data = event.data
    if (!data) return
    if (event.source === window.parent && window.parent !== window) {
      // the app page tells the tab it brings to the front
      if (data.action === 'foreground' && !state.work && Date.now() - state.checkedAt > 2000) {
        check()
      }
      return
    }
    if (!state.work || !state.work.url) return
    if (typeof data.callback === 'string' && data.callback.startsWith('$')) {
      // a script that reports back (commit, checkout) is over
      finish()
    } else if (data.type === 'disconnect') {
      // the others show their output until Close is pressed
      state.work.finished = true
      const footer = root.querySelector('.git-run-status')
      if (footer) footer.textContent = 'Finished.'
    }
  })
  const workPanel = () => (state.work.url
    ? h('div', { class: 'git-run' },
        h('div', { class: 'git-run-header' },
          h('div', { class: 'git-run-title', text: state.work.title }),
          h('div', { class: 'git-run-status', text: state.work.finished ? 'Finished.' : '' }),
          button('Close', () => finish())),
        h('iframe', { class: 'git-run-frame', src: state.work.url, allow: 'fullscreen *' }))
    : h('div', { class: 'git-empty', text: `${state.work.title}: ${state.work.note}` }))

  // ------------------------------------------------------------- file diffs
  const diffLines = (data) => {
    if (data.binary) return h('div', { class: 'git-empty', text: 'Binary file' })
    if (!Array.isArray(data.diff) || data.diff.length === 0) {
      return h('div', { class: 'git-empty', text: 'No changes to display' })
    }
    return h('div', { class: 'git-diff-lines' }, data.diff.map((line) => h('div', {
      class: `git-diff-line${line.type === 'add' ? ' git-diff-line--add' : line.type === 'del' ? ' git-diff-line--del' : ''}`,
    },
      h('span', { class: 'git-diff-num', text: line.lineOld === null || line.lineOld === undefined ? '' : String(line.lineOld) }),
      h('span', { class: 'git-diff-num', text: line.lineNew === null || line.lineNew === undefined ? '' : String(line.lineNew) }),
      h('span', { class: 'git-diff-code', text: line.line }))))
  }
  // The diff of one changed file, with a button that opens the file itself.
  const diffViewer = (change, repoKey) => {
    const body = h('div', { class: 'git-diff-body' }, h('div', { class: 'git-empty', text: 'Loading...' }))
    if (!state.diffs.has(change.diffpath)) {
      state.diffs.set(change.diffpath, getJson(change.diffpath))
    }
    state.diffs.get(change.diffpath)
      .then((data) => body.replaceChildren(diffLines(data)))
      .catch(() => body.replaceChildren(h('div', { class: 'git-empty', text: 'Could not load the diff' })))
    const relative = String(change.file || '').split('/').map(encodeURIComponent).join('/')
    return h('div', { class: 'git-diff' },
      h('div', { class: 'git-diff-header' },
        h('div', { class: 'git-diff-title', text: change.file }),
        button('Open in explorer', () => { fetch(`/api/${encodeRepoPath(repoKey)}/${relative}?fs=view`).catch(() => {}) }, { icon: 'fa-solid fa-folder-open' })),
      body)
  }

  // ---------------------------------------------------------------- Changes
  const changesSection = (entry) => {
    if (entry.noRepo) {
      return h('div', { class: 'git-empty', text: 'This folder is not a Git repository yet.' })
    }
    if (entry.error) {
      return h('div', { class: 'git-error', text: `Could not read this repository's status: ${entry.error}` })
    }
    const changes = Array.isArray(entry.changes) ? entry.changes : []
    const view = state.views.get(entry.repoParam)
    if (changes.length === 0) {
      return h('div', { class: 'git-empty', text: 'No changes. Everything is committed.' })
    }
    const isTicked = (change) => !view.ticked || view.ticked.has(keyOf(change))
    const picked = changes.filter(isTicked)
    if (!view.messageEdited) {
      view.message = suggestMessage(picked)
    }
    const tracked = picked.filter((change) => !isUntracked(change.status)).map(keyOf)
    const untracked = picked.filter((change) => isUntracked(change.status)).map(keyOf)

    const selectAll = h('input', {
      type: 'checkbox',
      checked: picked.length === changes.length,
      onchange: (event) => {
        view.ticked = new Set(event.target.checked ? changes.map(keyOf) : [])
        view.confirmReset = ''
        render()
      },
    })
    selectAll.indeterminate = picked.length > 0 && picked.length < changes.length

    const files = h('div', { class: 'git-files' },
      h('label', { class: 'git-file git-file--all' }, selectAll, h('span', { class: 'git-file-name', text: 'Select all' })),
      changes.map((change, index) => h('div', {
        class: `git-file${view.open === index ? ' git-file--open' : ''}`,
        onclick: () => { view.open = index; render() },
      },
        h('input', {
          type: 'checkbox',
          checked: isTicked(change),
          onclick: (event) => event.stopPropagation(),
          onchange: (event) => {
            view.ticked = new Set(picked.map(keyOf))
            if (event.target.checked) view.ticked.add(keyOf(change))
            else view.ticked.delete(keyOf(change))
            view.confirmReset = ''
            view.open = index
            render()
          },
        }),
        h('span', { class: 'git-file-name', text: change.file, title: change.file }),
        h('span', { class: 'git-file-status', text: change.status }))),
      h('div', { class: 'git-files-actions' },
        view.confirmReset && view.confirmReset === lookOf(entry)
          ? h('div', { class: 'git-confirm' },
              h('div', { class: 'git-confirm-text', text: `Discard the changes in ${picked.length} file${picked.length === 1 ? '' : 's'}? This cannot be undone.` }),
              button('Discard', () => {
                view.confirmReset = ''
                act(`Discarding ${picked.length} file${picked.length === 1 ? '' : 's'}`, entry, async (now) => {
                  const response = await fetch('/terminals/git/reset-files', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({ cwd: cwdOf(now), tracked_paths: tracked, untracked_paths: untracked }),
                  })
                  const payload = await response.json().catch(() => null)
                  if (!response.ok || !payload || payload.ok !== true) {
                    throw new Error(payload && payload.error ? payload.error : 'Failed to reset selected files.')
                  }
                })
              }, { danger: true }),
              button('Cancel', () => { view.confirmReset = ''; render() }))
          : button(`Reset selected (${picked.length})`, () => { view.confirmReset = lookOf(entry); render() }, {
              icon: 'fa-solid fa-arrow-rotate-left',
              disabled: picked.length === 0,
            })))

    const messageInput = h('input', {
      type: 'text',
      class: 'git-input',
      id: 'git-commit-message',
      value: view.message,
      placeholder: 'Commit message',
      'aria-label': 'Commit message',
      oninput: (event) => {
        view.message = event.target.value
        view.messageEdited = true
        view.ticked = new Set(picked.map(keyOf))
      },
    })
    const commit = () => act(`Committing ${picked.length} file${picked.length === 1 ? '' : 's'}`, entry, (now) => {
      const params = { message: view.message.trim() || suggestMessage(picked) }
      if (tracked.length) params.paths = tracked.map(shellQuote).join(' ')
      if (untracked.length) params.untracked_paths = untracked.map(shellQuote).join(' ')
      // the message is used up
      view.message = ''
      view.messageEdited = false
      return callbackUrl('commit_files', cwdOf(now), params)
    })
    return h('div', { class: 'git-changes' },
      h('div', { class: 'git-split' },
        files,
        view.open >= 0 && changes[view.open] ? diffViewer(changes[view.open], entry.repoParam) : h('div', { class: 'git-empty', text: 'Select a file to view its changes' })),
      h('div', { class: 'git-commit-bar' },
        messageInput,
        button('Commit', commit, { primary: true, disabled: picked.length === 0, title: picked.length === 0 ? 'Select at least one file' : null })))
  }

  // ---------------------------------------------------------------- History
  const commitView = (entry) => {
    const view = state.commit
    const checkout = () => act(`Checking out ${view.oid.slice(0, 7)}`, entry, async (now) => {
      const cwd = await folderOf(now, false)
      state.commit = null
      return callbackUrl('checkout', cwd, { commit: view.oid })
    })
    return h('div', { class: 'git-commit' },
      h('div', { class: 'git-commit-header' },
        button('History', () => { state.commit = null; render() }, { icon: 'fa-solid fa-arrow-left' }),
        h('div', { class: 'git-commit-title', text: view.title, title: view.title }),
        h('code', { class: 'git-oid', text: view.oid.slice(0, 7) }),
        button('Check out this commit', checkout, { icon: 'fa-solid fa-clock-rotate-left' })),
      !view.changes
        ? h('div', { class: 'git-empty', text: view.failed ? 'Could not load this commit' : 'Loading...' })
        : view.changes.length === 0
          ? h('div', { class: 'git-empty', text: 'No file changes in this commit' })
          : h('div', { class: 'git-split' },
              h('div', { class: 'git-files' }, view.changes.map((change, index) => h('div', {
                class: `git-file${view.open === index ? ' git-file--open' : ''}`,
                onclick: () => { view.open = index; render() },
              },
                h('span', { class: 'git-file-name', text: change.file, title: change.file }),
                h('span', { class: 'git-file-status', text: change.status })))),
              diffViewer(view.changes[view.open], entry.repoParam)))
  }
  const openCommit = (entry, item) => {
    const view = { key: entry.repoParam, oid: item.oid, title: String(item.commit.message || '').split('\n')[0], changes: null, open: 0 }
    state.commit = view
    render()
    getJson(item.info)
      .then((data) => { view.changes = Array.isArray(data.changes) ? data.changes : [] })
      .catch(() => { view.failed = true })
      .then(() => { if (state.commit === view) render() })
  }
  const historySection = (entry) => {
    if (state.commit && state.commit.key === entry.repoParam) return commitView(entry)
    const info = infoOf(entry.repoParam)
    if (!info) return h('div', { class: 'git-empty', text: 'Loading history...' })
    if (info.failed) return h('div', { class: 'git-empty', text: 'Could not load the history' })
    const commits = Array.isArray(info.log) ? info.log : []
    const branches = (Array.isArray(info.branches) ? info.branches : [])
      .map((item) => item && item.branch)
      .filter((name) => typeof name === 'string' && name && !isOid(name))
    const current = typeof info.branch === 'string' && !isOid(info.branch) && info.branch !== 'HEAD' ? info.branch : null
    const checkout = (target) => act(`Checking out ${target}`, entry, async (now) => callbackUrl('checkout', await folderOf(now, false), { commit: target }))
    const newest = current || ['main', 'master', 'develop', 'dev'].find((name) => branches.includes(name)) || branches[0] || null
    const select = branches.length
      ? h('select', { class: 'git-input git-input--select', 'aria-label': 'Switch branch', title: 'Switch branch', onchange: (event) => checkout(event.target.value) },
          branches.includes(current) ? null : h('option', { value: '', selected: true, disabled: true, text: 'Switch branch...' }),
          branches.map((name) => h('option', { value: name, selected: name === current, text: name })))
      : null
    const web = remoteWebUrl(info.remote)
    const last = commits[0]
    const summary = [`${commits.length} commit${commits.length === 1 ? '' : 's'}`]
    if (last && window.timeago) summary.push(`Updated ${timeago.format(new Date(last.commit.author.timestamp * 1000))}`)
    return h('div', { class: 'git-history' },
      h('div', { class: 'git-history-bar' },
        h('div', { class: 'git-history-summary' },
          h('span', { text: summary.join(' · ') }),
          web ? h('a', { class: 'git-link', href: web, text: web.replace(/^https?:\/\//, ''), onclick: (event) => { event.preventDefault(); openExternal(web) } }) : null),
        h('div', { class: 'git-history-viewing', text: `Currently viewing ${current || info.ref || 'HEAD'}` }),
        button('Return to newest commit', () => checkout(newest), { icon: 'fa-solid fa-arrow-rotate-left', disabled: !newest }),
        select),
      commits.length === 0
        ? h('div', { class: 'git-empty', text: info.logError ? 'No commits yet' : 'No commits' })
        : h('div', { class: 'git-commits' }, commits.map((item) => h('button', {
            type: 'button',
            class: 'git-commit-row',
            title: String(item.commit.message || '').trim(),
            onclick: () => openCommit(entry, item),
          },
            h('div', { class: 'git-commit-message', text: String(item.commit.message || '').split('\n')[0] }),
            h('div', { class: 'git-commit-meta' },
              h('span', { text: item.commit.author.name }),
              window.timeago ? h('span', { text: timeago.format(new Date(item.commit.author.timestamp * 1000)) }) : null,
              h('code', { class: 'git-oid', text: item.oid.slice(0, 7) }))))))
  }

  // ------------------------------------------------------- Fork and Publish
  const loginNotice = (purpose) => notice(
    'Log in to GitHub',
    `Connect your GitHub account to ${purpose}.`,
    button('Log in', () => { window.parent.location.href = '/github' }, { primary: true, icon: 'fa-brands fa-github' }))

  // whether GitHub is connected could not be found out
  const unknownNotice = (entry) => notice('Unable to check repository state', 'The request for it failed.',
    button('Try again', () => { state.info.delete(entry.repoParam); render() }, { primary: true }))

  const forkSection = (entry) => {
    const info = infoOf(entry.repoParam)
    if (!info) return h('div', { class: 'git-empty', text: 'Loading...' })
    if (info.failed) return unknownNotice(entry)
    if (!info.connected) return loginNotice('fork this repository')
    if (!hasRemote(entry)) {
      return notice('Remote required', 'This repository does not have a remote configured, so it cannot be forked.')
    }
    const form = formOf(entry)
    const name = h('input', { type: 'text', class: 'git-input', id: 'git-fork-name', value: typeof form.forkName === 'string' ? form.forkName : forkDefaultName(entry), oninput: (event) => { form.forkName = event.target.value } })
    const org = h('input', { type: 'text', class: 'git-input', id: 'git-fork-org', value: form.org || '', placeholder: 'Organization name', 'aria-label': 'Organization name', oninput: (event) => { form.org = event.target.value } })
    const orgRow = h('div', { class: 'git-field', hidden: !form.toOrg }, org)
    const toOrg = h('input', { type: 'checkbox', checked: Boolean(form.toOrg), onchange: (event) => { form.toOrg = event.target.checked; orgRow.hidden = !form.toOrg; if (form.toOrg) org.focus() } })
    const error = h('div', { class: 'git-error', hidden: true })
    const submit = () => {
      const forkName = name.value.trim()
      const orgName = toOrg.checked ? org.value.trim() : ''
      if (!forkName || (toOrg.checked && !orgName)) {
        error.textContent = !forkName ? 'Enter a repository name for the fork' : 'Enter the organization name or uncheck the option'
        error.hidden = false
        return
      }
      const params = { name: forkName, ts: Date.now() }
      if (orgName) params.org = orgName
      act(`Forking ${entry.name} as ${forkName}`, entry, (now) => scriptUrl('fork', cwdOf(now), params))
    }
    return h('div', { class: 'git-form' },
      h('div', { class: 'git-form-title', text: 'Fork repository' }),
      h('div', { class: 'git-form-remote', text: entry.url }),
      h('label', { class: 'git-label', for: 'git-fork-name', text: 'Fork name' }),
      h('div', { class: 'git-field' }, name),
      h('label', { class: 'git-check' }, toOrg, 'Fork into organization'),
      orgRow,
      error,
      h('div', { class: 'git-form-actions' }, button('Fork on GitHub', submit, { primary: true, icon: 'fa-brands fa-github' })))
  }

  const publishSection = (entry) => {
    const info = infoOf(entry.repoParam)
    if (!info) return h('div', { class: 'git-empty', text: 'Loading...' })
    if (info.failed) return unknownNotice(entry)
    // nothing is offered for publishing until the files have been checked as they are now
    if (state.checking) return h('div', { class: 'git-empty', text: 'Checking for changes...' })
    if (!info.connected) return loginNotice('publish this workspace')
    if (entry.noRepo || info.gitDirExists === false) {
      return notice(`${entry.name} isn't a Git repository yet`, 'Initialize git in this folder and save a version before publishing.')
    }
    const review = button('Review files', () => { state.section = 'changes'; render() }, { primary: true })
    const hasHead = typeof info.hasHead === 'boolean' ? info.hasHead : (Array.isArray(info.log) && info.log.length > 0)
    if (!hasHead) {
      return notice(`Create your first commit for ${entry.name}`, 'Save a version on the main branch before publishing to GitHub.', review)
    }
    const count = Number(entry.changeCount) || 0
    // "Continue without committing" holds for one publish, of the files exactly as they were when it was pressed
    const consented = state.consent && state.consent.key === entry.repoParam && state.consent.seen === lookOf(entry)
    if (count > 0 && !consented) {
      return notice(
        `${count} uncommitted change${count === 1 ? '' : 's'}`,
        'Commit them first if you want them included in what you publish.',
        button('Review and commit', () => { state.section = 'changes'; render() }, { primary: true }),
        button('Continue without committing', () => { state.consent = { key: entry.repoParam, seen: lookOf(entry) }; render() }))
    }
    if (!hasRemote(entry)) {
      const form = formOf(entry)
      const name = h('input', { type: 'text', class: 'git-input', id: 'git-create-name', value: form.createName || '', placeholder: 'Enter repository name', oninput: (event) => { form.createName = event.target.value } })
      const isPrivate = h('input', { type: 'checkbox', checked: Boolean(form.isPrivate), onchange: (event) => { form.isPrivate = event.target.checked } })
      const error = h('div', { class: 'git-error', hidden: true, text: 'Repository name is required' })
      const submit = () => {
        const repoName = name.value.trim()
        if (!repoName) {
          error.hidden = false
          return
        }
        const visibility = isPrivate.checked ? 'private' : 'public'
        act(`Creating ${repoName} on GitHub`, entry, (now) => scriptUrl('create', cwdOf(now), { name: repoName, visibility }))
      }
      return h('div', { class: 'git-form' },
        h('div', { class: 'git-form-title', text: 'Create a GitHub repository' }),
        h('div', { class: 'git-form-remote', text: `${entry.name} has no remote yet. Create one on GitHub to publish it.` }),
        h('label', { class: 'git-label', for: 'git-create-name', text: 'Repository name' }),
        h('div', { class: 'git-field' }, name),
        h('label', { class: 'git-check' }, isPrivate, 'Private repository'),
        error,
        h('div', { class: 'git-form-actions' }, button('Create on GitHub', submit, { primary: true, icon: 'fa-brands fa-github' })))
    }
    const web = remoteWebUrl(entry.url)
    return h('div', { class: 'git-form' },
      h('div', { class: 'git-form-title', text: 'Publish to GitHub' }),
      h('div', { class: 'git-form-remote', text: entry.url }),
      h('div', { class: 'git-notice-text', text: 'Pushes your committed changes to this remote.' }),
      h('div', { class: 'git-form-actions' },
        button('Publish', () => act(`Publishing ${entry.name}`, entry, async (now) => scriptUrl('push', await folderOf(now, true), { ts: Date.now() })), { primary: true, icon: 'fa-brands fa-github' }),
        web ? button('View on GitHub', () => openExternal(web)) : null))
  }

  // ----------------------------------------------------------------- render
  const sectionBody = (entry) => {
    if (state.work) return workPanel()
    if (state.section === 'history') return historySection(entry)
    if (state.section === 'fork') return forkSection(entry)
    if (state.section === 'publish') return publishSection(entry)
    return changesSection(entry)
  }
  const render = () => {
    // a running script's terminal is left alone: drawing it again would start the script again
    if (state.work && state.work.url && root.querySelector('.git-run-frame')) return
    // the field being typed in keeps the focus and the cursor across a redraw (its text is in the state)
    const active = document.activeElement
    const typing = active && root.contains(active) && active.id && active.type === 'text'
      ? { id: active.id, start: active.selectionStart, end: active.selectionEnd }
      : null
    const entry = repo()
    const checked = state.checking
      ? 'Checking...'
      : state.checkedAt
        ? `Checked at ${new Date(state.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
        : ''
    const side = h('aside', { class: 'git-side' },
      h('div', { class: 'git-side-top' },
        h('div', { class: 'git-checked', text: checked }),
        h('button', { type: 'button', class: 'git-btn git-btn--icon', title: 'Refresh', 'aria-label': 'Refresh', disabled: Boolean(state.checking || state.work), onclick: () => { state.notice = ''; check() } }, icon('fa-solid fa-rotate'))),
      state.repos.map((item) => {
        const count = Number(item.changeCount) || 0
        return h('button', {
          type: 'button',
          class: `git-repo${item.repoParam === state.repoKey ? ' git-repo--selected' : ''}`,
          onclick: () => {
            if (state.work) return
            state.repoKey = item.repoParam
            state.commit = null
            state.notice = ''
            render()
          },
        },
          h('div', { class: 'git-repo-name', text: item.name, title: item.name }),
          h('div', {
            class: `git-repo-status ${count > 0 || item.error || item.noRepo ? 'git-repo-status--dirty' : 'git-repo-status--clean'}`,
            text: item.noRepo ? 'Not a repository' : item.error ? 'Could not check' : count > 0 ? `${count} change${count === 1 ? '' : 's'}` : 'Clean',
          }))
      }))
    let main
    if (!entry) {
      main = h('div', { class: 'git-empty', text: state.error || (state.checking ? 'Checking repositories...' : 'No Git repositories detected') })
    } else {
      const web = remoteWebUrl(entry.url)
      main = h('div', { class: 'git-main-inner' },
        h('div', { class: 'git-main-header' },
          h('div', { class: 'git-main-title', text: entry.name }),
          web
            ? h('a', { class: 'git-link', href: web, text: web.replace(/^https?:\/\//, ''), onclick: (event) => { event.preventDefault(); openExternal(web) } })
            : h('span', { class: 'git-main-remote', text: entry.url || 'No remote' })),
        h('div', { class: 'git-tabs', role: 'tablist' }, SECTIONS.map((name) => h('button', {
          type: 'button',
          role: 'tab',
          class: `git-tab${state.section === name ? ' git-tab--selected' : ''}`,
          'aria-selected': state.section === name ? 'true' : 'false',
          disabled: Boolean(state.work),
          text: name.charAt(0).toUpperCase() + name.slice(1),
          onclick: () => {
            state.section = name
            state.commit = null
            state.notice = ''
            state.consent = null
            if (name === 'publish') {
              // what gets published depends on the files as they are now
              check()
            } else {
              render()
            }
          },
        }))),
        h('div', { class: 'git-section' },
          state.notice || state.error ? h('div', { class: 'git-error', text: state.notice || state.error }) : null,
          sectionBody(entry)))
    }
    root.replaceChildren(side, h('main', { class: 'git-main' }, main))
    const again = typing && document.getElementById(typing.id)
    if (again) {
      again.focus()
      try { again.setSelectionRange(typing.start, typing.end) } catch (_) {}
    }
  }

  check()
})()

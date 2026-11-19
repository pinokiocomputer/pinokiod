// Agent bar: the files a session made, shown in that session's own window.
// Loaded before agent-bar-panel.js, which calls attach() for every window it builds.
//
// - An agent is told an output folder in its request and puts what it makes
//   there. This file lists that folder (GET /pinokio/session-files) and nothing
//   else, so it works the same on this computer and on another device.
// - Once the session has a file, the window's header gets a switch: Terminal and
//   Files, with the number of files. With no files there is no switch and the
//   window is as it was. A shell, and a session that keeps no folder, never has one.
// - Files is laid over the terminal, which keeps its size and keeps running.
//   Folders open in place, with the path above to go back up. A file opens in
//   place: pictures, video, sound, text and markdown are shown; anything else
//   says it cannot be shown. Every file has Save, which saves that one file to
//   the device you are on.
// - Markdown is shown as a page. Its pictures are the session's own files, and a
//   link to another file of the session opens that file here.
// - A file that arrives while you are on the terminal raises the number and
//   shows a dot until you look. Files is where you left it when you come back.
(function (window, document) {
  'use strict';
  if (window.PinokioAgentBarFiles) return;

  const BASE = '/pinokio/session-files';
  const ID = /^\d{8}-\d{6}-[a-f0-9]{8}$/;
  const REFRESH_MS = 5000;
  // text larger than this is saved, not shown
  const MAX_TEXT_BYTES = 512 * 1024;
  // a picture larger than this has an icon in the list, not itself
  const MAX_THUMB_BYTES = 8 * 1024 * 1024;
  const KINDS = [
    ['image', /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i],
    ['video', /\.(mp4|webm|mov|m4v)$/i],
    ['audio', /\.(wav|mp3|flac|ogg|oga|m4a|aac|opus)$/i],
    ['markdown', /\.(md|markdown)$/i],
    ['text', /\.(txt|json|jsonl|csv|tsv|log|ya?ml|toml|ini|xml|html?|css|js|mjs|ts|py|sh|srt|vtt)$/i],
  ];
  const ICONS = {
    image: 'fa-regular fa-image', video: 'fa-solid fa-film', audio: 'fa-solid fa-music',
    markdown: 'fa-regular fa-file-lines', text: 'fa-regular fa-file-lines', other: 'fa-regular fa-file',
  };
  const kindOf = (name) => (KINDS.find(([, pattern]) => pattern.test(name)) || ['other'])[0];
  const nameOf = (filePath) => filePath.split('/').pop();
  const sizeText = (bytes) => {
    if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  };
  const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });

  // The session a window shows, as the two things its files are found by: the
  // folder it started in and its id (both are in the window's key).
  function sessionOf(win) {
    const session = win.session;
    if (!session || session.kind !== 'agent') return null;
    const parts = String(session.key || '').split('|');
    if (parts.length < 3) return null;
    const id = parts[parts.length - 1];
    const cwd = parts.slice(1, -1).join('|');
    return ID.test(id) && cwd ? { cwd, id } : null;
  }
  function addressOf(kind, who, filePath, download) {
    const query = new URLSearchParams({ cwd: who.cwd, session: who.id });
    if (download) query.set('download', '1');
    const tail = filePath ? `/${kind}/${filePath.split('/').map(encodeURIComponent).join('/')}` : '';
    return `${BASE}${tail}?${query.toString()}`;
  }

  function attach(win) {
    const H = window.PinokioAgentBar && window.PinokioAgentBar.helpers;
    if (!H || !win || !win.element || !win.part || win.files) return;
    const { el, faIcon } = H;
    const state = { pane: 'terminal', dir: '', file: '', files: [], more: false, seen: -1, shown: '' };
    win.files = state;
    let who = null;
    let asked = 0;

    // ---- the switch in the header ----
    const views = el('div', 'agent-files__views');
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'View');
    views.hidden = true;
    const viewButton = (label, iconClass, pane) => {
      const button = el('button', 'agent-files__view');
      button.type = 'button';
      button.title = label;
      button.append(faIcon(iconClass), el('span', 'agent-files__word', label));
      button.addEventListener('click', () => setPane(pane));
      views.appendChild(button);
      return button;
    };
    const terminalButton = viewButton('Terminal', 'fa-solid fa-terminal', 'terminal');
    const filesButton = viewButton('Files', 'fa-regular fa-folder', 'files');
    const count = el('span', 'agent-files__count');
    const dot = el('span', 'agent-files__new');
    dot.title = 'New since you last looked';
    dot.hidden = true;
    filesButton.append(count, dot);
    win.part.open.before(views);

    // ---- the view, over the terminal ----
    const view = el('div', 'agent-files');
    view.hidden = true;
    const crumbs = el('div', 'agent-files__crumbs');
    const body = el('div', 'agent-files__body');
    view.append(crumbs, body);
    win.part.frame.after(view);
    const place = () => { view.style.top = `${win.part.frame.offsetTop}px`; };

    const fileAt = (filePath) => state.files.find((file) => file.path === filePath) || null;
    // what is directly inside a folder: its folders (with how many files each
    // holds), then its files
    function inside(dir) {
      const prefix = dir ? `${dir}/` : '';
      const folders = new Map();
      const own = [];
      state.files.forEach((file) => {
        if (!file.path.startsWith(prefix)) return;
        const rest = file.path.slice(prefix.length);
        const cut = rest.indexOf('/');
        if (cut < 0) own.push(file);
        else folders.set(rest.slice(0, cut), (folders.get(rest.slice(0, cut)) || 0) + 1);
      });
      own.sort((a, b) => byName(nameOf(a.path), nameOf(b.path)));
      return { folders: Array.from(folders.entries()).sort((a, b) => byName(a[0], b[0])), own };
    }

    function saveLink(file, className, withWord) {
      const link = el('a', className);
      const name = nameOf(file.path);
      link.href = addressOf('file', who, file.path, true);
      link.setAttribute('download', name);
      link.title = `Save ${name} to this device`;
      link.setAttribute('aria-label', `Save ${name}`);
      link.appendChild(faIcon('fa-solid fa-download'));
      if (withWord) link.appendChild(el('span', '', 'Save'));
      return link;
    }

    function drawCrumbs(file) {
      crumbs.textContent = '';
      const parts = state.dir ? state.dir.split('/') : [];
      const crumb = (label, dir, current) => {
        const button = el('button', 'agent-files__crumb', label);
        button.type = 'button';
        if (current) button.setAttribute('aria-current', 'true');
        else button.addEventListener('click', () => go({ dir, file: '' }));
        crumbs.appendChild(button);
      };
      const slash = () => crumbs.appendChild(el('span', 'agent-files__slash', '/'));
      crumb('Files', '', parts.length === 0 && !file);
      parts.forEach((part, index) => {
        slash();
        crumb(part, parts.slice(0, index + 1).join('/'), index === parts.length - 1 && !file);
      });
      if (file) {
        slash();
        crumb(nameOf(file.path), '', true);
        crumbs.append(el('span', 'agent-files__grow'), saveLink(file, 'agent-files__save', true));
      }
      // the end of the path is what you are looking at: keep it in sight
      crumbs.scrollLeft = crumbs.scrollWidth;
    }

    function drawListing() {
      body.className = 'agent-files__body agent-files__list';
      body.textContent = '';
      const { folders, own } = inside(state.dir);
      folders.forEach(([name, total]) => {
        const row = el('div', 'agent-files__row');
        const open = el('button', 'agent-files__open');
        open.type = 'button';
        const icon = el('span', 'agent-files__icon agent-files__icon--folder');
        icon.appendChild(faIcon('fa-solid fa-folder'));
        const text = el('span', 'agent-files__text');
        text.append(el('span', 'agent-files__name', name), el('span', 'agent-files__meta', `${total} file${total === 1 ? '' : 's'}`));
        open.append(icon, text);
        open.addEventListener('click', () => go({ dir: state.dir ? `${state.dir}/${name}` : name, file: '' }));
        const arrow = el('span', 'agent-files__go');
        arrow.appendChild(faIcon('fa-solid fa-chevron-right'));
        row.append(open, arrow);
        body.appendChild(row);
      });
      own.forEach((file) => {
        const name = nameOf(file.path);
        const kind = kindOf(name);
        const row = el('div', 'agent-files__row');
        const open = el('button', 'agent-files__open');
        open.type = 'button';
        open.title = name;
        const icon = el('span', 'agent-files__icon');
        if (kind === 'image' && file.size <= MAX_THUMB_BYTES) {
          const img = document.createElement('img');
          img.alt = '';
          img.loading = 'lazy';
          img.decoding = 'async';
          img.src = addressOf('file', who, file.path);
          img.addEventListener('error', () => { icon.textContent = ''; icon.appendChild(faIcon(ICONS.image)); });
          icon.appendChild(img);
        } else {
          icon.appendChild(faIcon(ICONS[kind]));
        }
        const text = el('span', 'agent-files__text');
        text.append(el('span', 'agent-files__name', name), el('span', 'agent-files__meta', sizeText(file.size)));
        open.append(icon, text);
        open.addEventListener('click', () => go({ file: file.path }));
        row.append(open, saveLink(file, 'agent-files__rowsave', false));
        body.appendChild(row);
      });
      if (state.more && !state.dir) body.appendChild(el('div', 'agent-files__note', 'There are more files than can be listed here.'));
    }

    const cannotShow = (file, why) => {
      body.className = 'agent-files__body agent-files__none';
      body.textContent = '';
      body.append(
        el('strong', '', nameOf(file.path)),
        el('span', '', `${sizeText(file.size)} · ${why}`),
        el('span', '', 'Save it to open it on this device.'),
      );
    };
    // text and markdown are read, and may have been left for another file by then
    const still = (file) => state.pane === 'files' && state.file === file.path;

    function drawPreview(file) {
      const name = nameOf(file.path);
      const kind = kindOf(name);
      const address = addressOf('file', who, file.path);
      body.textContent = '';
      if (kind === 'image') {
        body.className = 'agent-files__body agent-files__picture';
        const img = document.createElement('img');
        img.alt = name;
        img.src = address;
        img.addEventListener('error', () => cannotShow(file, 'This picture could not be shown.'));
        body.appendChild(img);
        return;
      }
      if (kind === 'video' || kind === 'audio') {
        body.className = `agent-files__body agent-files__media agent-files__media--${kind}`;
        const media = document.createElement(kind);
        media.controls = true;
        media.preload = 'metadata';
        if (kind === 'video') media.setAttribute('playsinline', '');
        media.src = address;
        body.appendChild(media);
        return;
      }
      if (kind === 'markdown') {
        body.className = 'agent-files__body agent-files__page';
        fetch(addressOf('markdown', who, file.path))
          .then((response) => response.json().catch(() => null).then((payload) => ({ response, payload })))
          .then(({ response, payload }) => {
            if (!still(file)) return;
            if (!response.ok || !payload || !payload.ok) {
              cannotShow(file, response.status === 413 ? 'This file is too large to show.' : 'This file could not be shown.');
              return;
            }
            const page = el('div', 'agent-files__md');
            // made by Pinokio from the file: no HTML of the file's own is in it
            page.innerHTML = payload.html;
            body.appendChild(page);
          })
          .catch(() => { if (still(file)) cannotShow(file, 'This file could not be shown.'); });
        return;
      }
      if (kind === 'text' && file.size <= MAX_TEXT_BYTES) {
        body.className = 'agent-files__body agent-files__plain';
        fetch(address)
          .then((response) => (response.ok ? response.text() : Promise.reject(new Error('unreadable'))))
          .then((text) => {
            if (!still(file)) return;
            const pre = document.createElement('pre');
            pre.textContent = text;
            body.appendChild(pre);
          })
          .catch(() => { if (still(file)) cannotShow(file, 'This file could not be shown.'); });
        return;
      }
      cannotShow(file, kind === 'text' ? 'This file is too large to show.' : "This kind of file can't be shown here.");
    }
    // a link in a markdown page to another file of this session opens it here
    body.addEventListener('click', (event) => {
      const link = event.target && event.target.closest ? event.target.closest('a[data-session-file]') : null;
      if (!link) return;
      event.preventDefault();
      const target = fileAt(link.getAttribute('data-session-file'));
      if (target) go({ file: target.path, dir: target.path.split('/').slice(0, -1).join('/') });
    });

    function drawView() {
      if (state.pane !== 'files') return;
      place();
      // what was open may be gone: a file falls back to its folder, a folder to
      // the nearest one that is still there
      let file = state.file ? fileAt(state.file) : null;
      if (state.file && !file) state.file = '';
      while (state.dir && !state.files.some((item) => item.path.startsWith(`${state.dir}/`))) {
        state.dir = state.dir.split('/').slice(0, -1).join('/');
      }
      file = state.file ? fileAt(state.file) : null;
      // a file on screen is left alone while it is still the same file: a look
      // at the folder every few seconds must not restart a video
      const shown = file ? `file:${file.path}:${file.size}:${file.modified}` : `dir:${state.dir}:${state.more}:${JSON.stringify(inside(state.dir))}`;
      if (shown === state.shown) return;
      state.shown = shown;
      drawCrumbs(file);
      if (file) drawPreview(file);
      else drawListing();
      body.scrollTop = 0;
    }

    function drawSwitch() {
      const total = state.files.length;
      if (total === 0) state.pane = 'terminal';
      if (state.pane === 'files' || state.seen < 0 || state.seen > total) state.seen = total;
      views.hidden = total === 0;
      // with the switch in a narrow header, Stop is its icon (see the styles)
      win.element.dataset.files = String(total > 0);
      count.textContent = String(total);
      filesButton.title = `Files this session made (${total})`;
      filesButton.setAttribute('aria-label', `Files, ${total}`);
      dot.hidden = !(state.pane === 'terminal' && total > state.seen);
      terminalButton.setAttribute('aria-pressed', String(state.pane === 'terminal'));
      filesButton.setAttribute('aria-pressed', String(state.pane === 'files'));
      view.hidden = state.pane !== 'files';
      win.element.dataset.view = state.pane;
      if (view.hidden) {
        // nothing keeps playing behind the terminal
        state.shown = '';
        body.textContent = '';
      }
    }
    function draw() {
      drawSwitch();
      drawView();
    }
    function go(patch) {
      Object.assign(state, patch);
      draw();
    }
    function setPane(pane) {
      if (pane === 'files') {
        // the terminal lets go of the keyboard
        try {
          const inner = win.part.frame.contentDocument;
          if (inner && inner.activeElement && inner.activeElement.blur) inner.activeElement.blur();
        } catch (_) {}
      }
      go({ pane });
    }

    // ---- reading the folder ----
    function look() {
      const next = sessionOf(win);
      if (!next) {
        who = null;
        if (state.files.length) {
          state.files = [];
          draw();
        }
        return Promise.resolve();
      }
      who = next;
      const mine = asked += 1;
      return fetch(addressOf('', who, ''))
        .then((response) => (response.ok ? response.json() : null))
        .then((payload) => {
          // a slower, earlier answer never replaces a later one
          if (mine !== asked || !payload || !payload.ok || !Array.isArray(payload.files)) return;
          state.files = payload.files.filter((file) => file && typeof file.path === 'string');
          state.more = payload.more === true;
          draw();
        })
        .catch(() => {});
    }
    const onScreen = () => win.element.dataset.open === 'true' && !document.hidden;
    const timer = window.setInterval(() => {
      if (!win.element.isConnected) {
        window.clearInterval(timer);
        return;
      }
      if (onScreen()) look();
    }, REFRESH_MS);
    // at once when the window comes on screen, not at the next look
    if (typeof window.MutationObserver === 'function') {
      new window.MutationObserver(() => { if (onScreen()) look(); })
        .observe(win.element, { attributes: true, attributeFilter: ['data-open'] });
    }
    if (typeof window.ResizeObserver === 'function') new window.ResizeObserver(place).observe(win.element);
    win.files.look = look;
  }

  window.PinokioAgentBarFiles = { attach };
})(window, document);

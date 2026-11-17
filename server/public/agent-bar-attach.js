// Agent bar: attaching files to what you send. On pages with the main sidebar
// (Ask, Create app, Create plugin) and on app pages ("Ask Pinokio about <app>").
//
// - Three ways in: the paperclip (shown only while you are in the bar), dropping
//   a file on the top bar, and pasting a file or a screenshot into the prompt.
//   Pasted text stays text.
// - What is attached shows as chips in the bar's own box, under the prompt.
// - Download takes a Git URL, not a prompt: nothing can be attached there.
// - Send: agent-bar.js asks PinokioAgentBar.attachments.token(). This file
//   uploads the files the same way the dialog does (POST /create-upload) and
//   returns the upload token, which Pinokio then copies into the new folder.
//   Nothing is uploaded before Send.
// - Send on an app page: there is no new folder, the agent works in the app's
//   own. agent-bar-app.js asks PinokioAgentBar.attachments.paths(appId). This
//   file uploads the files with the request Pinokio already has for giving an
//   app files (POST /apps/<id>/upload), which puts them in the app's
//   .pinokio-temp/uploads folder (kept out of the app's git history), and
//   returns where each one is, so the prompt can name them.
(function (window, document) {
  'use strict';
  if (window.PinokioAgentBarAttach) return;
  window.PinokioAgentBarAttach = true;

  let bar = null;
  let H = null;
  const files = []; // { file, name, url }
  let root = null;
  let field = null;
  let input = null;
  let holders = []; // what can hold the bar: the top bar, and on a phone's app page the strip
  let clip = null;
  let row = null;
  let picker = null;
  let dragDepth = 0;

  const isBusy = () => root.dataset.busy === 'true';
  // Download has no prompt and no agent; a bar that is not on screen takes nothing.
  const blocked = () => root.dataset.item === 'download' || isBusy()
    || field.getBoundingClientRect().width === 0;
  const shown = () => files.length > 0 && root.dataset.item !== 'download';

  // the same file twice is one file (same rule as the dialog)
  const fileKey = (file) => `${file.name || ''}:${file.size || 0}:${file.lastModified || 0}`;

  // Two different files with the same name would overwrite each other in the folder.
  function freeName(name) {
    const taken = new Set(files.map((entry) => entry.name));
    if (!taken.has(name)) return name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${stem} ${i}${ext}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `${stem} ${Date.now()}${ext}`;
  }

  function add(list) {
    if (blocked()) return;
    const existing = new Set(files.map((entry) => fileKey(entry.file)));
    Array.from(list || []).forEach((file) => {
      if (!file || typeof file.name !== 'string') return;
      const key = fileKey(file);
      if (existing.has(key)) return;
      existing.add(key);
      files.push({
        file,
        name: freeName(file.name || 'file'),
        url: file.type && file.type.startsWith('image/') ? URL.createObjectURL(file) : '',
      });
    });
    renderChips();
    input.focus();
  }

  function remove(entry) {
    const index = files.indexOf(entry);
    if (index < 0 || isBusy()) return;
    if (entry.url) URL.revokeObjectURL(entry.url);
    files.splice(index, 1);
    renderChips();
    input.focus();
  }

  function clear() {
    files.splice(0).forEach((entry) => { if (entry.url) URL.revokeObjectURL(entry.url); });
    if (row) renderChips();
  }

  function renderChips() {
    row.textContent = '';
    files.forEach((entry) => {
      const chip = H.el('span', 'agent-bar__file');
      if (entry.url) {
        const img = H.el('img', 'agent-bar__file-thumb');
        img.alt = '';
        img.src = entry.url;
        chip.appendChild(img);
      } else {
        chip.appendChild(H.faIcon('fa-regular fa-file agent-bar__file-icon'));
      }
      const name = H.el('span', 'agent-bar__file-name', entry.name);
      name.title = entry.name;
      const x = H.el('button', 'agent-bar__file-x');
      x.type = 'button';
      x.title = `Remove ${entry.name}`;
      x.setAttribute('aria-label', x.title);
      x.appendChild(H.faIcon('fa-solid fa-xmark'));
      x.addEventListener('click', () => remove(entry));
      chip.append(name, x);
      row.appendChild(chip);
    });
    sync();
  }

  // The box grew or shrank: the same bookkeeping agent-bar.js does after its own
  // changes (see fitInput and syncRaise there).
  function sync() {
    const show = shown();
    row.hidden = !show;
    const busy = isBusy();
    clip.disabled = busy;
    row.querySelectorAll('.agent-bar__file-x').forEach((button) => { button.disabled = busy; });
    const height = field.offsetHeight;
    root.style.setProperty('--agent-bar-field-h', `${height}px`);
    root.dataset.tall = String(height > 32);
    const header = root.closest('header');
    if (header) {
      const menuOpen = Boolean(root.querySelector('.agent-bar__menu:not([hidden])'));
      const note = root.querySelector('.agent-bar__note');
      const noteOpen = Boolean(note && !note.hidden);
      header.classList.toggle('agent-bar-raised', height > 32 || menuOpen || noteOpen);
    }
  }

  // Same request as the dialog's uploadFiles. The server answers a failure with
  // { error }, which is shown as its message instead of as raw JSON.
  async function token() {
    if (!root || !shown()) return '';
    const form = new FormData();
    files.forEach((entry) => form.append('files', entry.file, entry.name));
    const response = await fetch('/create-upload', { method: 'POST', body: form });
    const text = await response.text();
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch (_) {}
    if (!response.ok || !payload || payload.error || !payload.uploadToken) {
      const message = payload && typeof payload.error === 'string' && payload.error
        ? payload.error
        : (!payload && text ? text : 'Failed to upload files.');
      throw new Error(message);
    }
    return payload.uploadToken;
  }

  // App pages: into the app's own temp folder. Resolves to the files' paths there.
  async function paths(appId) {
    if (!root || !shown()) return [];
    const form = new FormData();
    files.forEach((entry) => form.append('files', entry.file, entry.name));
    const response = await fetch(`/apps/${encodeURIComponent(appId)}/upload`, { method: 'POST', body: form });
    const payload = await response.json().catch(() => null);
    const stored = payload && Array.isArray(payload.files)
      ? payload.files.map((file) => (file && typeof file.path === 'string' ? file.path : '')).filter(Boolean)
      : [];
    if (!response.ok || stored.length !== files.length) {
      throw new Error(payload && typeof payload.error === 'string' && payload.error ? payload.error : 'Failed to upload files.');
    }
    return stored;
  }

  const hasFiles = (event) => Boolean(event.dataTransfer)
    && Array.from(event.dataTransfer.types || []).includes('Files');

  function setDrag(on, over) {
    root.dataset.drag = String(Boolean(on));
    root.dataset.dragOver = String(Boolean(on && over));
    if (!on) dragDepth = 0;
  }

  function mount() {
    root = document.querySelector('.agent-bar');
    const top = root && root.querySelector('.agent-bar__top');
    field = root && root.querySelector('.agent-bar__field');
    input = root && root.querySelector('.agent-bar__input');
    if (!top || !field || !input) return false;
    holders = [document.querySelector('body > header.navheader'), document.querySelector('.mobile-bottom-nav')].filter(Boolean);
    const overHolder = (target) => holders.some((holder) => holder.contains(target));

    // the paperclip: right after the prompt, only while you are in the bar
    clip = H.el('button', 'agent-bar__attach');
    clip.type = 'button';
    clip.title = 'Attach files';
    clip.setAttribute('aria-label', 'Attach files');
    clip.appendChild(H.faIcon('fa-solid fa-paperclip'));
    top.insertBefore(clip, input.nextSibling);

    picker = H.el('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.hidden = true;
    picker.tabIndex = -1;
    root.querySelector('.agent-bar__inner').appendChild(picker);
    clip.addEventListener('click', () => { if (!blocked()) picker.click(); });
    picker.addEventListener('change', () => {
      add(picker.files);
      picker.value = '';
    });

    // what is attached: a row of the same box, between the prompt and the folder name
    row = H.el('div', 'agent-bar__files');
    row.hidden = true;
    row.setAttribute('aria-label', 'Attached files');
    field.insertBefore(row, top.nextSibling);

    // shown over the box while a file is dragged over the page
    const drop = H.el('div', 'agent-bar__drop');
    drop.append(H.faIcon('fa-solid fa-paperclip'), H.el('span', '', 'Drop to attach'));
    field.appendChild(drop);

    // paste a file or a screenshot; pasted text stays text
    input.addEventListener('paste', (event) => {
      const data = event.clipboardData;
      if (!data || blocked()) return;
      const list = Array.from(data.files || []);
      if (!list.length || data.getData('text/plain')) return;
      event.preventDefault();
      add(list);
    });

    // drop: the whole top bar takes the file, so the target is easy to hit
    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event) || blocked()) return;
      dragDepth += 1;
      setDrag(true, overHolder(event.target));
    });
    window.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) setDrag(false);
    });
    window.addEventListener('dragend', () => setDrag(false));
    window.addEventListener('drop', () => setDrag(false));
    holders.forEach((holder) => {
      holder.addEventListener('dragover', (event) => {
        if (!hasFiles(event) || blocked()) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDrag(true, true);
      });
      holder.addEventListener('dragleave', (event) => {
        if (!holder.contains(event.relatedTarget)) root.dataset.dragOver = 'false';
      });
      holder.addEventListener('drop', (event) => {
        if (!hasFiles(event) || blocked()) return;
        event.preventDefault();
        const list = event.dataTransfer.files;
        setDrag(false);
        add(list);
      });
    });

    // the bar re-renders itself (another mode, sending): keep the row in step
    let lastItem = root.dataset.item || '';
    let lastBusy = root.dataset.busy || '';
    new MutationObserver(() => {
      const item = root.dataset.item || '';
      const busy = root.dataset.busy || '';
      if (item === lastItem && busy === lastBusy) return;
      lastItem = item;
      lastBusy = busy;
      sync();
    }).observe(root, { attributes: true, attributeFilter: ['data-item', 'data-busy'] });
    window.addEventListener('resize', () => window.requestAnimationFrame(sync));
    return true;
  }

  function start() {
    bar = window.PinokioAgentBar;
    const usable = bar && bar.helpers && bar.attachments && document.body
      && (document.body.classList.contains('main-sidebar-page') || document.body.classList.contains('app-page'));
    if (!usable) return;
    H = bar.helpers;
    // an app page puts its bar, and on phones the strip that holds it, in while it loads
    if (document.body.classList.contains('app-page') && document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start, { once: true });
      return;
    }
    if (!mount()) return;
    bar.attachments.token = token;
    bar.attachments.paths = paths;
    bar.attachments.clear = clear;
  }

  const bootBar = window.PinokioAgentBar;
  if (bootBar && bootBar.ready && typeof bootBar.ready.then === 'function') bootBar.ready.then(start);
})(window, document);

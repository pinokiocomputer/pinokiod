// Agent bar: the prompt input in the top navbar.
//
// On every page that has the top navbar except app pages. Four items:
//   Ask, Create app, Create plugin, Download.
// It is an additional entry point. The universal launcher dialog and everything
// that opens it are untouched, and apart from Ask the bar sends exactly what the
// dialog sends:
//   Ask            POST /brain/ask            { prompt, tool, uploadToken }
//   Create plugin  POST /launcher/prepare     { type: 'create_plugin', name, prompt, tool, uploadToken }
//   Create app     POST /launcher/create-app  { name, prompt, tool, uploadToken }
//   Download       POST /launcher/download/prepare { intent, ref, name }
//                  -> shell.run clone over the socket
//                  -> POST /launcher/download/finalize { intent, ref, name, id }
// then goes to the returned url.
//
// Buttons that open the dialog ([data-universal-launcher-open]) and pre-filled
// links (?universal&type&prompt&name&tool) are offered to the bar first, through
// window.PinokioAgentBar.open(defaults) called from common.js. The bar takes them
// when it is on screen; otherwise the dialog opens as before (phones, pages
// without the bar). While the bar is on screen the sidebar's "Create" and "Ask"
// entries are hidden by agent-bar.css.
// Folder names follow the dialog's rules and use the same availability request
// (POST /pinokio/install/exists).
(function (window, document) {
  'use strict';

  // A Pinokio page is either the top window or a pane of the layout shell (the
  // page at "/", which shows every Pinokio page inside an iframe). Pages embedded
  // anywhere else (inside an app page, for instance) do not get the bar.
  function isHostPage() {
    if (window.top === window) return true;
    try {
      return Boolean(window.parent && window.parent !== window && window.parent.PinokioLayout);
    } catch (_) {
      return false;
    }
  }
  if (!isHostPage()) return;
  // The page may load this file twice (early from the sidebar's markup, and from
  // common.js). The first one wins.
  if (window.PinokioAgentBar) return;

  // Timing: pages with the main sidebar load this file at the top of the sidebar's
  // markup and call PinokioAgentBar.mount() at its end, so the bar is in place and
  // the sidebar's Create and Ask are already hidden the first time the page is
  // drawn. Until then, on desktop widths, those two entries are kept from being
  // drawn at all (PENDING_CLASS, see agent-bar.css). On any other page the bar
  // mounts when the page has loaded.
  const PENDING_CLASS = 'agent-bar-pending';
  const isDesktopWidth = () => !(window.matchMedia && window.matchMedia('(max-width: 768px)').matches);
  if (isDesktopWidth()) document.documentElement.classList.add(PENDING_CLASS);

  // Same key the dialog uses, so the remembered agent is shared.
  const TOOL_PREFERENCE_KEY = 'pinokio.universalLauncher.tool';
  const NAME_VALIDATION_DEBOUNCE_MS = 260;
  const LINE_HEIGHT = 20;
  const MAX_LINES = 8;
  const PLUGIN_PROMPT_SEED = 'A Pinokio plugin for: ';
  const DOWNLOAD_SHELL_CLIENT = { cols: 120, rows: 32 };
  const NON_INTERACTIVE_GIT_ENV = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GCM_INTERACTIVE: 'never',
  };

  const ITEMS = {
    ask: {
      label: 'Ask',
      placeholder: 'Ask Pinokio anything…',
      send: 'Ask',
    },
    create_app: {
      label: 'Create app',
      placeholder: 'What should this app do?',
      send: 'Create',
      dir: 'api',
    },
    create_plugin: {
      label: 'Create plugin',
      placeholder: 'What should this plugin do?',
      send: 'Create',
      dir: 'plugin',
    },
    download: {
      label: 'Download',
      placeholder: 'https://github.com/owner/repo',
      send: 'Import',
    },
  };
  // Download destinations, keyed by the intent the server expects.
  const DOWNLOAD_TARGETS = {
    create_app: {
      label: 'App',
      dir: 'api',
      noun: 'app',
    },
    create_plugin: {
      label: 'Plugin',
      dir: 'plugin',
      noun: 'plugin',
    },
  };

  // What common.js talks to. `ready` resolves once the bar has mounted (or
  // decided not to); `open` returns true when the bar took the request.
  let resolveReady = () => {};
  const api = {
    ready: new Promise((resolve) => { resolveReady = resolve; }),
    open: () => false,
    // one place that leaves the page, so it can be observed
    navigate: (url) => { window.location.href = url; },
    // A send that started an agent (Ask, Create app, Create plugin) is offered
    // here first. Whatever shows sessions in place (the panel, see
    // agent-bar-panel.js) replaces this and returns true when it took the
    // session; otherwise the bar leaves the page for it, as the dialog does.
    deliver: () => false,
    // closes the bar's own menus (set once the bar is in the page)
    closeMenus: () => {},
    // Files attached to the next send (see agent-bar-attach.js, which replaces
    // these): `token` uploads them and resolves to the upload token ('' when
    // there are none); `paths` (app pages) uploads them into the app's folder
    // and resolves to where each one is; `clear` drops them once a send has
    // been handed over.
    attachments: { token: async () => '', paths: async () => [], clear: () => {} },
    // An Ask pointed at one app (see agent-bar-about.js, which replaces these):
    // `app` is that app ({ id, name }) or null; `prepare` readies its Ask and
    // resolves to what the bar's own request resolves to; `clear` points the
    // bar back at nothing once a send has been handed over.
    about: { app: () => null, prepare: null, clear: () => {} },
    // shared with agent-bar-app.js (function declarations below are hoisted)
    helpers: {
      el, faIcon, menuRow, toolIcon, mapPluginMenuToTools, getStoredTool, setStoredTool,
      newSession, pluginTail, timeAgo, readRunId,
      agentPicker, agentMenuRows, fitTextarea, raiseTopBar, bindBar,
    },
    // put the bar in the page now, if the top bar is already there
    mount: () => mount(),
  };
  window.PinokioAgentBar = api;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // ---- the helpers below are the same rules as universal-launcher.js ----

  function mapPluginMenuToTools(menu) {
    if (!Array.isArray(menu)) return [];
    return menu.map((plugin) => {
      if (!plugin || typeof plugin !== 'object') return null;
      const href = typeof plugin.href === 'string' ? plugin.href.trim() : '';
      if (!href) return null;

      const normalized = href.replace(/^\/run/, '').replace(/^\/+/, '');
      const parts = normalized.split('/').filter(Boolean);
      let value = '';
      if (parts[0] === 'plugin' && parts.length >= 3) {
        value = parts.slice(1, -1).join('/');
      } else {
        value = normalized;
      }
      if (value.endsWith('/pinokio.js')) {
        value = value.replace(/\/pinokio\.js$/i, '');
      }
      if (!value) return null;

      const explicitCategory = typeof plugin.category === 'string' ? plugin.category.trim().toLowerCase() : '';
      const launchType = typeof plugin.launch_type === 'string' ? plugin.launch_type.trim().toLowerCase() : '';
      const runs = Array.isArray(plugin.run) ? plugin.run : [];
      const hasExec = runs.some((step) => step && step.method === 'exec');
      let category = 'CLI';
      if (explicitCategory === 'ide' || launchType === 'desktop' || hasExec) {
        category = 'IDE';
      }
      return {
        value,
        label: plugin.title || plugin.text || plugin.name || value,
        iconSrc: plugin.image || null,
        category,
        isDefault: plugin.default === true,
      };
    }).filter(Boolean);
  }

  function faIcon(className) {
    const node = el('i', className);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  // One row of a menu: icon, label, optional note at the right, optional check.
  function menuRow(iconNode, label, note, checked, onClick) {
    const row = el('button', 'agent-bar__row');
    row.type = 'button';
    row.append(iconNode, el('span', 'agent-bar__row-label', label));
    if (note) row.appendChild(el('span', 'agent-bar__row-note', note));
    if (checked) row.appendChild(faIcon('fa-solid fa-check agent-bar__row-check'));
    row.addEventListener('click', onClick);
    return row;
  }

  function toolIcon(tool) {
    if (!tool || !tool.iconSrc) return faIcon(`${(tool && tool.iconClass) || 'fa-solid fa-robot'} agent-bar__row-icon`);
    const img = el('img', 'agent-bar__row-img');
    img.alt = '';
    img.src = tool.iconSrc;
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
    return img;
  }

  // ---- parts both bars are built from: the home bar below and the app-page bar
  //      (agent-bar-app.js). Each bar keeps its own state and its own flow. ----

  // The small agent button in the field: the chosen agent's icon, or a robot when
  // none is chosen. `show(tool, busy, open)` brings it up to date.
  function agentPicker() {
    const button = el('button', 'agent-bar__agent');
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'menu');
    const img = el('img', 'agent-bar__agent-img');
    img.alt = '';
    img.hidden = true;
    const none = faIcon('fa-solid fa-robot agent-bar__agent-none');
    img.addEventListener('error', () => { img.hidden = true; none.hidden = false; });
    button.append(img, none, faIcon('fa-solid fa-chevron-down agent-bar__caret'));
    const show = (tool, busy, open) => {
      button.disabled = busy;
      button.classList.toggle('is-open', open);
      button.setAttribute('aria-expanded', String(open));
      button.title = tool ? `Runs with ${tool.label}` : 'Choose an agent';
      button.setAttribute('aria-label', button.title);
      const hasIcon = Boolean(tool && tool.iconSrc);
      if (hasIcon && img.getAttribute('src') !== tool.iconSrc) img.src = tool.iconSrc;
      img.hidden = !hasIcon;
      none.hidden = hasIcon;
    };
    return { button, show };
  }

  // The agent menu's rows: agents by name, then desktop apps. `pick(tool)` is
  // called with the one that was chosen.
  function agentMenuRows(menu, tools, loaded, current, pick) {
    if (window.PinokioAgentMenu) return window.PinokioAgentMenu.fill(menu, tools, loaded, current, pick);
    const byLabel = (a, b) => String(a.label).toLowerCase().localeCompare(String(b.label).toLowerCase());
    const addTool = (tool) => menu.appendChild(menuRow(toolIcon(tool), tool.label, '', tool.value === current, () => pick(tool)));
    menu.appendChild(el('div', 'agent-bar__menu-title', 'Runs with'));
    if (!loaded) menu.appendChild(el('div', 'agent-bar__menu-empty', 'Loading…'));
    else if (!tools.length) menu.appendChild(el('div', 'agent-bar__menu-empty', 'No agents available'));
    tools.filter((tool) => tool.category !== 'IDE').sort(byLabel).forEach(addTool);
    const desktop = tools.filter((tool) => tool.category === 'IDE').sort(byLabel);
    if (desktop.length) menu.appendChild(el('div', 'agent-bar__menu-title', 'Desktop apps'));
    desktop.forEach(addTool);
  }

  // The input is one line by default; it grows with the text up to MAX_LINES,
  // then scrolls. The box's height is passed on to the stylesheet.
  function fitTextarea(root, field, top, input) {
    const max = LINE_HEIGHT * MAX_LINES + 2;
    // Whether the text needs more than one line (data-multi; the stylesheet then
    // gives the text the box's full width and moves the controls to its bottom
    // row). It is measured in the one-line layout, so the answer does not depend
    // on the layout it selects.
    root.dataset.multi = 'false';
    input.style.height = 'auto';
    root.dataset.multi = String(Boolean(input.value) && input.scrollHeight > LINE_HEIGHT + 4);
    input.style.height = 'auto';
    const wanted = input.value ? input.scrollHeight : 22;
    input.style.height = `${Math.max(22, Math.min(wanted, max))}px`;
    input.style.overflowY = wanted > max ? 'auto' : 'hidden';
    root.style.setProperty('--agent-bar-field-h', `${field.offsetHeight}px`);
    root.style.setProperty('--agent-bar-top-h', `${top.offsetHeight + 2}px`);
    root.dataset.tall = String(field.offsetHeight > 32);
  }

  // The menus, the folder row and messages hang below the top bar, over the
  // page. Some pages stack their content above the top bar (the terminal page
  // gives its terminal a z-index of 10000), which would cover them. So while
  // anything of the bar's reaches below the top bar, the top bar is raised.
  function raiseTopBar(h1, reaches) {
    const header = h1.closest('header');
    if (header) header.classList.toggle('agent-bar-raised', reaches);
  }

  // The keyboard and click-away behaviour of a bar. `bar` is the bar's own
  // { isBusy, hasMenu, closeMenu, leave, fit, trigger }.
  function bindBar(root, inner, bar) {
    // Keys typed in the bar must not reach page shortcuts.
    ['keydown', 'keypress', 'keyup'].forEach((type) => {
      root.addEventListener(type, (event) => { event.stopPropagation(); });
    });
    // Escape closes the open menu first, then leaves the bar.
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || bar.isBusy()) return;
      if (bar.hasMenu()) {
        bar.closeMenu();
      } else {
        bar.leave();
        if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();
      }
    });
    // "Outside" means outside the box and its menus. The bar's own box is wider
    // than that (it fills the top bar's flexible middle and centers the field in
    // it), so the empty space left and right of the field is outside too.
    // Inside the box, a press on anything but the open menu or a button puts the
    // menu away. On a phone the box is the whole screen, so there is no outside.
    document.addEventListener('pointerdown', (event) => {
      const at = event.target;
      // An external trigger handles opening and closing on its own click.
      if (bar.trigger && at.closest?.(bar.trigger)) return;
      if (!inner.contains(at)) bar.leave();
      else if (bar.hasMenu() && !(at.closest && at.closest('.agent-bar__menu, button'))) bar.closeMenu();
    }, true);
    // A click inside a frame on this page (an app's own page, a side panel) never
    // reaches this document, so the check above does not see it. What does happen
    // is that this window loses focus and the frame becomes the active element.
    // Any other loss of focus (another application, another pane of the layout)
    // leaves the bar as it is.
    window.addEventListener('blur', () => {
      window.setTimeout(() => {
        const active = document.activeElement;
        if (active && active.tagName === 'IFRAME') bar.leave();
      }, 0);
    });
    window.addEventListener('resize', bar.fit);
  }

  // ---- used by the app-page bar and by the dock ----
  function newSession() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  // '/pinokio/run/plugin/claude/pinokio.js' and '/run/plugin/x/pinokio.js' both
  // end the same way as the script's path on disk: '/plugin/<name>/pinokio.js'.
  function pluginTail(href) {
    return String(href || '').split('?')[0].replace(/^\/pinokio\/run/, '').replace(/^\/run/, '');
  }
  function timeAgo(start) {
    const started = Number(start);
    if (!Number.isFinite(started) || started <= 0) return '';
    const minutes = Math.max(0, Math.round((Date.now() - started) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
  }
  // A running agent as the server lists it: `<script>?cwd=<folder>[&session=<id>]`.
  // The server builds that id from the folder's path as it is, not encoded, so it
  // is read as plain text: a "+", "&" or "%" in a folder's name is part of the name.
  function readRunId(group) {
    const at = group.indexOf('?');
    const query = group.slice(at + 1);
    const cut = query.lastIndexOf('&session=');
    return {
      script: group.slice(0, at).replace(/\\/g, '/'),
      cwd: query.startsWith('cwd=') ? query.slice(4, cut < 0 ? undefined : cut) : '',
      session: cut < 0 ? '' : query.slice(cut + '&session='.length),
    };
  }

  function getStoredTool() {
    try {
      const value = window.localStorage.getItem(TOOL_PREFERENCE_KEY);
      return typeof value === 'string' ? value.trim() : '';
    } catch (_) {
      return '';
    }
  }

  function setStoredTool(value) {
    try {
      if (value) window.localStorage.setItem(TOOL_PREFERENCE_KEY, value);
      else window.localStorage.removeItem(TOOL_PREFERENCE_KEY);
    } catch (_) {}
  }

  function generateNameSuggestion(prompt) {
    if (!prompt) return '';
    return prompt
      .toLowerCase()
      .replace(/[^a-z0-9\-\s_]/g, '')
      .replace(/[\s_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50);
  }

  function isValidWorkspaceName(value) {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 80) return false;
    if (trimmed === '.' || trimmed === '..') return false;
    if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
    return /^[A-Za-z0-9._-]+$/.test(trimmed);
  }

  function extractUrlLikeNameSuggestion(value) {
    const rawValue = typeof value === 'string' ? value.trim() : '';
    if (!rawValue) return '';

    const scpMatch = rawValue.match(/^(?:[^@\s]+@)?[^:\s/]+:(.+)$/);
    if (scpMatch && scpMatch[1]) {
      const scpSegments = scpMatch[1].split('/').filter(Boolean);
      const scpCandidate = scpSegments.length > 0 ? scpSegments[scpSegments.length - 1] : '';
      return generateNameSuggestion(String(scpCandidate).replace(/\.git$/i, ''));
    }

    let normalizedUrl = rawValue;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(normalizedUrl)) {
      if (/^[\w.-]+\.[A-Za-z]{2,}(?:[/:?#]|$)/.test(normalizedUrl)) {
        normalizedUrl = `https://${normalizedUrl}`;
      } else {
        return '';
      }
    }

    try {
      const url = new URL(normalizedUrl);
      const segments = url.pathname.split('/').filter(Boolean);
      const genericTrailingSegments = new Set(['index', 'docs', 'documentation', 'readme']);
      let candidate = '';
      if (segments.length > 0) {
        candidate = segments[segments.length - 1];
        const normalizedCandidate = String(candidate).toLowerCase().replace(/\.(html?|md|txt)$/i, '');
        if (segments.length > 1 && genericTrailingSegments.has(normalizedCandidate)) {
          candidate = segments[segments.length - 2];
        }
      }
      if (!candidate) {
        candidate = url.hostname.split('.').filter(Boolean)[0] || '';
      }
      candidate = decodeURIComponent(String(candidate || ''))
        .replace(/\.git$/i, '')
        .replace(/\.(html?|md|txt)$/i, '');
      return generateNameSuggestion(candidate);
    } catch (_) {
      return '';
    }
  }

  function validateDownloadUrl(value) {
    const rawValue = typeof value === 'string' ? value.trim() : '';
    if (!rawValue) return 'Git URL is required.';
    try {
      const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawValue) ? rawValue : `https://${rawValue}`;
      const parsed = new URL(normalized);
      if (!parsed.hostname) return 'Enter a valid Git URL.';
      return '';
    } catch (_) {
      return 'Enter a valid Git URL.';
    }
  }

  async function folderExists(relativePath, folderName) {
    const response = await fetch('/pinokio/install/exists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath, folderName }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || typeof payload.exists !== 'boolean') {
      throw new Error(payload && payload.error ? payload.error : 'Failed to check name availability.');
    }
    return payload.exists;
  }

  async function suggestAvailableFolderName(relativePath, baseName) {
    const normalizedBase = generateNameSuggestion(baseName);
    if (!normalizedBase) return '';
    let attempt = 0;
    while (attempt < 100) {
      const suffix = attempt === 0 ? '' : `-${attempt + 1}`;
      const maxBaseLength = Math.max(1, 80 - suffix.length);
      const candidate = `${normalizedBase.slice(0, maxBaseLength)}${suffix}`;
      // eslint-disable-next-line no-await-in-loop
      const exists = await folderExists(relativePath, candidate);
      if (!exists) return candidate;
      attempt += 1;
    }
    return normalizedBase;
  }

  // Socket.js declares `class Socket` at the top level. That makes `Socket` a
  // global name, but not a property of window, so both are looked at (as the
  // dialog and Pinokio's own common.js do).
  /* global Socket */
  function socketClass() {
    if (typeof window.Socket === 'function') return window.Socket;
    return typeof Socket === 'function' ? Socket : null;
  }
  function ensureSocketReady() {
    if (socketClass()) {
      return Promise.resolve(socketClass());
    }
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/Socket.js';
      script.async = true;
      script.onload = () => {
        if (socketClass()) resolve(socketClass());
        else reject(new Error('Socket runtime failed to load.'));
      };
      script.onerror = () => reject(new Error('Socket runtime failed to load.'));
      (document.head || document.documentElement).appendChild(script);
    });
  }

  async function postJson(url, body) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    return { response, payload };
  }

  // A folder-name field: required, checked as you type. `getDir` returns the
  // PINOKIO_HOME subfolder it will be created in ('api' or 'plugin').
  function createNameField(options) {
    const state = { status: 'idle', message: '', seq: 0, timer: null, checkedName: '', checkedDir: '', edited: false };
    const root = el('div', 'agent-bar__name');
    const label = el('label', 'agent-bar__name-label', options.label);
    const input = el('input', 'agent-bar__name-input');
    input.type = 'text';
    input.id = options.id;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = options.placeholder;
    label.htmlFor = input.id;
    const status = el('div', 'agent-bar__name-status');
    root.append(label, input, status);

    function setStatus(next, message) {
      state.status = next || 'idle';
      state.message = typeof message === 'string' ? message : '';
      status.textContent = state.message;
      status.dataset.state = state.status;
      options.onChange();
    }
    function clearTimer() {
      if (!state.timer) return;
      window.clearTimeout(state.timer);
      state.timer = null;
    }
    // Same steps and messages as runNameValidation() in the dialog.
    async function run(runOptions) {
      clearTimer();
      const dir = options.getDir();
      const name = input.value.trim();
      const showEmpty = !runOptions || runOptions.showEmpty !== false;
      if (!name) {
        state.checkedName = '';
        state.checkedDir = '';
        setStatus(showEmpty ? 'error' : 'idle', 'Required');
        return false;
      }
      if (!isValidWorkspaceName(name)) {
        state.checkedName = '';
        state.checkedDir = '';
        setStatus('error', 'Letters, numbers, . - _ only');
        return false;
      }
      if (state.status === 'success' && state.checkedName === name && state.checkedDir === dir) {
        return true;
      }
      state.checkedName = '';
      state.checkedDir = '';
      const requestId = state.seq + 1;
      state.seq = requestId;
      setStatus('checking', 'Checking…');
      try {
        const exists = await folderExists(dir, name);
        if (state.seq !== requestId) return false;
        if (exists) {
          setStatus('error', 'Already exists');
          return false;
        }
        state.checkedName = name;
        state.checkedDir = dir;
        setStatus('success', `Creates ${dir}/${name}`);
        return true;
      } catch (error) {
        if (state.seq !== requestId) return false;
        setStatus('error', error && error.message ? error.message : 'Failed to check name availability.');
        return false;
      }
    }
    // Same steps as scheduleNameValidation() in the dialog.
    function schedule() {
      clearTimer();
      const dir = options.getDir();
      const name = input.value.trim();
      if (!name) {
        state.seq += 1;
        state.checkedName = '';
        state.checkedDir = '';
        setStatus('idle', 'Required');
        return;
      }
      if (!isValidWorkspaceName(name)) {
        state.seq += 1;
        state.checkedName = '';
        state.checkedDir = '';
        setStatus('error', 'Letters, numbers, . - _ only');
        return;
      }
      if (state.status === 'success' && state.checkedName === name && state.checkedDir === dir) {
        options.onChange();
        return;
      }
      state.seq += 1;
      state.checkedName = '';
      state.checkedDir = '';
      state.timer = window.setTimeout(() => {
        state.timer = null;
        run({ showEmpty: false });
      }, NAME_VALIDATION_DEBOUNCE_MS);
      options.onChange();
    }

    input.addEventListener('input', () => {
      state.edited = true;
      schedule();
      if (options.onEdit) options.onEdit();
    });

    return {
      root,
      input,
      state,
      run,
      schedule,
      isReady() {
        return Boolean(input.value.trim()) && state.status === 'success' && !state.timer;
      },
      setValue(value) {
        input.value = value || '';
        schedule();
      },
    };
  }

  function isAppPage() {
    return Boolean(document.querySelector('header.navheader h1 > .app-header-identity'))
      || document.body.classList.contains('app-page');
  }

  // Done deciding: stop holding the sidebar's entries back and answer anyone
  // waiting to know whether the bar can take a request.
  function settle() {
    document.documentElement.classList.remove(PENDING_CLASS);
    resolveReady();
  }

  // Returns true once the bar is in the page (or the app-page version took over).
  function mount() {
    if (!document.body) return false;
    // App pages have their own version of the bar, which the page loads itself
    // (agent-bar-app.js).
    if (isAppPage()) {
      settle();
      return true;
    }
    const mountedNow = mountBar();
    // The top bar is there and has no place for the bar: Explore, whose address
    // box sits where the bar would. The sidebar's Create and Ask stay hidden
    // there too, so the sidebar is the same on every page (see agent-bar.css).
    const noPlace = !mountedNow && Boolean(document.querySelector('header.navheader h1'));
    document.documentElement.classList.toggle('agent-bar-absent', noPlace);
    // Mounted, or no place for it: either way the answer is final.
    if (mountedNow || noPlace) settle();
    return mountedNow;
  }

  // The bar: an input, a small agent icon and a send arrow. Nothing opens when you
  // click into it. The mode chip and the agent icon each open a small menu; the
  // folder name (Create app, Create plugin, Download) is the footer of the same box.
  function mountBar() {
    const h1 = document.querySelector('header.navheader h1');
    if (!h1 || isAppPage()) return false;
    if (h1.querySelector('.agent-bar')) return true;
    // The bar takes the header's flexible middle: the (permanently hidden) url
    // form on home, the spacer everywhere else.
    const slot = h1.querySelector(':scope > form.urlbar') || h1.querySelector(':scope > .flexible');
    if (!slot) return false;

    const ITEM_ICONS = {
      ask: 'fa-regular fa-comment',
      create_app: 'fa-solid fa-plus',
      create_plugin: 'fa-solid fa-puzzle-piece',
      download: 'fa-solid fa-download',
    };
    const state = {
      item: 'ask',
      menu: null,          // null | 'mode' | 'agent'
      engaged: false,      // the user is in the bar
      busy: false,
      tools: [],
      tool: '',
      toolsLoaded: false,
      prompt: '',          // shared by Ask, Create app and Create plugin
      downloadUrl: '',     // Download keeps its own text
      downloadTarget: 'create_app',
      suggestionToken: 0,
    };

    const root = el('div', 'agent-bar');
    const inner = el('div', 'agent-bar__inner');
    const field = el('div', 'agent-bar__field');
    const top = el('div', 'agent-bar__top');

    const scope = el('button', 'agent-bar__scope');
    scope.type = 'button';
    scope.setAttribute('aria-haspopup', 'menu');
    const mark = el('span', 'agent-bar__mark');
    mark.setAttribute('aria-hidden', 'true');
    const scopeLabel = el('span', 'agent-bar__scope-label');
    scope.append(mark, scopeLabel, faIcon('fa-solid fa-chevron-down agent-bar__caret'));

    const input = el('textarea', 'agent-bar__input');
    input.rows = 1;
    input.autocomplete = 'off';

    const agent = agentPicker();
    const agentButton = agent.button;

    const go = el('button', 'agent-bar__go');
    go.type = 'button';
    top.append(scope, input, agentButton, go);

    // footer of the same box: the folder name, only for Create app / Create plugin / Download
    const footer = el('div', 'agent-bar__footer');
    footer.hidden = true;
    const targetGroup = el('div', 'agent-bar__seg');
    targetGroup.setAttribute('role', 'radiogroup');
    targetGroup.setAttribute('aria-label', 'Download as');
    Object.keys(DOWNLOAD_TARGETS).forEach((key) => {
      const button = el('button', 'agent-bar__seg-item', DOWNLOAD_TARGETS[key].label);
      button.type = 'button';
      button.setAttribute('role', 'radio');
      button.dataset.target = key;
      targetGroup.appendChild(button);
    });
    const createName = createNameField({
      id: 'agent-bar-create-name',
      label: 'Folder name',
      placeholder: 'e.g. my-app',
      getDir: () => (ITEMS[state.item].dir || 'api'),
      onChange: () => syncReady(),
      onEdit: () => { setMsg(''); render(); },
    });
    const downloadName = createNameField({
      id: 'agent-bar-download-name',
      label: 'Folder name',
      placeholder: 'e.g. repo-name',
      getDir: () => DOWNLOAD_TARGETS[state.downloadTarget].dir,
      onChange: () => syncReady(),
      onEdit: () => {
        state.suggestionToken += 1; // a hand-typed name stops the suggestion from the URL
        setMsg('');
        render();
      },
    });
    footer.append(targetGroup, createName.root, downloadName.root);
    field.append(top, footer);

    // a message or progress, only when there is one
    const note = el('div', 'agent-bar__note');
    note.setAttribute('role', 'status');
    note.hidden = true;
    const noteSpinner = faIcon('fa-solid fa-circle-notch fa-spin agent-bar__note-spinner');
    const noteCopy = el('div', 'agent-bar__note-copy');
    const noteLabel = el('span', 'agent-bar__note-label');
    const noteDetail = el('span', 'agent-bar__note-detail');
    noteCopy.append(noteLabel, noteDetail);
    const output = el('pre', 'agent-bar__output');
    output.hidden = true;
    note.append(noteSpinner, noteCopy, output);

    const menu = el('div', 'agent-bar__menu');
    menu.setAttribute('role', 'menu');
    menu.hidden = true;

    inner.append(field, note, menu);
    root.appendChild(inner);
    slot.parentNode.insertBefore(root, slot);
    // The slot is hidden by agent-bar.css, and only where the bar itself is shown.
    slot.dataset.agentBarReplaced = 'true';

    const isCreate = () => Boolean(ITEMS[state.item].dir);
    const isDownload = () => state.item === 'download';
    const activeName = () => (isDownload() ? downloadName : (isCreate() ? createName : null));
    const selectedTool = () => state.tools.find((tool) => tool.value === state.tool) || null;
    // the app an Ask is pointed at, if any (only Ask can be)
    const aboutApp = () => (state.item === 'ask' ? api.about.app() : null);
    const hintNow = () => {
      const about = aboutApp();
      // (the bar also finds apps and says so: agent-bar-search.js)
      return about ? `Ask Pinokio about ${about.name}…` : ((state.item === 'ask' && api.askHint) || ITEMS[state.item].placeholder);
    };
    const promptText = () => (state.item === 'create_plugin' && input.value.startsWith(PLUGIN_PROMPT_SEED)
      ? input.value.slice(PLUGIN_PROMPT_SEED.length)
      : input.value);


    function syncRaise() {
      raiseTopBar(h1, Boolean(state.menu) || !note.hidden || field.offsetHeight > 32);
    }

    function showNote(label, detail, kind, spinning) {
      const active = Boolean(label) || !output.hidden;
      note.hidden = !active;
      syncRaise();
      noteLabel.textContent = label || '';
      noteDetail.textContent = detail || '';
      noteSpinner.hidden = !spinning;
      if (kind) note.dataset.kind = kind;
      else delete note.dataset.kind;
    }
    const setMsg = (text, kind) => showNote(text, '', kind, false);
    // progress while something is being created
    const setStatus = (label, detail) => showNote(label, detail, '', Boolean(label));

    function appendOutput(text) {
      const next = String(text == null ? '' : text);
      if (!next) return;
      output.hidden = false;
      note.hidden = false;
      syncRaise();
      output.textContent += next;
      output.scrollTop = output.scrollHeight;
    }

    function resetOutput() {
      output.textContent = '';
      output.hidden = true;
    }

    function fitInput() {
      // how wide the send button is, for the controls placed beside it
      if (go.offsetWidth) root.style.setProperty('--agent-bar-go-w', `${go.offsetWidth}px`);
      fitTextarea(root, field, top, input);
    }

    function setInputValue(value) {
      input.value = value;
      fitInput();
    }

    function focusInputAtEnd() {
      if (input.disabled) return;
      input.focus();
      try {
        input.setSelectionRange(input.value.length, input.value.length);
      } catch (_) {}
    }

    const isReady = () => {
      if (isDownload()) return !validateDownloadUrl(input.value) && downloadName.isReady();
      if (isCreate()) return createName.isReady();
      return true;
    };
    // The arrow is dimmed until the folder name (and, for Download, the URL) is
    // usable. It still responds, so a click tells you what is missing.
    function syncReady() {
      go.classList.toggle('is-waiting', !state.busy && !isReady());
    }

    function renderMenu() {
      menu.textContent = '';
      menu.hidden = !state.menu;
      menu.dataset.menu = state.menu || '';
      if (state.menu === 'mode') {
        Object.keys(ITEMS).forEach((key) => {
          menu.appendChild(menuRow(
            faIcon(`${ITEM_ICONS[key]} agent-bar__row-icon`),
            ITEMS[key].label,
            '',
            key === state.item,
            () => { setItem(key); focusInputAtEnd(); }
          ));
        });
      } else if (state.menu === 'agent') {
        agentMenuRows(menu, state.tools, state.toolsLoaded, state.tool, (tool) => {
          state.tool = tool.value;
          state.menu = null;
          setStoredTool(tool.value);
          setMsg('');
          render();
          focusInputAtEnd();
        });
      }
    }

    let toolsPromise = null;
    function loadTools() {
      if (toolsPromise) return toolsPromise;
      toolsPromise = fetch('/api/plugin/menu')
        .then((res) => {
          if (!res.ok) throw new Error('Failed to load plugins.');
          return res.json();
        })
        .then((payload) => {
          state.tools = mapPluginMenuToTools(payload && Array.isArray(payload.menu) ? payload.menu : []);
          state.toolsLoaded = true;
          // The agent: the last one used; otherwise the one the plugin list marks
          // as default; otherwise none yet (the first send asks once).
          const stored = getStoredTool();
          const fallback = state.tools.find((tool) => tool.isDefault);
          if (stored && state.tools.some((tool) => tool.value === stored)) {
            state.tool = stored;
          } else {
            if (stored) setStoredTool('');
            if (!state.tools.some((tool) => tool.value === state.tool)) state.tool = fallback ? fallback.value : '';
          }
          render();
        })
        .catch(() => {
          toolsPromise = null;
          state.toolsLoaded = true;
          render();
        });
      return toolsPromise;
    }

    function render() {
      const item = ITEMS[state.item];
      const download = isDownload();
      const tool = selectedTool();
      root.dataset.item = state.item;
      root.dataset.busy = String(state.busy);
      root.dataset.engaged = String(state.engaged);
      const about = aboutApp();
      root.dataset.about = about ? about.id : '';
      scopeLabel.textContent = about ? `${item.label} · ${about.name}` : item.label;
      scope.disabled = state.busy;
      scope.classList.toggle('is-open', state.menu === 'mode');
      scope.setAttribute('aria-expanded', String(state.menu === 'mode'));
      input.placeholder = hintNow();
      input.disabled = state.busy;
      input.setAttribute('aria-label', download ? 'Git URL' : 'Message for the agent');
      // the agent: one small icon in the field. Download does not use one.
      agentButton.hidden = download;
      agent.show(tool, state.busy, state.menu === 'agent');
      // The folder row shows while you are in the bar, and stays once anything is
      // typed, so a half-filled Create never looks like a plain Ask bar.
      const nameField = activeName();
      const showFooter = Boolean(nameField) && (state.engaged || state.busy
        || Boolean(nameField.input.value.trim()) || Boolean(promptText().trim()));
      footer.hidden = !showFooter;
      root.dataset.footer = String(showFooter);
      targetGroup.hidden = !download;
      targetGroup.querySelectorAll('.agent-bar__seg-item').forEach((button) => {
        button.setAttribute('aria-checked', String(button.dataset.target === state.downloadTarget));
        button.disabled = state.busy;
      });
      createName.root.hidden = !isCreate();
      downloadName.root.hidden = !download;
      createName.input.disabled = state.busy;
      downloadName.input.disabled = state.busy;
      createName.input.placeholder = state.item === 'create_plugin' ? 'e.g. my-plugin' : 'e.g. my-app';
      go.disabled = state.busy;
      go.textContent = '';
      // Its label is shown where the button sits in the folder row (see the
      // stylesheet): making a folder is named, a plain Ask is the arrow alone.
      go.append(
        el('span', 'agent-bar__go-label', item.label),
        faIcon(state.busy ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-arrow-up'),
      );
      go.setAttribute('aria-label', state.busy ? 'Working' : item.send);
      go.title = state.busy ? '' : item.send;
      syncReady();
      renderMenu();
      fitInput();
      syncRaise();
    }

    function engage() {
      if (!state.engaged) {
        state.engaged = true;
        loadTools();
        render();
      }
    }

    function leave() {
      if (state.busy || (!state.engaged && !state.menu)) return;
      state.engaged = false;
      state.menu = null;
      render();
    }

    api.closeMenus = () => {
      if (!state.menu) return;
      state.menu = null;
      render();
    };
    // for the compose view (agent-bar-compose.js): leave the bar; the chosen agent;
    // what the empty text says at rest
    api.leave = leave;
    api.engage = engage;
    api.tool = selectedTool;
    api.hint = hintNow;
    // what the open view's face says, when it is not the mode's own line
    api.greeting = () => {
      const about = aboutApp();
      return about ? `Ask Pinokio about ${about.name}` : '';
    };
    // draw the bar again (what an Ask is pointed at changed)
    api.refresh = () => render();
    // the modes and choosing one, for the row that names them all (agent-bar-modes.js)
    api.modes = () => Object.keys(ITEMS).map((key) => ({ key, label: ITEMS[key].label }));
    // (This can be the first thing done in the bar, so the agents are read here
    // too: going to the text afterwards no longer does it, the bar is already in use.)
    api.choose = (key) => { loadTools(); setItem(key); focusInputAtEnd(); };
    // the agent picked from outside the bar, as a row of its agent menu picks it
    // and remembers it (the Plugins page's "Open in", through agent-bar-about.js)
    api.useTool = (value) => {
      if (!value) return;
      setStoredTool(value);
      if (state.tools.some((tool) => tool.value === value)) state.tool = value;
      loadTools();
      render();
    };

    function toggleMenu(which) {
      if (state.busy) return;
      state.menu = state.menu === which ? null : which;
      state.engaged = true;
      setMsg('');
      loadTools();
      render();
    }

    // The folder name for Download is suggested from the repo name and moved to
    // a free name, until it is edited by hand (same as the dialog).
    let suggestTimer = null;
    function suggestDownloadName() {
      if (downloadName.state.edited) return;
      window.clearTimeout(suggestTimer);
      const base = extractUrlLikeNameSuggestion(input.value);
      const token = state.suggestionToken + 1;
      state.suggestionToken = token;
      if (!base) {
        downloadName.setValue('');
        return;
      }
      const dir = DOWNLOAD_TARGETS[state.downloadTarget].dir;
      suggestTimer = window.setTimeout(async () => {
        let name = base;
        try {
          name = await suggestAvailableFolderName(dir, base);
        } catch (_) {}
        if (state.suggestionToken !== token || downloadName.state.edited || !isDownload()) return;
        downloadName.setValue(name);
        render();
      }, 200);
    }

    function setItem(next) {
      if (!ITEMS[next] || state.busy) return;
      const previous = state.item;
      // keep what was typed: one prompt for Ask / Create app / Create plugin, one URL for Download
      if (previous === 'download') state.downloadUrl = input.value;
      else state.prompt = promptText();
      state.item = next;
      state.menu = null;
      state.engaged = true;
      setMsg('');
      resetOutput();
      if (next === 'download') {
        setInputValue(state.downloadUrl);
        downloadName.schedule();
        suggestDownloadName();
      } else if (next === 'create_plugin') {
        // starter text, with the cursor after it
        setInputValue(`${PLUGIN_PROMPT_SEED}${state.prompt}`);
      } else {
        setInputValue(state.prompt);
      }
      if (ITEMS[next].dir) createName.schedule();
      render();
    }

    function setDownloadTarget(next) {
      if (!DOWNLOAD_TARGETS[next] || state.busy || state.downloadTarget === next) return;
      state.downloadTarget = next;
      setMsg('');
      render();
      if (downloadName.state.edited) downloadName.schedule();
      else suggestDownloadName();
    }

    function setBusy(busy) {
      state.busy = busy;
      if (busy) state.menu = null;
      render();
    }

    function fail(error, fallback) {
      setBusy(false);
      setMsg(error && error.message ? error.message : fallback, 'error');
    }

    async function requireTool() {
      await loadTools();
      const tool = selectedTool();
      if (!tool) {
        state.menu = 'agent';
        render();
        setMsg('Choose an agent once. It is remembered after that.', 'error');
      }
      return tool;
    }

    async function requireName(nameField) {
      if (!nameField.input.value.trim()) {
        await nameField.run({ showEmpty: true });
        state.engaged = true;
        render();
        nameField.input.focus();
        return false;
      }
      const ready = await nameField.run({ showEmpty: true });
      if (!ready) {
        setMsg(nameField.state.message || 'Please choose a different name.', 'error');
        nameField.input.focus();
      }
      return ready;
    }

    // Offers a session that was just started to api.deliver. If it is taken, the
    // bar goes back to how a fresh page shows it: closed, empty, on Ask.
    function handOver(type, payload, tool) {
      let taken = false;
      try {
        taken = api.deliver({
          type,
          url: payload.url,
          cwd: typeof payload.cwd === 'string' ? payload.cwd : '',
          name: typeof payload.name === 'string' ? payload.name : '',
          prompt: input.value.trim(),
          tool: { value: tool.value, label: tool.label, iconSrc: tool.iconSrc || '' },
        }) === true;
      } catch (_) {
        taken = false;
      }
      if (!taken) return false;
      state.busy = false;
      state.menu = null;
      state.engaged = false;
      state.item = 'ask';
      state.prompt = '';
      setInputValue('');
      createName.setValue('');
      api.attachments.clear();
      api.about.clear();
      setMsg('');
      if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();
      render();
      return true;
    }

    async function submitAsk() {
      const tool = await requireTool();
      if (!tool) return;
      setBusy(true);
      try {
        // An Ask from this bar runs in the one shared brain folder
        // (server/lib/brain.js); one pointed at an app runs in that app's folder.
        const about = aboutApp();
        const { response, payload } = about && api.about.prepare
          ? await api.about.prepare(about, input.value.trim(), tool)
          : await postJson('/brain/ask', {
            prompt: input.value.trim(),
            tool: tool.value,
            uploadToken: await api.attachments.token(),
          });
        if (!response.ok || !payload || !payload.ok || !payload.url) {
          throw new Error(payload && payload.error ? payload.error : 'Failed to prepare launcher.');
        }
        if (!handOver('ask', payload, tool)) api.navigate(payload.url);
      } catch (error) {
        fail(error, 'Failed to continue.');
        focusInputAtEnd();
      }
    }

    async function submitCreatePlugin() {
      const tool = await requireTool();
      if (!tool) return;
      if (!(await requireName(createName))) return;
      setBusy(true);
      try {
        const { response, payload } = await postJson('/launcher/prepare', {
          type: 'create_plugin',
          name: createName.input.value.trim(),
          prompt: input.value.trim(),
          tool: tool.value,
          uploadToken: await api.attachments.token(),
        });
        if (!response.ok || !payload || !payload.ok || !payload.url) {
          throw new Error(payload && payload.error ? payload.error : 'Failed to prepare launcher.');
        }
        if (!handOver('create_plugin', payload, tool)) api.navigate(payload.url);
      } catch (error) {
        fail(error, 'Failed to continue.');
      }
    }

    async function submitCreateApp() {
      const tool = await requireTool();
      if (!tool) return;
      if (!(await requireName(createName))) return;
      setBusy(true);
      // same progress text as the dialog
      setStatus('Preparing app workspace', 'Creating the app folder, starter files, and first git commit. This usually takes a few seconds.');
      try {
        const { response, payload } = await postJson('/launcher/create-app', {
          name: createName.input.value.trim(),
          prompt: input.value.trim(),
          tool: tool.value,
          uploadToken: await api.attachments.token(),
        });
        if (!response.ok || !payload || !payload.ok || !payload.url) {
          throw new Error(payload && payload.error ? payload.error : 'Failed to create app.');
        }
        if (handOver('create_app', payload, tool)) return;
        setStatus('Opening the app', 'Redirecting to the new app.');
        api.navigate(payload.url);
      } catch (error) {
        fail(error, 'Failed to continue.');
      }
    }

    function runDownloadClone(clone) {
      if (!clone || typeof clone !== 'object') {
        return Promise.reject(new Error('Download is unavailable right now.'));
      }
      appendOutput(`$ ${clone.message}\n\n`);
      return ensureSocketReady().then((SocketConstructor) => new Promise((resolve, reject) => {
        const socket = new SocketConstructor();
        let settled = false;
        const settle = (fn, value) => {
          if (settled) return;
          settled = true;
          try {
            socket.close();
          } catch (_) {}
          fn(value);
        };
        socket.run({
          method: 'shell.run',
          client: DOWNLOAD_SHELL_CLIENT,
          params: {
            message: clone.message,
            path: clone.path,
            env: clone.env || { ...NON_INTERACTIVE_GIT_ENV },
          },
        }, (packet) => {
          if (!packet || typeof packet !== 'object') return;
          if (packet.type === 'stream') {
            const data = packet.data || {};
            if (typeof data.raw === 'string' && data.raw) appendOutput(data.raw);
            else if (data.json) appendOutput(`${JSON.stringify(data.json)}\n`);
            else if (data.json2) appendOutput(`${JSON.stringify(data.json2)}\n`);
            return;
          }
          if (packet.type === 'result') {
            const errors = packet.data && Array.isArray(packet.data.error) ? packet.data.error : [];
            if (errors.length > 0) {
              const failureMessage = errors.join('\n').trim() || 'Download failed.';
              appendOutput(`${failureMessage}\n`);
              settle(reject, new Error(failureMessage));
              return;
            }
            settle(resolve);
            return;
          }
          if (packet.type === 'error') {
            const failureMessage = typeof packet.data === 'string' && packet.data.trim()
              ? packet.data.trim()
              : 'Download failed.';
            appendOutput(`${failureMessage}\n`);
            settle(reject, new Error(failureMessage));
          }
        }).catch((error) => {
          settle(reject, error instanceof Error ? error : new Error(String(error || 'Download failed.')));
        });
      }));
    }

    async function submitDownload() {
      const ref = input.value.trim();
      const urlError = validateDownloadUrl(ref);
      if (urlError) {
        setMsg(urlError, 'error');
        focusInputAtEnd();
        return;
      }
      if (!(await requireName(downloadName))) return;
      const intent = state.downloadTarget;
      const targetInfo = DOWNLOAD_TARGETS[intent];
      const name = downloadName.input.value.trim();
      setBusy(true);
      resetOutput();
      // same progress text as the dialog
      setStatus(`Importing ${targetInfo.noun}`, `Cloning into PINOKIO_HOME/${targetInfo.dir} and preparing the destination folder.`);
      try {
        const prepared = await postJson('/launcher/download/prepare', { intent, ref, name });
        if (!prepared.response.ok || !prepared.payload || !prepared.payload.ok) {
          throw new Error(prepared.payload && prepared.payload.error ? prepared.payload.error : 'Failed to prepare download.');
        }
        const plan = prepared.payload;
        if (plan.existing && plan.url) {
          api.navigate(plan.url);
          return;
        }
        await runDownloadClone(plan.clone);
        const finalized = await postJson('/launcher/download/finalize', {
          intent,
          ref: plan.finalize && plan.finalize.ref ? plan.finalize.ref : ref,
          name: plan.finalize && plan.finalize.name ? plan.finalize.name : name,
          id: plan.finalize && plan.finalize.id ? plan.finalize.id : '',
        });
        if (!finalized.response.ok || !finalized.payload || !finalized.payload.ok || !finalized.payload.url) {
          throw new Error(finalized.payload && finalized.payload.error ? finalized.payload.error : 'Failed to finalize download.');
        }
        api.navigate(finalized.payload.url);
      } catch (error) {
        fail(error, 'Failed to continue.');
      }
    }

    // One send at a time. `state.busy` is only set once a send's checks have
    // passed, so a second Enter during those checks is held off here.
    let sending = false;
    function submit() {
      if (state.busy || sending) return;
      sending = true;
      state.menu = null;
      state.engaged = true;
      setMsg('');
      render();
      let sent;
      if (state.item === 'ask') sent = submitAsk();
      else if (state.item === 'create_app') sent = submitCreateApp();
      else if (state.item === 'create_plugin') sent = submitCreatePlugin();
      else sent = submitDownload();
      sent.finally(() => { sending = false; });
    }

    scope.addEventListener('click', () => toggleMenu('mode'));
    agentButton.addEventListener('click', () => toggleMenu('agent'));
    targetGroup.addEventListener('click', (event) => {
      const button = event.target.closest('[data-target]');
      if (button) setDownloadTarget(button.dataset.target);
    });
    input.addEventListener('focus', engage);
    input.addEventListener('pointerdown', engage);
    input.addEventListener('input', () => {
      setMsg('');
      if (isDownload()) suggestDownloadName();
      render();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      // Enter sends (so does Cmd/Ctrl+Enter, as in the dialog); Shift+Enter adds a line.
      // A URL has no lines, so in Download every Enter sends.
      const newline = event.shiftKey && !event.metaKey && !event.ctrlKey && !isDownload();
      if (newline) return;
      event.preventDefault();
      const nameField = activeName();
      if (nameField && !nameField.input.value.trim()) {
        // the name is still empty: go to it instead of showing an error
        state.engaged = true;
        render();
        nameField.input.focus();
        return;
      }
      submit();
    });
    [createName, downloadName].forEach((nameField) => {
      nameField.input.addEventListener('focus', engage);
      nameField.input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          submit();
        }
      });
    });
    go.addEventListener('click', submit);
    bindBar(root, inner, {
      trigger: '.home-ask-button',
      isBusy: () => state.busy,
      hasMenu: () => Boolean(state.menu),
      closeMenu: () => { state.menu = null; render(); },
      leave,
      fit: fitInput,
    });

    // The bar can take requests only while it is actually on screen: in
    // fullscreen mode the top navbar is hidden, and on phones only pages with the
    // main sidebar show the bar (see agent-bar.css).
    function isUsable() {
      const rect = field.getBoundingClientRect();
      if (rect.width < 160 || rect.height === 0) return false;
      if (rect.bottom <= 0 || rect.right <= 0) return false;
      if (rect.top >= window.innerHeight || rect.left >= window.innerWidth) return false;
      return window.getComputedStyle(field).visibility !== 'hidden';
    }
    function syncActive() {
      document.documentElement.classList.toggle('agent-bar-active', isUsable());
    }
    window.addEventListener('resize', syncActive);
    const header = h1.closest('header');
    if (header) {
      new MutationObserver(syncActive).observe(header, { attributes: true, attributeFilter: ['class', 'style'] });
    }

    function applyPrompt(text) {
      let prompt = typeof text === 'string' ? text : '';
      if (prompt.startsWith(PLUGIN_PROMPT_SEED)) prompt = prompt.slice(PLUGIN_PROMPT_SEED.length);
      state.prompt = prompt;
      if (isDownload()) return;
      setInputValue(state.item === 'create_plugin' ? `${PLUGIN_PROMPT_SEED}${prompt}` : prompt);
    }

    // A Create / Ask / Download button or a pre-filled link. Same fields the
    // dialog reads: type, mode, prompt, name, tool. No type means Create app.
    api.open = (defaults) => {
      if (!isUsable()) return false;
      if (state.busy) return true;
      const options = defaults && typeof defaults === 'object' ? defaults : {};
      const rawType = String(options.type || options.intent || '').trim();
      const type = rawType === 'ask' || rawType === 'create_plugin' ? rawType : 'create_app';
      const download = options.mode === 'download';
      // Importing a task package is not in the bar; the dialog still does it.
      if (download && !DOWNLOAD_TARGETS[type]) return false;

      loadTools();
      if (download) {
        setItem('download');
        setDownloadTarget(type);
      } else {
        setItem(type);
        const prompt = typeof options.prompt === 'string' ? options.prompt.trim() : '';
        if (prompt) applyPrompt(prompt);
        const name = typeof options.name === 'string' ? options.name.trim() : '';
        if (name && ITEMS[type].dir) {
          createName.setValue(name);
        }
        const tool = typeof options.tool === 'string' ? options.tool.trim().replace(/^\/+|\/+$/g, '') : '';
        if (tool) {
          // chosen for this request only, not remembered (same as the dialog)
          loadTools().then(() => {
            if (state.tools.some((entry) => entry.value === tool)) {
              state.tool = tool;
              render();
            }
          });
        }
      }
      render();
      focusInputAtEnd();
      return true;
    };

    render();
    syncActive();
    // The agents are read as the bar goes in, so the one that is remembered is
    // shown from the start, not only once the bar is first used.
    loadTools();
    return true;
  }

  // Phones, pages with the main sidebar: the top bar keeps only the logo and the
  // agent bar (see agent-bar.css), so what else was in it is offered in the
  // sidebar. Explore, Home Server and Remote are sidebar rows already. This adds
  // the rest, shown at phone widths only: back / forward / reload as one row of
  // three buttons at the top, and a "Window" section (split into 2 columns, split
  // into 2 rows, new window). Each row is added only if the header has that
  // button, and presses it, so it does exactly what the button does.
  function addPhoneSidebarRows() {
    const header = 'body.main-sidebar-page > header.navheader h1 > ';
    const nav = document.querySelector('.main-sidebar .main-sidebar-nav');
    if (!nav || !document.querySelector(header + '*')) return;
    if (nav.querySelector('.agent-bar-phone-only')) return;
    const closeSidebar = () => {
      const backdrop = document.querySelector('[data-main-sidebar-backdrop]');
      if (backdrop && !backdrop.hidden) backdrop.click();
    };
    const press = (selector) => () => {
      const target = document.querySelector(header + selector);
      closeSidebar();
      if (target) target.click();
    };
    const has = (selector) => Boolean(document.querySelector(header + selector));

    const history = [
      ['#back', 'fa-chevron-left', 'Back'],
      ['#forward', 'fa-chevron-right', 'Forward'],
      ['#refresh-page', 'fa-rotate-right', 'Reload'],
    ].filter((item) => has(item[0]));
    if (history.length) {
      const row = document.createElement('div');
      row.className = 'agent-bar-phone-only agent-bar-phone-navrow';
      history.forEach(([selector, icon, label]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = label;
        button.setAttribute('aria-label', label);
        const glyph = document.createElement('i');
        glyph.className = `fa-solid ${icon}`;
        glyph.setAttribute('aria-hidden', 'true');
        button.appendChild(glyph);
        button.addEventListener('click', press(selector));
        row.appendChild(button);
      });
      nav.insertBefore(row, nav.firstChild);
    }

    const windowRows = [
      ['a[href="/columns"]', 'fa-solid fa-table-columns', 'Split into 2 columns'],
      ['a[href="/rows"]', 'fa-solid fa-table-columns fa-rotate-270', 'Split into 2 rows'],
      ['#new-window', 'fa-solid fa-plus', 'New window'],
    ].filter((item) => has(item[0]));
    if (windowRows.length) {
      const section = document.createElement('div');
      section.className = 'main-sidebar-section agent-bar-phone-only';
      section.setAttribute('aria-label', 'Window');
      const title = document.createElement('div');
      title.className = 'main-sidebar-section-title';
      title.textContent = 'Window';
      section.appendChild(title);
      windowRows.forEach(([selector, icon, label]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tab agent-bar-phone-row';
        const glyph = document.createElement('i');
        glyph.className = icon;
        glyph.setAttribute('aria-hidden', 'true');
        const caption = document.createElement('div');
        caption.className = 'caption';
        caption.textContent = label;
        button.appendChild(glyph);
        button.appendChild(caption);
        button.addEventListener('click', press(selector));
        section.appendChild(button);
      });
      nav.insertBefore(section, nav.querySelector('.main-sidebar-section-connect'));
    }
  }

  // Whatever happened earlier, by the time the page has loaded the bar is either
  // in or it is not coming, and nothing stays held back.
  const finish = () => {
    mount();
    settle();
    addPhoneSidebarRows();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', finish);
  } else {
    finish();
  }
})(window, document);

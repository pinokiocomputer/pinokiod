// Agent bar: the sessions it starts or lists, shown in a docked window.
// On pages with the main sidebar and on app pages (Run).
//
// - Send (Ask, Create app, Create plugin) on a main-sidebar page: agent-bar.js
//   offers the started session to PinokioAgentBar.deliver. This file takes it
//   and shows the agent's own page (the page Pinokio opened before) in the
//   window. Download is not an agent session and still leaves the page.
// - "N running" in that bar: every running agent session, in workspaces and in
//   apps, and shells opened inside an app or in Pinokio's own folder. An app's
//   own running scripts are not listed. Grouped by where it runs. Each row can
//   be opened or stopped.
// - A shell picked on home (home-shell.js) is handed to PinokioAgentBar.openShell
//   and opens in the window like any other session.
// - App pages: the app's own bar (agent-bar-app.js) opens its sessions through
//   window.PinokioAgentDock, which this file provides there. Its "N running" is
//   the same count and the same list, with the app's own sessions first.
// - Every session you open becomes a tab along the bottom, and each can have its
//   own window on screen. The windows sit side by side in a row above the tabs,
//   the first against the right edge and each new one to its left (their tabs
//   run the same way), sharing the width; when one more would not fit
//   (four at most), the one that has been at the back longest is minimised. A
//   window you move or resize by hand leaves the row until the row is next laid
//   out (an open, a close, a minimise). The tabs and the windows follow you from
//   page to page, each window where and how big you left it.
// - The window's header is the same for every kind of session:
//     [Open app | Open plugin | Open folder]  [Stop]  [more]  |  [minimise] [dock to the side / float] [close]
//     more: Refresh, Open in a new tab, Terminal appearance
//   Minimise keeps the tab. Close removes the tab; the session keeps running and
//   stays in the bar's list. Stop ends it (asked twice), the way the session's
//   own page does.
// - Floating, the window is moved by its header and resized at any edge or
//   corner; it stays on screen and above the tabs. Docked to the side, the page
//   makes room and the panel's edge can be dragged; while it is showing it has
//   no tab, since its own header is always on screen.
// - Create app: the new app is added to the top of My Apps.
// - A session is only ever attached to while it is still running, so a page
//   change, a tab or Refresh never starts one. A tab whose session has ended
//   goes away.
(function (window, document) {
  'use strict';
  if (window.PinokioAgentBarPanel) return;
  window.PinokioAgentBarPanel = true;

  const STORE_ASKED = 'pinokio.agentBar.panel.asked';
  const OPEN_CLASS = 'agent-bar-panel-open';
  const STILL_CLASS = 'agent-bar-panel-still';
  const KEYBOARD_INSET = '--agent-dock-keyboard';
  // how long a session that was just started may take to show up as running
  const START_GRACE_MS = 20000;
  const REFRESH_MS = 5000;
  // with no tab and no list open, only the count in the bar depends on the list
  const IDLE_REFRESH_MS = 30000;
 
  // One list of tabs per window. In the layout shell every pane is a frame the
  // shell names by its pane id, and all panes share this storage: each keeps its
  // own list, or they would overwrite each other's and restore each other's windows.
  const paneId = (() => {
    try {
      return window.parent !== window && window.parent.PinokioLayout ? window.name : '';
    } catch (_) {
      return '';
    }
  })();
  const STORE_TABS = `pinokio.agentBar.dock.tabs${paneId ? `:${paneId}` : ''}`;

  const read = (key, fallback) => {
    try {
      const raw = window.sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  };
  const write = (key, value) => {
    try {
      if (value === null) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  };

  const root = document.documentElement;
  const release = () => root.classList.remove(OPEN_CLASS, STILL_CLASS);
  // Docked to the side, the width is yours: dragged at the panel's
  // edge and remembered (in localStorage, like the app page panel's width today).
  const STORE_WIDTH = 'pinokio.agentBar.dock.width';
  const MIN_WIDTH = 240; // the app page panel's own minimum
  const PAGE_MIN = 320;  // what is always left for the page
  const readWidth = () => {
    try {
      const value = parseInt(window.localStorage.getItem(STORE_WIDTH), 10);
      return Number.isFinite(value) ? value : 0;
    } catch (_) {
      return 0;
    }
  };
  const clampWidth = (width) => Math.max(MIN_WIDTH, Math.min(width, Math.max(MIN_WIDTH, window.innerWidth - PAGE_MIN)));
  function applyWidth() {
    const width = readWidth();
    // phones use the full width; with nothing remembered the panel keeps its own default
    if (!width || window.innerWidth <= 768) root.style.removeProperty('--agent-bar-panel-w');
    else root.style.setProperty('--agent-bar-panel-w', `${clampWidth(width)}px`);
  }
  applyWidth();
  window.addEventListener('resize', applyWidth);
  // Floating, a window is moved by its header and resized at any edge or corner.
  const FLOAT_MIN_W = 320;
  const FLOAT_MIN_H = 240;
  const FLOAT_EDGE = 8;  // kept clear of the screen's edges and of the top bar
  const FLOAT_TABS = 46; // kept clear at the bottom, where the tabs are
  // A window's box is { w, h, r, b }: its size, and how far its right and bottom
  // edges are from the screen's (so it keeps its place when the screen changes
  // size). It is set on the window's own element.
  function setFloat(element, value) {
    const box = value || {};
    const set = (name, number) => {
      if (Number.isFinite(number)) element.style.setProperty(name, `${Math.round(number)}px`);
      else element.style.removeProperty(name);
    };
    set('--agent-dock-float-w', box.w);
    set('--agent-dock-float-h', box.h);
    set('--agent-dock-float-r', box.r);
    set('--agent-dock-float-b', box.b);
  }
  // Where a window may be: under the top bar, above the tabs, inside the screen.
  function floatLimits() {
    const top = parseFloat(window.getComputedStyle(root).getPropertyValue('--agent-bar-panel-top')) || 46;
    return { left: FLOAT_EDGE, top: top + FLOAT_EDGE, right: window.innerWidth - FLOAT_EDGE, bottom: window.innerHeight - FLOAT_TABS };
  }
  // A box kept from the page before, brought inside the screen as it is now.
  function fitBox(box) {
    const limits = floatLimits();
    const w = Math.max(FLOAT_MIN_W, Math.min(box.w, limits.right - limits.left));
    const h = Math.max(FLOAT_MIN_H, Math.min(box.h, limits.bottom - limits.top));
    return {
      w,
      h,
      r: Math.max(FLOAT_EDGE, Math.min(box.r, window.innerWidth - limits.left - w)),
      b: Math.max(FLOAT_TABS, Math.min(box.b, window.innerHeight - limits.top - h)),
    };
  }

  let bar = null;
  let H = null;
  let tools = [];
  let sessions = [];
  let asked = read(STORE_ASKED, {});
  let menuOpen = false;
  // The sessions you have opened, one tab each. Besides the session itself a tab
  // remembers its window: `open` (it has a window on screen), `docked` (that
  // window is docked to the side), `z` (when it was last in front) and `box`
  // (where it was put and how big, once it has been moved or resized by hand).
  let tabs = read(STORE_TABS, []);
  if (!Array.isArray(tabs)) tabs = [];
  const MAX_OPEN = 4;
  const wins = new Map(); // key -> { key, element, part, session, embedTimer, watched, awaiting }
  let frontKey = '';
  let zCounter = tabs.reduce((highest, tab) => Math.max(highest, tab.z || 0), 0);
  const tabOf = (key) => tabs.find((tab) => tab.key === key) || null;
  const isOpen = (key) => {
    const tab = tabOf(key);
    return Boolean(tab && tab.open);
  };
  const openTabs = () => tabs.filter((tab) => tab.open);
  const saveTabs = () => write(STORE_TABS, tabs);
  // On a phone a window covers the whole page, so one that came back on a new
  // page would hide that anything changed. There it steps aside to its tab and
  // the new page shows. Loading the same page again brings it back as it was.
  const STORE_PAGE = `pinokio.agentBar.dock.page${paneId ? `:${paneId}` : ''}`;
  const pageNow = () => `${window.location.pathname}${window.location.search}`;
  const PAGE = pageNow();
  const cameFrom = read(STORE_PAGE, '');
  write(STORE_PAGE, PAGE);
  // a page may rewrite its own address after loading (the home page adds its
  // sort order): what is remembered is the address it was left at
  window.addEventListener('pagehide', () => write(STORE_PAGE, pageNow()));
  if (cameFrom && cameFrom !== PAGE && window.innerWidth <= 768 && tabs.some((tab) => tab.open)) {
    tabs.forEach((tab) => { tab.open = false; });
    saveTabs();
  }
  // A window was docked to the side on the page before this one: keep its room
  // from the first paint, so the page does not jump when it comes back.
  if (tabs.some((tab) => tab.open && tab.docked)) root.classList.add(OPEN_CLASS, STILL_CLASS);
  let dock = null;
  // True on an app page, where the app's own bar opens the sessions
  let APP = false;
  let toolsReady = false;
  let appCwd = '';
  const shellMenus = new Map();

  const cleanPath = (value) => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const snippet = (text, max) => {
    const line = String(text || '').trim().split('\n')[0];
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
  };
  // a shell is told apart by which shell it is and its session value
  const shellKey = (shellId, session) => (session ? `${shellId}?session=${session}` : shellId);
  function sessionKey(tail, cwd, session) {
    return `${tail}|${cleanPath(cwd)}|${session || ''}`;
  }

  // Pinokio's own folder, which the server puts on this script's tag
  const homeTag = document.querySelector('script[data-agent-bar-panel]');
  const homeDir = cleanPath(homeTag && homeTag.dataset.pinokioHome);

  // Where a folder is: a Pinokio workspace, an app (PINOKIO_HOME/api/<folder>),
  // a plugin, Pinokio's own folder, or some other folder (shown like a
  // workspace, by its name).
  function placeOf(rawPath) {
    const path = cleanPath(rawPath);
    if (homeDir && path === homeDir) return { placeKind: 'home', placeName: 'Pinokio home', folder: '', rootPath: path };
    const match = path.match(/^(.*?\/(api|workspaces|plugin)\/([^/]+))(?:\/|$)/);
    // the brain: the one folder every Ask from the home bar runs in
    if (!match && /\/brain$/.test(path)) return { placeKind: 'ask', placeName: 'Ask', folder: '', rootPath: path };
    if (!match) return { placeKind: 'workspace', placeName: path.split('/').filter(Boolean).pop() || 'folder', folder: '', rootPath: path };
    if (match[2] === 'workspaces') return { placeKind: 'workspace', placeName: match[3], folder: match[3], rootPath: match[1] };
    if (match[2] === 'plugin') return { placeKind: 'plugin', placeName: match[3], folder: match[3], rootPath: match[1] };
    let name = match[3];
    document.querySelectorAll('.home-app-line[data-path]').forEach((row) => {
      if (row.dataset.path === match[3] && row.dataset.name) name = row.dataset.name;
    });
    return { placeKind: 'app', placeName: name, folder: match[3], rootPath: match[1] };
  }

  // The pages of one agent session: `url` shows it in the panel (it attaches to
  // the session if it is running), `fullUrl` is its own full page.
  function agentUrls(href, cwd, session) {
    const params = new URLSearchParams();
    params.set('cwd', cwd);
    if (session) params.set('session', session);
    const full = new URLSearchParams(params);
    full.set('chrome', 'full');
    const base = String(href).split('?')[0];
    return { url: `${base}?${params.toString()}`, fullUrl: `${base}?${full.toString()}` };
  }

  // ---- what is running ------------------------------------------------------
  function readShells(shells) {
    const seen = new Set();
    const found = [];
    (Array.isArray(shells) ? shells : []).forEach((shell) => {
      if (!shell || shell.done) return;
      const group = typeof shell.group === 'string' ? shell.group : '';
      const id = typeof shell.id === 'string' ? shell.id : '';
      const queryIndex = group.indexOf('?');
      if (queryIndex > 0) {
        // an agent: its script, the folder it works in, and (if any) its session
        const { script, cwd, session } = H.readRunId(group);
        const tool = tools.find((item) => item.href && script.endsWith(H.pluginTail(item.href)));
        if (!tool || !cwd) return;
        const key = sessionKey(H.pluginTail(tool.href), cwd, session);
        if (seen.has(key)) return;
        seen.add(key);
        const place = placeOf(cwd);
        const urls = agentUrls(tool.href, cwd, session);
        found.push(Object.assign({
          key,
          ref: group,
          kind: 'agent',
          label: tool.label,
          iconSrc: tool.iconSrc || '',
          start: shell.start_time,
          url: urls.url,
          fullUrl: place.placeKind === 'app' ? '' : urls.fullUrl,
          tabUrl: urls.fullUrl,
          appHref: place.placeKind === 'app' ? `/p/${encodeURIComponent(place.folder)}` : '',
        }, place));
        return;
      }
      // A shell the user opened inside an app or in Pinokio's own folder.
      // Anything else (an app's own running scripts) was not started from a bar
      // and is not listed.
      if (!id.startsWith('shell/')) return;
      const place = placeOf(shell.path);
      if (place.placeKind !== 'app' && place.placeKind !== 'home') return;
      if (seen.has(id)) return;
      seen.add(id);
      const idQuery = id.indexOf('?');
      const shellId = idQuery < 0 ? id : id.slice(0, idQuery);
      const shellSession = idQuery < 0 ? '' : (new URLSearchParams(id.slice(idQuery + 1)).get('session') || '');
      found.push(Object.assign({
        key: shellKey(shellId, shellSession),
        ref: id,
        kind: 'shell',
        label: 'Shell',
        iconClass: 'fa-solid fa-terminal',
        start: shell.start_time,
        shellId,
        shellSession,
        url: '',
        fullUrl: '',
        appHref: place.placeKind === 'app' ? `/p/${encodeURIComponent(place.folder)}` : '',
      }, place));
    });
    found.sort((a, b) => Number(b.start || 0) - Number(a.start || 0));
    return found;
  }

  // A shell's page is only known to its app's own menu.
  function shellUrl(session) {
    if (!shellMenus.has(session.rootPath)) {
      shellMenus.set(session.rootPath, fetch(`/api/plugin/menu?workspace=${encodeURIComponent(session.rootPath)}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((payload) => (payload && payload.projectShell && Array.isArray(payload.projectShell.items) ? payload.projectShell.items : []))
        .catch(() => []));
    }
    return shellMenus.get(session.rootPath).then((items) => {
      const match = items.find((item) => {
        const href = item && typeof item.href === 'string' ? item.href.trim() : '';
        if (!href.startsWith('/shell/')) return false;
        let shellId = typeof item.shellId === 'string' ? item.shellId.trim() : '';
        if (!shellId) {
          try {
            shellId = `shell/${decodeURIComponent(href.split('?')[0].slice('/shell/'.length))}`;
          } catch (_) {
            shellId = '';
          }
        }
        return shellId.split('?')[0] === session.shellId;
      });
      if (!match) return '';
      const url = new URL(match.href.trim(), window.location.origin);
      if (session.shellSession) url.searchParams.set('session', session.shellSession);
      return `${url.pathname}${url.search}`;
    });
  }

  function loadTools() {
    return fetch('/api/plugin/menu')
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        const list = payload && Array.isArray(payload.menu) ? payload.menu : [];
        tools = list.map((plugin) => {
          const tool = H.mapPluginMenuToTools([plugin])[0];
          if (!tool) return null;
          tool.href = String(plugin.href).trim();
          return tool;
        }).filter(Boolean);
        toolsReady = tools.length > 0;
      })
      .catch(() => {});
  }

  // What the last look at the list of running sessions showed, as text. When the
  // next look shows the same, nothing on screen has to change, so nothing is
  // redrawn or saved: a redraw under the pointer swallows a click and resets a
  // Stop that is waiting for its second click.
  let lastLook = '';
  let lastRead = 0;
  // Resolves true only when the list of running sessions was actually read.
  function refresh() {
    if (document.hidden) return Promise.resolve(false);
    lastRead = Date.now();
    return fetch('/info/shells')
      .then((response) => {
        if (!response.ok) throw new Error('failed');
        return response.json();
      })
      .then((shells) => {
        sessions = readShells(shells);
        const seen = JSON.stringify([
          toolsReady,
          sessions.map((session) => [session.key, session.ref, session.start]),
          tabs.map((tab) => [tab.key, tab.open === true, inGrace(tab)]),
        ]);
        if (seen !== lastLook) {
          lastLook = seen;
          pruneTabs();
          renderChip();
          if (menuOpen) renderMenu();
          // an app page's bar draws its own "N running": it is told, and handed
          // the list that was just read
          window.dispatchEvent(new window.CustomEvent('pinokio:sessions-changed', { detail: { shells } }));
        }
        return true;
      })
      .catch(() => false);
  }
  // Loading a session's page starts the session if it is not running, and the
  // server's stop reaches further than one session. So before either, the list of
  // running sessions is read again and the session must be on it. It is matched
  // by its exact id when that is known, else by its key.
  function whenRunning(session, then) {
    refresh().then((read) => {
      const known = read && (session.kind === 'shell' || toolsReady);
      const live = known
        ? sessions.find((item) => (session.ref ? item.ref === session.ref : item.key === session.key))
        : null;
      if (live) then(live);
      else if (!known) toast('Could not check that this session is still running.');
      else toast(inGrace(session) ? 'This session is still starting. Try again in a moment.' : 'This session has already ended.');
    });
  }

  // The session in the panel counts as running from the moment it is started,
  // before Pinokio lists it.
  function listed() {
    const starting = tabs.filter((tab) => inGrace(tab) && !sessions.some((session) => session.key === tab.key));
    return starting.concat(sessions);
  }

  // ---- "N running" in the bar, and its list ----------------------------------
  let chip = null;
  let menu = null;

  function ensureChip() {
    if (APP) return false; // the app's own bar draws the count and the list (see offerDock)
    const top = document.querySelector('.agent-bar__top');
    const inner = document.querySelector('.agent-bar__inner');
    if (!top || !inner) return false;
    if (!chip) {
      chip = H.el('button', 'agent-bar__running');
      chip.type = 'button';
      chip.append(H.el('span', 'agent-bar__dot'), H.el('span', 'agent-bar__running-count'), H.el('span', 'agent-bar__running-word', 'running'));
      chip.addEventListener('click', () => setMenu(!menuOpen));
      chip.addEventListener('pointerenter', loadAppIcons);
    }
    if (chip.parentNode !== top) top.insertBefore(chip, top.querySelector('.agent-bar__agent'));
    if (!menu) {
      menu = H.el('div', 'agent-bar__menu agent-bar__menu--running');
      menu.dataset.menu = 'running';
      menu.hidden = true;
    }
    if (menu.parentNode !== inner) inner.appendChild(menu);
    return true;
  }

  function renderChip() {
    if (!ensureChip()) return;
    const count = listed().length;
    chip.hidden = count === 0;
    chip.querySelector('.agent-bar__running-count').textContent = String(count);
    chip.setAttribute('aria-label', `${count} running`);
    if (count === 0) setMenu(false);
  }

  function setMenu(open) {
    menuOpen = Boolean(open) && Boolean(menu);
    if (!menu) return;
    menu.hidden = !menuOpen;
    chip.classList.toggle('is-open', menuOpen);
    if (!menuOpen) return;
    bar.closeMenus();
    loadAppIcons();
    renderMenu();
    refresh();
  }

  // Each app's icon and title, for the app headings in the list. Asked for once per
  // page, when the pointer first reaches "N running" or the list is first opened.
  let appIcons = null;
  let appTitles = null;
  // called once they are in, for a list drawn somewhere other than this file's menu
  let iconsArrived = null;
  function loadAppIcons() {
    if (appIcons) return;
    appIcons = new Map();
    appTitles = new Map();
    fetch('/info/apps')
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        (payload && Array.isArray(payload.apps) ? payload.apps : []).forEach((app) => {
          if (app && app.name && app.icon) appIcons.set(app.name, app.icon);
          if (app && app.name && app.title) appTitles.set(app.name, app.title);
        });
        if (menuOpen) renderMenu();
        if (iconsArrived) iconsArrived();
      })
      .catch(() => {});
  }
  // A heading of the list. An app's starts with the app's icon. Its name is the
  // app's title: placeOf() only finds that on the home page, whose rows carry it;
  // on any other page it has the folder's name, and the title comes from the list.
  function placeTitle(place) {
    const title = H.el('div', 'agent-bar__menu-title');
    const name = (place.name === place.folder && appTitles && appTitles.get(place.folder)) || place.name;
    let src = (place.folder && appIcons && appIcons.get(place.folder)) || '';
    // an app without an icon of its own has Pinokio's, which comes in two colours
    if (src === '/pinokio-black.png' && document.body.classList.contains('dark')) src = '/pinokio-white.png';
    if (!src) {
      title.textContent = name;
      return title;
    }
    title.classList.add('agent-bar__menu-title--app');
    const img = H.el('img', 'agent-bar__menu-title-icon');
    img.alt = '';
    img.src = src;
    img.addEventListener('error', () => img.remove());
    title.append(img, H.el('span', 'agent-bar__menu-title-text', name));
    return title;
  }

  // `on` is given when the list is drawn in the app page's bar: `picked` closes
  // that bar's list, `changed` draws it again.
  function rowFor(session, on) {
    const icon = H.toolIcon({ iconSrc: session.iconSrc, iconClass: session.iconClass });
    const said = asked[session.key];
    // Two lines: what was asked (the agent's name when that is not known) with the
    // row's whole width, then the agent, how long ago it started, and whether its
    // window is on screen.
    const notes = [];
    if (said) notes.push(session.label);
    else if (session.placeKind === 'workspace') notes.push(session.placeName);
    notes.push(H.timeAgo(session.start));
    if (isOpen(session.key)) notes.push('on screen');
    const row = H.el('button', 'agent-bar__row');
    row.type = 'button';
    const text = H.el('span', 'agent-dock__listtext');
    text.append(
      H.el('span', 'agent-dock__listline', said ? snippet(said, 200) : session.label),
      H.el('span', 'agent-dock__listsub', notes.filter(Boolean).join(' · ')),
    );
    row.append(icon, text);
    row.addEventListener('click', () => {
      if (on && on.picked) on.picked();
      else setMenu(false);
      show(session);
    });
    // Stop on the row, shown on hover; a second click confirms
    const wrap = H.el('div', 'agent-dock__listrow');
    const stop = stopButton('agent-dock__liststop', () => stopSession(session, on && on.changed));
    wrap.append(row, stop);
    return wrap;
  }

  function renderMenu() {
    drawList(menu);
  }
  // The list, into `target`. On an app's page that app's own sessions come
  // first; everything else follows as on any other page.
  function drawList(target, on) {
    target.textContent = '';
    const here = APP && appCwd ? cleanPath(appCwd) : '';
    const isHere = (session) => Boolean(here) && session.placeKind === 'app' && cleanPath(session.rootPath) === here;
    const own = listed().filter(isHere);
    if (own.length) {
      target.appendChild(H.el('div', 'agent-bar__menu-title', 'This app'));
      own.forEach((session) => target.appendChild(rowFor(session, on)));
    }
    const list = listed().filter((session) => !isHere(session));
    const workspaces = list.filter((session) => session.placeKind === 'workspace');
    if (workspaces.length) {
      target.appendChild(H.el('div', 'agent-bar__menu-title', 'Workspaces'));
      workspaces.forEach((session) => target.appendChild(rowFor(session, on)));
    }
    const places = [];
    list.filter((session) => session.placeKind !== 'workspace').forEach((session) => {
      const name = session.placeKind === 'plugin' ? `Plugin: ${session.placeName}` : session.placeName;
      let place = places.find((item) => item.name === name);
      if (!place) {
        place = { name, folder: session.placeKind === 'app' ? session.folder : '', sessions: [] };
        places.push(place);
      }
      place.sessions.push(session);
    });
    places.forEach((place) => {
      target.appendChild(placeTitle(place));
      place.sessions.forEach((session) => target.appendChild(rowFor(session, on)));
    });
  }

  // ---- the windows ------------------------------------------------------------
  function iconButton(label, iconClass, onClick) {
    const button = H.el('button', 'agent-bar-panel__btn');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.appendChild(H.faIcon(iconClass));
    button.addEventListener('click', onClick);
    return button;
  }

  // One window, for one session. It is built the first time its session is opened
  // and removed when its tab is closed; minimised, it stays loaded and out of sight.
  function createWindow(key) {
    const element = H.el('aside', 'agent-bar-panel');
    element.setAttribute('aria-label', 'Agent session');
    element.dataset.open = 'false';
    const part = {};
    const win = { key, element, part, session: null, embedTimer: null };
    const header = H.el('div', 'agent-bar-panel__header');
    part.icon = H.el('span', 'agent-bar-panel__icon');
    const text = H.el('div', 'agent-bar-panel__text');
    part.title = H.el('div', 'agent-bar-panel__title');
    part.sub = H.el('div', 'agent-bar-panel__sub');
    text.append(part.title, part.sub);
    // One header for every kind of session.
    //   [Open app | Open plugin | Open folder]  [Stop]  [more]  |  [minimise] [dock to the side / float] [close]
    //   more: Refresh, Open in a new tab, Terminal appearance
    const goWhere = () => {
      const place = win.session && where(win.session);
      if (place) place.run();
    };
    part.open = H.el('button', 'agent-bar-panel__open', 'Open app');
    part.open.type = 'button';
    part.open.addEventListener('click', goWhere);
    part.stop = stopButton('agent-dock__stop', () => { if (win.session) stopSession(win.session); });
    part.more = iconButton('More', 'fa-solid fa-ellipsis', () => setMore(win, part.moreMenu.hidden));
    part.moreMenu = H.el('div', 'agent-dock__more');
    part.moreMenu.hidden = true;
    const moreRow = (label, iconClass, onClick) => {
      const row = H.el('button', 'agent-dock__more-row');
      row.type = 'button';
      row.append(H.faIcon(iconClass), H.el('span', '', label));
      row.addEventListener('click', () => {
        setMore(win, false);
        onClick();
      });
      part.moreMenu.appendChild(row);
      return row;
    };
    // a narrow window has no room for the "Open ..." button in its header, so it is a row here
    part.whereRow = moreRow('Open app', 'fa-solid fa-arrow-right', goWhere);
    part.whereRow.dataset.row = 'where';
    moreRow('Refresh', 'fa-solid fa-rotate-right', () => reload(win));
    moreRow('Open in a new tab', 'fa-solid fa-arrow-up-right-from-square', () => {
      const session = win.session;
      const url = session && (session.tabUrl || session.fullUrl || session.url);
      // opened inside a top-level Pinokio window, which in the desktop app is what
      // carries the bar the window is dragged by
      if (url) whenRunning(session, () => window.open(`/?page=${encodeURIComponent(url)}`, '_blank', 'noopener'));
    });
    // the session page's own appearance button, pressed from here (see embed below). Its
    // "sync size" button has no row: Refresh reloads the page, which sends the size too.
    part.termLook = moreRow('Terminal appearance', 'fa-solid fa-sliders', () => pressInPage(win, '.terminal-config-button'));
    // always in the header, between the window's other two controls, where a window's
    // maximise / restore button usually is
    part.wide = iconButton('Dock to the side', 'fa-solid fa-table-columns', () => toggleDocked(win));
    part.wide.classList.add('agent-dock__wide');
    header.append(part.icon, text, part.open, part.stop, part.more, H.el('span', 'agent-dock__sep'),
      iconButton('Minimise', 'fa-solid fa-minus', () => minimise(key)),
      part.wide,
      iconButton('Close (keeps running)', 'fa-solid fa-xmark', () => close(key)));
    part.frame = document.createElement('iframe');
    part.frame.className = 'agent-bar-panel__frame';
    part.frame.title = 'Agent session';
    part.frame.setAttribute('allow', 'fullscreen *;');
    part.frame.setAttribute('allowfullscreen', '');
    element.append(header, part.moreMenu, part.frame);
    document.body.appendChild(element);
    // the edge to drag when docked to the side
    part.resizer = H.el('div', 'agent-dock__resizer');
    part.resizer.setAttribute('role', 'separator');
    part.resizer.setAttribute('aria-orientation', 'vertical');
    part.resizer.setAttribute('aria-label', 'Resize the panel');
    part.resizer.tabIndex = 0;
    element.appendChild(part.resizer);
    bindResizer(win);
    bindFloatGrips(win);
    part.frame.addEventListener('load', () => embed(win));
    // A narrow window keeps room for the title: under 600px "Open ..." moves into
    // the more menu, and under 440px Stop is its icon (see the styles).
    const fitHeader = () => {
      const width = element.getBoundingClientRect().width;
      element.dataset.narrow = String(width < 600);
      element.dataset.tight = String(width < 440);
    };
    fitHeader();
    if (typeof window.ResizeObserver === 'function') new window.ResizeObserver(fitHeader).observe(element);
    else window.addEventListener('resize', fitHeader);
    // pressed anywhere, it comes to the front (a press inside its page is seen in start)
    element.addEventListener('pointerdown', () => { if (frontKey !== key) focus(key); }, true);
    wins.set(key, win);
    // the session's files, shown in this window (agent-bar-files.js)
    if (window.PinokioAgentBarFiles) window.PinokioAgentBarFiles.attach(win);
    return win;
  }

  // The windows start under the top bar, wherever that ends on this page.
  function syncTop() {
    // under whatever holds the bar: the top bar, or on a phone's app page the strip
    const barRoot = document.querySelector('.agent-bar');
    const header = (barRoot && barRoot.closest('header.navheader, .mobile-bottom-nav'))
      || document.querySelector('body > header.navheader');
    const bottom = header ? Math.max(0, Math.round(header.getBoundingClientRect().bottom)) : 0;
    root.style.setProperty('--agent-bar-panel-top', `${bottom}px`);
  }

  function describe(session) {
    const said = asked[session.key];
    const agent = session.label;
    // On its own app's page the app's name says nothing; nor does the folder of a home Ask
    if (session.placeKind === 'ask' || (APP && session.placeKind === 'app' && cleanPath(session.rootPath) === cleanPath(appCwd))) {
      return { title: said ? snippet(said, 70) : agent, sub: said ? `${agent} · started ${H.timeAgo(session.start)}` : `started ${H.timeAgo(session.start)}` };
    }
    if (session.placeKind === 'workspace') {
      return { title: said ? snippet(said, 70) : `Workspace ${session.placeName}`, sub: said ? `${agent} · ${session.placeName}` : `${agent} · started ${H.timeAgo(session.start)}` };
    }
    const name = session.placeKind === 'plugin' ? `Plugin: ${session.placeName}` : session.placeName;
    return { title: name, sub: said ? `${agent} · ${snippet(said, 60)}` : `${agent} · started ${H.timeAgo(session.start)}` };
  }

  // Floating windows sit side by side in a row along the bottom, above the tabs,
  // against the right edge: the first one opened is rightmost and each new one
  // lands to its left, so the ones already up do not move. Their tabs run the
  // same way (see the styles). They share the width.
  // A window can be dragged or resized out of the row by hand (`free`, with its
  // own box). That lasts until the row is next laid out, or until its header or
  // an edge is double-clicked.
  const ROW_WIDTH = 440; // as wide as a window gets in the row
  const ROW_MIN = 360;   // narrower than this and a terminal is cramped: one is minimised instead
  // On a narrow screen (a phone) a window takes the whole screen, so one at a time.
  const narrow = () => window.innerWidth <= 768;
  const ROW_GAP = 12;
  const ROW_SIDE = 16;
  const inRow = (tab) => tab.open === true && !tab.docked;
  // the room the row has: left of a window docked to the side, if there is one
  function rowRoom() {
    const docked = tabs.find((tab) => tab.open && tab.docked);
    const dockedWin = docked ? wins.get(docked.key) : null;
    const taken = dockedWin ? dockedWin.element.getBoundingClientRect().width : 0;
    const right = ROW_SIDE + taken;
    return { right, width: window.innerWidth - right - FLOAT_EDGE };
  }
  const rowCapacity = () => (narrow() ? 1 : Math.max(1, Math.min(MAX_OPEN, Math.floor((rowRoom().width + ROW_GAP) / (ROW_MIN + ROW_GAP)))));
  function tile(keep) {
    // Every floating window is in the row whenever the row is laid out. A window
    // dragged or resized by hand stays where it was put only until then (the next
    // open, minimise, close or dock), so the row can never be laid out under it.
    // `keep` is for a page change: nothing was opened or closed, so every window
    // comes back as it was, the hand-placed ones where they were put.
    if (!keep) tabs.forEach((tab) => { delete tab.box; });
    const row = tabs.filter(inRow);
    if (!row.length) return;
    // one that came back into the row may be one too many: the one longest at the back gives way
    if (row.length > rowCapacity()) {
      const oldest = row.slice().sort((a, b) => (a.z || 0) - (b.z || 0))[0];
      minimise(oldest.key);
      return;
    }
    const room = rowRoom();
    const width = Math.max(FLOAT_MIN_W, Math.min(ROW_WIDTH, Math.floor((room.width - ROW_GAP * (row.length - 1)) / row.length)));
    row.forEach((tab, index) => {
      const win = wins.get(tab.key);
      if (!win) return;
      // counted from the right edge: the first one opened is rightmost, each later one to its left
      setFloat(win.element, tab.box ? fitBox(tab.box) : { w: width, r: room.right + index * (width + ROW_GAP), b: FLOAT_TABS });
    });
  }
  // The row holds only as many as fit: the one that has been at the back longest
  // is minimised (its tab stays) until the rest do. `room` leaves space for one more.
  function fitRow(room) {
    const most = rowCapacity() - (room ? 1 : 0);
    let guard = 0;
    while (tabs.filter(inRow).length > Math.max(0, most) && guard < 8) {
      guard += 1;
      const oldest = tabs.filter(inRow).sort((a, b) => (a.z || 0) - (b.z || 0))[0];
      if (!oldest) break;
      minimise(oldest.key);
    }
  }
  function applyBox(win, tab, keep) {
    if (tab.docked) setFloat(win.element, null);
    tile(keep);
  }
  // Back into the row, from wherever it was dragged or however it was resized.
  function joinRow(win) {
    const tab = tabOf(win.key);
    if (!tab || tab.docked) return;
    // it counts as the newest, so it is not the one minimised to make room for itself
    zCounter += 1;
    tab.z = zCounter;
    fitRow();
    tile();
    saveTabs();
  }
  // The page makes room only for a window that is docked to the side.
  function syncSide(still) {
    const side = tabs.some((tab) => tab.open && tab.docked);
    if (still) root.classList.add(STILL_CLASS);
    root.classList.toggle(OPEN_CLASS, side);
    if (still) window.setTimeout(() => root.classList.remove(STILL_CLASS), 300);
  }
  // In front: on top of the other windows, and its tab is the marked one.
  function focus(key) {
    const tab = tabOf(key);
    if (!tab) return;
    frontKey = key;
    zCounter += 1;
    tab.z = zCounter;
    openTabs().slice().sort((a, b) => (a.z || 0) - (b.z || 0)).forEach((item, index) => {
      const win = wins.get(item.key);
      if (!win) return;
      win.element.style.setProperty('--agent-dock-order', String(index + 1));
      win.element.dataset.front = String(item.key === key);
    });
    saveTabs();
    renderTabs();
  }

  // Puts a session on screen, in its own window. `launchUrl` is given only for a
  // session the bar has just started (it carries the prompt); otherwise the
  // session's own page is loaded, which attaches to it. A window that already has
  // its session's page keeps it.
  function open(session, options) {
    const settings = options || {};
    // a desktop app's launch has a card of its own and no window (agent-bar-launch.js)
    if (settings.launchUrl && !settings.window && window.PinokioAgentBarLaunch && window.PinokioAgentBarLaunch.take(session, settings.launchUrl, { tools, open, show })) return;
    syncTop();
    let tab = tabOf(session.key);
    const fresh = !tab || !tab.open;
    if (fresh && openTabs().length >= MAX_OPEN) {
      // the one that has been at the back longest makes room
      const oldest = openTabs().slice().sort((a, b) => (a.z || 0) - (b.z || 0))[0];
      if (oldest) minimise(oldest.key);
    }
    const startedHere = settings.launchUrl ? Date.now() : ((tab && tab.startedHere) || session.startedHere || 0);
    const data = stored(Object.assign({}, session, { startedHere }));
    if (tab) Object.assign(tab, data);
    else {
      tab = data;
      tabs.push(tab);
    }
    // a narrow screen shows one window at a time
    if (narrow()) openTabs().forEach((other) => { if (other.key !== tab.key) minimise(other.key); });
    // if the row is full, one is minimised to make room
    if (fresh && !tab.docked) fitRow(true);
    tab.open = true;
    const win = wins.get(tab.key) || createWindow(tab.key);
    const part = win.part;
    win.session = Object.assign({}, session, { startedHere });
    const info = describe(win.session);
    part.icon.textContent = '';
    part.icon.appendChild(H.toolIcon({ iconSrc: session.iconSrc, iconClass: session.iconClass }));
    part.title.textContent = info.title;
    part.sub.textContent = info.sub;
    // where this session lives
    const place = where(win.session);
    part.open.hidden = !place;
    if (place) part.open.textContent = place.label;
    part.whereRow.dataset.none = String(!place);
    if (place) part.whereRow.lastChild.textContent = place.label;
    disarm(part.stop);
    setMore(win, false);
    const frameUrl = settings.launchUrl || session.url;
    if (frameUrl && (settings.launchUrl || !part.frame.dataset.url)) {
      part.frame.dataset.url = frameUrl;
      // Restoring a session must leave focus on the page that just opened.
      part.frame.toggleAttribute('data-skip-startup-focus', settings.still === true);
      part.frame.src = frameUrl;
      embedSoon(win);
    }
    win.element.dataset.docked = String(tab.docked === true);
    applyBox(win, tab, settings.keep);
    syncWide(win);
    if (settings.still) win.element.classList.add('agent-bar-panel--still');
    win.element.getBoundingClientRect();
    win.element.dataset.open = 'true';
    if (settings.still) window.setTimeout(() => win.element.classList.remove('agent-bar-panel--still'), 300);
    syncSide(settings.still === true);
    focus(tab.key);
    tile(settings.keep);
    renderChip();
    if (menuOpen) renderMenu();
    // opened by you (a tab, a row, a send), not brought back by a page change
    if (!settings.still) wantKeyboard(tab.key);
  }

  // ---- the dock ---------------------------------------------------------------
  // The one button that depends on where a session lives.
  function where(session) {
    if (session.placeKind === 'app') {
      const href = session.appHref || `/p/${encodeURIComponent(session.folder)}`;
      const page = (value) => decodeURIComponent(String(value).split('?')[0]).split('/').slice(0, 3).join('/');
      if (page(window.location.pathname) === page(href)) return null; // already on this app's page
      return { label: 'Open app', run: () => leaveFor(href) };
    }
    if (session.placeKind === 'plugin') {
      return { label: 'Open plugin', run: () => leaveFor(`/plugin?path=${encodeURIComponent(`plugin/${session.folder}`)}`) };
    }
    // a workspace: its folder, in the system's file explorer (as "Open in File Explorer" does)
    return {
      label: 'Open folder',
      run: () => {
        fetch('/openfs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: session.rootPath, mode: 'open' }),
        }).then((response) => {
          if (!response.ok) throw new Error('failed');
        }).catch(() => toast('Could not open the folder.'));
      },
    };
  }

  // Stop asks once more before it acts: the first click arms it, the second stops.
  function stopButton(className, run) {
    const button = H.el('button', className);
    button.type = 'button';
    button.title = 'Stop this session';
    button.append(H.faIcon('fa-solid fa-stop'), H.el('span', '', 'Stop'));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (button.dataset.armed === 'true') {
        // the second half of a double-click is not a confirmation
        if (Date.now() - button.armedAt < 600) return;
        disarm(button);
        run();
        return;
      }
      button.dataset.armed = 'true';
      button.armedAt = Date.now();
      button.lastChild.textContent = 'Confirm stop';
      button.armTimer = window.setTimeout(() => disarm(button), 4000);
    });
    return button;
  }
  function disarm(button) {
    if (!button) return;
    window.clearTimeout(button.armTimer);
    button.dataset.armed = 'false';
    button.lastChild.textContent = 'Stop';
  }
  // Reload the session's own page. It attaches to the session and carries no
  // prompt; a session that is not running is not reloaded, since that would start it.
  function reload(win) {
    const session = win.session;
    if (!session || !session.url) return;
    whenRunning(session, () => {
      if (!wins.has(win.key)) return;
      win.part.frame.dataset.url = session.url;
      win.part.frame.removeAttribute('data-skip-startup-focus');
      win.part.frame.src = session.url;
      embedSoon(win);
    });
  }

  // Socket.js declares `class Socket` at the top level. That makes `Socket` a
  // global name, but not a property of window, so both are looked at (as
  // Pinokio's own common.js and layout.js do).
  /* global Socket */
  const socketClass = () => {
    if (typeof window.Socket === 'function') return window.Socket;
    return typeof Socket === 'function' ? Socket : null;
  };
  function ensureSocket() {
    if (socketClass()) return Promise.resolve(socketClass());
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/Socket.js';
      script.async = true;
      script.onload = () => (socketClass() ? resolve(socketClass()) : reject(new Error('socket')));
      script.onerror = () => reject(new Error('socket'));
      (document.head || document.documentElement).appendChild(script);
    });
  }
  // Ends a session the way its own page's Stop does: an agent by its running key
  // (kernel.api.stop), a shell by its id (kernel.bin.shell_kill).
  // Only a session that is running right now is stopped (see whenRunning).
  // `sent` (optional) is called once the request is on its way.
  function stopSession(session, sent) {
    whenRunning(session, (live) => {
      const request = live.kind === 'shell'
        ? { method: 'kernel.bin.shell_kill', params: { id: live.ref } }
        : { method: 'kernel.api.stop', params: { id: live.ref } };
      ensureSocket().then((SocketConstructor) => {
        const socket = new SocketConstructor();
        const done = () => {
          try {
            socket.close();
          } catch (_) {}
        };
        Promise.resolve(socket.run(request, () => {})).then(done, done);
        window.setTimeout(done, 4000);
        // it is gone from here at once; the list is read again to confirm
        close(session.key);
        sessions = sessions.filter((item) => item.ref !== live.ref);
        lastLook = ''; // taken off the list here, before the server has: the next look redraws whatever it shows
        renderChip();
        if (menuOpen) renderMenu();
        if (sent) sent();
        window.setTimeout(refresh, 1200);
        // a stop that did not go through is said, not hidden behind the closed window
        window.setTimeout(() => refresh().then((read) => {
          if (read && sessions.some((item) => item.ref === live.ref)) toast(`${live.label} is still running. Stop did not go through.`);
        }), 5000);
      }).catch(() => toast('Could not stop this session.'));
    });
  }

  let toastNode = null;
  let toastTimer = null;
  function toast(text) {
    if (!toastNode) {
      toastNode = H.el('div', 'agent-dock__toast');
      toastNode.setAttribute('role', 'status');
      document.body.appendChild(toastNode);
    }
    toastNode.textContent = '';
    toastNode.appendChild(H.el('span', '', text));
    toastNode.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toastNode.hidden = true; }, 9000);
  }

  // ---- the session's own page, inside the window ---------------------------------
  // The page (terminal.ejs, shell.ejs) has a row of its own above the terminal:
  // Run/Stop, Save task, a status line and two terminal buttons. Inside the window
  // the header already has Stop, so that row is folded away and the terminal fills
  // the window. The appearance button is pressed from the more menu, and its
  // "Terminal appearance" menu opens at the top right of the page as it always did.
  // The page itself is not changed: this is styling added to its document while
  // it is shown here. Its full page ("Open in a new tab") looks as before.
  const EMBED_STYLE = `
    html.pinokio-dock-embed .navheader2 {
      position: relative !important;
      z-index: 1600;
      height: 0 !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      overflow: visible !important;
    }
    html.pinokio-dock-embed .navheader2 .runner {
      height: 0 !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
    }
    html.pinokio-dock-embed .navheader2 .runner > *:not(.terminal-runner-utilities) {
      display: none !important;
    }
    html.pinokio-dock-embed .terminal-runner-utilities {
      position: absolute !important;
      top: 0;
      right: 8px;
      height: 0;
      margin: 0 !important;
    }
    html.pinokio-dock-embed .terminal-runner-utilities button.terminal-utility-button {
      visibility: hidden !important;
      width: 0 !important;
      min-width: 0 !important;
      height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      overflow: hidden !important;
    }
    html.pinokio-dock-embed .terminal-config-menu {
      top: 8px !important;
      right: 0 !important;
    }
  `;
  function keepTerminalTapInFrame(panel, doc) {
    let releaseTimer = null;
    let releaseLayout;
    const releaseInset = () => {
      if (releaseTimer === null) return;
      window.clearTimeout(releaseTimer);
      releaseTimer = null;
      panel.style.removeProperty(KEYBOARD_INSET);
      releaseLayout?.();
      releaseLayout = null;
    };
    doc.addEventListener('pointerdown', (event) => {
      if (!narrow() || !event.isPrimary || (event.pointerType !== 'touch' && event.pointerType !== 'pen')
        || !event.target.closest?.('#terminal')) return;
      // Focusing the terminal on touch-down can open the keyboard before Safari
      // sends the tap's mouse events. Keep the iframe under that tap until it ends.
      if (releaseTimer === null) {
        panel.style.setProperty(KEYBOARD_INSET, root.style.getPropertyValue(KEYBOARD_INSET) || '0px');
        if (window.frameElement) releaseLayout = window.parent.PinokioLayoutViewport?.hold();
      }
      // Recover if the browser never sends a click or cancellation.
      window.clearTimeout(releaseTimer);
      releaseTimer = window.setTimeout(releaseInset, 1000);
    }, true);
    doc.addEventListener('click', () => {
      const timer = releaseTimer;
      if (timer === null) return;
      window.requestAnimationFrame(() => {
        if (releaseTimer === timer) releaseInset();
      });
    }, true);
    doc.addEventListener('pointercancel', releaseInset, true);
    doc.defaultView.addEventListener('pagehide', releaseInset);
  }

  function embed(win) {
    let doc = null;
    try {
      doc = win.part.frame ? win.part.frame.contentDocument : null;
    } catch (_) {
      return null;
    }
    if (!doc || !doc.documentElement || !doc.head || !doc.body) return null;
    if (!doc.getElementById('agent-dock-embed')) {
      const style = doc.createElement('style');
      style.id = 'agent-dock-embed';
      style.textContent = EMBED_STYLE;
      doc.head.appendChild(style);
      doc.documentElement.classList.add('pinokio-dock-embed');
      if (window.visualViewport) keepTerminalTapInFrame(win.element, doc);
    }
    watchTerminal(win, doc);
    return doc;
  }

  // What shows around the terminal's text: its side padding, the scrollbar's
  // track, and the last partial row and column. All of that has the terminal's own
  // background, which on a light Pinokio is white. An agent that draws its own
  // dark screen (most do) fills every cell, so it ends up as a dark screen inside
  // a white frame. Here that frame takes the colour the agent's screen has: the
  // background of the cells at the corners of the screen, read from the terminal
  // itself. A terminal that draws no background of its own is left as it is.
  const ANSI_16 = ['#000000', '#cd0000', '#00cd00', '#cdcd00', '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5',
    '#7f7f7f', '#ff0000', '#00ff00', '#ffff00', '#5c5cff', '#ff00ff', '#00ffff', '#ffffff'];
  const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
  const hex = (red, green, blue) => `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  function paletteColour(index, theme) {
    if (index < 16) return (theme && theme[ANSI_NAMES[index]]) || ANSI_16[index];
    if (index < 232) {
      const step = (value) => (value === 0 ? 0 : 55 + value * 40);
      const cube = index - 16;
      return hex(step(Math.floor(cube / 36)), step(Math.floor(cube / 6) % 6), step(cube % 6));
    }
    const grey = 8 + (index - 232) * 10;
    return hex(grey, grey, grey);
  }
  // The background a cell was drawn with, or '' when it has the terminal's default.
  function cellColour(term, x, y) {
    try {
      const line = term.buffer.active.getLine(y);
      const cell = line && line.getCell(x);
      if (!cell || cell.isBgDefault()) return '';
      if (cell.isBgRGB()) {
        const value = cell.getBgColor();
        return hex((value >> 16) & 255, (value >> 8) & 255, value & 255);
      }
      if (cell.isBgPalette()) return paletteColour(cell.getBgColor(), term.options && term.options.theme);
    } catch (_) {}
    return '';
  }
  // The terminal of a session's page (its window object), once the page has made one.
  function terminalOf(view) {
    const settings = view && view.PinokioTerminalSettings;
    return settings && settings.terminals && typeof settings.terminals.values === 'function'
      ? settings.terminals.values().next().value || null
      : null;
  }
  function paintAround(doc) {
    const view = doc.defaultView;
    const viewport = doc.querySelector('.xterm-viewport');
    if (!view || !viewport) return;
    const term = terminalOf(view);
    let colour = '';
    if (term && term.buffer && term.buffer.active && term.cols > 0 && term.rows > 0) {
      // the screen as it is now (not the scrollback): its two bottom corners must agree
      const bottom = term.buffer.active.baseY + term.rows - 1;
      const left = cellColour(term, 0, bottom);
      const right = cellColour(term, term.cols - 1, bottom);
      if (left && left === right) colour = left;
    }
    const root = doc.documentElement;
    if (colour) {
      // set every time: the terminal puts its own background back whenever its theme is applied
      root.dataset.dockPaint = colour;
      viewport.style.backgroundColor = colour;
      doc.body.style.backgroundColor = colour;
      // the scrollbar's track follows: dark on a dark screen
      const [red, green, blue] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
      viewport.style.colorScheme = (red * 299 + green * 587 + blue * 114) / 1000 < 128 ? 'dark' : 'light';
    } else if (root.dataset.dockPaint) {
      // the agent's screen is gone (it exited, or cleared to the default): back to the terminal's own
      delete root.dataset.dockPaint;
      const theme = term && term.options ? term.options.theme : null;
      viewport.style.backgroundColor = (theme && theme.background) || '';
      viewport.style.colorScheme = '';
      doc.body.style.backgroundColor = '';
    }
  }
  // The frame is looked at when the terminal has drawn something, not on a timer:
  // a terminal that sits idle costs nothing. A page makes its terminal some time
  // after it loads (it may ask for permission first), so until there is one the
  // page is watched for it.
  function watchTerminal(win, doc) {
    if (win.watched === doc) return;
    const term = terminalOf(doc.defaultView);
    if (!term || typeof term.onRender !== 'function') {
      if (win.awaiting && win.awaiting.doc === doc) return;
      if (win.awaiting) win.awaiting.observer.disconnect();
      const observer = new MutationObserver(() => watchTerminal(win, doc));
      observer.observe(doc.body, { childList: true, subtree: true });
      win.awaiting = { doc, observer };
      return;
    }
    if (win.awaiting) win.awaiting.observer.disconnect();
    win.awaiting = null;
    win.watched = doc;
    let due = 0;
    term.onRender(() => {
      if (due) return;
      due = window.setTimeout(() => {
        due = 0;
        paintAround(doc);
      }, 400);
    });
    paintAround(doc);
    giveKeyboard(win);
  }

  // ---- the keyboard goes where you just went ------------------------------------
  // Clicking a tab or a row of the running list, or sending, puts the cursor in
  // that window's terminal, so you can type at once. Its page may still be
  // loading, so the wish is kept for a few seconds and granted when the terminal
  // is there (see watchTerminal). Not on a phone, where it would bring the
  // keyboard up on every tap.
  const KEYBOARD_WAIT_MS = 10000;
  let keyboardFor = { key: '', until: 0 };
  function giveKeyboard(win) {
    if (keyboardFor.key !== win.key) return;
    if (Date.now() > keyboardFor.until) {
      keyboardFor = { key: '', until: 0 };
      return;
    }
    try {
      const view = win.part.frame.contentWindow;
      const term = terminalOf(view);
      if (!term || typeof term.focus !== 'function') return;
      view.focus();
      term.focus();
      keyboardFor = { key: '', until: 0 };
    } catch (_) {}
  }
  function wantKeyboard(key) {
    if (narrow()) return;
    keyboardFor = { key, until: Date.now() + KEYBOARD_WAIT_MS };
    const win = wins.get(key);
    if (win) giveKeyboard(win);
  }

  // A page that has just started loading: styled as early as its document is
  // there, so its own row does not flash before the page has finished loading.
  function embedSoon(win) {
    window.clearInterval(win.embedTimer);
    let tries = 0;
    win.embedTimer = window.setInterval(() => {
      tries += 1;
      embed(win);
      if (tries > 60 || !wins.has(win.key)) window.clearInterval(win.embedTimer);
    }, 50);
  }
  function pressInPage(win, selector) {
    const doc = embed(win);
    const button = doc && doc.querySelector(selector);
    if (button) button.click();
  }

  function setMore(win, open) {
    const part = win.part;
    if (!part.moreMenu) return;
    if (open) {
      const doc = embed(win);
      part.termLook.hidden = !(doc && doc.querySelector('.terminal-config-button'));
    }
    part.moreMenu.hidden = !open;
    part.more.classList.toggle('is-open', Boolean(open));
  }

  // App pages: the app's own bar (agent-bar-app.js) opens its sessions here.
  // A launch address is built the way the page's own panel builds it
  // (normalizeLaunchUrl in app.ejs): the app's folder, and the prompt if any.
  function launchAddress(rawUrl, prompt) {
    let url;
    try {
      url = new URL(rawUrl, window.location.origin);
    } catch (_) {
      return null;
    }
    if (url.origin !== window.location.origin) return null;
    const path = url.pathname;
    if (path.startsWith('/run/plugin/') || path.startsWith('/pinokio/run/plugin/')
      || (path.startsWith('/run/api/') && /\/pinokio\.js$/i.test(path))) {
      if (appCwd && !url.searchParams.has('cwd')) url.searchParams.set('cwd', appCwd);
      url.searchParams.set('ask_ai', '1');
      url.searchParams.delete('prompt');
      if (prompt) url.searchParams.set('prompt', prompt);
    }
    return url;
  }
  // The session an address belongs to: the running one, as the list has it, or
  // one made up from the address (a session that is only being started now).
  // `folder` is where a shell that is being started runs, when it is not this
  // page's own app (a shell opened from home).
  function sessionAt(url, label, folder) {
    const sessionId = url.searchParams.get('session') || '';
    const address = `${url.pathname}${url.search}`;
    if (url.pathname.startsWith('/shell/')) {
      let shellId = '';
      try {
        shellId = `shell/${decodeURIComponent(url.pathname.slice('/shell/'.length))}`;
      } catch (_) {
        return null;
      }
      const running = sessions.find((item) => item.kind === 'shell' && item.shellId === shellId && (item.shellSession || '') === sessionId);
      if (running) return Object.assign({}, running, { url: address, tabUrl: address });
      const place = placeOf(folder || appCwd);
      return Object.assign({
        key: shellKey(shellId, sessionId), kind: 'shell', label: label || 'Shell',
        iconClass: 'fa-solid fa-terminal', start: Date.now(), shellId, shellSession: sessionId,
        url: address, fullUrl: '', tabUrl: address,
        appHref: place.placeKind === 'app' ? `/p/${encodeURIComponent(place.folder)}` : '',
      }, place);
    }
    const tail = H.pluginTail(url.pathname);
    const cwd = url.searchParams.get('cwd') || appCwd;
    const key = sessionKey(tail, cwd, sessionId);
    const running = sessions.find((item) => item.key === key);
    if (running) return running;
    const tool = tools.find((item) => H.pluginTail(item.href) === tail) || {};
    const place = placeOf(cwd);
    const urls = agentUrls(url.pathname, cwd, sessionId);
    return Object.assign({
      key, kind: 'agent', label: tool.label || 'Agent', iconSrc: tool.iconSrc || '', start: Date.now(),
      url: urls.url, fullUrl: '', tabUrl: urls.fullUrl, appHref: `/p/${encodeURIComponent(place.folder)}`,
    }, place);
  }
  // `launch` is true for a session that is being started now (a send, a new
  // shell); otherwise the address is one of a running session and attaches to it.
  function openFromUrl(rawUrl, options) {
    const settings = options || {};
    const prompt = typeof settings.prompt === 'string' ? settings.prompt.trim() : '';
    const url = launchAddress(rawUrl, prompt);
    const session = url ? sessionAt(url, settings.label, settings.folder) : null;
    if (!session) return false;
    const address = `${url.pathname}${url.search}`;
    // What the session is listed by is the user's words (`said`), not the line
    // the agent is started with.
    const said = typeof settings.said === 'string' ? settings.said.trim() : prompt;
    if (said) {
      asked[session.key] = said;
      write(STORE_ASKED, asked);
    }
    if (settings.launch) {
      open(Object.assign({}, session, { startedHere: Date.now() }), { launchUrl: address });
      [1500, 4000].forEach((delay) => window.setTimeout(refresh, delay));
    } else {
      // attaching: only while it is still running
      show(session);
    }
    return true;
  }
  // Pages with the main sidebar: a new shell in `folder` (an app's folder, or
  // Pinokio's own), with a session of its own. False when there is no docked
  // window to show it in; the caller then opens the shell's own page.
  function openShellIn(shell, folder) {
    if (!shell || typeof shell.href !== 'string' || !folder) return false;
    if (!document.querySelector('.agent-bar__top')) return false;
    let href = shell.href;
    if (!href.includes('session=')) href += `${href.includes('?') ? '&' : '?'}session=${encodeURIComponent(H.newSession())}`;
    return openFromUrl(href, { launch: true, label: shell.label, folder });
  }
  function offerDock() {
    const drawer = document.getElementById('ask-ai-drawer');
    appCwd = drawer ? (drawer.dataset.workspaceCwd || '') : '';
    window.PinokioAgentDock = {
      // a running session's own address: attaches to it
      openWithUrl: (rawUrl) => openFromUrl(rawUrl, {}),
      // a send: starts the agent with the prompt
      openWithAgent: (payload) => {
        if (!payload || typeof payload.agentHref !== 'string' || !payload.agentHref) return false;
        return openFromUrl(payload.agentHref, { prompt: payload.prompt || '', said: payload.said, launch: true });
      },
      // a new shell, with a session of its own
      openShellTool: (shell) => {
        if (!shell || typeof shell.href !== 'string') return false;
        let href = shell.href;
        if (!href.includes('session=')) href += `${href.includes('?') ? '&' : '?'}session=${encodeURIComponent(H.newSession())}`;
        return openFromUrl(href, { launch: true, label: shell.label });
      },
      // a plugin that is not installed yet still goes to its install page, the page's own way
      redirectToPluginInstallIfNeeded: (href) => {
        const page = window.PinokioAskAiDrawer;
        return page && typeof page.redirectToPluginInstallIfNeeded === 'function'
          ? page.redirectToPluginInstallIfNeeded(href)
          : Promise.resolve(false);
      },
      // A Stop button for the running session at this address, for a row of the
      // app bar's list: the same button as on the home bar's rows (asks twice).
      stopButton: (rawUrl, sent) => {
        const url = launchAddress(rawUrl, '');
        const session = url ? sessionAt(url) : null;
        return session ? stopButton('agent-dock__liststop', () => stopSession(session, sent)) : null;
      },
      // "N running" in the app's bar: how many sessions are running, anywhere
      count: () => listed().length,
      // The list under it, drawn into the bar's own menu. `on.picked` is called
      // when a row is chosen, `on.changed` when a session was stopped from a row.
      list: (target, on) => {
        if (!appIcons) {
          // drawn once more when the apps' icons and titles are in, if it is still up
          iconsArrived = () => {
            iconsArrived = null;
            if (target.isConnected && !target.hidden && target.dataset.menu === 'running') drawList(target, on);
          };
          loadAppIcons();
        }
        drawList(target, on);
      },
      // reads what is running again; the bar is told if it changed
      look: () => refresh(),
      // the addresses of every session that has a window up
      openUrls: () => openTabs().map((tab) => {
        const win = wins.get(tab.key);
        return win && win.session ? (win.session.url || '') : '';
      }).filter(Boolean),
    };
    renderTabs();
  }
  const inGrace = (tab) => Boolean(tab.startedHere) && Date.now() - tab.startedHere < START_GRACE_MS;
  // what a tab keeps of its session (its window's own state is kept beside this)
  const stored = (session) => ({
    key: session.key, kind: session.kind, label: session.label, iconSrc: session.iconSrc || '', iconClass: session.iconClass || '',
    start: session.start, url: session.url, fullUrl: session.fullUrl, appHref: session.appHref,
    placeKind: session.placeKind, placeName: session.placeName, folder: session.folder, rootPath: session.rootPath,
    shellId: session.shellId || '', shellSession: session.shellSession || '', startedHere: session.startedHere || 0,
    ref: session.ref || '', tabUrl: session.tabUrl || '',
  });
  // Takes a tab away, and its window with it. The session is not touched.
  function removeTab(key) {
    tabs = tabs.filter((tab) => tab.key !== key);
    const win = wins.get(key);
    if (win) {
      wins.delete(key);
      window.clearInterval(win.embedTimer);
      if (win.awaiting) win.awaiting.observer.disconnect();
      win.element.dataset.open = 'false';
      // let go of the session's page once the window has faded away
      window.setTimeout(() => win.element.remove(), 220);
    }
    if (frontKey === key) {
      const next = openTabs().slice().sort((a, b) => (b.z || 0) - (a.z || 0))[0];
      frontKey = next ? next.key : '';
    }
    saveTabs();
    syncSide();
    tile();
    renderTabs();
  }
  // A tab whose session has ended goes away: opening it again would start the
  // agent again. One whose window is on screen stays until it is minimised or closed.
  function pruneTabs() {
    // not before the list of running sessions can be read properly
    if (!toolsReady) {
      renderTabs();
      return;
    }
    tabs.slice().forEach((tab) => {
      const live = sessions.find((session) => session.key === tab.key);
      if (live) {
        Object.assign(tab, stored(Object.assign({}, tab, live)), { ended: false });
        // once it is listed, Stop knows what to stop
        const win = wins.get(tab.key);
        if (win && win.session) win.session = Object.assign({}, win.session, { ref: live.ref, start: live.start });
      } else if (tab.open || inGrace(tab)) {
        tab.ended = !inGrace(tab);
      } else {
        removeTab(tab.key);
      }
    });
    saveTabs();
    renderTabs();
  }
  function minimise(key) {
    const tab = tabOf(key);
    if (!tab || !tab.open) return;
    tab.open = false;
    const win = wins.get(key);
    if (win) {
      win.element.dataset.open = 'false';
      setMore(win, false);
    }
    if (frontKey === key) {
      const next = openTabs().slice().sort((a, b) => (b.z || 0) - (a.z || 0))[0];
      frontKey = next ? next.key : '';
    }
    saveTabs();
    syncSide();
    tile();
    renderChip();
    pruneTabs();
  }
  // A tab: opens its window, brings it to the front, or (already in front) minimises it.
  function pickTab(tab) {
    if (tab.open) {
      if (tab.key === frontKey) {
        minimise(tab.key);
      } else {
        focus(tab.key);
        wantKeyboard(tab.key);
      }
      return;
    }
    const live = sessions.find((session) => session.key === tab.key) || (inGrace(tab) ? tab : null);
    if (!live) {
      removeTab(tab.key);
      return;
    }
    show(Object.assign({}, tab, live));
  }
  // Closing a window closes its tab; the session keeps running.
  function close(key) {
    removeTab(key);
    renderChip();
    if (menuOpen) renderMenu();
  }

  // Floating: a window is moved by its header and resized at any edge or corner.
  // Both work on its box in screen coordinates; what is kept is its size and how
  // far its right and bottom edges are from the screen's.
  function bindFloatGrips(win) {
    const panel = win.element;
    const boxNow = () => {
      const box = panel.getBoundingClientRect();
      return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    };
    const place = (box) => setFloat(panel, {
      w: box.right - box.left, h: box.bottom - box.top,
      r: window.innerWidth - box.right, b: window.innerHeight - box.bottom,
    });
    // Where it was put and how big, kept on its tab so it is the same on the next page.
    const remember = () => {
      const tab = tabOf(win.key);
      if (!tab) return;
      const box = panel.getBoundingClientRect();
      tab.box = {
        w: Math.round(box.width), h: Math.round(box.height),
        r: Math.round(window.innerWidth - box.right), b: Math.round(window.innerHeight - box.bottom),
      };
      saveTabs();
    };
    const floating = () => {
      const tab = tabOf(win.key);
      return Boolean(tab) && !tab.docked && window.innerWidth > 768;
    };

    // `change(box, dx, dy, limits)` gives the box for a pointer that has moved by dx, dy.
    function dragOn(handle, kind, change) {
      let start = null;
      let moving = false;
      let changed = false;
      const begin = () => {
        moving = true;
        // no sliding while it follows the pointer, and the sessions' pages must not swallow the drag
        root.classList.add(STILL_CLASS, 'agent-dock-resizing');
        root.dataset.dockResize = kind;
      };
      handle.addEventListener('pointerdown', (event) => {
        if (!floating() || event.button > 0) return;
        // the header's buttons stay buttons
        if (kind === 'move' && event.target.closest('button')) return;
        start = { x: event.clientX, y: event.clientY, box: boxNow(), pointerId: event.pointerId };
        moving = false;
        changed = false;
        // From here on the pointer belongs to this handle, wherever it goes. Without
        // this a quick pull leaves the header before the first move is seen.
        try {
          handle.setPointerCapture(event.pointerId);
        } catch (_) {}
        // a grip acts at once; the header waits for a real drag, so a click stays a click
        if (kind !== 'move') {
          event.preventDefault();
          begin();
        }
      });
      handle.addEventListener('pointermove', (event) => {
        if (!start) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        // A hand moves a few pixels while it presses. That is a click, not a drag:
        // the header must be pulled a clear distance before the window follows,
        // and an edge a little before it resizes.
        if (!moving) {
          if (Math.hypot(dx, dy) < 10) return;
          begin();
        }
        if (!changed && Math.hypot(dx, dy) < 4) return;
        changed = true;
        place(change(start.box, dx, dy, floatLimits()));
      });
      const end = (event) => {
        if (!start) return;
        const was = moving;
        start = null;
        moving = false;
        try {
          handle.releasePointerCapture(event.pointerId);
        } catch (_) {}
        if (!was) return;
        root.classList.remove(STILL_CLASS, 'agent-dock-resizing');
        delete root.dataset.dockResize;
        // The window stays where it was put, and nothing else moves, so the others
        // cannot slide under it; the next layout of the row takes it back in.
        // (A press on an edge that moved nothing changes nothing.)
        if (changed) remember();
      };
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    }

    // move: by the header, anywhere that is not a button
    const header = panel.querySelector('.agent-bar-panel__header');
    // The agent's icon is an image, and the browser picks an image up for its own
    // drag-and-drop, which cancels this one. Nothing in the header is dragged that way.
    header.addEventListener('dragstart', (event) => event.preventDefault());
    dragOn(header, 'move', (box, dx, dy, limits) => {
      const width = box.right - box.left;
      const height = box.bottom - box.top;
      const left = Math.max(limits.left, Math.min(box.left + dx, limits.right - width));
      const top = Math.max(limits.top, Math.min(box.top + dy, limits.bottom - height));
      return { left, top, right: left + width, bottom: top + height };
    });
    // double-click the header: back into the row
    header.addEventListener('dblclick', (event) => {
      if (!floating() || event.target.closest('button')) return;
      joinRow(win);
    });

    // resize: four edges and four corners
    const resize = (sides) => (box, dx, dy, limits) => {
      let { left, top, right, bottom } = box;
      if (sides.includes('l')) left = Math.max(limits.left, Math.min(box.left + dx, right - FLOAT_MIN_W));
      if (sides.includes('r')) right = Math.min(limits.right, Math.max(box.right + dx, left + FLOAT_MIN_W));
      if (sides.includes('t')) top = Math.max(limits.top, Math.min(box.top + dy, bottom - FLOAT_MIN_H));
      if (sides.includes('b')) bottom = Math.min(limits.bottom, Math.max(box.bottom + dy, top + FLOAT_MIN_H));
      return { left, top, right, bottom };
    };
    [['left', 'l'], ['right', 'r'], ['top', 't'], ['bottom', 'b'], ['tl', 'tl'], ['tr', 'tr'], ['bl', 'bl'], ['br', 'br']].forEach(([edge, sides]) => {
      const grip = H.el('div', 'agent-dock__grip');
      grip.dataset.edge = edge;
      panel.appendChild(grip);
      dragOn(grip, edge, resize(sides));
      // double-click: back into the row, at the row's size
      grip.addEventListener('dblclick', () => joinRow(win));
    });
  }
  // Docked to the side: its one free edge is dragged. The width is the same for
  // whichever window is docked, and remembered.
  function bindResizer(win) {
    const panel = win.element;
    const handle = win.part.resizer;
    let dragging = false;
    const isDocked = () => {
      const tab = tabOf(win.key);
      return Boolean(tab && tab.docked);
    };
    const remember = () => {
      const width = Math.round(panel.getBoundingClientRect().width);
      try {
        window.localStorage.setItem(STORE_WIDTH, String(width));
      } catch (_) {}
      handle.setAttribute('aria-valuenow', String(width));
    };
    const setWidth = (width) => root.style.setProperty('--agent-bar-panel-w', `${clampWidth(width)}px`);
    handle.addEventListener('pointerdown', (event) => {
      if (!isDocked() || event.button > 0) return;
      event.preventDefault();
      dragging = true;
      try {
        handle.setPointerCapture(event.pointerId);
      } catch (_) {}
      root.classList.add(STILL_CLASS, 'agent-dock-resizing');
    });
    handle.addEventListener('pointermove', (event) => {
      if (dragging) setWidth(window.innerWidth - event.clientX);
    });
    const end = (event) => {
      if (!dragging) return;
      dragging = false;
      try {
        handle.releasePointerCapture(event.pointerId);
      } catch (_) {}
      root.classList.remove(STILL_CLASS, 'agent-dock-resizing');
      remember();
      // the row beside it has more or less room now
      fitRow();
      tile();
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    // double-click: back to the default width
    handle.addEventListener('dblclick', () => {
      try {
        window.localStorage.removeItem(STORE_WIDTH);
      } catch (_) {}
      applyWidth();
      fitRow();
      tile();
    });
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      setWidth(panel.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 16 : -16));
      remember();
    });
  }
  function syncWide(win) {
    const tab = tabOf(win.key);
    const docked = Boolean(tab && tab.docked);
    const label = docked ? 'Float' : 'Dock to the side';
    win.part.wide.title = label;
    win.part.wide.setAttribute('aria-label', label);
    win.part.wide.firstChild.className = docked ? 'fa-solid fa-window-restore' : 'fa-solid fa-table-columns';
  }
  // One window at a time can be docked to the side; docking another floats the first.
  function toggleDocked(win) {
    const tab = tabOf(win.key);
    if (!tab) return;
    const dockIt = !tab.docked;
    root.classList.add(STILL_CLASS);
    if (dockIt) {
      tabs.forEach((other) => {
        if (!other.docked || other.key === tab.key) return;
        other.docked = false;
        const otherWin = wins.get(other.key);
        if (!otherWin) return;
        otherWin.element.dataset.docked = 'false';
        applyBox(otherWin, other);
        syncWide(otherWin);
      });
    }
    tab.docked = dockIt;
    win.element.dataset.docked = String(dockIt);
    applyBox(win, tab);
    syncWide(win);
    syncSide();
    // the row has less room beside a docked window, and more without one
    fitRow();
    tile();
    saveTabs();
    renderTabs();
    window.setTimeout(() => root.classList.remove(STILL_CLASS), 50);
  }
  function renderTabs() {
    if (!H || !document.body) return;
    if (!dock) {
      dock = H.el('div', 'agent-dock');
      dock.setAttribute('aria-label', 'Open sessions');
      document.body.appendChild(dock);
    }
    // a window docked to the side and showing has no tab: its header is always on screen
    const shown = tabs.filter((tab) => !(tab.open === true && tab.docked));
    dock.textContent = '';
    dock.hidden = shown.length === 0;
    shown.forEach((tab) => {
      const info = describe(tab);
      const item = H.el('div', 'agent-dock__tab');
      // open: it has a window on screen; active: that window is the one in front
      item.dataset.active = String(tab.open === true && tab.key === frontKey);
      item.dataset.ended = String(tab.ended === true);
      const main = H.el('button', 'agent-dock__tab-main');
      main.type = 'button';
      main.title = `${info.title} · ${info.sub}`;
      const icon = H.el('span', 'agent-dock__tab-icon');
      icon.appendChild(H.toolIcon({ iconSrc: tab.iconSrc, iconClass: tab.iconClass }));
      main.append(icon, H.el('span', 'agent-dock__dot'), H.el('span', 'agent-dock__tab-title', info.title));
      main.addEventListener('click', () => pickTab(tab));
      const x = H.el('button', 'agent-dock__tab-x');
      x.type = 'button';
      x.title = 'Close';
      x.setAttribute('aria-label', `Close ${info.title}`);
      x.appendChild(H.faIcon('fa-solid fa-xmark'));
      x.addEventListener('click', () => close(tab.key));
      item.append(main, x);
      dock.appendChild(item);
    });
  }

  // From the running list or a tab. A shell's page has to be looked up first.
  function show(session) {
    const win = wins.get(session.key);
    // its page is already in its window: nothing is loaded, so nothing can start
    if (win && win.part.frame.dataset.url) {
      open(session);
      return;
    }
    whenRunning(session, () => {
      if (session.kind !== 'shell' || session.url) {
        open(session);
        return;
      }
      shellUrl(session).then((url) => {
        if (url) open(Object.assign({}, session, { url }));
        else leaveFor(session.appHref);
      });
    });
  }

  // Leaving for an app, a plugin or another page. The tabs come along.
  function leaveFor(url) {
    if (!url) return;
    bar.navigate(url);
  }

  // ---- a send from the bar ---------------------------------------------------
  // Ask and Create plugin return the agent's own page. Create app returns the
  // new app's Dev page, which starts the agent itself from its address
  // (?plugin=...&prompt=...); the same start is made here, the way that page
  // builds it (see buildPluginLaunchFromQuery in app.ejs).
  function fromSend(info) {
    const tool = info.tool || {};
    let launch = null;
    try {
      const sent = new URL(info.url, window.location.origin);
      if (info.type === 'create_app') {
        const plugin = sent.searchParams.get('plugin') || '';
        const isSystem = plugin.startsWith('/pinokio/run/plugin/');
        const isLocal = plugin.startsWith('/plugin/') || plugin.startsWith('/api/');
        if (!info.cwd || (!isSystem && !isLocal)) return null;
        launch = new URL(isSystem ? plugin : `/run${plugin}`, window.location.origin);
        sent.searchParams.forEach((value, key) => {
          if (key !== 'plugin' && key !== 'plugin_label') launch.searchParams.set(key, value);
        });
        if (!launch.searchParams.has('cwd')) launch.searchParams.set('cwd', info.cwd);
        launch.searchParams.set('session', H.newSession());
      } else {
        // the panel has its own header, so the page's full navbar is not asked for
        launch = sent;
        launch.searchParams.delete('chrome');
      }
    } catch (_) {
      return null;
    }
    const cwd = launch.searchParams.get('cwd') || info.cwd;
    if (!cwd) return null;
    const session = launch.searchParams.get('session') || '';
    const place = placeOf(cwd);
    const urls = agentUrls(launch.pathname, cwd, session);
    return {
      launchUrl: `${launch.pathname}${launch.search}`,
      session: Object.assign({
        key: sessionKey(H.pluginTail(launch.pathname), cwd, session),
        kind: 'agent',
        label: tool.label || 'Agent',
        iconSrc: tool.iconSrc || '',
        start: Date.now(),
        url: urls.url,
        fullUrl: place.placeKind === 'app' ? '' : urls.fullUrl,
        appHref: info.type === 'create_app' ? `/p/${encodeURIComponent(info.name || place.folder)}/dev`
          : (place.placeKind === 'app' ? `/p/${encodeURIComponent(place.folder)}` : ''),
      }, place, info.type === 'create_app' && info.name ? { placeName: info.name } : {}),
    };
  }

  function deliver(info) {
    if (!info || !info.url) return false;
    if (!document.querySelector('.agent-bar__top')) return false;
    const started = fromSend(info);
    if (!started) return false;
    if (info.prompt) {
      asked[started.session.key] = info.prompt;
      write(STORE_ASKED, asked);
    }
    open(started.session, { launchUrl: started.launchUrl });
    if (info.type === 'create_app') showNewApp(info.name);
    [1500, 4000].forEach((delay) => window.setTimeout(refresh, delay));
    return true;
  }

  // ---- Create app: the new app appears in My Apps ----------------------------
  // The list is drawn by the server, so the page is fetched again and the new
  // app's row is taken from it and put at the top, until the next page load
  // orders it like the rest.
  function showNewApp(name) {
    if (!name || !document.body.classList.contains('is-home')) return;
    const first = document.querySelector('.home-app-line');
    if (!first || !first.parentNode) return;
    const byPath = (scope) => Array.from(scope.querySelectorAll('.home-app-line')).find((row) => row.dataset.path === name || row.dataset.uri === name);
    if (byPath(document)) return;
    fetch(window.location.href, { headers: { Accept: 'text/html' } })
      .then((response) => (response.ok ? response.text() : ''))
      .then((html) => {
        if (!html || byPath(document)) return;
        const fetched = byPath(new DOMParser().parseFromString(html, 'text/html'));
        if (!fetched) return;
        const row = document.importNode(fetched, true);
        // its numbers are from the fetched page: keep them from clashing here
        let highest = 0;
        document.querySelectorAll('.line[data-index]').forEach((line) => {
          const index = parseInt(line.dataset.index, 10);
          if (Number.isFinite(index) && index > highest) highest = index;
        });
        row.dataset.index = String(highest + 1);
        row.querySelectorAll('[id]').forEach((node) => {
          if (!document.getElementById(node.id)) return;
          const previous = node.id;
          node.id = `${previous}-new`;
          row.querySelectorAll(`[aria-controls="${previous}"], [aria-labelledby="${previous}"], [for="${previous}"]`).forEach((ref) => {
            ['aria-controls', 'aria-labelledby', 'for'].forEach((attribute) => {
              if (ref.getAttribute(attribute) === previous) ref.setAttribute(attribute, node.id);
            });
          });
        });
        row.classList.remove('hidden', 'selected');
        row.classList.add('agent-bar-new-app');
        first.parentNode.insertBefore(row, first);
        // the page's search keeps its own list of rows
        try {
          // eslint-disable-next-line no-undef
          if (typeof list !== 'undefined' && Array.isArray(list)) {
            // eslint-disable-next-line no-undef
            list.push({ index: highest + 1, name: row.dataset.name, description: row.dataset.description, uri: row.dataset.uri });
          }
        } catch (_) {}
        const scroller = row.closest('.container');
        if (scroller) scroller.scrollTop = 0;
      })
      .catch(() => {});
  }

  // ---- the windows that were open on the page before this one -----------------
  // Each comes back only while its session is still running, so a page change
  // never starts one. In the order they were last in front, so the same one is on top.
  // Only once it is known what is running: a hidden page reads nothing and a failed
  // read says nothing, and neither is a reason to take a tab away (see `look`).
  let restored = false;
  function restore() {
    let wanted = tabs.filter((tab) => tab.open).sort((a, b) => (a.z || 0) - (b.z || 0));
    // a narrow screen shows one window at a time: the one that was in front
    if (narrow() && wanted.length > 1) {
      wanted.slice(0, -1).forEach((tab) => { tab.open = false; });
      wanted = wanted.slice(-1);
    }
    let waiting = false;
    wanted.forEach((tab) => {
      const running = sessions.find((session) => session.key === tab.key);
      if (running) {
        const session = Object.assign({}, tab, running, { startedHere: tab.startedHere || 0 });
        if (session.kind === 'shell' && !session.url) {
          shellUrl(session).then((url) => {
            if (url) open(Object.assign({}, session, { url }), { still: true, keep: true });
            else removeTab(tab.key);
          });
          return;
        }
        open(session, { still: true, keep: true });
        return;
      }
      // started a moment ago and not listed yet: wait for it, never start it again
      if (inGrace(tab)) {
        waiting = true;
        return;
      }
      removeTab(tab.key);
    });
    if (waiting) {
      window.setTimeout(() => refresh().then((read) => {
        if (read) restore();
        else restored = false; // not known right now: `look` takes it from here
      }), 1500);
    }
    syncSide(true);
    fitRow();
    tile(true);
    renderTabs();
  }

  // ---- start ----------------------------------------------------------------
  function start() {
    bar = window.PinokioAgentBar;
    // App pages too
    APP = Boolean(document.body) && document.body.classList.contains('app-page');
    const usable = bar && bar.helpers && document.body
      && (APP || (document.body.classList.contains('main-sidebar-page') && document.querySelector('.agent-bar__top')));
    if (!usable) {
      release();
      return;
    }
    H = bar.helpers;
    if (APP) offerDock();
    else {
      bar.deliver = deliver;
      bar.openShell = openShellIn;
    }
    document.addEventListener('pointerdown', (event) => {
      wins.forEach((win) => {
        const part = win.part;
        if (!part.moreMenu.hidden && !part.moreMenu.contains(event.target) && !part.more.contains(event.target)) setMore(win, false);
      });
    });
    document.addEventListener('pointerdown', (event) => {
      if (!menuOpen) return;
      if ((chip && chip.contains(event.target)) || (menu && menu.contains(event.target))) return;
      setMenu(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setMenu(false);
    });
    window.addEventListener('blur', () => {
      if (document.activeElement && document.activeElement.tagName === 'IFRAME') setMenu(false);
      // A press inside a window's page never reaches this document. What does
      // happen is that this window loses focus and that frame becomes the active
      // element: its window comes to the front.
      window.setTimeout(() => {
        const active = document.activeElement;
        wins.forEach((win) => {
          if (active === win.part.frame && isOpen(win.key) && frontKey !== win.key) focus(win.key);
        });
      }, 0);
    });
    // the screen changed size: the row is laid out again (fewer fit on a narrower screen)
    window.addEventListener('resize', () => {
      // narrowed to a phone's width: only the one in front stays up
      if (narrow()) openTabs().forEach((tab) => { if (tab.key !== frontKey) minimise(tab.key); });
      fitRow();
      tile();
    });
    // A phone's on-screen keyboard covers the bottom of the screen without making
    // the page shorter. The window ends where the keyboard begins (see the
    // styles), so the line being typed on stays in view.
    const vv = window.visualViewport;
    if (vv) {
      const syncKeyboard = () => {
        const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
        root.style.setProperty(KEYBOARD_INSET, `${covered}px`);
      };
      vv.addEventListener('resize', syncKeyboard);
      vv.addEventListener('scroll', syncKeyboard);
      syncKeyboard();
    }
    // Reads what is running. Until that has worked once (with the agents known),
    // the tabs are left exactly as they were saved; then the windows come back.
    const look = () => {
      if (restored) return refresh();
      return (toolsReady ? Promise.resolve() : loadTools()).then(refresh).then((read) => {
        if (!read || !toolsReady || restored) return;
        restored = true;
        restore();
      });
    };
    look();
    // Every 5 seconds while something of yours depends on the list (a tab, the
    // open list); every 30 otherwise.
    window.setInterval(() => {
      const idle = !tabs.length && !menuOpen;
      if (idle && Date.now() - lastRead < IDLE_REFRESH_MS) return;
      look();
    }, REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) look();
    });
  }

  const begin = () => {
    const api = window.PinokioAgentBar;
    if (api && api.ready && typeof api.ready.then === 'function') api.ready.then(start);
    else release();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin);
  else begin();
})(window, document);

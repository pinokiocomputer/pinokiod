// Agent bar: it also finds your apps.
//
// While the bar's box is open on a plain one-line Ask, the installed apps that
// match what is typed are listed as rows inside the box, between the text and
// the controls. The page behind does not change.
//
//   Enter        asks, as always.
//   Down / Up    step into the rows: the app Enter would open is shown as
//                picked ("Open"), and Enter then opens its page. Up from the
//                first row, or typing, goes back to asking.
//   a click      on a row opens that app.
//
// Text that matches no app shows no rows: the box is then the plain ask box.
// Nothing is listed in another mode, for an Ask pointed at one app, once the
// text has a second line, while a send is under way, or in a phone's
// full-screen view.
//
// This is on every page that has the bar with the modes (not an app's page).
// Home, which had a "Search apps" box of its own above its list, differs in
// two ways: that box is hidden (see the stylesheet), and the cursor starts in
// the bar as it started in that box. The bar's box stays closed until the
// first key or click, and until then the arrows and Enter are the page's, as
// they were with the cursor in the search box.
//
// The apps are read from /info/apps (folder, title, description, icon) each
// time the bar is gone to.
//
// The bar draws itself (agent-bar.js) and the compose view opens and closes
// itself (agent-bar-compose.js). From them this file uses, on PinokioAgentBar:
// helpers, navigate, holdView (asked before the view opens for the cursor),
// view.show / isOpen, engage, refresh, greeting and askHint.
(function (window, document) {
  'use strict';

  if (window.PinokioAgentBarSearch) return;
  const bar = window.PinokioAgentBar;
  if (!bar || !bar.ready || !bar.helpers) return;

  const PAGE_CLASS = 'agent-bar-search';
  const HOME_CLASS = 'agent-bar-search-home';
  const HINT = 'Search apps or ask Pinokio…';
  const HOME_BOX = '.home-search-form input[type="search"]';
  const PHONE = '(max-width: 768px)';
  const STALE_MS = 10000;

  // A pre-filled link fills the bar itself. Read now: common.js tidies the
  // address before it hands the link over.
  let linkPending = false;
  try {
    linkPending = new URLSearchParams(window.location.search).has('universal');
  } catch (_) {}

  const matches = (query) => Boolean(window.matchMedia && window.matchMedia(query).matches);
  const clean = (text) => String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();

  // How well an app matches, best first: its title starts with the text; a
  // word of its title does; its title holds it; its folder's name does; its
  // description does. -1: not at all.
  function rank(app, query) {
    const title = clean(app.title || app.name);
    const at = title.indexOf(query);
    if (at === 0) return 0;
    if (at > 0 && !/[a-z0-9]/.test(title[at - 1])) return 1;
    if (at > 0) return 2;
    if (clean(app.name).includes(query)) return 3;
    if (clean(app.description).includes(query)) return 4;
    return -1;
  }

  function install() {
    const root = document.querySelector('.agent-bar');
    // only the bar with the modes; an app's page has its own
    if (!root || root.dataset.item === 'ask_app') return false;
    const input = root.querySelector('.agent-bar__input');
    const field = root.querySelector('.agent-bar__field');
    const controls = root.querySelector('.agent-compose__controls');
    if (!input || !field || !controls || !bar.view || typeof bar.engage !== 'function') return false;
    window.PinokioAgentBarSearch = true;
    const H = bar.helpers;
    const homeBox = document.querySelector(HOME_BOX);
    const active = () => !matches(PHONE);

    const box = H.el('div', 'agent-bar-search__rows');
    box.hidden = true;
    box.setAttribute('role', 'listbox');
    box.setAttribute('aria-label', 'Apps');
    field.insertBefore(box, controls);
    // a press on a row does not take the cursor out of the text
    box.addEventListener('pointerdown', (event) => event.preventDefault());

    let apps = [];
    let loadedAt = 0;
    let loading = false;
    let found = [];     // the apps listed now
    let picked = -1;    // which of them Enter would open (-1: Enter asks)
    let drawn = '';

    function load() {
      if (loading || (loadedAt && Date.now() - loadedAt < STALE_MS)) return;
      loading = true;
      window.fetch('/info/apps')
        .then((response) => (response && response.ok ? response.json() : null))
        .then((body) => {
          if (body && Array.isArray(body.apps)) {
            apps = body.apps.filter((app) => app && app.name);
            loadedAt = Date.now();
          }
        })
        .catch(() => {})
        .then(() => {
          loading = false;
          draw();
        });
    }

    function search() {
      const shape = root.dataset.compose;
      const plain = root.dataset.item === 'ask' && !root.dataset.about && !/\n/.test(input.value);
      const query = clean(input.value);
      if (!active() || !shape || shape === 'screen' || !plain || !query || root.dataset.busy === 'true') return [];
      return apps
        .map((app, index) => ({ app, index, score: rank(app, query) }))
        .filter((hit) => hit.score >= 0)
        .sort((a, b) => a.score - b.score || a.index - b.index)
        .map((hit) => hit.app);
    }

    // Home's own row for the app opens it the way a click on that row does;
    // anywhere else the app's page is gone to.
    function openApp(app) {
      if (!app) return;
      const line = homeBox && Array.from(document.querySelectorAll('.home-app-line[data-uri]'))
        .find((node) => node.dataset.uri === app.name);
      if (line) line.click();
      else bar.navigate(`/p/${encodeURIComponent(app.name)}`);
    }

    function draw() {
      found = search();
      if (picked >= found.length) picked = -1;
      const key = `${found.map((app) => app.name).join('\n')}|${picked}`;
      if (key === drawn) return;
      drawn = key;
      box.textContent = '';
      found.forEach((app, index) => {
        const icon = H.el('img', 'agent-bar__row-img');
        icon.alt = '';
        icon.src = app.icon || '/pinokio-black.png';
        icon.addEventListener('error', () => { icon.style.visibility = 'hidden'; });
        const title = app.title || app.name;
        const row = H.menuRow(icon, title, index === picked ? 'Open ↵' : '', false, () => openApp(app));
        // its folder, so two apps of one name can be told apart
        if (clean(app.name) !== clean(title)) {
          row.insertBefore(H.el('span', 'agent-bar-search__folder', app.name), row.querySelector('.agent-bar__row-label').nextSibling);
        }
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(index === picked));
        row.classList.toggle('is-current', index === picked);
        box.appendChild(row);
      });
      const hidden = !found.length;
      if (box.hidden !== hidden) box.hidden = hidden;
      const at = box.children[picked];
      if (at && typeof at.scrollIntoView === 'function') at.scrollIntoView({ block: 'nearest' });
    }

    // ---- home, on arriving: the cursor is in the bar and its box waits ----
    let holding = false;
    bar.holdView = () => holding && active();
    function release() {
      if (!holding) return;
      holding = false;
      if (document.activeElement !== input || bar.view.isOpen()) return;
      if (root.dataset.engaged !== 'true') bar.engage();
      bar.view.show();
    }
    input.addEventListener('pointerdown', release);
    // The wait ends when the cursor goes elsewhere in the page. (Another window
    // coming to the front takes the cursor too, and gives it back.)
    input.addEventListener('blur', () => {
      if (document.hasFocus()) holding = false;
    });
    input.addEventListener('input', () => {
      release();
      picked = -1;
      load();
      draw();
    });

    // ---- keys (before the bar's own handler, which would send) ----
    root.addEventListener('keydown', (event) => {
      if (event.target !== input || event.isComposing) return;
      const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
      const enter = event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey;
      // Home, before the box has opened: these keys are the page's, which
      // walks its list with them. (A stray Enter must not start an agent.)
      if (holding && !bar.view.isOpen() && !input.value && (arrow || enter)) {
        event.preventDefault();
        event.stopPropagation();
        document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: event.key, bubbles: true, cancelable: true }));
        return;
      }
      if (event.key === 'ArrowDown' && found.length) {
        event.preventDefault();
        picked = Math.min(found.length - 1, picked + 1);
        draw();
      } else if (event.key === 'ArrowUp' && picked >= 0) {
        event.preventDefault();
        picked -= 1;
        draw();
      } else if (enter && picked >= 0) {
        event.preventDefault();
        event.stopPropagation();
        openApp(found[picked]);
      }
    }, true);

    // The bar writes what it shows on itself each time it draws.
    function follow() {
      document.documentElement.classList.toggle(PAGE_CLASS, active());
      document.documentElement.classList.toggle(HOME_CLASS, active() && Boolean(homeBox));
      // what the empty bar says
      const hint = active() ? HINT : '';
      if (bar.askHint !== hint) {
        bar.askHint = hint;
        bar.refresh();
      }
      if (root.dataset.engaged === 'true') load();
      draw();
    }
    new MutationObserver(follow).observe(root, { attributes: true });
    window.addEventListener('resize', follow);

    // what the open box's empty text says on Ask
    const greeting = bar.greeting;
    bar.greeting = () => (typeof greeting === 'function' && greeting())
      || (active() && root.dataset.item === 'ask' ? HINT.replace(/…$/, '') : '');

    follow();
    if (homeBox && active() && !linkPending) {
      // a search the hidden box was given by the address is dropped
      if (homeBox.value) {
        homeBox.value = '';
        homeBox.dispatchEvent(new window.Event('input', { bubbles: true }));
      }
      // the cursor starts in the bar, as it started in the search box
      const at = document.activeElement;
      if (!at || at === document.body || at === homeBox) {
        holding = true;
        try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
        if (document.activeElement !== input) holding = false;
      }
    }
    return true;
  }

  // after the compose view has been installed on the bar
  let installed = false;
  const tryInstall = () => {
    if (!installed) installed = install() === true;
  };
  bar.ready.then(() => window.setTimeout(tryInstall, 0));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => window.setTimeout(tryInstall, 0));
  window.addEventListener('load', tryInstall);
})(window, document);

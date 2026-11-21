// Agent bar: an Ask pointed at one app, from home.
//
// Every row of My Apps has an "Ask about this app" button (drawn by the page,
// partials/home_ask_button.ejs). A click does not open the app's page and does
// not start the app: it points the bar at the top of the page at that app.
//
//   click on a row's button -> the bar is on Ask, with the cursor in the text,
//                and says which app it is about: the mode chip at rest
//                ("Ask · <app>"), the empty text ("Ask Pinokio about <app>…"),
//                what the face says in the open view, and a chip with the
//                app's icon and name at the left of the open view's bottom row.
//   click again  -> close the view, keeping the app and the draft.
//   the chip's x, or another mode -> an ordinary Ask again.
//   send      -> the same request the app's own page sends for "Ask Pinokio
//                about <app>" (POST /brain/ask with `app`), so the agent starts
//                in the app's folder. The session opens in the docked window,
//                under the app's name, like any other. After a send the bar is
//                an ordinary Ask again.
//                With nothing typed and nothing attached there is no request:
//                the agent just starts in the app's folder, as on the app's page.
//
// A plugin's "Open in" on the Plugins page points the bar the same way, with
// that plugin as the agent (PinokioAgentBar.pointAt).
//
// The bar draws itself (agent-bar.js); this file only holds which app it is
// pointed at and readies the send. On PinokioAgentBar it replaces `about`.
(function (window, document) {
  'use strict';

  if (window.PinokioAgentBarAbout) return;
  const bar = window.PinokioAgentBar;
  if (!bar || !bar.ready || !bar.about || !bar.helpers) return;
  window.PinokioAgentBarAbout = true;

  const BUTTON = '.home-ask-button';
  const H = bar.helpers;
  let root = null;
  let chip = null;
  let chipIcon = null;
  let chipName = null;
  let chipX = null;
  let activeButton = null;
  // { id, name, folder, icon }: the app's folder name, what it is called, the
  // folder's full path and its icon's address
  let app = null;

  const isBusy = () => Boolean(root) && root.dataset.busy === 'true';
  const onAsk = () => Boolean(root) && root.dataset.item === 'ask';
  const isEngaged = () => root.dataset.engaged === 'true';

  function setExpanded(button, expanded) {
    button.classList.toggle('is-open', expanded);
    button.setAttribute('aria-expanded', String(expanded));
  }

  // The chip sits in the open view's bottom row (made by agent-bar-compose.js,
  // possibly after this file runs), at the left, after the mode chip.
  function placeChip() {
    const controls = root.querySelector('.agent-compose__controls');
    const grow = controls && controls.querySelector('.agent-compose__grow');
    if (!grow) return false;
    if (!chip) {
      chip = H.el('span', 'agent-bar__about');
      chipIcon = H.el('img', 'agent-bar__about-icon');
      chipIcon.alt = '';
      chipIcon.addEventListener('error', () => setHidden(chipIcon, true));
      chipName = H.el('span', 'agent-bar__about-name');
      chipX = H.el('button', 'agent-bar__about-x');
      chipX.type = 'button';
      chipX.appendChild(H.faIcon('fa-solid fa-xmark'));
      chipX.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        unpoint();
      });
      chip.append(chipIcon, chipName, chipX);
    }
    if (chip.parentNode !== controls || chip.nextSibling !== grow) controls.insertBefore(chip, grow);
    return true;
  }

  // The compose view lays the box out again whenever something in it is shown
  // or hidden, and this file looks again whenever the bar changes, so `hidden`
  // is only written when it changes: writing the same value would make each
  // call the other without end.
  function setHidden(node, hidden) {
    if (node.hidden !== hidden) node.hidden = hidden;
  }

  function sync() {
    if (!root) return;
    // another mode: an Ask pointed at an app is no longer what the bar shows
    if (app && !onAsk()) app = null;
    if (activeButton) {
      setExpanded(activeButton, Boolean(app) && isEngaged());
      if (!app) activeButton = null;
    }
    if (!placeChip()) return;
    setHidden(chip, !app);
    if (!app) return;
    chipName.textContent = app.name;
    chip.title = `This Ask is about ${app.name}. The agent starts in the app's folder.`;
    setHidden(chipIcon, !app.icon);
    if (app.icon && chipIcon.getAttribute('src') !== app.icon) chipIcon.src = app.icon;
    chipX.title = `Ask without ${app.name}`;
    chipX.setAttribute('aria-label', chipX.title);
    chipX.disabled = isBusy();
  }

  function toggle(button) {
    if (!root || isBusy()) return;
    const next = fromButton(button);
    if (!next.id || !next.folder) return;
    if (onAsk() && isEngaged() && app?.folder === next.folder) {
      bar.leave();
      button.focus();
      sync();
      return;
    }
    if (activeButton && activeButton !== button) setExpanded(activeButton, false);
    activeButton = button;
    app = next;
    bar.choose('ask');
    sync();
  }

  // The Plugins page's "Open in" (plugin-detail.js) points the bar at an app,
  // with that plugin as the agent: the same as a row's button, without the button.
  function point(next, toolValue) {
    if (isBusy()) return;
    bar.useTool(toolValue);
    app = next;
    bar.choose('ask');
    sync();
  }

  // The user took the app off: an ordinary Ask, the cursor still in the text.
  function unpoint() {
    if (!app || isBusy()) return;
    app = null;
    bar.refresh();
    sync();
    const input = root.querySelector('.agent-bar__input');
    if (input) input.focus();
  }

  // The plugin's address, for an agent that is started with no request.
  let menuRead = null;
  function hrefOf(tool) {
    if (!menuRead) {
      menuRead = fetch('/api/plugin/menu')
        .then((response) => (response.ok ? response.json() : null))
        .then((payload) => (payload && Array.isArray(payload.menu) ? payload.menu : []));
      menuRead.catch(() => { menuRead = null; });
    }
    return menuRead.then((menu) => {
      const plugin = menu.find((entry) => {
        const mapped = H.mapPluginMenuToTools([entry])[0];
        return mapped && mapped.value === tool.value;
      });
      return plugin && typeof plugin.href === 'string' ? plugin.href.trim().split('?')[0] : '';
    }).catch(() => '');
  }

  // What the bar's own request resolves to: { response, payload }, the payload
  // carrying the address the agent starts at.
  async function prepare(about, prompt, tool) {
    // attached files go into the app's own temp folder first (agent-bar-attach.js)
    const files = await bar.attachments.paths(about.id);
    if (!prompt && files.length === 0) {
      const href = await hrefOf(tool);
      if (!href) return { response: { ok: false }, payload: { ok: false, error: 'Could not find this agent.' } };
      const params = new URLSearchParams();
      params.set('cwd', about.folder);
      params.set('session', H.newSession());
      return { response: { ok: true }, payload: { ok: true, cwd: about.folder, url: `${href}?${params.toString()}` } };
    }
    const response = await fetch('/brain/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: about.id, prompt, tool: tool.value, files }),
    });
    const payload = await response.json().catch(() => null);
    return { response, payload };
  }

  function install() {
    // the home bar only; an app's page has its own bar, which is about that app already
    if (!document.body || document.body.classList.contains('app-page')) return;
    root = document.querySelector('.agent-bar');
    if (!root || typeof bar.choose !== 'function' || typeof bar.refresh !== 'function' || typeof bar.leave !== 'function') {
      root = null;
      return;
    }
    bar.pointAt = point;
    bar.about = {
      app: () => app,
      prepare,
      // a send was handed over; the bar draws itself right after
      clear: () => {
        app = null;
        window.setTimeout(sync, 0);
      },
    };
    new MutationObserver(sync).observe(root, {
      attributes: true,
      attributeFilter: ['data-item', 'data-busy', 'data-compose', 'data-about', 'data-engaged'],
    });
    sync();
  }

  function fromButton(button) {
    const id = (button.dataset.askApp || '').trim();
    return {
      id,
      name: (button.dataset.askName || '').trim() || id,
      folder: (button.dataset.askFolder || '').trim(),
      icon: (button.dataset.askIcon || '').trim(),
    };
  }

  // The rows of My Apps are links: a click anywhere on one opens the app. The
  // button's click is taken here, before the page's own handlers see it.
  document.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest(BUTTON) : null;
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    toggle(button);
  }, true);
  // (and Enter or Space on the button is the button's, not the row's)
  document.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target && event.target.closest && event.target.closest(BUTTON)) {
      event.stopPropagation();
    }
  }, true);

  bar.ready.then(install);
})(window, document);

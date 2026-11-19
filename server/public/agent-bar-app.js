// Agent bar on app pages (Run and Dev). Loaded by agent-bar.js.
//
// What it does, all by rearranging what the page already has:
//   1. The app card (icon, name, Disk/CPU/RAM) moves from the top navbar to the
//      top of the left sidebar. One click anywhere on it opens one popover with
//      the app details and the resource switches (the page's own popovers).
//   2. "News": the navbar's Feed button becomes a row at the bottom of that card.
//      It clicks the same button, so the same panel opens and closes.
//   3. The navbar gets the "Ask Pinokio about <app>" bar in place of the Ask AI button:
//      an input, a small agent icon and a send arrow. Nothing opens on click.
//      Run: a send opens the chosen agent with the prompt in the docked window
//           (window.PinokioAgentDock, see agent-bar-panel.js). Without it, in the
//           page's own Ask AI panel (window.PinokioAskAiDrawer), as before.
//      Dev: a send opens the agent in the main area, through the page's own
//           ?plugin=... launch link.
//      Shells (Run): listed at the end of the agent menu; picking one opens it
//           in the panel right away, as today.
//   4. Sessions (Run): every send starts its own session (a `session` value on
//      the launch link, the same thing shells already get), so nothing running
//      is replaced. "N running" counts every running session, here and in
//      other places, and its list starts with this app's running agent and shell
//      sessions, read from GET /info/shells; picking one shows it in the panel
//      again. Opening a running session's link attaches to it, it is not re-run.
// Nothing is removed from the page: the Ask AI and Feed buttons are hidden by
// agent-bar-app.css while this is active, and phones are left untouched.
//
// Timing: app.ejs loads this file in <head> and calls PinokioAgentBarApp.mount()
// right after the sidebar's markup, so the page is already rearranged the first
// time it is drawn (no flash of the old top bar). Parts of the page that come
// later in the markup (the Ask AI and News panels) are picked up once the page
// has finished loading. If the file is loaded any other way it mounts itself
// when the page has loaded.
(function (window, document) {
  'use strict';

  // agent-bar.js only loads this file on a page that may host the bar
  const shared = window.PinokioAgentBar;
  if (!shared || !shared.helpers) return;
  const {
    el, faIcon, menuRow, toolIcon, mapPluginMenuToTools, getStoredTool, setStoredTool,
    newSession, pluginTail, timeAgo, readRunId,
    agentPicker, agentMenuRows, fitTextarea, raiseTopBar, bindBar,
  } = shared.helpers;

  function withParam(href, key, value) {
    const hasTarget = href.startsWith('@');
    const url = new URL(hasTarget ? href.slice(1) : href, window.location.origin);
    url.searchParams.set(key, value);
    const next = `${url.pathname}${url.search}${url.hash}`;
    return hasTarget ? `@${next}` : next;
  }

  function samePath(a, b) {
    const clean = (value) => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
    return Boolean(a) && clean(a) === clean(b);
  }

  // The app page's own phone layout (app.ejs): at this width its top bar is off
  // screen, and a strip with the logo and the app's name is all that is left of it.
  const PHONE_CLASS = 'agent-bar-app-phone';
  function phoneQuery(mobileQuery) {
    const query = mobileQuery || window.PinokioAppMobileBreakpointQuery || '(max-width: 980px)';
    return window.matchMedia ? window.matchMedia(query) : null;
  }
  function isPhoneLayout(mobileQuery) {
    const media = phoneQuery(mobileQuery);
    return Boolean(media && media.matches);
  }

  function whenPageLoaded(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  // ---------------------------------------------------------------- app card
  function moveCard(identity, sidebar) {
    identity.classList.add('agent-bar-app-identity');
    sidebar.insertBefore(identity, sidebar.firstChild);

    // The app icon becomes its own, larger column. It sits inside the info root
    // so the page's own open/close handling keeps treating it as part of it.
    const infoRoot = identity.querySelector('[data-app-info-root]');
    const infoTrigger = identity.querySelector('[data-app-header-info-trigger]');
    const smallIcon = identity.querySelector('.app-header-identity-icon');
    if (infoRoot && infoTrigger) {
      const iconButton = el('button', 'agent-bar-app-icon');
      iconButton.type = 'button';
      iconButton.tabIndex = -1;
      iconButton.setAttribute('aria-label', 'App information');
      const bigIcon = document.createElement('img');
      bigIcon.src = smallIcon && smallIcon.getAttribute('src') ? smallIcon.getAttribute('src') : '/pinokio-black.png';
      bigIcon.alt = '';
      iconButton.appendChild(bigIcon);
      infoRoot.insertBefore(iconButton, infoRoot.firstChild);
    }

    // One card: the whole block is one click target and opens ONE popover that
    // holds everything (app info, folder, source, and the resource switches).
    const infoPopover = identity.querySelector('[data-app-header-info-popover]');
    const resourcePopover = identity.querySelector('[data-resource-usage-popover]');
    const resourceTrigger = identity.querySelector('[data-resource-usage-trigger]');
    const resourceRoot = identity.querySelector('[data-resource-usage-root]');
    if (infoPopover && infoTrigger) {
      identity.classList.add('agent-bar-app-card');
      identity.tabIndex = -1;
      if (resourceRoot && resourceTrigger && resourcePopover) {
        // The card keeps a live copy of the stats line. The real resource block
        // (with its switches) moves into the one popover, still wired to the
        // page's own code, so the switches show and save the real state.
        const stats = el('div', 'agent-bar-app-stats');
        // Update in place and only when a value really changed: replacing nodes
        // under the pointer between press and release swallows the click.
        const mirrorStats = () => {
          const src = resourceTrigger.children;
          const dst = stats.children;
          if (dst.length !== src.length) {
            stats.innerHTML = resourceTrigger.innerHTML;
            return;
          }
          for (let i = 0; i < src.length; i += 1) {
            if (dst[i].className !== src[i].className) dst[i].className = src[i].className;
            if (dst[i].innerHTML !== src[i].innerHTML) dst[i].innerHTML = src[i].innerHTML;
          }
        };
        mirrorStats();
        new MutationObserver(mirrorStats).observe(resourceTrigger, {
          childList: true, subtree: true, characterData: true, attributes: true,
        });
        identity.appendChild(stats);
        resourceRoot.classList.add('agent-bar-merged-resource-root');
        resourcePopover.classList.add('agent-bar-merged-resources');
        resourcePopover.removeAttribute('role');
        infoPopover.appendChild(resourceRoot);
      }
      let cardWasOpen = false;
      const cardIsOpen = () => !infoPopover.classList.contains('hidden');
      // window-level capture runs before the page's own outside-click handling
      window.addEventListener('pointerdown', (event) => {
        if (identity.contains(event.target)) cardWasOpen = cardIsOpen();
      }, true);
      window.addEventListener('keydown', (event) => {
        if (identity.contains(event.target)) cardWasOpen = cardIsOpen();
      }, true);
      identity.addEventListener('click', (event) => {
        if (event.target.closest('[data-app-header-info-popover]')) return; // inside the open card
        if (event.target.closest('.agent-bar-feed-row')) return; // the News row is its own target
        if (event.target.closest('[data-app-header-info-trigger]') && !event.isTrusted) return; // our own forwarded click
        event.preventDefault();
        event.stopPropagation();
        // keep focus on the card (not in the app's iframe), or the page's own
        // "focus went into an iframe" check closes the popover again
        identity.focus({ preventScroll: true });
        if (cardIsOpen() === cardWasOpen) infoTrigger.click();
      }, true);
    }

    // The sidebar clips anything inside it (it is a transformed, overflow-hidden
    // box), and the popover is wider than it. So when it opens, pin it to the
    // viewport directly under the card, left-aligned with it.
    const aside = document.getElementById('app-sidebar');
    const popovers = Array.from(identity.querySelectorAll('[data-app-header-info-popover], [data-resource-usage-popover]'));
    // While a popover is open the sidebar must not be a transformed box, or it
    // stays the popover's clipping parent. Switch instantly (no transition).
    const setAsideFlat = (flat) => {
      if (!aside) return;
      const current = window.getComputedStyle(aside).transform;
      if (flat && current !== 'none' && current !== 'matrix(1, 0, 0, 1, 0, 0)') return;
      aside.style.transition = 'none';
      aside.style.transform = flat ? 'none' : '';
      void aside.offsetHeight;
      aside.style.transition = '';
    };
    const placePopover = (popover) => {
      setAsideFlat(true);
      const rect = identity.getBoundingClientRect();
      popover.style.left = `${Math.round(rect.left)}px`;
      popover.style.top = `${Math.round(rect.bottom + 6)}px`;
    };
    popovers.forEach((popover) => {
      new MutationObserver(() => {
        if (!popover.classList.contains('hidden')) {
          placePopover(popover);
        } else if (popovers.every((item) => item.classList.contains('hidden'))) {
          setAsideFlat(false);
        }
      }).observe(popover, { attributes: true, attributeFilter: ['class'] });
    });
  }

  // Where the bar sits depends on the layout. The card is always in the sidebar.
  // - Desktop: the bar is in the top bar.
  // - Phones: the page's strip (logo, app name) is moved to the top by
  //   agent-bar-app.css and holds the bar instead of the app's name, like the
  //   home page's top bar on phones. The sidebar is the slide-in menu there.
  function followLayout(h1, bar, slot, mobileQuery) {
    const media = phoneQuery(mobileQuery);
    const place = () => {
      // the strip comes later in the page's markup than the top bar and the sidebar
      const strip = document.querySelector('.mobile-bottom-nav');
      const phone = Boolean(media && media.matches && strip);
      document.documentElement.classList.toggle(PHONE_CLASS, phone);
      if (phone) {
        if (bar.parentNode !== strip) strip.insertBefore(bar, strip.querySelector('.mobile-bottom-nav__identity'));
      } else if (bar.parentNode !== h1) {
        h1.insertBefore(bar, slot);
      }
    };
    if (media) media.addEventListener('change', place);
    whenPageLoaded(place);
    place();
  }

  // -------------------------------------------------------------------- News
  function addNewsRow(identity) {
    const feedToggle = document.getElementById('community-toggle');
    if (!feedToggle) return;
    const row = el('button', 'agent-bar-feed-row');
    row.type = 'button';
    row.setAttribute('aria-controls', 'community-drawer');
    const icon = el('i', 'fa-regular fa-newspaper');
    icon.setAttribute('aria-hidden', 'true');
    const chevron = el('i', 'fa-solid fa-chevron-right agent-bar-feed-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    row.append(icon, el('span', 'agent-bar-feed-label', 'News'), chevron);
    identity.appendChild(row);

    // the chevron points right when the panel is closed, left when it is open
    // On phones the page shows the feed in the main area, not in a side panel:
    // its own Feed row of the menu does that (and closes the menu), so there the
    // News row presses that row and shows that row's state.
    const phoneRow = () => (document.documentElement.classList.contains(PHONE_CLASS)
      ? document.querySelector('.appcanvas > aside .mobile-nav-community')
      : null);
    const sync = () => {
      const feedRow = phoneRow();
      const isOpen = feedRow
        ? feedRow.getAttribute('aria-pressed') === 'true'
        : feedToggle.getAttribute('aria-expanded') === 'true';
      row.classList.toggle('selected', isOpen);
      row.setAttribute('aria-expanded', String(isOpen));
    };
    row.addEventListener('click', () => { (phoneRow() || feedToggle).click(); });
    new MutationObserver(sync).observe(feedToggle, { attributes: true });
    // the Feed row, and the switch between the two layouts, come later than this
    whenPageLoaded(() => {
      const feedRow = document.querySelector('.appcanvas > aside .mobile-nav-community');
      if (feedRow) new MutationObserver(sync).observe(feedRow, { attributes: true, attributeFilter: ['aria-pressed'] });
      new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      sync();
    });
    sync();

    // The panel's own title says "News" too. Wording only. The panel comes later
    // in the page's markup than the sidebar, so this waits for the page to load.
    whenPageLoaded(() => {
      const drawer = document.getElementById('community-drawer');
      const home = drawer && drawer.querySelector('.community-drawer-home');
      if (!home) return;
      const homeLabel = home.querySelector('span');
      const homeIcon = home.querySelector('i');
      if (homeLabel) homeLabel.textContent = 'News';
      if (homeIcon) homeIcon.className = 'fa-regular fa-newspaper';
      const emptyTitle = drawer.querySelector('.community-drawer-empty-title');
      if (emptyTitle && emptyTitle.textContent.trim() === 'Load Feed') emptyTitle.textContent = 'Load News';
      const frame = drawer.querySelector('.community-frame');
      if (frame) frame.title = 'Project news';
      // the page resets this tooltip whenever the panel's state changes
      const syncTip = () => {
        if (home.getAttribute('data-tippy-content') !== 'Project feed') return;
        home.setAttribute('data-tippy-content', 'Project news');
        home.setAttribute('aria-label', 'Project news');
        if (home._tippy && typeof home._tippy.setContent === 'function') home._tippy.setContent('Project news');
      };
      new MutationObserver(syncTip).observe(home, { attributes: true, attributeFilter: ['data-tippy-content'] });
      syncTip();
    });
  }

  // ----------------------------------------------------------------- the bar
  // An input, a "N running" count (only when something is running), a small agent
  // icon and a send arrow. Nothing opens when you click into it. The count and
  // the agent icon each open a small menu.
  function addBar(h1, slot, appName) {
    // Run mode has the Ask AI button and panel; Dev mode opens plugins in the main
    // area. The button is in the top bar, so it is there even this early.
    const askTab = document.getElementById('ask-ai-tab');
    const isRun = Boolean(askTab || document.getElementById('ask-ai-drawer'));
    const cwdSource = askTab || document.querySelector('[data-workspace-cwd]');
    const workspaceCwd = cwdSource && cwdSource.dataset.workspaceCwd ? cwdSource.dataset.workspaceCwd.trim() : '';
    // the app's id is its folder's name (what Pinokio's own app requests go by).
    // Dev mode has no element that carries the folder, so there it is read from
    // the page's own address, /p/<folder>/dev.
    const appId = workspaceCwd.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || (() => {
      const page = window.location.pathname.match(/^\/p\/([^/]+)/);
      try {
        return page ? decodeURIComponent(page[1]) : '';
      } catch (_) {
        return '';
      }
    })();
    // The dock (agent-bar-panel.js) when it is on the page; otherwise the page's own panel.
    const askDrawer = () => (isRun ? (window.PinokioAgentDock || window.PinokioAskAiDrawer || null) : null);

    const state = {
      menu: null,        // null | 'agent' | 'running'
      engaged: false,
      busy: false,
      tools: [],
      shells: [],
      sessions: [],
      tool: '',
      loaded: false,
    };
    // what the Ask AI panel is showing: it records its current link in this field
    // (the panel comes later in the page's markup, so these are set once it exists)
    let panelLocation = null;

    const root = el('div', 'agent-bar');
    root.dataset.item = 'ask_app';
    const inner = el('div', 'agent-bar__inner');
    const field = el('div', 'agent-bar__field');
    const top = el('div', 'agent-bar__top');
    const lead = el('span', 'agent-bar__mark agent-bar__lead');
    lead.setAttribute('aria-hidden', 'true');
    const input = el('textarea', 'agent-bar__input');
    input.rows = 1;
    input.autocomplete = 'off';
    input.placeholder = `Ask Pinokio about ${appName}…`;
    input.setAttribute('aria-label', `Ask Pinokio about ${appName}`);
    const running = el('button', 'agent-bar__running');
    running.type = 'button';
    running.hidden = true;
    running.setAttribute('aria-haspopup', 'menu');
    const agent = agentPicker();
    const agentButton = agent.button;
    const go = el('button', 'agent-bar__go');
    go.type = 'button';
    top.append(lead, input, running, agentButton, go);
    field.appendChild(top);

    const note = el('div', 'agent-bar__note');
    note.setAttribute('role', 'status');
    note.hidden = true;
    const noteLabel = el('span', 'agent-bar__note-label');
    note.appendChild(noteLabel);
    const menu = el('div', 'agent-bar__menu');
    menu.setAttribute('role', 'menu');
    menu.hidden = true;

    inner.append(field, note, menu);
    root.appendChild(inner);
    slot.parentNode.insertBefore(root, slot);
    slot.dataset.agentBarReplaced = 'true';

    const selectedTool = () => state.tools.find((tool) => tool.value === state.tool) || null;


    function syncRaise() {
      raiseTopBar(h1, Boolean(state.menu) || !note.hidden || field.offsetHeight > 32);
    }

    function setMsg(text, kind) {
      noteLabel.textContent = text || '';
      note.hidden = !text;
      syncRaise();
      if (kind) note.dataset.kind = kind;
      else delete note.dataset.kind;
    }

    function fitInput() {
      fitTextarea(root, field, top, input);
    }

    // Which session a link belongs to: the plugin or shell, plus its session value.
    function describeLink(rawUrl) {
      if (!rawUrl) return null;
      let url;
      try {
        url = new URL(rawUrl, window.location.origin);
      } catch (_) {
        return null;
      }
      const session = url.searchParams.get('session') || '';
      if (url.pathname.startsWith('/shell/')) {
        let shellId = '';
        try {
          shellId = `shell/${decodeURIComponent(url.pathname.slice('/shell/'.length))}`;
        } catch (_) {
          return null;
        }
        const shell = state.shells.find((item) => item.shellId === shellId);
        return shell ? { key: `${shellId}|${session}`, label: shell.label } : null;
      }
      const tail = pluginTail(url.pathname);
      const tool = state.tools.find((item) => pluginTail(item.href) === tail);
      return tool ? { key: `${tail}|${session}`, label: tool.label } : null;
    }

    function currentPanelKey() {
      const drawer = askDrawer();
      if (!drawer || !drawer.isOpen()) return '';
      // the page's own panel keeps the link of what it shows in its address field
      const address = panelLocation ? panelLocation.value : '';
      const current = describeLink(address);
      return current ? current.key : '';
    }
    // Every session that is on screen. The dock can have several windows up; the
    // page's own panel shows one.
    function panelKeys() {
      const drawer = askDrawer();
      if (drawer && typeof drawer.openUrls === 'function') {
        return drawer.openUrls().map((address) => describeLink(address)).filter(Boolean).map((link) => link.key);
      }
      const key = currentPanelKey();
      return key ? [key] : [];
    }

    // This app's running sessions, from the server's list of running shells.
    //   agent session: group = <plugin script path>?cwd=<this app's folder>[&session=...]
    //   shell session: id    = <one of this app's project shells>[?session=...]
    function readSessions(shells) {
      const seen = new Set();
      const sessions = [];
      (Array.isArray(shells) ? shells : []).forEach((shell) => {
        if (!shell || shell.done) return;
        const group = typeof shell.group === 'string' ? shell.group : '';
        const id = typeof shell.id === 'string' ? shell.id : '';
        const queryIndex = group.indexOf('?');
        if (queryIndex > 0) {
          const { script, cwd, session } = readRunId(group);
          if (!samePath(cwd, workspaceCwd)) return;
          const tool = state.tools.find((item) => item.href && script.endsWith(pluginTail(item.href)));
          if (!tool) return;
          const key = `${pluginTail(tool.href)}|${session}`;
          if (seen.has(key)) return;
          seen.add(key);
          sessions.push({
            kind: 'agent',
            key,
            label: tool.label,
            iconSrc: tool.iconSrc,
            startTime: shell.start_time,
            url: session ? withParam(tool.href, 'session', session) : tool.href,
          });
          return;
        }
        if (!id.startsWith('shell/')) return;
        const idQuery = id.indexOf('?');
        const shellId = idQuery < 0 ? id : id.slice(0, idQuery);
        const tool = state.shells.find((item) => item.shellId === shellId);
        if (!tool) return;
        const session = idQuery < 0 ? '' : (new URLSearchParams(id.slice(idQuery + 1)).get('session') || '');
        const key = `${shellId}|${session}`;
        if (seen.has(key)) return;
        seen.add(key);
        sessions.push({
          kind: 'shell',
          key,
          label: tool.label,
          iconClass: tool.iconClass,
          startTime: shell.start_time,
          url: session ? withParam(tool.href, 'session', session) : tool.href,
          target: session ? withParam(tool.target, 'session', session) : tool.target,
        });
      });
      sessions.sort((a, b) => Number(b.startTime || 0) - Number(a.startTime || 0));
      return sessions;
    }

    function renderMenu() {
      menu.textContent = '';
      menu.hidden = !state.menu;
      menu.dataset.menu = state.menu || '';
      // the dock's list keeps the look it has on every other page
      menu.classList.toggle('agent-bar__menu--running', state.menu === 'running' && Boolean(everywhere()));
      if (state.menu === 'agent') {
        agentMenuRows(menu, state.tools, state.loaded, state.tool, (tool) => {
          state.tool = tool.value;
          state.menu = null;
          setStoredTool(tool.value);
          setMsg('');
          render();
          input.focus();
        });
        // Shells are not agents: picking one opens it in the panel right away.
        // Not shown while the top bar has its own shell button (agent-bar-shell.js).
        if (isRun && state.shells.length && !window.PinokioShellButton) {
          menu.appendChild(el('div', 'agent-bar__menu-title', 'Open a shell'));
          state.shells.forEach((shell) => {
            menu.appendChild(menuRow(toolIcon(shell), shell.label, shell.description, false, () => openShell(shell)));
          });
        }
      } else if (state.menu === 'running' && everywhere()) {
        // the dock's list: this app's sessions first, then every other place's
        everywhere().list(menu, { picked: leave, changed: render });
      } else if (state.menu === 'running') {
        const openKeys = panelKeys();
        menu.appendChild(el('div', 'agent-bar__menu-title', 'Running in this app'));
        state.sessions.forEach((session) => {
          const onScreen = openKeys.includes(session.key);
          const noteText = onScreen ? `On screen · ${timeAgo(session.startTime)}` : timeAgo(session.startTime);
          const row = menuRow(toolIcon(session), session.label, noteText, false, () => showSession(session));
          row.classList.toggle('is-current', onScreen);
          // Stop on the row, as on the home bar's list: the dock's own button (asks twice).
          const drawer = askDrawer();
          const stop = drawer && typeof drawer.stopButton === 'function'
            ? drawer.stopButton(session.url, () => {
              state.sessions = state.sessions.filter((item) => item !== session);
              render();
              window.setTimeout(loadSessions, 1500);
            })
            : null;
          if (!stop) {
            menu.appendChild(row);
            return;
          }
          const wrap = el('div', 'agent-dock__listrow');
          wrap.append(row, stop);
          menu.appendChild(wrap);
        });
      }
    }

    function render() {
      const tool = selectedTool();
      root.dataset.busy = String(state.busy);
      root.dataset.engaged = String(state.engaged);
      input.disabled = state.busy;
      agent.show(tool, state.busy, state.menu === 'agent');
      // running sessions: a small count in the field, only when there are any
      const count = everywhere() ? everywhere().count() : state.sessions.length;
      running.hidden = !(isRun && count > 0);
      running.textContent = '';
      running.append(el('span', 'agent-bar__dot'), `${count} running`);
      running.classList.toggle('is-open', state.menu === 'running');
      running.setAttribute('aria-expanded', String(state.menu === 'running'));
      if (state.menu === 'running' && !count) state.menu = null;
      go.disabled = state.busy;
      go.textContent = '';
      go.appendChild(faIcon(state.busy ? 'fa-solid fa-circle-notch fa-spin' : 'fa-solid fa-arrow-up'));
      go.setAttribute('aria-label', state.busy ? 'Working' : 'Ask');
      go.title = state.busy ? '' : 'Ask';
      renderMenu();
      fitInput();
      syncRaise();
    }

    // Same request the Ask AI panel makes: the plugin list, plus this app's shells.
    let toolsPromise = null;
    function loadTools() {
      if (toolsPromise) return toolsPromise;
      const url = workspaceCwd ? `/api/plugin/menu?workspace=${encodeURIComponent(workspaceCwd)}` : '/api/plugin/menu';
      toolsPromise = fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error('Failed to load plugins.');
          return res.json();
        })
        .then((payload) => {
          const list = payload && Array.isArray(payload.menu) ? payload.menu : [];
          // same mapping as the home bar, plus the launch link the Ask AI panel uses
          state.tools = list.map((plugin) => {
            const tool = mapPluginMenuToTools([plugin])[0];
            if (!tool) return null;
            tool.href = String(plugin.href).trim();
            return tool;
          }).filter(Boolean);
          const items = isRun && payload && payload.projectShell && Array.isArray(payload.projectShell.items)
            ? payload.projectShell.items
            : [];
          state.shells = items.map((item) => {
            const href = item && typeof item.href === 'string' ? item.href.trim() : '';
            if (!href || !href.startsWith('/shell/')) return null;
            const label = (typeof item.title === 'string' && item.title.trim())
              || (typeof item.text === 'string' && item.text.trim())
              || 'Shell';
            let shellId = typeof item.shellId === 'string' ? item.shellId.trim() : '';
            if (!shellId) {
              try {
                shellId = `shell/${decodeURIComponent(href.split('?')[0].slice('/shell/'.length))}`;
              } catch (_) {
                shellId = '';
              }
            }
            // When this shell is already running, the server reports its id with
            // that session attached. The shell itself is the part before it.
            shellId = shellId.split('?')[0];
            return {
              label,
              href,
              shellId,
              target: typeof item.target === 'string' && item.target.trim() ? item.target.trim() : `@${href}`,
              iconClass: typeof item.icon === 'string' && item.icon.trim() ? item.icon.trim() : 'fa-solid fa-terminal',
              description: typeof item.subtitle === 'string' ? item.subtitle.trim() : '',
              kind: 'shell',
            };
          }).filter(Boolean);
          state.loaded = true;
          // The agent: the last one used; otherwise the one the plugin list marks
          // as default; otherwise none yet (the first send asks once).
          const stored = getStoredTool();
          const fallback = state.tools.find((tool) => tool.isDefault);
          if (stored && state.tools.some((tool) => tool.value === stored)) state.tool = stored;
          else if (!state.tools.some((tool) => tool.value === state.tool)) state.tool = fallback ? fallback.value : '';
          render();
        })
        .catch(() => {
          toolsPromise = null;
          state.loaded = true;
          render();
        });
      return toolsPromise;
    }

    // The dock knows every running session, in this app and anywhere else: the
    // count and the list are its own. Without it (the page's own panel) only
    // this app's sessions are known, and those are what is shown.
    function everywhere() {
      const drawer = askDrawer();
      return drawer && typeof drawer.count === 'function' && typeof drawer.list === 'function' ? drawer : null;
    }

    function loadSessions() {
      if (!isRun || !workspaceCwd) return Promise.resolve();
      const dock = everywhere();
      if (dock) {
        // its own look at what is running; the bar is told if anything changed
        if (typeof dock.look === 'function') dock.look();
        return loadTools();
      }
      return Promise.all([loadTools(), fetch('/info/shells').then((res) => (res.ok ? res.json() : []))])
        .then((results) => {
          state.sessions = readSessions(results[1]);
          render();
        })
        .catch(() => {});
    }

    function engage() {
      if (state.engaged) return;
      state.engaged = true;
      loadTools();
      loadSessions(); // read fresh every time you come to the bar
      render();
    }

    function leave() {
      if (state.busy || (!state.engaged && !state.menu)) return;
      state.engaged = false;
      state.menu = null;
      render();
    }

    function toggleMenu(which) {
      if (state.busy) return;
      state.menu = state.menu === which ? null : which;
      state.engaged = true;
      setMsg('');
      loadTools();
      if (which === 'running') loadSessions();
      render();
    }

    // Show a running session in the panel again. Its link attaches to the
    // running process; it does not start it a second time.
    function showSession(session) {
      const drawer = askDrawer();
      if (!drawer) return;
      const opened = session.kind === 'shell'
        ? drawer.openWithUrl(session.url, { frameName: session.target })
        : drawer.openWithUrl(session.url, { workspaceCwd });
      if (opened === false) {
        setMsg('Could not open this session.', 'error');
        return;
      }
      leave();
    }

    function openShell(shell) {
      const drawer = askDrawer();
      if (!drawer) return;
      state.menu = null;
      render();
      // the page's own way of opening a shell (adds its tab, gives it its own session)
      const opened = typeof drawer.openShellTool === 'function'
        ? drawer.openShellTool(shell)
        : drawer.openWithUrl(shell.href, { frameName: shell.target });
      Promise.resolve(opened).then((ok) => {
        if (ok === false) {
          setMsg('Could not open this shell.', 'error');
          return;
        }
        leave();
        window.setTimeout(loadSessions, 1500);
      });
    }

    // One send at a time: a second Enter while the agents are still being read
    // must not start a second agent.
    let sending = false;
    // `given` is text another part of the page sends for the user (Get Help's
    // Ask AI). It goes out exactly as if it had been typed here; what is in the
    // box, and any files attached to it, are left as they are.
    async function submit(given) {
      const asked = typeof given === 'string' ? given.trim() : null;
      if (state.busy || sending) return;
      sending = true;
      state.menu = null;
      state.engaged = true;
      try {
        await loadTools();
      } finally {
        sending = false;
      }
      const tool = selectedTool();
      if (!tool || !tool.href) {
        state.menu = 'agent';
        render();
        setMsg('Choose an agent once. It is remembered after that.', 'error');
        return;
      }
      setMsg('');
      const prompt = asked === null ? input.value.trim() : asked;
      state.busy = true;
      render();
      try {
        const drawer = askDrawer();
        // a plugin that is not installed yet goes to its install page, as today
        if (drawer && typeof drawer.redirectToPluginInstallIfNeeded === 'function'
          && await drawer.redirectToPluginInstallIfNeeded(tool.href)) {
          return;
        }
        // Attached files go into the app's own temp folder first (see
        // agent-bar-attach.js).
        const attached = asked === null ? await shared.attachments.paths(appId) : [];
        // Pinokio keeps the request in a session folder inside this app's folder:
        // the words, the attached files, where this app's skill is and where to
        // save output (server/lib/agent_sessions.js). The agent is started with
        // the one line that points to it, never with the request itself.
        // Nothing is sent if that fails.
        // With no words and no files there is no request and no folder.
        let text = '';
        let session = '';
        if (prompt || attached.length) {
          if (!appId) throw new Error('This page does not know which app it is on.');
          const response = await fetch('/brain/ask', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ app: appId, prompt, tool: tool.value, files: attached }),
          });
          const brain = await response.json().catch(() => null);
          if (!response.ok || !brain || typeof brain.prompt !== 'string' || !brain.prompt) {
            throw new Error(brain && typeof brain.error === 'string' && brain.error ? brain.error : 'Failed to prepare the Ask.');
          }
          text = brain.prompt;
          if (brain.id) session = brain.id; // the session's folder is named by it
        }
        if (drawer) {
          // its own session, so a session that is already running is left alone
          const opened = drawer.openWithAgent({
            agentHref: withParam(tool.href, 'session', session || newSession()),
            prompt: text,
            said: prompt, // what the dock lists the session by: the user's words
            workspaceCwd,
          });
          if (opened === false) throw new Error('Could not launch this plugin.');
          if (asked === null) shared.attachments.clear();
          state.busy = false;
          if (asked === null) input.value = '';
          leave();
          render();
          window.setTimeout(loadSessions, 1500);
          return;
        }
        // Dev: the page's own launch link opens the plugin as a tab in the main area.
        const pluginPath = tool.href.startsWith('/pinokio/run/plugin/') ? tool.href : tool.href.replace(/^\/run/, '');
        const url = new URL(window.location.pathname, window.location.origin);
        url.searchParams.set('plugin', pluginPath);
        url.searchParams.set('plugin_label', tool.label);
        if (text) url.searchParams.set('prompt', text);
        if (session) url.searchParams.set('session', session);
        shared.navigate(`${url.pathname}${url.search}`);
      } catch (error) {
        state.busy = false;
        render();
        setMsg(error && error.message ? error.message : 'Failed to continue.', 'error');
      }
    }

    // Get Help's Ask AI (logs.js, in a frame of this page) sends its question here.
    window.PinokioAgentBarApp.ask = (text) => submit(String(text == null ? '' : text));
    // for the compose view (agent-bar-compose.js): leave the bar; the chosen agent
    window.PinokioAgentBarApp.leave = leave;
    window.PinokioAgentBarApp.tool = selectedTool;

    running.addEventListener('click', () => toggleMenu('running'));
    agentButton.addEventListener('click', () => toggleMenu('agent'));
    input.addEventListener('focus', engage);
    input.addEventListener('pointerdown', engage);
    input.addEventListener('input', () => {
      setMsg('');
      fitInput();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        submit();
      }
    });
    go.addEventListener('click', submit);
    bindBar(root, inner, {
      isBusy: () => state.busy,
      hasMenu: () => Boolean(state.menu),
      closeMenu: () => { state.menu = null; render(); },
      leave,
      fit: fitInput,
    });
    whenPageLoaded(() => {
      const askDrawerEl = document.getElementById('ask-ai-drawer');
      if (askDrawerEl) panelLocation = askDrawerEl.querySelector('.ask-ai-drawer-location-input');
      // know the agent and the running count without being asked
      loadTools().then(loadSessions);
    });
    // a shell opened from the top bar's shell button (agent-bar-shell.js)
    window.addEventListener('pinokio:shell-opened', () => window.setTimeout(loadSessions, 1500));
    // The dock saw the running sessions change (one was stopped from its window,
    // or ended) and hands over the list it read. It says so only when what it
    // lists has changed, so its list is drawn again each time. Without its list,
    // most changes are in other places: the bar is drawn again only when this
    // app's own sessions differ, because a redraw resets a Stop that is waiting
    // for its second click.
    window.addEventListener('pinokio:sessions-changed', (event) => {
      const shells = event.detail && event.detail.shells;
      if (!isRun || !workspaceCwd || !Array.isArray(shells)) return;
      loadTools().then(() => {
        const next = readSessions(shells);
        const signature = (list) => JSON.stringify(list.map((session) => [session.key, session.startTime]));
        if (!everywhere() && signature(next) === signature(state.sessions)) return;
        state.sessions = next;
        render();
      });
    });

    render();
    return root;
  }

  // From the moment this file runs (in <head>) until the page is rearranged, the
  // top bar's old app pill and its Ask AI and Feed buttons are kept invisible by
  // agent-bar-app.css, so they can never be drawn in their old place first.
  const PENDING_CLASS = 'agent-bar-app-pending';
  if (!isPhoneLayout()) document.documentElement.classList.add(PENDING_CLASS);
  const clearPending = () => document.documentElement.classList.remove(PENDING_CLASS);

  let mounted = false;
  function mount(options) {
    if (mounted) return;
    const h1 = document.querySelector('header.navheader h1');
    if (!h1 || h1.querySelector('.agent-bar')) return;
    const identity = h1.querySelector(':scope > .app-header-identity');
    const sidebar = document.querySelector('#app-sidebar .menu-scroller');
    const slot = h1.querySelector(':scope > .flexible');
    if (!identity || !sidebar || !slot) return;
    mounted = true;

    const titleNode = identity.querySelector('.app-header-identity-title');
    const appName = titleNode && titleNode.textContent.trim() ? titleNode.textContent.trim() : 'this app';
    moveCard(identity, sidebar);
    addNewsRow(identity);
    const bar = addBar(h1, slot, appName);
    followLayout(h1, bar, slot, options && options.mobileQuery);
    document.documentElement.classList.add('agent-bar-app');
    clearPending();
  }

  // app.ejs calls this as soon as the top bar and sidebar are in the page.
  window.PinokioAgentBarApp = { mount };
  whenPageLoaded(() => {
    mount();
    clearPending(); // whatever happened, never leave the top bar's own parts hidden
  });
})(window, document);

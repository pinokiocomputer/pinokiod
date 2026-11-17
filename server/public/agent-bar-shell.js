// Shell button on app pages (Run and Dev): a terminal icon in the top bar,
// immediately left of the Home Server button. Loaded by app.ejs.
//
// A shell is not an agent: it takes no prompt and opens the moment it is picked.
// So it has its own button instead of rows at the end of the agent menu (those
// rows are still built in agent-bar-app.js, only not shown while this is here).
//
//   click            -> a small menu of this app's shells, read from the same
//                       request the agent menu used:
//                       GET /api/plugin/menu?workspace=<app folder> -> projectShell.items
//   pick one (Run)   -> the page's own way of opening a shell in the docked
//                       window: PinokioAgentDock.openShellTool (or the page's
//                       own Ask AI panel when the dock is not there)
//   pick one (Dev)   -> the same message the Plugins page sends when a
//                       "Project Shell" row is clicked: { launch: { name, href, label } }
//
// Nothing else on the page is changed.
(function (window, document) {
  'use strict';

  if (window.PinokioShellButton) return;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // The app's folder: the Ask AI button carries it in Run mode; the app card's
  // disk figure carries it in both modes.
  function appFolder() {
    const source = document.getElementById('ask-ai-tab') || document.querySelector('[data-workspace-cwd]');
    if (source && source.dataset.workspaceCwd) return source.dataset.workspaceCwd.trim();
    const disk = document.querySelector('.disk-usage[data-filepath]');
    return disk && disk.dataset.filepath ? disk.dataset.filepath.trim() : '';
  }

  function newSession() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function withSession(value, session) {
    if (!value || value.includes('session=')) return value;
    return `${value}${value.includes('?') ? '&' : '?'}session=${session}`;
  }

  // While a shell of one kind is running, the server hands out that kind's link
  // with the running shell's own session on it, and a link that already names a
  // session opens that session again. Every pick here is a new shell, so the
  // link is used without it. The rest of the link is left exactly as it came.
  function withoutSession(value) {
    const at = value.indexOf('?');
    if (at < 0) return value;
    const kept = value.slice(at + 1).split('&')
      .filter((part) => part && !part.startsWith('session=') && !part.startsWith('terminal_id='));
    return kept.length ? `${value.slice(0, at)}?${kept.join('&')}` : value.slice(0, at);
  }

  function readShells(payload) {
    const items = payload && payload.projectShell && Array.isArray(payload.projectShell.items)
      ? payload.projectShell.items
      : [];
    return items.map((item) => {
      const href = withoutSession(item && typeof item.href === 'string' ? item.href.trim() : '');
      if (!href || !href.startsWith('/shell/')) return null;
      return {
        label: (typeof item.title === 'string' && item.title.trim())
          || (typeof item.text === 'string' && item.text.trim())
          || 'Shell',
        href,
        target: typeof item.target === 'string' && item.target.trim() ? withoutSession(item.target.trim()) : `@${href}`,
        iconClass: typeof item.icon === 'string' && item.icon.trim() ? item.icon.trim() : 'fa-solid fa-terminal',
        description: typeof item.subtitle === 'string' ? item.subtitle.trim() : '',
        kind: 'shell',
      };
    }).filter(Boolean);
  }

  function build(anchor) {
    const root = el('div', 'agent-bar-shell');
    const button = el('button', 'btn2 agent-bar-shell__trigger');
    button.type = 'button';
    button.title = 'Open a shell';
    button.setAttribute('aria-label', 'Open a shell');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('data-tippy-content', 'Open a shell');
    const icon = el('i', 'fa-solid fa-terminal');
    icon.setAttribute('aria-hidden', 'true');
    button.appendChild(icon);
    const menu = el('div', 'agent-bar-shell__menu');
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    root.append(button, menu);
    anchor.parentNode.insertBefore(root, anchor);

    const state = { open: false, shells: null, failed: false };

    // The menu hangs below the top bar, over the page. The top bar is raised
    // while it is open, the same way the agent bar raises it for its menus.
    function raise(on) {
      const header = root.closest('header');
      if (header) header.classList.toggle('agent-bar-shell-raised', on);
    }

    function render() {
      root.dataset.open = state.open ? 'true' : 'false';
      button.setAttribute('aria-expanded', state.open ? 'true' : 'false');
      menu.hidden = !state.open;
      raise(state.open);
      menu.textContent = '';
      if (!state.open) return;
      menu.appendChild(el('div', 'agent-bar-shell__title', 'Open a shell'));
      if (state.failed) {
        menu.appendChild(el('div', 'agent-bar-shell__empty', "Couldn't read this app's shells."));
      } else if (!state.shells) {
        menu.appendChild(el('div', 'agent-bar-shell__empty', 'Loading…'));
      } else if (!state.shells.length) {
        menu.appendChild(el('div', 'agent-bar-shell__empty', 'This app has no shells.'));
      } else {
        state.shells.forEach((shell) => {
          const row = el('button', 'agent-bar-shell__row');
          row.type = 'button';
          row.setAttribute('role', 'menuitem');
          const rowIcon = el('i', `${shell.iconClass} agent-bar-shell__row-icon`);
          rowIcon.setAttribute('aria-hidden', 'true');
          row.append(rowIcon, el('span', 'agent-bar-shell__row-label', shell.label));
          if (shell.description) row.appendChild(el('span', 'agent-bar-shell__row-note', shell.description));
          row.addEventListener('click', () => open(shell));
          menu.appendChild(row);
        });
      }
    }

    // Read once per page, like the agent menu. A failed read is tried again
    // the next time the menu opens.
    let loading = null;
    function load() {
      if (loading) return loading;
      const folder = appFolder();
      if (!folder) {
        state.failed = true;
        render();
        return Promise.resolve();
      }
      state.failed = false;
      loading = fetch(`/api/plugin/menu?workspace=${encodeURIComponent(folder)}`)
        .then((res) => {
          if (!res.ok) throw new Error('Failed to load shells.');
          return res.json();
        })
        .then((payload) => {
          state.shells = readShells(payload);
          render();
        })
        .catch(() => {
          loading = null;
          state.failed = true;
          render();
        });
      return loading;
    }

    function close() {
      if (!state.open) return;
      state.open = false;
      render();
    }

    function open(shell) {
      close();
      const isRun = Boolean(document.getElementById('ask-ai-tab') || document.getElementById('ask-ai-drawer'));
      const drawer = isRun ? (window.PinokioAgentDock || window.PinokioAskAiDrawer || null) : null;
      if (drawer && typeof drawer.openShellTool === 'function') {
        // Run: the docked window, with a session of its own
        Promise.resolve(drawer.openShellTool(shell)).then(() => {
          // the agent bar's "N running" count reads the running list again
          window.dispatchEvent(new CustomEvent('pinokio:shell-opened'));
        });
        return;
      }
      // Dev: what the Plugins page sends for a "Project Shell" row
      const session = newSession();
      window.postMessage({
        launch: {
          name: withSession(shell.target, session),
          href: withSession(shell.href, session),
          label: shell.label,
        },
      }, window.location.origin);
    }

    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      state.open = !state.open;
      render();
      if (state.open) load();
    });
    // read the list on the way to the button, so the menu opens already filled
    button.addEventListener('pointerenter', load);
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !state.open) return;
      event.stopPropagation();
      close();
      button.focus();
    });
    document.addEventListener('pointerdown', (event) => {
      if (!root.contains(event.target)) close();
    }, true);
    // A click inside one of the page's frames never reaches this document. What
    // does happen is that this window loses focus and the frame becomes the
    // active element (the agent bar closes its menus the same way). Any other
    // loss of focus leaves the menu as it is.
    window.addEventListener('blur', () => {
      window.setTimeout(() => {
        const active = document.activeElement;
        if (active && active.tagName === 'IFRAME') close();
      }, 0);
    });

    return root;
  }

  // The Home Server button is in the top bar's markup; the button is put in as
  // soon as that markup exists, so the top bar is drawn with it the first time.
  function mount() {
    if (document.querySelector('.agent-bar-shell')) return true;
    const anchor = document.querySelector('header .home-server-popover') || document.querySelector('.home-server-popover');
    if (!anchor || !anchor.parentNode) return false;
    build(anchor);
    return true;
  }

  window.PinokioShellButton = { mount };

  if (!mount()) {
    const watcher = new MutationObserver(() => {
      if (mount()) watcher.disconnect();
    });
    watcher.observe(document.documentElement, { childList: true, subtree: true });
    const stop = () => {
      mount();
      watcher.disconnect();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', stop, { once: true });
    else stop();
  }
})(window, document);

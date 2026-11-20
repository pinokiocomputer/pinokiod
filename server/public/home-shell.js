// "Open a shell" on home: a terminal icon on every row of My Apps, and one in
// the top bar for Pinokio's own folder. Loaded by index.ejs; the buttons are
// drawn by the page (partials/home_shell_button.ejs).
//
// A shell opened here never loads the app's page, so the app is not started.
//
//   click     -> a small menu of the folder's shells, read from the request the
//                app page's shell button uses:
//                GET /api/plugin/menu?workspace=<folder> -> projectShell.items
//                The top bar's button offers plain shells only, not the Python
//                environments found under Pinokio's own folder (those are the
//                apps' and are on their rows). With one plain shell, as on
//                macOS and Linux, there is nothing to choose: the click opens
//                it. With more (Cmd and Bash on Windows) the menu lists them.
//   pick one  -> a new shell in the docked window, the one the bar's sessions
//                open in (PinokioAgentBar.openShell, agent-bar-panel.js). The
//                bar's "N running" lists it from then on.
//                Where there is no docked window (a phone), the shell's own
//                page is opened instead.
//
// One menu serves every button. It is placed under the button that was
// clicked, over the page, so a row never has to make room for it.
(function (window, document) {
  'use strict';

  if (window.PinokioHomeShell) return;

  const BUTTON = '.home-shell-button';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function newSession() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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
        iconClass: typeof item.icon === 'string' && item.icon.trim() ? item.icon.trim() : 'fa-solid fa-terminal',
        description: typeof item.subtitle === 'string' ? item.subtitle.trim() : '',
        // a shell with no environment activated (its id ends in ".plain")
        plain: /\.plain$/.test(href.split('?')[0]),
        kind: 'shell',
      };
    }).filter(Boolean);
  }

  // A folder's shells, read once per page. A failed read is tried again the
  // next time it is asked for.
  const reads = new Map();
  function shellsOf(folder) {
    if (reads.has(folder)) return reads.get(folder);
    const read = fetch(`/api/plugin/menu?workspace=${encodeURIComponent(folder)}`)
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load shells.');
        return res.json();
      })
      .then(readShells);
    reads.set(folder, read);
    read.catch(() => { reads.delete(folder); });
    return read;
  }

  function openShell(shell, folder) {
    const bar = window.PinokioAgentBar;
    if (bar && typeof bar.openShell === 'function' && bar.openShell(shell, folder)) return;
    // no docked window here: the shell's own page
    const href = `${shell.href}${shell.href.includes('?') ? '&' : '?'}session=${encodeURIComponent(newSession())}`;
    if (typeof window.PinokioHomeGuardNavigate === 'function') window.PinokioHomeGuardNavigate(href);
    else window.location.href = href;
  }

  // ---- the menu -------------------------------------------------------------
  let menu = null;
  // The button the menu is open for, and what is known of its folder's shells
  let state = null;

  function place() {
    if (!menu || !state) return;
    const rect = state.button.getBoundingClientRect();
    const gap = 6;
    const edge = 8;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    // under the button, its left edge on the button's; kept on screen
    let left = Math.min(rect.left, window.innerWidth - width - edge);
    left = Math.max(edge, left);
    let top = rect.bottom + gap;
    // no room below: above the button
    if (top + height > window.innerHeight - edge && rect.top - gap - height >= edge) top = rect.top - gap - height;
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  function render() {
    if (!menu) return;
    menu.textContent = '';
    menu.hidden = !state;
    if (!state) return;
    menu.appendChild(el('div', 'home-shell-menu__title', 'Open a shell'));
    if (state.failed) {
      menu.appendChild(el('div', 'home-shell-menu__empty', "Couldn't read this folder's shells."));
    } else if (!state.shells) {
      menu.appendChild(el('div', 'home-shell-menu__empty', 'Loading…'));
    } else if (!state.shells.length) {
      menu.appendChild(el('div', 'home-shell-menu__empty', 'This folder has no shells.'));
    } else {
      const folder = state.folder;
      state.shells.forEach((shell) => {
        const row = el('button', 'home-shell-menu__row');
        row.type = 'button';
        row.setAttribute('role', 'menuitem');
        const icon = el('i', `${shell.iconClass} home-shell-menu__row-icon`);
        icon.setAttribute('aria-hidden', 'true');
        row.append(icon, el('span', 'home-shell-menu__row-label', shell.label));
        if (shell.description) row.appendChild(el('span', 'home-shell-menu__row-note', shell.description));
        row.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          close();
          openShell(shell, folder);
        });
        menu.appendChild(row);
      });
    }
    place();
  }

  function close(refocus) {
    if (!state) return;
    const button = state.button;
    button.setAttribute('aria-expanded', 'false');
    button.classList.remove('is-open');
    state = null;
    render();
    if (refocus) button.focus();
  }

  const folderOf = (button) => (button.dataset.shellFolder || '').trim();
  // What a button offers of its folder's shells
  function offered(button, shells) {
    return button.dataset.shellPlain === 'true' ? shells.filter((shell) => shell.plain) : shells;
  }

  function open(button, known) {
    const folder = folderOf(button);
    if (!folder) return;
    if (!menu) {
      menu = el('div', 'home-shell-menu');
      menu.setAttribute('role', 'menu');
      menu.hidden = true;
      document.body.appendChild(menu);
    }
    close();
    const mine = { button, folder, shells: known || null, failed: false };
    state = mine;
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('is-open');
    render();
    if (known) return;
    shellsOf(folder)
      .then((shells) => { mine.shells = offered(button, shells); })
      .catch(() => { mine.failed = true; })
      .then(() => {
        // only if the menu is still open for this button
        if (state === mine) render();
      });
  }

  // A button for plain shells only: the one there is opens at once; several, or
  // a list that could not be read, go to the menu.
  let asking = null;
  function openPlain(button) {
    const folder = folderOf(button);
    if (!folder || asking === button) return;
    close();
    asking = button;
    shellsOf(folder)
      .then((shells) => {
        asking = null;
        const plain = offered(button, shells);
        if (plain.length === 1) openShell(plain[0], folder);
        else open(button, plain);
      })
      .catch(() => {
        asking = null;
        open(button);
      });
  }

  // A row of My Apps opens its app on a click anywhere on it, and the rows fill
  // the page. The press that closes the menu must not also be that click: the
  // click that follows it is cancelled when it would open a row. A click on a
  // button or a link is left alone.
  function keepRowShut() {
    const done = () => {
      document.removeEventListener('click', cancel, true);
      document.removeEventListener('pointerdown', done, true);
    };
    function cancel(event) {
      done();
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('.home-app-line')) return;
      if (target.closest('button, a, input, select, textarea, label, summary, dialog')) return;
      event.preventDefault();
      event.stopPropagation();
    }
    document.addEventListener('click', cancel, true);
    // (the next press is something else: a press that was not followed by a click)
    document.addEventListener('pointerdown', done, true);
  }

  // The rows of My Apps are links: a click anywhere on one opens the app. The
  // button's click is taken here, before the page's own handlers see it.
  document.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest(BUTTON) : null;
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (state && state.button === button) close();
    else if (button.dataset.shellPlain === 'true') openPlain(button);
    else open(button);
  }, true);
  // the list is read on the way to the button, so the click has it already
  document.addEventListener('pointerover', (event) => {
    const button = event.target && event.target.closest ? event.target.closest(BUTTON) : null;
    const folder = button ? folderOf(button) : '';
    if (folder) shellsOf(folder).catch(() => {});
  }, true);
  // (and Enter or Space on the button is the button's, not the row's)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state) {
      event.stopPropagation();
      close(true);
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target && event.target.closest && event.target.closest(BUTTON)) {
      event.stopPropagation();
    }
  }, true);
  document.addEventListener('pointerdown', (event) => {
    if (!state) return;
    if (menu.contains(event.target) || state.button.contains(event.target)) return;
    close();
    keepRowShut();
  }, true);
  // the button moves with the page; the menu does not follow it
  window.addEventListener('scroll', (event) => {
    if (state && !(menu && event.target instanceof Node && menu.contains(event.target))) close();
  }, true);
  window.addEventListener('resize', () => close());
  // A click inside one of the page's frames (a docked window) never reaches
  // this document: this window loses focus and the frame becomes the active
  // element. Any other loss of focus leaves the menu as it is.
  window.addEventListener('blur', () => {
    window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active.tagName === 'IFRAME') close();
    }, 0);
  });

  window.PinokioHomeShell = { readShells, withoutSession };
})(window, document);

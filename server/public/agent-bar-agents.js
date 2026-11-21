// Agent bar: the agent menu, with a search box and, when both kinds are
// installed, two tabs: Terminal (agents that run in a terminal) and Desktop
// (plugins that open a desktop app). Both bars draw their agent menu through
// agentMenuRows in agent-bar.js, which hands it to fill() here.
//
// - The menu opens on the tab that holds the chosen agent, with its row in view.
// - With a keyboard the search box takes the cursor as the menu opens. On a
//   touch screen it does not, so the on-screen keyboard does not cover the list.
// - Typing searches both tabs, by name and by folder name. While there is text
//   the tabs step aside and the matches show under the two headings. The first
//   match is lit, so Enter picks it; Up and Down move. Escape clears the text,
//   then closes the menu.
// - The search box and the tabs stay put; only the list scrolls.
// - Two agents with the same name show their folder names.
//
// The bars redraw their menu from empty whenever anything in them changes (a
// running count, a message). So what was typed, the tab, the lit row, the
// list's scroll and the cursor are kept here, per menu, and put back on every
// redraw. They start over each time the menu opens.
(function (window, document) {
  'use strict';
  if (window.PinokioAgentMenu) return;

  const views = new WeakMap();
  const helpers = () => window.PinokioAgentBar.helpers;
  const isTouch = () => Boolean(window.matchMedia && window.matchMedia('(hover: none)').matches);
  const isDesktop = (tool) => tool.category === 'IDE';
  const folderOf = (tool) => String(tool.value || '').split('/').filter(Boolean).pop() || '';
  const byLabel = (a, b) => String(a.label).toLowerCase().localeCompare(String(b.label).toLowerCase())
    || folderOf(a).toLowerCase().localeCompare(folderOf(b).toLowerCase());
  const wordsOf = (text) => String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (tool, words) => {
    const hay = `${tool.label} ${folderOf(tool)}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  };
  // Setting `hidden` to the value it already has still counts as a change for
  // anything watching the bar, so it is set only when it differs.
  const setHidden = (node, hidden) => {
    if (node.hidden !== hidden) node.hidden = hidden;
  };

  function makeView(menu) {
    const { el, faIcon } = helpers();
    const v = {
      menu,
      open: false,
      query: '',
      tab: 'terminal',
      active: -1,
      rows: [],
      scroll: 0,
      focused: false,
      caret: null,
      back: null,
      tools: [],
      loaded: false,
      current: '',
      pick: null,
    };

    v.head = el('div', 'agent-menu__head');
    v.search = el('label', 'agent-menu__search');
    v.input = el('input', 'agent-menu__input');
    v.input.type = 'text';
    v.input.placeholder = 'Search agents';
    v.input.autocomplete = 'off';
    v.input.spellcheck = false;
    v.input.setAttribute('aria-label', 'Search agents');
    v.input.setAttribute('enterkeyhint', 'go');
    v.clear = el('button', 'agent-menu__clear');
    v.clear.type = 'button';
    v.clear.hidden = true;
    v.clear.setAttribute('aria-label', 'Clear search');
    v.clear.appendChild(faIcon('fa-solid fa-xmark'));
    v.search.append(faIcon('fa-solid fa-magnifying-glass agent-menu__glass'), v.input, v.clear);

    v.tabs = el('div', 'agent-menu__tabs');
    v.tabs.setAttribute('role', 'tablist');
    v.tabs.setAttribute('aria-label', 'Kind of agent');
    v.counts = {};
    [['terminal', 'Terminal'], ['desktop', 'Desktop']].forEach(([key, label]) => {
      const tab = el('button', 'agent-menu__tab');
      tab.type = 'button';
      tab.dataset.tab = key;
      tab.setAttribute('role', 'tab');
      v.counts[key] = el('span', 'agent-menu__count');
      tab.append(el('span', 'agent-menu__tab-label', label), v.counts[key]);
      v.tabs.appendChild(tab);
    });

    v.head.append(v.search, v.tabs);
    v.list = el('div', 'agent-menu__list');

    // ---- the search box ----
    const keepCaret = () => {
      v.caret = [v.input.selectionStart, v.input.selectionEnd];
    };
    v.input.addEventListener('focus', () => { v.focused = true; });
    // A redraw takes the box out of the page for a moment, which may count as
    // leaving it. Whether it was really left is decided once the redraw is over.
    v.input.addEventListener('blur', () => {
      window.setTimeout(() => { v.focused = document.activeElement === v.input; }, 0);
    });
    ['keyup', 'pointerup', 'select'].forEach((type) => v.input.addEventListener(type, keepCaret));
    v.input.addEventListener('input', () => {
      keepCaret();
      v.query = v.input.value;
      v.active = wordsOf(v.query).length ? 0 : -1;
      v.scroll = 0;
      draw(v);
      v.list.scrollTop = 0;
    });
    v.input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!v.rows.length) return;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        if (v.active < 0) v.active = step > 0 ? 0 : v.rows.length - 1;
        else v.active = Math.min(v.rows.length - 1, Math.max(0, v.active + step));
        paintActive(v);
        reveal(v, v.rows[v.active]);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const row = v.rows[v.active];
        if (row) choose(v, row.tool);
      } else if (event.key === 'Escape') {
        if (v.query) {
          // the text goes first; the menu stays
          event.preventDefault();
          event.stopPropagation();
          clearQuery(v);
        } else {
          // the bar closes the menu; the cursor goes back to where it was
          window.setTimeout(() => {
            if (!v.open && v.back && v.back.isConnected) v.back.focus({ preventScroll: true });
          }, 0);
        }
      }
    });
    // pressing the clear button leaves the cursor in the box
    v.clear.addEventListener('pointerdown', (event) => { event.preventDefault(); });
    v.clear.addEventListener('click', (event) => {
      event.preventDefault();
      clearQuery(v);
      v.input.focus({ preventScroll: true });
    });

    // ---- the tabs ----
    // A press on a tab leaves the cursor where it is (the search box, or the
    // text on a phone, whose keyboard would otherwise drop and move the screen).
    v.tabs.addEventListener('pointerdown', (event) => {
      if (event.target.closest && event.target.closest('.agent-menu__tab')) event.preventDefault();
    });
    v.tabs.addEventListener('click', (event) => {
      const tab = event.target.closest && event.target.closest('.agent-menu__tab');
      if (!tab) return;
      setTab(v, tab.dataset.tab);
      // Enter or Space on a tab leaves the cursor on the tab
      if (event.detail === 0) tab.focus({ preventScroll: true });
    });
    v.tabs.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const key = event.key === 'ArrowLeft' ? 'terminal' : 'desktop';
      setTab(v, key);
      const tab = v.tabs.querySelector(`[data-tab="${key}"]`);
      if (tab) tab.focus({ preventScroll: true });
    });

    v.list.addEventListener('scroll', () => {
      v.scroll = v.list.scrollTop;
      menu.classList.toggle('is-scrolled', v.list.scrollTop > 0);
    });

    // The menu closing (or turning into another of the bar's menus, which use the
    // same box) ends this opening; the next one starts over.
    new MutationObserver(() => {
      if (!menu.hidden && menu.dataset.menu === 'agent' && menu.contains(v.head)) return;
      v.open = false;
      menu.classList.remove('agent-menu', 'is-scrolled');
    }).observe(menu, { attributes: true, attributeFilter: ['hidden', 'data-menu'], childList: true });

    return v;
  }

  function clearQuery(v) {
    v.input.value = '';
    v.query = '';
    v.active = -1;
    v.scroll = 0;
    v.caret = null;
    draw(v);
    v.list.scrollTop = 0;
  }

  function setTab(v, key) {
    if (v.tab === key) return;
    v.tab = key;
    v.active = -1;
    v.scroll = 0;
    draw(v);
    v.list.scrollTop = 0;
  }

  function choose(v, tool) {
    if (typeof v.pick === 'function') v.pick(tool);
  }

  function paintActive(v) {
    v.rows.forEach((row, index) => row.node.classList.toggle('is-active', index === v.active));
  }

  // Scrolls the list (never the page) just enough to show the row.
  function reveal(v, row) {
    if (!row) return;
    const list = v.list;
    const top = row.node.offsetTop - list.offsetTop;
    const bottom = top + row.node.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 4);
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
  }

  function draw(v) {
    const { el, menuRow, toolIcon } = helpers();
    const terminal = v.tools.filter((tool) => !isDesktop(tool)).sort(byLabel);
    const desktop = v.tools.filter(isDesktop).sort(byLabel);
    const both = terminal.length > 0 && desktop.length > 0;
    const words = wordsOf(v.query);
    const searching = words.length > 0;
    if (!both && desktop.length && !terminal.length) v.tab = 'desktop';
    if (!both && terminal.length && !desktop.length) v.tab = 'terminal';

    setHidden(v.search, !v.loaded || !v.tools.length);
    setHidden(v.clear, !v.query);
    setHidden(v.tabs, !both || searching);
    setHidden(v.head, v.search.hidden && v.tabs.hidden);
    v.counts.terminal.textContent = String(terminal.length);
    v.counts.desktop.textContent = String(desktop.length);
    v.tabs.querySelectorAll('.agent-menu__tab').forEach((tab) => {
      const on = tab.dataset.tab === v.tab;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    });

    // the same name twice: the folder name tells them apart
    const seen = {};
    v.tools.forEach((tool) => { seen[tool.label] = (seen[tool.label] || 0) + 1; });

    v.list.textContent = '';
    v.rows = [];
    const note = (text) => v.list.appendChild(el('div', 'agent-bar__menu-empty', text));
    const addRow = (tool) => {
      const index = v.rows.length;
      const node = menuRow(
        toolIcon(tool),
        tool.label,
        seen[tool.label] > 1 ? folderOf(tool) : '',
        tool.value === v.current,
        () => choose(v, tool),
      );
      node.addEventListener('mousemove', () => {
        if (v.active === index) return;
        v.active = index;
        paintActive(v);
      });
      v.rows.push({ tool, node });
      v.list.appendChild(node);
    };

    if (!v.loaded) {
      note('Loading…');
    } else if (!v.tools.length) {
      note('No agents available');
    } else if (searching) {
      const groups = [['Terminal', terminal], ['Desktop', desktop]]
        .map(([title, tools]) => [title, tools.filter((tool) => matches(tool, words))])
        .filter(([, tools]) => tools.length);
      if (!groups.length) note(`No agents match “${v.query.trim()}”`);
      groups.forEach(([title, tools]) => {
        if (both) v.list.appendChild(el('div', 'agent-bar__menu-title', title));
        tools.forEach(addRow);
      });
    } else {
      (v.tab === 'desktop' ? desktop : terminal).forEach(addRow);
    }
    if (v.active >= v.rows.length) v.active = v.rows.length - 1;
    paintActive(v);
  }

  // Called by agentMenuRows (agent-bar.js) each time a bar draws its agent menu,
  // right after emptying it. `pick(tool)` is called with the one chosen.
  function fill(menu, tools, loaded, current, pick) {
    const v = views.get(menu) || makeView(menu);
    views.set(menu, v);
    const fresh = !v.open;
    v.open = true;
    v.tools = Array.isArray(tools) ? tools : [];
    v.loaded = Boolean(loaded);
    v.current = current || '';
    v.pick = pick;
    menu.classList.add('agent-menu');

    if (fresh) {
      const active = document.activeElement;
      v.back = active && active !== document.body && !menu.contains(active) ? active : null;
      v.input.value = '';
      v.query = '';
      v.active = -1;
      v.scroll = 0;
      v.focused = false;
      v.caret = null;
      v.placed = false;
      v.wantsCursor = !isTouch();
    }
    // Once the agents are known: the tab that holds the chosen one. (While they
    // are still being read there is nothing to place, and no search box.)
    const placing = v.loaded && !v.placed;
    if (placing) {
      const chosen = v.tools.find((tool) => tool.value === v.current);
      v.tab = chosen && isDesktop(chosen) ? 'desktop' : 'terminal';
    }

    menu.append(v.head, v.list);
    draw(v);
    v.list.scrollTop = v.scroll;
    if (placing) {
      v.placed = true;
      reveal(v, v.rows.find((row) => row.tool.value === v.current));
      v.scroll = v.list.scrollTop;
    }
    menu.classList.toggle('is-scrolled', v.list.scrollTop > 0);

    if (v.wantsCursor && !v.search.hidden) {
      v.wantsCursor = false;
      v.input.focus({ preventScroll: true });
    } else if (!fresh && v.focused && document.activeElement !== v.input) {
      v.input.focus({ preventScroll: true });
      if (v.caret) {
        try { v.input.setSelectionRange(v.caret[0], v.caret[1]); } catch (_) { /* not a text field */ }
      }
    }
  }

  window.PinokioAgentMenu = { fill };
})(window, document);

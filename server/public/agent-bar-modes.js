// The agent bar's modes, all named at once.
//
// In the open view on a desktop the mode chip (one name and a menu) gives way to
// a row along the top of the box that names every mode: Ask, Create app, Create
// plugin, Download. The one in use has the chip's pill; a click on another
// switches to it. Nothing has to be opened to learn what the bar can do.
//
// The row has a line of its own, so it does not depend on what else the box
// holds: the agent's name, however long, or what send says.
//
// The chip and its menu stay where there is no row: the bar at rest, a phone,
// and a box too narrow for the four names.
//
// This file only adds the row. The modes and what choosing one does are the
// bar's own (agent-bar.js: `modes`, `choose`); the box is the compose view's
// (agent-bar-compose.js).
(function (window, document) {
  'use strict';

  const bar = window.PinokioAgentBar;
  if (!bar) return;

  function install() {
    const root = document.querySelector('.agent-bar');
    if (!root) return false;
    // the app page's bar only asks
    if (root.dataset.item === 'ask_app') return true;
    if (root.classList.contains('agent-bar--modes')) return true;
    const field = root.querySelector('.agent-bar__field');
    // (made by the compose view, whose box this row is part of)
    const controls = root.querySelector('.agent-compose__controls');
    const scope = root.querySelector('.agent-bar__scope');
    if (!field || !controls || !scope || typeof bar.modes !== 'function' || typeof bar.choose !== 'function') return false;

    const row = document.createElement('div');
    row.className = 'agent-bar-modes';
    row.setAttribute('role', 'radiogroup');
    row.setAttribute('aria-label', 'What to do');
    const buttons = bar.modes().map((mode) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'agent-bar-modes__item';
      button.setAttribute('role', 'radio');
      button.dataset.mode = mode.key;
      button.textContent = mode.label;
      button.addEventListener('click', () => bar.choose(mode.key));
      row.appendChild(button);
      return button;
    });
    // the first row of the box (the stylesheet orders the rows)
    field.insertBefore(row, field.querySelector('.agent-compose__toprow') || field.firstChild);
    root.classList.add('agent-bar--modes');
    // like the view's other buttons, the names do not take the cursor out of the text
    row.addEventListener('pointerdown', (event) => {
      if (event.target.closest && event.target.closest('button')) event.preventDefault();
    });

    // Is the box wide enough for the four names? (While it is not, the row is
    // out of sight but still laid out, so it can be measured. Widths are read in
    // whole pixels, so a little is kept in hand.)
    function fits() {
      const style = window.getComputedStyle(row);
      const between = parseFloat(style.columnGap) || 0;
      const sides = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const names = buttons.reduce((sum, button) => sum + button.offsetWidth, 0) + between * (buttons.length - 1);
      return names + sides + 2 <= field.clientWidth;
    }

    function sync() {
      const busy = root.dataset.busy === 'true';
      buttons.forEach((button) => {
        button.setAttribute('aria-checked', String(button.dataset.mode === root.dataset.item));
        button.disabled = busy;
      });
      const shape = root.dataset.compose;
      const next = (shape === 'place' || shape === 'centre') && !fits() ? 'menu' : 'row';
      if (root.dataset.modes !== next) root.dataset.modes = next;
    }

    new MutationObserver(sync).observe(root, {
      attributes: true,
      attributeFilter: ['data-item', 'data-busy', 'data-compose'],
    });
    window.addEventListener('resize', sync);
    sync();
    return true;
  }

  // after the compose view, which makes the box
  let installed = false;
  const tryInstall = () => {
    if (!installed) installed = install() === true;
  };
  bar.ready.then(tryInstall);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tryInstall);
  window.addEventListener('load', tryInstall);
})(window, document);

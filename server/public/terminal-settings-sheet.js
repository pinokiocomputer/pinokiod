// The terminal appearance menu on a phone.
//
// terminal-settings.js builds the menu and decides everything it sets. This
// file adds three parts to it, which the stylesheet shows on a phone only (a
// narrow screen that is used with a finger) where the menu is a sheet at the
// bottom of the screen:
//   - a head with a Done button,
//   - a minus and a plus beside the font size,
//   - a row that opens the theme colors, which start folded away.
// Everywhere else the parts are hidden and the menu is as it was.
(function (window, document) {
  'use strict';
  const settings = window.PinokioTerminalSettings;
  if (!settings) return;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (tag === 'button') node.type = 'button';
    if (text) node.textContent = text;
    return node;
  }

  function dress(record) {
    const { menu, sizeInput, themeSection } = record;
    if (menu.classList.contains('terminal-config-sheet')) return;
    menu.classList.add('terminal-config-sheet');

    const head = el('div', 'terminal-config-sheet-head');
    const done = el('button', 'terminal-config-sheet-done', 'Done');
    done.addEventListener('click', () => record.close());
    head.append(el('span', 'terminal-config-sheet-title', 'Terminal appearance'), done);
    menu.insertBefore(head, menu.firstChild);

    // one step from the size in use: the one set here, or else the terminal's own
    const step = (by, label, sign) => {
      const button = el('button', 'terminal-config-step', sign);
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => {
        const size = Number(sizeInput.value || sizeInput.placeholder);
        if (size) settings.updateFontSize(size + by);
      });
      return button;
    };
    const stepper = el('div', 'terminal-config-stepper');
    sizeInput.parentNode.insertBefore(stepper, sizeInput);
    stepper.append(step(-1, 'Smaller text', '\u2212'), sizeInput, step(1, 'Larger text', '+'));

    const fold = el('button', 'terminal-config-fold', 'Theme colors');
    fold.setAttribute('aria-expanded', 'false');
    fold.addEventListener('click', () => {
      fold.setAttribute('aria-expanded', String(themeSection.classList.toggle('terminal-config-theme--open')));
    });
    themeSection.insertBefore(fold, themeSection.firstChild);
  }

  // A menu is dressed as its button is pressed, before it opens: terminals, and
  // their menus, can be made at any time.
  document.addEventListener('click', (event) => {
    const button = event.target.closest && event.target.closest('.terminal-config-button');
    if (!button) return;
    settings.menus.forEach((record) => {
      if (record.button === button) dress(record);
    });
  }, true);
})(window, document);

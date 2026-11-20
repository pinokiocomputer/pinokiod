// Home: an app row's actions as a dropdown.
//
// The actions button on a row of My Apps (the list icon) opens the row's
// actions: what the app's launcher offers, and the app's own commands (Settings,
// Edit launcher, Copy, Move, Delete ...). On a wide window that used to be a
// panel down the right side of the page. With this file it is a small menu
// under the button, like the row's other buttons open.
//
// The menu is the page's own actions dialog (partials/home_action_modal.ejs),
// opened and closed by the page's own code, with every button in it working as
// before. This file only:
//   - marks the page (body.home-actions-menu), which the stylesheet uses to
//     draw the opened dialog as a menu: no header (the row it hangs from already
//     names the app), no Share section (the row has that button), compact rows;
//   - puts the dialog under the button that opened it;
//   - closes it on a press outside it (which does not also open the row under
//     the pointer), when the page scrolls or the window is resized, and once
//     one of its commands has been clicked.
// A narrow window keeps the dialog as it was: the page does not open it
// "docked" there, and only a docked dialog is treated as a menu.
(function (window, document) {
  'use strict';

  if (window.PinokioHomeActionsMenu || !document.body) return;
  window.PinokioHomeActionsMenu = true;
  document.body.classList.add('home-actions-menu');

  const DIALOG = '.home-actions-dialog';
  // what the menu offers: a launcher item, an app command, a Stop
  const COMMAND = '.home-run-command, .home-mode-command, .home-run-stop';

  const openMenu = () => document.querySelector(`${DIALOG}.is-docked[open]`);

  function triggerOf(dialog) {
    if (!dialog.id) return null;
    return Array.from(document.querySelectorAll('.open-actions-modal'))
      .find((button) => button.getAttribute('data-dialog-id') === dialog.id) || null;
  }

  function close(dialog) {
    if (!dialog || !dialog.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  // Under the button, its left edge on the button's; kept on screen. With no
  // room below it goes above the button; with no room there either, as low as
  // it fits.
  function place(dialog) {
    const button = triggerOf(dialog);
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const gap = 6;
    const edge = 8;
    const width = dialog.offsetWidth;
    const height = dialog.offsetHeight;
    let left = Math.min(rect.left, window.innerWidth - width - edge);
    left = Math.max(edge, left);
    let top = rect.bottom + gap;
    if (top + height > window.innerHeight - edge) {
      const above = rect.top - gap - height;
      top = above >= edge ? above : Math.max(edge, window.innerHeight - height - edge);
    }
    dialog.style.left = `${Math.round(left)}px`;
    dialog.style.top = `${Math.round(top)}px`;
  }

  // The page opens a dialog by giving it `open`. A dialog that is not docked
  // (a narrow window) is the page's own centred one: its place is not this
  // file's, so what was set for a menu is taken off.
  function opened(dialog) {
    if (!dialog.matches || !dialog.matches(DIALOG)) return;
    if (dialog.open && dialog.classList.contains('is-docked')) {
      place(dialog);
    } else {
      dialog.style.left = '';
      dialog.style.top = '';
    }
  }
  new MutationObserver((records) => {
    records.forEach((record) => opened(record.target));
  }).observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });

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

  // a press anywhere else closes it; a press on its own button is the page's (it toggles)
  document.addEventListener('pointerdown', (event) => {
    const dialog = openMenu();
    if (!dialog) return;
    const target = event.target;
    if (!(target instanceof Node) || dialog.contains(target)) return;
    const button = triggerOf(dialog);
    if (button && button.contains(target)) return;
    // a question the page is asking over the menu (a confirm, an editor)
    if (target.closest && target.closest('.swal2-container')) return;
    close(dialog);
    keepRowShut();
  }, true);

  // The button moves with the page; the menu does not follow it.
  window.addEventListener('scroll', (event) => {
    const dialog = openMenu();
    if (dialog && !(event.target instanceof Node && dialog.contains(event.target))) close(dialog);
  }, true);
  window.addEventListener('resize', () => close(openMenu()));

  // A command was picked: the menu has done its job. After the page's own
  // handlers, which read the row from where the button is.
  document.addEventListener('click', (event) => {
    const dialog = openMenu();
    if (!dialog || !(event.target instanceof Element) || !dialog.contains(event.target)) return;
    if (!event.target.closest(COMMAND)) return;
    window.setTimeout(() => close(dialog), 0);
  }, true);
})(window, document);

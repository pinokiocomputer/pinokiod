// Agent bar: a key that takes you to it.
//
//   Cmd+K (macOS) / Ctrl+K (elsewhere)   go to the bar: the cursor is in its
//                                        text and its box is open, as after a
//                                        click. Pressed again from inside the
//                                        bar, it leaves the bar.
//   /                                    the same, when you are not typing in
//                                        a field. (In a field it is a slash.)
//
// Both bars: the one with the modes, and the one on an app's page.
//
// The empty bar at rest shows the first key at the end of its text, so the
// key can be found: "⌘K", or "Ctrl K". It is not shown while the cursor is in
// the bar, once anything is typed, on a touch screen, or where the bar is too
// narrow for it (see the stylesheet for all but the last).
//
// The keys are left alone inside a terminal or a code editor, where Ctrl+K
// and Cmd+K have meanings of their own. Keys pressed inside a frame (an app's
// own page, a session's window) never reach this page, so they do nothing
// there. In a layout with several panes the key goes to the pane you are in.
(function (window, document) {
  'use strict';

  if (window.PinokioAgentBarShortcut) return;
  window.PinokioAgentBarShortcut = true;

  const OWN_KEYS = '.xterm, .ace_editor, .monaco-editor, .cm-editor, .CodeMirror';
  const FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

  const isMac = () => /Mac|iPhone|iPad/.test((window.navigator && window.navigator.platform) || '');
  const within = (node, selector) => Boolean(node && node.closest && node.closest(selector));

  function wanted(event) {
    if (event.isComposing || event.altKey || event.shiftKey) return false;
    if (within(event.target, OWN_KEYS)) return false;
    if (event.key === '/') {
      return !event.metaKey && !event.ctrlKey && !within(event.target, FIELD);
    }
    if (String(event.key).toLowerCase() !== 'k') return false;
    return isMac() ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey && !event.metaKey);
  }

  // ---- the key, shown in the empty bar ----
  // narrower than this and the bar's own line is already cut short
  const HINT_MIN_WIDTH = 260;
  function showHint() {
    const root = document.querySelector('.agent-bar');
    const input = root && root.querySelector('.agent-bar__input');
    if (!input) return false;
    let hint = root.querySelector('.agent-bar-shortcut__hint');
    if (!hint) {
      hint = document.createElement('span');
      hint.className = 'agent-bar-shortcut__hint';
      hint.setAttribute('aria-hidden', 'true');
      hint.textContent = isMac() ? '⌘K' : 'Ctrl K';
      input.parentNode.insertBefore(hint, input.nextSibling);
      const fit = () => {
        // (measured with the key out of the way, so showing it cannot hide it again)
        hint.hidden = true;
        hint.hidden = Boolean(input.clientWidth) && input.clientWidth < HINT_MIN_WIDTH;
      };
      window.addEventListener('resize', fit);
      if (typeof window.ResizeObserver === 'function') new window.ResizeObserver(fit).observe(root);
      fit();
    }
    return true;
  }
  // The app page's bar may be put in the page after this has run.
  let hinted = false;
  const tryHint = () => { if (!hinted) hinted = showHint(); };
  const bar = window.PinokioAgentBar;
  if (bar && bar.ready) bar.ready.then(() => window.setTimeout(tryHint, 0));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => window.setTimeout(tryHint, 0));
  window.addEventListener('load', tryHint);

  window.addEventListener('keydown', (event) => {
    if (!wanted(event)) return;
    const root = document.querySelector('.agent-bar');
    const input = root && root.querySelector('.agent-bar__input');
    // no bar on this page, or it is not on screen, or a send is under way
    if (!input || input.disabled || !root.getClientRects().length) return;
    const host = root.dataset.item === 'ask_app' ? window.PinokioAgentBarApp : window.PinokioAgentBar;
    event.preventDefault();
    event.stopPropagation();
    const view = host && host.view;
    const open = view ? view.isOpen() : root.dataset.engaged === 'true';
    if (root.contains(document.activeElement) && open) {
      // from inside the bar: leave it
      if (host && typeof host.leave === 'function') host.leave();
      if (root.contains(document.activeElement)) document.activeElement.blur();
      return;
    }
    if (document.activeElement !== input) {
      try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
      input.setSelectionRange(input.value.length, input.value.length);
    }
    // the cursor was already there with the box closed (home, on arriving)
    if (view && !view.isOpen() && document.activeElement === input) {
      if (root.dataset.engaged !== 'true' && typeof host.engage === 'function') host.engage();
      view.show();
    }
  }, true);
})(window, document);

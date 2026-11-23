// A plugin is started with the user's request as one line (`args.prompt`), and
// its author decides whether the tool's command carries it. When the command
// leaves it out, the tool opens empty and the request would be lost without a
// word. This page then says so in a strip above the terminal, with a button
// that sends the request line to the tool: the line goes into the tool's input
// and Enter follows. The user presses it when they see the tool is ready.
//
// How the page knows: Pinokio tells it every step it starts, with the step's
// values filled in. A step that takes typing (`shell.run` with `input: true`)
// whose values do not hold the request line, after no earlier step that did,
// is a tool started without the request. Nothing is read from the screen and
// nothing is timed.
//
// The line goes in through the terminal itself, as a paste and then the Enter
// key, so it reaches the tool the way the user's own paste and key do. Enter
// comes a moment after the paste: a tool takes keys that arrive with a paste as
// part of the pasted text, and Enter would then be a new line in the box, not
// "send".
(function () {
  const query = new URLSearchParams(window.location.search);
  const line = (query.get('prompt') || '').trim();
  // one answer per session: pasted or dismissed, the strip stays away; still
  // showing, it comes back when the page is loaded again
  const key = `pinokio:request-strip:${query.get('session') || window.location.pathname + window.location.search}`;
  const recall = () => {
    try {
      return window.sessionStorage.getItem(key);
    } catch (_) {
      return null;
    }
  };
  const remember = (value) => {
    try {
      window.sessionStorage.setItem(key, value);
    } catch (_) {}
  };

  let passed = false;
  let strip = null;
  let term = null;

  // The step's values hold the request line, as it is or the way JSON writes it.
  function carries(step) {
    if (!line) return false;
    let values = '';
    try {
      values = JSON.stringify(step.params || null);
    } catch (_) {
      return false;
    }
    return values.includes(line) || values.includes(JSON.stringify(line).slice(1, -1));
  }

  function addStyle() {
    if (document.getElementById('request-strip-style')) return;
    const style = document.createElement('style');
    style.id = 'request-strip-style';
    style.textContent = `
.request-strip ~ #terminal { flex: 1 1 0; min-height: 0; height: auto; }
.request-strip { flex: none; display: flex; align-items: center; gap: 10px; padding: 8px 10px 8px 12px; font: 12px/16px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #fdf3d7; color: #5c4200; border-bottom: 1px solid #ecd9a0; }
body.dark .request-strip { background: #33290f; color: #f1dca2; border-bottom-color: #4d3f17; }
.request-strip__text { flex: 1; min-width: 0; }
.request-strip__title { font-weight: 600; }
.request-strip__send { flex: none; height: 26px; padding: 0 11px; border: 0; border-radius: 7px; font: inherit; font-weight: 600; cursor: pointer; background: #5c4200; color: #fdf3d7; white-space: nowrap; }
body.dark .request-strip__send { background: #f1dca2; color: #33290f; }
.request-strip__close { flex: none; width: 26px; height: 26px; border: 0; border-radius: 7px; background: transparent; color: inherit; cursor: pointer; opacity: 0.75; }
.request-strip__close:hover { opacity: 1; }`;
    document.head.appendChild(style);
  }

  function hide(answer) {
    if (answer) remember(answer);
    if (!strip) return;
    strip.remove();
    strip = null;
  }

  const ENTER_AFTER = 300;

  function send() {
    const terminal = term;
    hide('done');
    terminal.paste(line);
    terminal.focus();
    window.setTimeout(() => terminal.input('\r'), ENTER_AFTER);
  }

  // While the strip is there the terminal takes the room that is left (see the
  // styles), and the page measures the terminal again because its box changed.
  function show() {
    const terminal = document.getElementById('terminal');
    if (strip || !term || !terminal || !terminal.parentNode) return;
    addStyle();
    strip = document.createElement('div');
    strip.className = 'request-strip';
    strip.setAttribute('role', 'status');
    const text = document.createElement('div');
    text.className = 'request-strip__text';
    const title = document.createElement('div');
    title.className = 'request-strip__title';
    title.textContent = 'This tool started without your message';
    const sub = document.createElement('div');
    sub.textContent = 'Send it when the tool is ready.';
    text.append(title, sub);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'request-strip__send';
    button.textContent = 'Send message';
    button.addEventListener('click', send);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'request-strip__close';
    close.setAttribute('aria-label', 'Dismiss');
    close.title = 'Dismiss';
    close.textContent = '✕';
    close.addEventListener('click', () => hide('done'));
    strip.append(text, button, close);
    terminal.parentNode.insertBefore(strip, terminal);
    remember('shown');
  }

  // Told every packet the running script sends this page. Nothing here may stop
  // the page from handling the packet.
  function step(packet) {
    try {
      if (!line || !packet || packet.type !== 'start') return;
      const started = packet.data;
      if (!started || typeof started.method !== 'string') return;
      if (carries(started)) {
        passed = true;
        return;
      }
      if (passed || recall() === 'done') return;
      if (started.method === 'shell.run' && started.params && started.params.input === true) show();
    } catch (_) {}
  }

  // Given the page's terminal once it is there. A page loaded again while the
  // strip was showing is the same session, so the strip is shown again.
  function attach(terminal) {
    term = terminal;
    if (line && recall() === 'shown') show();
  }

  window.PinokioRequestStrip = { attach, step };
})();

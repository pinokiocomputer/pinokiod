// Agent bar: launching a plugin that opens a desktop app (Codex Desktop, Claude
// Desktop, Cursor, VS Code). Loaded before agent-bar-panel.js, which offers every
// session it is about to start to take().
//
// - Such a plugin has nothing to show in a terminal window: it opens the app and
//   you carry on there. So it gets no window and no tab. A small card comes up
//   bottom right, where a window would have opened: "Opening <app>…", then
//   "Opened in <app>", and it closes by itself. Pointing at it holds it open.
// - The plugin is started the way every session is: its own page is loaded, here
//   in a frame inside the card that is not on show. The page tells this one what
//   happens (start, the end, an error, a notice, a step that waits for Stop).
// - A plugin that ends with a step that waits for Stop has opened the app when it
//   gets there. The card presses the page's own Stop, so nothing is left waiting.
// - If it fails, the card stays and says so, with the error to read and a way to
//   try again. If the plugin says something instead (Cursor: "not installed"),
//   the card stays with the plugin's own words and its link.
// - If Pinokio first asks whether an agent may work in the folder, that question
//   is shown in the card, at a size it can be answered in.
// - Anything else (the page never starts the plugin, or the plugin keeps running
//   without getting anywhere) is handed back to the dock, which shows the
//   session's page in a window as before.
(function (window, document) {
  'use strict';
  if (window.PinokioAgentBarLaunch) return;

  // how long each wait lasts, in ms
  const times = {
    close: 2600,   // "Opened in ..." stays this long
    start: 10000,  // the page has this long to start the plugin
    run: 20000,    // and the plugin this long to open the app
    answer: 2500,  // after the folder question is answered, this long to start
    poll: 300,     // how often the page is looked at for the folder question
  };
  const cards = new Map();
  let host = null;
  let links = null;

  const helpers = () => (window.PinokioAgentBar && window.PinokioAgentBar.helpers) || null;

  // Each plugin's own homepage, by the end of its address. Read once.
  function loadLinks() {
    if (!links) {
      links = window.fetch('/api/plugin/menu')
        .then((response) => (response.ok ? response.json() : null))
        .then((payload) => {
          const H = helpers();
          const found = new Map();
          (payload && Array.isArray(payload.menu) ? payload.menu : []).forEach((plugin) => {
            if (plugin && typeof plugin.href === 'string' && typeof plugin.link === 'string' && plugin.link) {
              found.set(H.pluginTail(plugin.href.trim()), plugin.link);
            }
          });
          return found;
        })
        .catch(() => new Map());
    }
    return links;
  }

  // A step that waits until Stop is pressed: process.wait with nothing to wait for.
  const waitsForStop = (params) => !params
    || !(params.app || params.id || params.name || params.sec || params.min || params.uri || params.url || params.on);

  const plainText = (html) => {
    const parsed = new window.DOMParser().parseFromString(String(html || ''), 'text/html');
    return (parsed.body ? parsed.body.textContent : '').replace(/\s+/g, ' ').trim();
  };
  // An error as the kernel sends it is a stack: the message, then where it was thrown.
  const errorLines = (text) => String(text || '').split('\n')
    .filter((line) => !/^\s+at\s/.test(line))
    .map((line) => line.replace(/^Error:\s*/, '').trim())
    .filter(Boolean);
  const webAddress = (value) => {
    try {
      const url = new URL(String(value || ''), window.location.origin);
      return /^https?:$/.test(url.protocol) ? url : null;
    } catch (_) {
      return null;
    }
  };

  function ensureHost() {
    if (!host || !host.isConnected) {
      host = helpers().el('div', 'agent-launch');
      document.body.appendChild(host);
    }
    return host;
  }

  function build(card) {
    const { el, faIcon, toolIcon } = helpers();
    const element = el('aside', 'agent-launch__card');
    element.setAttribute('role', 'status');
    element.setAttribute('aria-live', 'polite');
    element.dataset.open = 'false';
    const main = el('div', 'agent-launch__main');
    const icon = el('span', 'agent-launch__icon');
    icon.appendChild(toolIcon({ iconSrc: card.tool.iconSrc, iconClass: 'fa-solid fa-arrow-up-right-from-square' }));
    const text = el('div', 'agent-launch__text');
    card.title = el('div', 'agent-launch__title');
    card.sub = el('div', 'agent-launch__sub');
    text.append(card.title, card.sub);
    card.mark = el('span', 'agent-launch__mark');
    card.closer = el('button', 'agent-launch__close');
    card.closer.type = 'button';
    card.closer.setAttribute('aria-label', 'Close');
    card.closer.appendChild(faIcon('fa-solid fa-xmark'));
    card.closer.addEventListener('click', () => close(card));
    main.append(icon, text, card.mark, card.closer);
    card.actions = el('div', 'agent-launch__actions');
    card.details = el('pre', 'agent-launch__details');
    card.stage = el('div', 'agent-launch__stage');
    card.timer = el('div', 'agent-launch__timer');
    element.append(main, card.actions, card.details, card.stage, card.timer);
    // pointing at it holds it open; leaving starts the wait again
    element.addEventListener('mouseenter', () => {
      if (card.state === 'opened') window.clearTimeout(card.closing);
    });
    element.addEventListener('mouseleave', () => {
      if (card.state === 'opened') closeSoon(card);
    });
    card.element = element;
    ensureHost().appendChild(element);
  }

  function clearTimers(card) {
    ['waiting', 'closing', 'looking'].forEach((name) => {
      window.clearTimeout(card[name]);
      window.clearInterval(card[name]);
      card[name] = null;
    });
  }

  function draw(card, state, title, sub, mark) {
    card.state = state;
    card.element.dataset.state = state;
    card.title.textContent = title;
    card.sub.textContent = sub || '';
    card.sub.hidden = !sub;
    card.mark.textContent = '';
    card.mark.appendChild(helpers().el('span', `agent-launch__${mark}`));
    card.closer.hidden = state === 'opening';
    card.actions.textContent = '';
    card.actions.hidden = true;
    card.details.hidden = true;
    card.timer.hidden = state !== 'opened';
  }

  function action(card, label, className, run) {
    const button = helpers().el('button', className, label);
    button.type = 'button';
    button.addEventListener('click', (event) => run(event));
    card.actions.appendChild(button);
    card.actions.hidden = false;
    return button;
  }

  // The plugin's page, in a frame of the card that is not on show. Loading it is
  // what starts the plugin.
  function begin(card) {
    clearTimers(card);
    card.started = false;
    card.staged = false;
    card.element.dataset.stage = 'false';
    draw(card, 'opening', `Opening ${card.name}…`, card.session.placeName || '', 'spinner');
    if (card.frame) card.frame.remove();
    card.frame = document.createElement('iframe');
    card.frame.className = 'agent-launch__frame';
    card.frame.title = card.name;
    card.frame.tabIndex = -1;
    // the page must not take the keyboard from where you are
    card.frame.setAttribute('data-skip-startup-focus', '');
    card.frame.src = card.launchUrl;
    card.stage.appendChild(card.frame);
    card.waiting = window.setTimeout(() => handOver(card, 'launch'), times.start);
    card.looking = window.setInterval(() => lookForQuestion(card), times.poll);
    card.element.getBoundingClientRect();
    card.element.dataset.open = 'true';
  }

  // Pinokio asks before an agent works in a folder for the first time. The
  // question is part of the plugin's page, so the page is put on show while it is up.
  function lookForQuestion(card) {
    if (card.state !== 'opening' || card.started) return;
    let asking = false;
    try {
      const doc = card.frame.contentDocument;
      asking = Boolean(doc && doc.querySelector('.ai-consent-overlay.is-visible'));
    } catch (_) {}
    if (asking === card.staged) return;
    card.staged = asking;
    card.element.dataset.stage = String(asking);
    window.clearTimeout(card.waiting);
    if (asking) {
      card.title.textContent = `${card.name} needs your OK`;
      card.closer.hidden = false;
    } else {
      // answered: allowed starts the plugin; cancelled starts nothing, and the card goes
      card.title.textContent = `Opening ${card.name}…`;
      card.closer.hidden = true;
      card.waiting = window.setTimeout(() => close(card), times.answer);
    }
  }

  function closeSoon(card) {
    window.clearTimeout(card.closing);
    // the line runs out again from the start
    card.timer.style.animation = 'none';
    card.timer.getBoundingClientRect();
    card.timer.style.animation = '';
    card.timer.style.animationDuration = `${times.close}ms`;
    card.closing = window.setTimeout(() => close(card), times.close);
  }

  // The request line the plugin was started with, if any (the launch address carries it).
  function requestLine(card) {
    try {
      return (new URL(card.launchUrl, window.location.origin).searchParams.get('prompt') || '').trim();
    } catch (_) {
      return '';
    }
  }

  function copyRequest(card, button) {
    const line = requestLine(card);
    const done = (ok) => {
      button.textContent = ok ? 'Copied' : 'Could not copy';
      window.setTimeout(() => { button.textContent = 'Copy message'; }, 1800);
    };
    const byHand = () => {
      const area = document.createElement('textarea');
      area.value = line;
      area.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (_) {}
      area.remove();
      done(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(line).then(() => done(true), byHand);
    else byHand();
  }

  // The app is open and the launch had a request. Whether the app took it cannot
  // be seen from here: a plugin may hand it over and the app still not show it
  // (signed out, no chat set up, another window). So the card stays, with the
  // request to copy.
  function openedWithRequest(card) {
    draw(card, 'request', `Opened in ${card.name}`, 'If your message isn\'t in the chat, copy it and paste it.', 'check');
    action(card, 'Copy message', 'agent-launch__primary', (event) => copyRequest(card, event.currentTarget));
  }

  function opened(card, waiting) {
    clearTimers(card);
    // the plugin sits in a step that waits for Stop: the page's own Stop ends it
    if (waiting) {
      try {
        const stop = card.frame.contentDocument.querySelector('.stop');
        if (stop) stop.click();
      } catch (_) {}
    }
    if (requestLine(card)) {
      openedWithRequest(card);
      return;
    }
    draw(card, 'opened', `Opened in ${card.name}`, 'Carry on there.', 'check');
    closeSoon(card);
  }

  function failed(card, text) {
    clearTimers(card);
    const lines = errorLines(text);
    draw(card, 'failed', `Couldn't open ${card.name}`, lines[0] || 'The plugin stopped with an error.', 'warn');
    loadLinks().then((found) => {
      if (card.state !== 'failed') return;
      const link = webAddress(found.get(card.tail));
      if (link) action(card, `Get ${card.name}`, 'agent-launch__primary', () => window.open(link.href, '_blank', 'noopener'));
      action(card, 'Try again', '', () => begin(card));
      if (lines.length > 1) {
        card.details.textContent = lines.join('\n');
        action(card, 'Show details', 'agent-launch__quiet', (event) => {
          card.details.hidden = !card.details.hidden;
          event.currentTarget.textContent = card.details.hidden ? 'Show details' : 'Hide details';
        });
      }
    });
  }

  // The plugin said something instead of opening the app. Its words, and its link.
  function said(card, notice) {
    clearTimers(card);
    draw(card, 'said', card.name, plainText(notice && notice.html) || 'The plugin did not open the app.', 'warn');
    const link = webAddress(notice && (notice.uri || notice.href));
    if (link) action(card, `Open ${link.hostname.replace(/^www\./, '')}`, 'agent-launch__primary', () => window.open(link.href, '_blank', 'noopener'));
    action(card, 'Try again', '', () => begin(card));
  }

  function close(card) {
    clearTimers(card);
    if (cards.get(card.key) === card) cards.delete(card.key);
    card.state = 'closed';
    card.element.dataset.open = 'false';
    // the page goes with it, once the card has faded away
    window.setTimeout(() => card.element.remove(), 220);
  }

  // Not something a card can show: the dock gives it a window, as before.
  // 'launch' loads the page again (nothing was started); 'attach' shows the
  // session only if it is still running.
  function handOver(card, how) {
    close(card);
    card.element.remove();
    if (how === 'launch') card.dock.open(card.session, { launchUrl: card.launchUrl, window: true });
    else card.dock.show(card.session);
  }

  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || typeof data !== 'object' || !cards.size) return;
    let card = null;
    cards.forEach((item) => {
      if (item.frame && item.frame.contentWindow === event.source) card = item;
    });
    if (!card || card.state !== 'opening') return;
    if (data.type === 'start') {
      if (card.started) return;
      card.started = true;
      // the question, if there was one, has been answered: the page is put away again
      if (card.staged) {
        card.staged = false;
        card.element.dataset.stage = 'false';
        card.title.textContent = `Opening ${card.name}…`;
        card.closer.hidden = true;
      }
      window.clearTimeout(card.waiting);
      card.waiting = window.setTimeout(() => handOver(card, 'attach'), times.run);
    } else if (data.type === 'pinokio:session-step') {
      if (data.step === 'error') failed(card, data.data);
      else if (data.step === 'notify') said(card, data.data);
      else if (data.step === 'process.wait.start' && waitsForStop(data.data)) opened(card, true);
    } else if (data.type === 'disconnect' && card.started) {
      // its steps are over and none failed
      opened(card, false);
    }
  });

  // Offered every session the dock is about to start. True when it is a desktop
  // app's launch and the card has taken it; the dock then opens no window.
  //   dock: { tools, open(session, options), show(session) }
  function take(session, launchUrl, dock) {
    const H = helpers();
    if (!H || !document.body || !session || session.kind !== 'agent' || !launchUrl || !dock) return false;
    let tail = '';
    try {
      tail = H.pluginTail(new URL(launchUrl, window.location.origin).pathname);
    } catch (_) {
      return false;
    }
    const tool = (Array.isArray(dock.tools) ? dock.tools : []).find((item) => item.href && H.pluginTail(item.href) === tail);
    if (!tool || tool.category !== 'IDE') return false;
    const before = cards.get(session.key);
    if (before) {
      close(before);
      before.element.remove();
    }
    const card = { key: session.key, session, launchUrl, dock, tool, tail, name: tool.label || session.label || 'the app' };
    cards.set(card.key, card);
    build(card);
    begin(card);
    loadLinks();
    return true;
  }

  window.PinokioAgentBarLaunch = { take, times };
})(window, document);

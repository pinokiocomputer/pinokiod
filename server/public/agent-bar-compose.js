// Agent bar: the compose view.
//
// When you go to type in the bar, its field grows into a larger box with the
// Pinokio face in it. Both bars get it: the one with Ask, Create app, Create
// plugin and Download (agent-bar.js), and the one on an app's page, which only
// asks (agent-bar-app.js).
// The box is the bar's own field made larger: the text area is never replaced
// or moved in the page, so the cursor and what is typed survive every change.
//
// Three shapes, as data-compose on .agent-bar (no attribute: the bar at rest):
//   place    desktop, when you go to the bar: grows downward where it is
//   centre   desktop, when a pre-filled link opens it: centred, page dimmed
//   screen   phones: the part of the screen above the on-screen keyboard
//
// Each bar still decides everything it decides today: the modes, the folder
// names, what is sent. It draws itself again on every change and writes what it
// shows on .agent-bar (data-item, data-engaged, data-busy). This file watches
// that and lays the same parts out again. From a bar's own script it uses
// leave() and tool(), on PinokioAgentBar or PinokioAgentBarApp, and the home
// bar's hint().
(function (window, document) {
  'use strict';
  if (window.PinokioAgentCompose) return;
  const bar = window.PinokioAgentBar;
  if (!bar || !bar.ready) return;
  window.PinokioAgentCompose = true;

  // A pre-filled link (?universal...). Read now: common.js tidies the address
  // before it hands the link to the bar.
  let linkPending = false;
  try {
    linkPending = new URLSearchParams(window.location.search).has('universal');
  } catch (_) {}

  const SPEED = 220;
  const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  const MAX_LINES = 8;
  const LISTEN_MS = 1200;
  // phone: the big face and the gap under it (the greeting is measured), and
  // the first line of text that stays clear of them
  const HERO_FACE = 84 + 14;
  const GREETING_LINE = 24;
  const FIRST_LINE = 34;
  const GREETINGS = {
    ask: 'What should we do?',
    create_app: 'What should this app do?',
    create_plugin: 'What should this plugin do?',
    download: 'What should we download?',
  };
  const LINK_GREETING = 'Ready when you are';
  // said in the empty text while the cursor is not in it, where the bar's own
  // line would repeat the greeting
  const TYPE_HERE = 'Type here…';
  // the starter text agent-bar.js gives Create plugin (PLUGIN_PROMPT_SEED there)
  const PLUGIN_SEED = 'A Pinokio plugin for: ';
  // The face: the filled mark the mode chip has at rest, and the same character
  // as an outline (head, nose, two eyes, mouth) once the view is open.
  const FACE = '<svg class="agent-compose__mark" viewBox="9 9 82 82"><path fill="currentColor" fill-rule="evenodd" d="M50 9A41 41 0 1 1 50 91A41 41 0 1 1 50 9ZM34 31H46V42H34V31ZM58 31H70V42H58V31ZM56 47H76A6 6 0 0 1 82 53A6 6 0 0 1 76 59H56V47ZM39 65H70V74H39V65Z"/></svg>'
    + '<svg class="agent-compose__line" viewBox="5.25 9.25 81.5 81.5">'
    + '<circle class="agent-compose__head" cx="46" cy="50" r="38" fill="none" stroke="currentColor" stroke-width="5.5"/>'
    + '<circle class="agent-compose__arc" cx="46" cy="50" r="38" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-dasharray="64 175"/>'
    + '<path class="agent-compose__nose" d="M60 44H87a7 7 0 0 1 0 14H60" stroke="currentColor" stroke-width="5.5"/>'
    + '<rect class="agent-compose__eye" x="45" y="28" width="10" height="10" fill="currentColor"/>'
    + '<rect class="agent-compose__eye" x="65" y="28" width="10" height="10" fill="currentColor"/>'
    + '<rect class="agent-compose__mouth" x="50" y="68" width="22" height="7" fill="currentColor"/>'
    + '</svg>';

  const matches = (query) => Boolean(window.matchMedia && window.matchMedia(query).matches);
  // An app's page has a phone layout of its own, which starts wider. Its bar
  // then sits in the page's strip, and agent-bar-app.js marks the page.
  const APP_PHONE_CLASS = 'agent-bar-app-phone';
  // a finger is the main pointer: there is no Shift+Enter to add a line with
  const isTouch = () => matches('(pointer: coarse)');
  const isStill = () => matches('(prefers-reduced-motion: reduce)');

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function install() {
    const root = document.querySelector('.agent-bar');
    if (!root) return false;
    if (root.classList.contains('agent-compose')) return true;
    // the app page's bar: Ask only, so no mode chip and no folder row
    const isApp = root.dataset.item === 'ask_app';
    const host = isApp ? window.PinokioAgentBarApp : bar;
    if (!host) return false;
    const isPhone = () => (isApp
      ? document.documentElement.classList.contains(APP_PHONE_CLASS)
      : matches('(max-width: 768px)'));
    const inner = root.querySelector('.agent-bar__inner');
    const field = root.querySelector('.agent-bar__field');
    const top = root.querySelector('.agent-bar__top');
    const input = root.querySelector('.agent-bar__input');
    const scope = root.querySelector('.agent-bar__scope');
    const go = root.querySelector('.agent-bar__go');
    const agentButton = root.querySelector('.agent-bar__agent');
    const footer = root.querySelector('.agent-bar__footer');
    const note = root.querySelector('.agent-bar__note');
    const menu = root.querySelector('.agent-bar__menu:not(.agent-bar__menu--running)');
    if (!inner || !field || !top || !input || !go || !agentButton || !note || !menu) return false;
    if (!isApp && (!scope || !footer)) return false;
    const nameInputs = footer ? Array.from(footer.querySelectorAll('.agent-bar__name-input')) : [];
    // what the app page's bar says at rest ("Ask Pinokio about <app>…"); it never sets it again
    const restPlaceholder = input.placeholder;
    // made by agent-bar-attach.js and agent-bar-panel.js, possibly after this
    const clip = () => root.querySelector('.agent-bar__attach');
    const files = () => root.querySelector('.agent-bar__files');
    const runChip = () => root.querySelector('.agent-bar__running');
    const runMenu = () => root.querySelector('.agent-bar__menu--running');

    // ---- what this file adds to the bar ----
    // the box's own background, so it can change size without stretching what is in it
    const bg = el('div', 'agent-compose__bg');
    // phones: close, and where the face sits once you type
    const toprow = el('div', 'agent-compose__toprow');
    const x = el('button', 'agent-compose__x');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13"/></svg>';
    const slotTop = el('span', 'agent-compose__slot agent-compose__slot--top');
    toprow.append(x, slotTop);
    // the large face and what it says
    const hero = el('div', 'agent-compose__hero');
    const slotHero = el('span', 'agent-compose__slot agent-compose__slot--hero');
    const greet = el('div', 'agent-compose__greet');
    hero.append(slotHero, greet);
    // the small face beside the text, and at rest in the mode chip
    const slotSide = el('span', 'agent-compose__slot agent-compose__slot--side');
    const slotChip = el('span', 'agent-compose__slot agent-compose__slot--chip');
    const face = el('span', 'agent-compose__face');
    face.setAttribute('aria-hidden', 'true');
    face.dataset.face = 'idle';
    face.innerHTML = FACE;
    slotChip.appendChild(face);
    // the bottom row of the open view: mode at the left; attach, agent and send at the right
    const controls = el('div', 'agent-compose__controls');
    const grow = el('span', 'agent-compose__grow');
    controls.appendChild(grow);
    const agentName = el('span', 'agent-compose__agent-name');
    const dim = el('div', 'agent-compose__dim');

    field.insertBefore(bg, field.firstChild);
    field.insertBefore(toprow, top);
    field.insertBefore(hero, top);
    top.insertBefore(slotSide, input);
    // (the app page's bar has a bare mark where the home bar has its mode chip)
    if (scope) scope.insertBefore(slotChip, scope.firstChild);
    else top.insertBefore(slotChip, top.firstChild);
    // A message is a row of the box. At rest it hangs below the bar as before.
    field.appendChild(note);
    field.appendChild(controls);
    agentButton.insertBefore(agentName, agentButton.querySelector('.agent-bar__caret'));
    inner.appendChild(dim);
    root.classList.add('agent-compose');

    // ---- state ----
    let open = false;          // the view is open
    let centre = false;        // opened by a pre-filled link (desktop: the centred box)
    let arriving = false;      // a pre-filled link is being handed to the bar right now
    let wasEngaged = root.dataset.engaged === 'true';
    let shape = '';            // '' | 'place' | 'centre' | 'screen'
    let roomy = true;          // phone: the large face fits under the text
    let lastKey = null;
    let cache = null;          // where every part was, before the change being made
    let running = [];          // moves in flight
    let listenTimer = 0;
    let pushed = false;        // phone: a history entry stands for the open view
    let observer = null;

    const item = () => root.dataset.item || 'ask';
    const isBusy = () => root.dataset.busy === 'true';
    const isDownload = () => item() === 'download';
    const hasFolder = () => ['create_app', 'create_plugin', 'download'].includes(item());
    const leave = () => { if (typeof host.leave === 'function') host.leave(); };

    // ---- the part of a phone's screen that the keyboard leaves ----
    function syncViewport() {
      const vv = window.visualViewport;
      root.style.setProperty('--agent-compose-vvh', `${vv ? vv.height : window.innerHeight}px`);
      root.style.setProperty('--agent-compose-vvt', `${vv ? vv.offsetTop : 0}px`);
    }

    // ---- where every part is ----
    const movers = () => [bg, scope, input, clip(), agentButton, go, face, footer, runChip()].filter(Boolean);
    // these do not travel: they come in once the box has mostly arrived
    // (the agent, send and the mode's name are among them on a phone, whose bar at rest has none)
    const scopeLabel = scope ? scope.querySelector('.agent-bar__scope-label') : null;
    const faders = () => [clip(), x, greet, footer, note, files(), runChip(), agentName, agentButton, go, scopeLabel].filter(Boolean);
    function measure() {
      const rects = new Map();
      movers().concat(faders()).forEach((node) => rects.set(node, node.getBoundingClientRect()));
      const style = window.getComputedStyle(input);
      return { rects, font: style.fontSize, lead: style.lineHeight, radius: window.getComputedStyle(bg).borderRadius };
    }
    // Taken as an action begins (a press, a key), before the bar reacts to it.
    function snapshot() {
      cache = measure();
    }

    const isMoving = () => running.some((animation) => animation.playState === 'running');
    function stopMoves() {
      running.forEach((animation) => { try { animation.cancel(); } catch (_) {} });
      running = [];
    }
    function play(node, frames, options) {
      if (typeof node.animate !== 'function') return;
      running.push(node.animate(frames, options));
    }
    // One change of layout, played as a move: every part goes from where it was
    // to where it now is.
    function move(before, after) {
      const box = field.getBoundingClientRect();
      const options = { duration: SPEED, easing: EASE };
      movers().forEach((node) => {
        const a = before.rects.get(node);
        const b = after.rects.get(node);
        if (!a || !b || !a.width || !b.width) return;
        if (node === bg) {
          // positioned from the field's padding edge
          const left = box.left + field.clientLeft;
          const topEdge = box.top + field.clientTop;
          play(node, [
            { left: `${a.left - left}px`, top: `${a.top - topEdge}px`, right: 'auto', bottom: 'auto', width: `${a.width}px`, height: `${a.height}px`, borderRadius: before.radius },
            { left: `${b.left - left}px`, top: `${b.top - topEdge}px`, right: 'auto', bottom: 'auto', width: `${b.width}px`, height: `${b.height}px`, borderRadius: after.radius },
          ], options);
          return;
        }
        const shift = `translate(${a.left - b.left}px, ${a.top - b.top}px)`;
        if (node === input) {
          play(node, [
            { transform: shift, fontSize: before.font, lineHeight: before.lead },
            { transform: 'none', fontSize: after.font, lineHeight: after.lead },
          ], options);
        } else if (node === footer) {
          play(node, [{ transform: shift }, { transform: 'none' }], options);
        } else {
          play(node, [
            { transform: `${shift} scale(${a.width / b.width}, ${a.height / b.height})` },
            { transform: 'none' },
          ], options);
        }
      });
      faders().forEach((node) => {
        const a = before.rects.get(node);
        const b = after.rects.get(node);
        if (b && b.width && !(a && a.width)) {
          play(node, [{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], { duration: SPEED, easing: 'linear' });
        }
      });
    }

    // ---- parts that sit somewhere else while the view is open ----
    // Only buttons are moved in the page, never the text area.
    function placeControls() {
      const paperclip = clip();
      if (shape) {
        if (scope && scope.parentNode !== controls) controls.insertBefore(scope, grow);
        [paperclip, agentButton, go].forEach((node) => {
          if (node && node.parentNode !== controls) controls.appendChild(node);
        });
        return;
      }
      if (scope && scope.parentNode !== top) top.insertBefore(scope, top.firstChild);
      // after the text: attach, "N running" (already there), agent, send
      const chip = runChip();
      if (paperclip && paperclip.parentNode !== top) {
        top.insertBefore(paperclip, chip && chip.parentNode === top ? chip : null);
      }
      [agentButton, go].forEach((node) => {
        if (node.parentNode !== top) top.appendChild(node);
      });
    }
    // The face: the mode chip (at rest); left of the text, facing it (in place);
    // above the text (centred); the free space under the text (phone, nothing
    // typed, room for it); the top row (phone otherwise).
    const isTyping = () => Boolean(input.value.trim());
    function placeFace() {
      const slot = !shape ? slotChip
        : shape === 'screen' ? (isTyping() || !roomy ? slotTop : slotHero)
          : shape === 'centre' ? slotHero : slotSide;
      if (face.parentNode !== slot) slot.appendChild(face);
    }
    // phone: is there room for the large face, and where is the middle of it
    function fitHero() {
      if (shape !== 'screen') {
        roomy = true;
        hero.style.top = '';
        return;
      }
      // the greeting can run to two lines (an app's long name)
      const shown = greet.style.display;
      greet.style.display = 'block';
      const heroHeight = HERO_FACE + (greet.offsetHeight || GREETING_LINE);
      greet.style.display = shown;
      const row = top.getBoundingClientRect();
      const free = row.height - FIRST_LINE;
      roomy = free >= heroHeight + 24;
      if (roomy) hero.style.top = `${Math.round(row.top - field.getBoundingClientRect().top + FIRST_LINE + (free - heroHeight) / 2)}px`;
    }

    // A draft left in a mode other than Ask. A phone's bar at rest names the
    // mode only then (see the stylesheet).
    function hasDraft() {
      if (!hasFolder()) return false;
      const text = item() === 'create_plugin' && input.value.startsWith(PLUGIN_SEED)
        ? input.value.slice(PLUGIN_SEED.length)
        : input.value;
      const name = footer && footer.querySelector(isDownload() ? '#agent-bar-download-name' : '#agent-bar-create-name');
      return Boolean(text.trim() || (name && name.value.trim()));
    }

    // The greeting is said once: under the large face with an empty text area,
    // or as the placeholder when the face is small. A link is an example of what
    // to paste, so Download keeps its own placeholder.
    // On an app's page the greeting is the bar's own line, which names the app.
    // The home bar pointed at one app says so too (its greeting()).
    const greetingNow = () => (isApp
      ? restPlaceholder.replace(/…$/, '')
      : ((typeof host.greeting === 'function' && host.greeting()) || GREETINGS[item()] || ''));
    // Under the large face the blinking cursor is all that marks the empty text
    // as a place to type. Where there is none, the text says so itself, in the
    // bar's own line at rest. A phone only shows the cursor with its keyboard:
    // the view can be open with the keyboard down (a link that was followed
    // without a tap, or the keyboard put away).
    // (A page in a layout pane is itself cut to what the keyboard leaves, so the
    // keyboard is measured on the layout's window.)
    function keyboardUp() {
      const win = window.frameElement ? window.parent : window;
      const vv = win.visualViewport;
      return !vv || win.innerHeight - vv.height > 120;
    }
    const cursorShown = () => document.activeElement === input && (!isTouch() || keyboardUp());
    function hintNow() {
      if (cursorShown()) return '';
      const rest = isApp ? restPlaceholder : (typeof host.hint === 'function' ? host.hint() : '');
      return rest.replace(/…$/, '') === greet.textContent ? TYPE_HERE : rest;
    }
    function words() {
      const large = shape === 'centre' || (shape === 'screen' && roomy);
      const greeting = greetingNow();
      greet.textContent = shape === 'centre' ? LINK_GREETING : greeting;
      if (isApp) input.placeholder = shape && large ? hintNow() : restPlaceholder;
      else if (shape && !isDownload()) input.placeholder = large ? hintNow() : greeting;
      // what the on-screen keyboard prints on its Return key
      input.enterKeyHint = isDownload() ? 'go' : (isTouch() ? 'enter' : 'send');
      nameInputs.forEach((nameInput) => { nameInput.enterKeyHint = 'go'; });
      const tool = typeof host.tool === 'function' ? host.tool() : null;
      agentName.textContent = tool && tool.label ? tool.label : 'Agent';
      // In a phone layout the count is just the number, as on the home bar. The
      // app page's bar writes "N running" as one piece of text each time it draws.
      const chip = isApp ? runChip() : null;
      const count = chip && chip.lastChild && chip.lastChild.nodeType === 3 ? chip.lastChild : null;
      if (count && isPhone() && / running$/.test(count.textContent)) {
        chip.setAttribute('aria-label', count.textContent);
        count.textContent = count.textContent.replace(/ running$/, '');
      }
      // Send is named after the mode. The app page's bar draws only the arrow.
      if (isApp && !go.querySelector('.agent-bar__go-label')) {
        go.insertBefore(el('span', 'agent-bar__go-label', 'Ask'), go.firstChild);
      }
    }

    // The text area grows with the text, then scrolls. (On a phone it fills the
    // screen; at rest it is one line. The stylesheet does both.)
    function sizeInput() {
      if (shape !== 'place' && shape !== 'centre') return;
      input.style.height = 'auto';
      const line = parseFloat(window.getComputedStyle(input).lineHeight) || 24;
      const max = line * MAX_LINES + 8;
      const wanted = input.scrollHeight;
      input.style.height = `${Math.min(wanted, max)}px`;
      input.style.overflowY = wanted > max ? 'auto' : 'hidden';
    }

    // A menu hangs from its own button, wherever that now is.
    function hang(list, anchor, side) {
      if (!list || list.hidden || !anchor) return;
      if (!shape) {
        ['top', 'bottom', 'left', 'right', 'maxHeight'].forEach((name) => { list.style[name] = ''; });
        return;
      }
      const a = anchor.getBoundingClientRect();
      const frame = inner.getBoundingClientRect();
      const width = list.getBoundingClientRect().width;
      const edge = side === 'right' ? a.right - width : a.left;
      const left = Math.max(8, Math.min(edge, window.innerWidth - width - 8));
      list.style.right = 'auto';
      list.style.left = `${left - frame.left}px`;
      // Room is counted in what can be seen: on a phone the keyboard covers the
      // lower part of the window, and a list hung there would be under it.
      const vv = window.visualViewport;
      const seenTop = vv ? vv.offsetTop : 0;
      const seenBottom = vv ? Math.min(window.innerHeight, vv.offsetTop + vv.height) : window.innerHeight;
      const below = seenBottom - a.bottom - 14;
      const above = a.top - seenTop - 14;
      if (below < 200 && above > below) {
        list.style.top = 'auto';
        list.style.bottom = `${frame.bottom - a.top + 6}px`;
        list.style.maxHeight = `${Math.min(520, Math.max(120, above))}px`;
      } else {
        list.style.bottom = 'auto';
        list.style.top = `${a.bottom - frame.top + 6}px`;
        list.style.maxHeight = `${Math.min(520, Math.max(120, below))}px`;
      }
    }
    function hangMenus() {
      // (the app page's bar shows its running list in the same menu as its agents)
      const which = menu.dataset.menu;
      hang(menu, which === 'agent' ? agentButton : which === 'running' ? runChip() : scope, which === 'mode' ? 'left' : 'right');
      hang(runMenu(), runChip(), 'right');
    }

    // ---- the face's reactions ----
    function wake() {
      if (isStill()) return;
      face.querySelectorAll('.agent-compose__eye').forEach((eye) => {
        if (typeof eye.animate !== 'function') return;
        eye.animate(
          [{ transform: 'scaleY(0.1)' }, { transform: 'scaleY(0.1)', offset: 0.55 }, { transform: 'scaleY(1)' }],
          { duration: SPEED + 180, easing: 'ease-out' }
        );
      });
    }
    function listen() {
      if (isBusy() || !shape) return;
      face.dataset.face = 'listening';
      window.clearTimeout(listenTimer);
      listenTimer = window.setTimeout(() => {
        if (face.dataset.face === 'listening') face.dataset.face = 'idle';
      }, LISTEN_MS);
    }

    // ---- phone: the back gesture closes the view ----
    function holdHistory() {
      if (pushed) return;
      try {
        window.history.pushState({ agentCompose: true }, '');
        pushed = true;
      } catch (_) {}
    }
    function releaseHistory() {
      if (!pushed) return;
      pushed = false;
      try {
        if (window.history.state && window.history.state.agentCompose) window.history.back();
      } catch (_) {}
    }

    // ---- bring everything up to date with what the bar now shows ----
    function sync() {
      const engaged = root.dataset.engaged === 'true';
      // the bar was left (Escape, a click outside, a send that went through)
      if (open && wasEngaged && !engaged && !isBusy()) open = false;
      wasEngaged = engaged;
      if (!open) centre = false;

      const next = !open ? '' : isPhone() ? 'screen' : (centre ? 'centre' : 'place');
      const opening = Boolean(next) && !shape;
      const key = [
        next, item(), Boolean(footer && !footer.hidden), !note.hidden,
        Boolean(files() && !files().hidden),
        next === 'screen' && isTyping(),
      ].join('|');
      const animate = lastKey !== null && key !== lastKey && !isStill() && Boolean(cache);
      const before = animate ? cache : null;
      const closing = !next && Boolean(shape);

      // A new move starts from where things are; anything else leaves a move
      // that is under way alone.
      if (animate) stopMoves();
      shape = next;
      if (shape) root.dataset.compose = shape;
      else delete root.dataset.compose;
      document.documentElement.classList.toggle('agent-compose-screen', shape === 'screen');
      if (shape === 'screen') syncViewport();
      placeControls();
      sizeInput();
      // (its words first: how many lines they take decides where the face fits)
      greet.textContent = shape === 'centre' ? LINK_GREETING : greetingNow();
      fitHero();
      root.dataset.composeTyping = String(isTyping());
      root.dataset.composeDraft = String(hasDraft());
      root.dataset.composePhone = String(isPhone());
      root.dataset.composeRoomy = String(roomy);
      placeFace();
      words();
      if (isBusy()) {
        window.clearTimeout(listenTimer);
        face.dataset.face = 'working';
      } else if (face.dataset.face === 'working') {
        face.dataset.face = 'idle';
      }
      // Anything of the bar's that reaches below the top bar raises the top bar
      // (see raiseTopBar in agent-bar.js, which runs before the view has opened).
      const header = root.closest('header');
      if (header) {
        const lists = [menu, runMenu()].some((list) => list && !list.hidden);
        header.classList.toggle('agent-bar-raised', Boolean(shape) || lists || !note.hidden);
      }
      hangMenus();

      if (closing) input.scrollTop = 0;
      if (animate) {
        const after = measure();
        move(before, after);
        cache = after;
        // once it has arrived, that is where everything is
        const batch = running;
        Promise.all(batch.map((animation) => animation.finished)).then(() => {
          if (running === batch) snapshot();
        }).catch(() => {});
      } else if (!isMoving()) {
        cache = measure();
      }
      if (opening) wake();
      lastKey = key;

      if (shape === 'screen') holdHistory();
      else releaseHistory();
      // what was just written here is not news
      if (observer) observer.takeRecords();
    }

    // ---- when it opens ----
    function show(viaLink) {
      if (isBusy()) return;
      if (!open) centre = Boolean(viaLink);
      open = true;
    }
    // the cursor enters the text or the folder name
    root.addEventListener('focusin', (event) => {
      if (event.target !== input && !nameInputs.includes(event.target)) return;
      if (open) return;
      // on arriving at home the cursor is put in the bar, which stays closed (agent-bar-search.js)
      if (!arriving && typeof host.holdView === 'function' && host.holdView()) return;
      // the bar puts the cursor in the text itself when it takes a link
      show(arriving);
      sync();
    });
    // opened from outside, with the cursor where it is (agent-bar-search.js)
    host.view = {
      show: () => { show(false); sync(); },
      isOpen: () => open,
    };
    // send pressed on the bar at rest, in a mode that has a folder name: the bar
    // draws itself next, and the view opens with it
    go.addEventListener('click', () => {
      if (!open && hasFolder()) show(false);
    }, true);
    // a pre-filled link, or a button on the page that opens the bar on a mode
    // (only the home bar takes these)
    const openBar = bar.open;
    if (!isApp) bar.open = (defaults) => {
      arriving = linkPending;
      linkPending = false;
      let took = false;
      try {
        took = openBar(defaults);
        if (took) {
          show(arriving);
          sync();
        }
      } finally {
        arriving = false;
      }
      return took;
    };

    // A phone's bar at rest is one button: a tap on the mark opens the view like
    // a tap on the text, and not the mode menu, which is in the view.
    inner.addEventListener('click', (event) => {
      if (shape || !isPhone() || !event.target.closest || !event.target.closest('.agent-bar__scope, .agent-compose__slot--chip')) return;
      event.stopPropagation();
      input.focus();
    }, true);

    // ---- when it closes ----
    x.addEventListener('click', () => {
      leave();
      if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();
    });
    // Opening a session from the running list: its window comes up, the view goes.
    inner.addEventListener('click', (event) => {
      if (open && event.target.closest && event.target.closest('.agent-bar__menu--running .agent-bar__row')) leave();
    });
    window.addEventListener('popstate', () => {
      if (!pushed) return;
      pushed = false;
      if (!open) return;
      leave();
      if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();
    });

    // ---- keys ----
    // On a touch screen Return adds a line (there is no Shift+Enter) and the send
    // button sends. A link and a folder name have no lines, so there Return
    // sends, as does Cmd/Ctrl+Enter everywhere. This runs before the bar's own
    // handler, which would send.
    root.addEventListener('keydown', (event) => {
      if (event.target !== input || event.key !== 'Enter' || event.isComposing) return;
      if (isDownload() || event.metaKey || event.ctrlKey || event.shiftKey || !isTouch()) return;
      event.stopPropagation();
    }, true);

    // The view's own buttons do not take the cursor out of the text: the
    // controls, the App / Plugin switch, "N running", and the rows of the mode
    // and agent menus. (A row of the running list opens a session and closes
    // the view, so it is left alone.)
    const KEEPS_CURSOR = '.agent-compose__controls button, .agent-bar__seg button, .agent-bar__running, '
      + '.agent-bar__menu:not(.agent-bar__menu--running) .agent-bar__row';
    inner.addEventListener('pointerdown', (event) => {
      if (shape && event.target.closest && event.target.closest(KEEPS_CURSOR)) event.preventDefault();
    });

    // A press on the box itself, anywhere that is not a button, a list, a
    // message (whose words can be selected) or a field of its own, is a press on
    // the text: the cursor stays in it, or goes to it. (A phone that refused the
    // cursor its keyboard gives it on a tap, and only to a field that takes the
    // cursor anew.)
    const OWN_PRESS = 'button, a, input, textarea, select, label, .agent-bar__menu, .agent-bar__files, .agent-bar__note';
    const onBox = (event) => Boolean(shape) && Boolean(event.target.closest)
      && field.contains(event.target) && !event.target.closest(OWN_PRESS);
    inner.addEventListener('pointerdown', (event) => {
      if (onBox(event)) event.preventDefault();
    });
    inner.addEventListener('click', (event) => {
      if (!onBox(event) || input.disabled) return;
      if (document.activeElement === input && !cursorShown()) input.blur();
      input.focus();
    });
    // (after the bar has drawn itself: leaving the bar takes the cursor out too,
    // and the bar at rest has its own line)
    const cursorMoved = () => window.setTimeout(() => { if (shape) words(); }, 0);
    input.addEventListener('focus', cursorMoved);
    input.addEventListener('blur', cursorMoved);

    input.addEventListener('input', listen);
    nameInputs.forEach((nameInput) => nameInput.addEventListener('input', listen));

    ['pointerdown', 'keydown'].forEach((type) => document.addEventListener(type, snapshot, true));
    const viewportChanged = () => {
      syncViewport();
      sync();
    };
    window.addEventListener('resize', viewportChanged);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', viewportChanged);
      window.visualViewport.addEventListener('scroll', syncViewport);
    }

    observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true });
    // the folder row, a message, the attached files, a menu: each shows and hides itself
    observer.observe(inner, { attributes: true, attributeFilter: ['hidden'], subtree: true });

    // an app's page switches between its two layouts and moves its bar with it
    new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    syncViewport();
    sync();
    return true;
  }

  // The app page's bar may be put in the page after the home bar's script has
  // settled, so this looks again once the page is there.
  let installed = false;
  const tryInstall = () => {
    if (!installed) installed = install() === true;
  };
  bar.ready.then(tryInstall);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tryInstall);
  window.addEventListener('load', tryInstall);
})(window, document);

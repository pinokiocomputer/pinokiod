// Storage sweep: removes what closed windows left behind in localStorage.
//
// Every Pinokio window has an id (the `?session=` in its address). Its layout
// and its selected tabs are saved under that id so a reload brings them back:
//   pinokio:layout:<id>         the panes of the window (layout.js)
//   pinokio:session:<id>:...    selected tabs, split sizes (window_storage.js)
// Nothing removed these when a window was closed for good, so they piled up
// until the browser's limit for the site was reached and new saves failed.
//
// How a window's age is known:
//   pinokio:seen:<id>           when the window was last used, written here on
//                               load and refreshed while the window stays open
//   the id itself               ids made by layout.js end in their creation
//                               time; used for windows that have no stamp yet
//   neither                     stamped as used now, so it gets the full period
//
// When it runs:
//   - a moment after a page loads, at most once a day
//   - when a save fails because storage is full: it sweeps at once and the
//     save is tried again
//
// Only the three kinds of entries above are ever removed.
(() => {
  if (window.PinokioStorageSweep) return;

  let store;
  try {
    store = window.localStorage;
    if (!store) return;
  } catch (_) {
    return;
  }

  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const KEEP_MS = 30 * DAY;        // a window unused for this long is removed
  const SWEEP_EVERY_MS = DAY;
  const STAMP_EVERY_MS = 12 * HOUR;

  const LAYOUT = 'pinokio:layout:';
  const SESSION = 'pinokio:session:';
  const SEEN = 'pinokio:seen:';
  const LAST_SWEEP = 'pinokio:sweep:last';

  const rawSetItem = Storage.prototype.setItem;

  function read(key) {
    try {
      return store.getItem(key);
    } catch (_) {
      return null;
    }
  }

  // Writes made by the sweep itself never trigger another sweep.
  function write(key, value) {
    try {
      rawSetItem.call(store, key, String(value));
      return true;
    } catch (_) {
      return false;
    }
  }

  function windowIdOf(key) {
    if (typeof key !== 'string') return null;
    if (key.startsWith(LAYOUT)) return key.slice(LAYOUT.length) || null;
    if (key.startsWith(SEEN)) return key.slice(SEEN.length) || null;
    if (key.startsWith(SESSION)) return key.slice(SESSION.length).split(':')[0] || null;
    return null;
  }

  // The id of the window this page is shown in: its own address, or the
  // address of the page it is a pane of.
  function currentWindowId() {
    const frames = [window];
    try { if (window.parent && window.parent !== window) frames.push(window.parent); } catch (_) {}
    try { if (window.top && frames.indexOf(window.top) < 0) frames.push(window.top); } catch (_) {}
    for (const frame of frames) {
      try {
        const fromUrl = new URL(frame.location.href).searchParams.get('session');
        if (fromUrl) return fromUrl;
        const layout = frame.PinokioLayout;
        const fromLayout = layout && typeof layout.getSessionId === 'function' ? layout.getSessionId() : null;
        if (fromLayout) return fromLayout;
      } catch (_) {}
    }
    return null;
  }

  // layout.js makes ids as 'f_' + random letters + the time in base 36.
  function createdAt(id, now) {
    const match = /^f_[a-z0-9]*([a-z0-9]{8})$/.exec(id);
    if (!match) return 0;
    const time = parseInt(match[1], 36);
    return time > Date.UTC(2020, 0, 1) && time < now + DAY ? time : 0;
  }

  // Every window that has entries: its keys and when it was last used
  // (0 when that cannot be told).
  function collect(now) {
    const windows = new Map();
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      const id = windowIdOf(key);
      if (!id) continue;
      let entry = windows.get(id);
      if (!entry) {
        entry = { id, keys: [], seen: 0 };
        windows.set(id, entry);
      }
      entry.keys.push(key);
      if (key.startsWith(SEEN)) entry.seen = Number(store.getItem(key)) || 0;
    }
    windows.forEach((entry) => {
      entry.used = entry.seen || createdAt(entry.id, now);
    });
    return windows;
  }

  function removeWindow(entry) {
    entry.keys.forEach((key) => {
      try { store.removeItem(key); } catch (_) {}
    });
    return entry.keys.length;
  }

  // Marks this window as used now.
  function touch() {
    const id = currentWindowId();
    if (!id) return;
    const now = Date.now();
    if (now - (Number(read(SEEN + id)) || 0) < STAMP_EVERY_MS) return;
    write(SEEN + id, now);
  }

  // Removes the entries of every window unused for longer than the period.
  // Returns how many entries were removed.
  function sweep(options) {
    const force = !!(options && options.force);
    const now = Date.now();
    if (!force && now - (Number(read(LAST_SWEEP)) || 0) < SWEEP_EVERY_MS) return 0;
    let removed = 0;
    try {
      const current = currentWindowId();
      const undated = [];
      collect(now).forEach((entry) => {
        if (entry.id === current) return;
        if (!entry.used) undated.push(entry.id);
        else if (now - entry.used > KEEP_MS) removed += removeWindow(entry);
      });
      // after the removals, so there is room to write the stamps
      undated.forEach((id) => write(SEEN + id, now));
      touch();
      write(LAST_SWEEP, now);
    } catch (_) {}
    return removed;
  }

  // Storage is full: sweep now. If that frees nothing, remove the quarter of
  // the other windows that were used longest ago.
  function makeRoom() {
    const removed = sweep({ force: true });
    if (removed) return removed;
    let dropped = 0;
    try {
      const current = currentWindowId();
      const others = Array.from(collect(Date.now()).values())
        .filter((entry) => entry.id !== current)
        .sort((a, b) => a.used - b.used);
      others.slice(0, Math.ceil(others.length / 4)).forEach((entry) => {
        dropped += removeWindow(entry);
      });
    } catch (_) {}
    return dropped;
  }

  function isFull(error) {
    return !!error && (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' || error.code === 22);
  }

  // A save that fails because storage is full makes room and is tried again.
  let makingRoom = false;
  Storage.prototype.setItem = function setItem(key, value) {
    try {
      return rawSetItem.call(this, key, value);
    } catch (error) {
      if (this !== store || makingRoom || !isFull(error)) throw error;
      makingRoom = true;
      try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (!makeRoom()) break;
          try {
            return rawSetItem.call(this, key, value);
          } catch (again) {
            if (!isFull(again)) throw again;
          }
        }
      } finally {
        makingRoom = false;
      }
      throw error;
    }
  };

  function tick() {
    touch();
    sweep();
  }

  window.PinokioStorageSweep = { sweep, makeRoom, touch };

  const start = () => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(tick, { timeout: 5000 });
    else window.setTimeout(tick, 2000);
    window.setInterval(tick, HOUR);
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
})();

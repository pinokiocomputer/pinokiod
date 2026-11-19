// The registry page shown in the Explore pane (the Explore and Create pages)
// can ask this Pinokio to open its own bar with a request filled in, instead of
// sending the visitor to "a Pinokio somewhere" in a new window:
//
//   registry -> here   { e: 'pinokio:create', requestId, type, prompt, name? }
//   here -> registry   { e: 'pinokio:create:result', requestId, handled: true }
//
// The registry waits briefly for the result and falls back to its own
// "Open in Pinokio" panel when none comes, so a Pinokio without this file keeps
// working. On a request this page goes to the home page's pre-filled link
// (?universal&type&prompt&name), which fills the bar in and sends nothing.
(function () {
  if (window.__pinokioExploreCreateHandoffInstalled) return;
  window.__pinokioExploreCreateHandoffInstalled = true;

  var TYPES = ['create_app', 'create_plugin', 'ask'];
  // A longer link is refused by the server; the registry then shows its panel.
  var MAX_LINK = 8000;

  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || typeof data !== 'object' || data.e !== 'pinokio:create') return;

    // Only the registry iframe of this page, at the origin it was given, is heard.
    var frame = document.querySelector('iframe[name="pinokio-explore"]');
    if (!frame || event.source !== frame.contentWindow) return;
    try {
      if (event.origin !== new URL(frame.getAttribute('src') || '', window.location.href).origin) return;
    } catch (_) {
      return;
    }

    if (TYPES.indexOf(data.type) === -1) return;
    var target = new URL('/home', window.location.origin);
    target.searchParams.set('universal', '');
    target.searchParams.set('type', data.type);
    if (typeof data.prompt === 'string' && data.prompt.trim()) target.searchParams.set('prompt', data.prompt.trim());
    if (typeof data.name === 'string' && data.name.trim()) target.searchParams.set('name', data.name.trim());
    if (target.toString().length > MAX_LINK) return;

    try {
      event.source.postMessage(
        { e: 'pinokio:create:result', requestId: data.requestId, handled: true },
        event.origin
      );
    } catch (_) {}
    window.location.assign(target.toString());
  });
})();

// Executed before page scripts, only in the main desktop WebView.
(proof => {
  if (window !== window.top || location.pathname !== '/') return;
  const send = window.chrome.webview.postMessage.bind(window.chrome.webview);
  const closest = Function.prototype.call.bind(Element.prototype.closest);
  const matches = Function.prototype.call.bind(Element.prototype.matches);
  const rects = Function.prototype.call.bind(Element.prototype.getClientRects);
  const path = Function.prototype.call.bind(Event.prototype.composedPath);
  window.addEventListener('click', event => {
    if (!event.isTrusted || event.button !== 0 ||
        (location.hash !== '#power' && !location.hash.startsWith('#power?'))) return;
    const target = path(event)[0];
    if (!(target instanceof Element)) return;
    const button = closest(target, 'button[data-quick-power]:enabled');
    if (!button || !rects(button).length || closest(button, '[hidden],[inert]')) return;
    let action;
    if (matches(button, '[data-chassis] .wake-line [data-wake-open][data-quick-power=start]')) action = 'start';
    else if (matches(button, '[data-chassis] .host-switch [data-quick-power=shutdown]')) action = 'shutdown';
    else if (matches(button, '[data-chassis] .host-switch [data-quick-power=cancel]')) action = 'cancel';
    else return;
    // A quick second click may be an attempt to cancel the countdown.
    if (event.detail > 1 && action !== 'cancel') return;
    send({__proto__: null, type: 'power-gesture', proof, action});
  }, true);
})

(function exposeCompanionGraphics(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CompanionGraphics = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createApi() {
  function createGraphicsState() {
    return {
      connected: false,
      bitmapDataUrl: null,
      showBitmap: false,
      showFallback: true,
      interactive: false,
      stale: false,
    };
  }

  function reduceGraphicsState(state, event) {
    switch (event.type) {
      case "connected":
        return {
          ...state,
          connected: true,
          interactive: false,
        };
      case "bitmap":
        if (!state.connected || !event.dataUrl) return state;
        return {
          ...state,
          bitmapDataUrl: event.dataUrl,
          showBitmap: true,
          showFallback: false,
          interactive: true,
          stale: false,
        };
      case "disconnected":
        return {
          ...state,
          connected: false,
          showBitmap: Boolean(state.bitmapDataUrl),
          showFallback: !state.bitmapDataUrl,
          interactive: false,
          stale: Boolean(state.bitmapDataUrl),
        };
      case "fallback-timeout":
        if (state.connected) return state;
        return {
          ...state,
          showBitmap: false,
          showFallback: true,
          interactive: false,
        };
      default:
        return state;
    }
  }

  return { createGraphicsState, reduceGraphicsState };
});

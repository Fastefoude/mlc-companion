function createRuntimeState() {
  return {
    project: null,
    keysTotal: 1,

    // keyIndex -> { color, textColor, textBase64 }
    lastKeyStates: new Map(),

    // sync navigation
    lastSyncPageId: null,
    lastSyncColor: null,

    satelliteStatus: {
      connected: false,
      lastError: null,
      lastChange: Date.now(),
    },
  };
}

module.exports = { createRuntimeState };

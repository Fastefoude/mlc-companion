"use strict";

function createStatusProvider({ autostartProvider }) {
  if (!autostartProvider || typeof autostartProvider.readConfig !== "function") {
    throw new TypeError("autostartProvider.readConfig requis");
  }

  return async function statusProvider() {
    return autostartProvider.readConfig();
  };
}

module.exports = { createStatusProvider };

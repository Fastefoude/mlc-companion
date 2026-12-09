"use strict";

function createMutationLock() {
  let activeAction = null;

  return {
    get activeAction() {
      return activeAction;
    },
    async run(action, operation) {
      if (activeAction) {
        const error = new Error(`Mutation réseau déjà en cours : ${activeAction}`);
        error.code = "NETWORK_MUTATION_BUSY";
        throw error;
      }
      activeAction = action;
      try {
        return await operation();
      } finally {
        activeAction = null;
      }
    },
  };
}

module.exports = { createMutationLock };

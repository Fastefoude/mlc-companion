"use strict";

const express = require("express");
const path = require("node:path");
const { createMlcAgentConfigProjectionStore } = require("./config-projection-store");
const { createMlcAgentConfigProjectionClient } = require("./privileged-client");
const { createMlcAgentConfigPrivilegedHelper } = require("./privileged-helper");
const { createMlcAgentConfigurationAudit } = require("./audit");

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactlyKeys(value, keys) {
  if (!isPlainObject(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isCanonicalCentralUrl(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && url.hostname.length > 0
      && url.username === ""
      && url.password === ""
      && url.pathname === "/"
      && url.search === ""
      && url.hash === "";
  } catch {
    return false;
  }
}

function isAllowedMutation(body) {
  if (!hasExactlyKeys(body, ["expectedRevision", "configuration"])) return false;
  if (typeof body.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedRevision)) return false;
  if (!hasExactlyKeys(body.configuration, ["enabled", "central"])) return false;
  if (typeof body.configuration.enabled !== "boolean") return false;
  if (!hasExactlyKeys(body.configuration.central, ["baseUrl"])) return false;
  return isCanonicalCentralUrl(body.configuration.central.baseUrl);
}

function isAllowedBootstrap(body) {
  if (!isPlainObject(body)) return false;
  const keys = Object.keys(body).sort().join(",");
  if (keys !== "code,host,port" && keys !== "code,confirm,host,port"
    && keys !== "code,host,port,rebootUrl" && keys !== "code,confirm,host,port,rebootUrl") return false;
  if (keys.includes("confirm") && typeof body.confirm !== "boolean") return false;
  if (typeof body.host !== "string" || body.host.length === 0 || body.host.length > 253) return false;
  if (!Number.isInteger(body.port) || body.port < 1 || body.port > 65535) return false;
  if (Object.prototype.hasOwnProperty.call(body, "rebootUrl")
    && (typeof body.rebootUrl !== "string" || body.rebootUrl.length === 0 || body.rebootUrl.length > 64)) return false;
  return typeof body.code === "string" && body.code.length > 0 && body.code.length <= 8 * 1024;
}

function sendJsonError(response, status, code) {
  return response.status(status).json({ ok: false, error: { code } });
}

function createMlcAgentManagerApp({
  authorize = () => false,
  agentConfigStore = null,
  bootstrapInstaller = null,
  getActor = (request) => request.auth?.username,
  audit = null,
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  const parseConfigJson = express.json({ limit: "16kb" });
  app.use((request, response, next) => {
    if (!authorize(request)) return sendJsonError(response, 401, "AUTH_REQUIRED");
    return next();
  });

  app.get("/config", async (_request, response) => {
    if (typeof agentConfigStore?.readProjection !== "function") {
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
    try {
      const projection = await agentConfigStore.readProjection();
      return response.status(200).json({ ok: true, projection });
    } catch {
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
  });

  app.all("/config", (request, response, next) => {
    if (request.method !== "PATCH") return sendJsonError(response, 405, "MLC_AGENT_METHOD_NOT_ALLOWED");
    if (!request.is("application/json")) return sendJsonError(response, 415, "MLC_AGENT_CONTENT_TYPE_INVALID");
    return parseConfigJson(request, response, next);
  }, async (request, response) => {
    if (!isAllowedMutation(request.body)) return sendJsonError(response, 400, "MLC_AGENT_CONFIG_INVALID");
    if (typeof agentConfigStore?.updateConfiguration !== "function"
      || typeof getActor !== "function"
      || typeof audit?.record !== "function") {
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
    const actor = getActor(request);
    if (typeof actor !== "string" || actor.length === 0 || actor.length > 128) {
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
    try {
      const projection = await agentConfigStore.updateConfiguration(request.body);
      try {
        await audit.record({
          event: "mlc_agent.configuration.updated",
          actor,
          previousRevision: request.body.expectedRevision,
          revision: projection.revision,
          fields: ["central.baseUrl", "enabled"],
          result: "success",
        });
      } catch {
        // La mutation est déjà atomiquement publiée : l’erreur d’émission reste expurgée.
      }
      return response.status(200).json({ ok: true, projection });
    } catch (error) {
      if (error?.code === "MLC_AGENT_CONFIG_CONFLICT"
        && typeof error.currentRevision === "string"
        && /^[a-f0-9]{64}$/.test(error.currentRevision)) {
        try {
          await audit.record({
            event: "mlc_agent.configuration.conflict",
            actor,
            expectedRevision: request.body.expectedRevision,
            currentRevision: error.currentRevision,
            result: "conflict",
          });
        } catch {
          // L’erreur d’audit ne doit pas révéler de détail ni transformer le conflit.
        }
        return sendJsonError(response, 409, "MLC_AGENT_CONFIG_CONFLICT");
      }
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
  });

  app.all("/bootstrap", (request, response, next) => {
    if (request.method !== "POST") return sendJsonError(response, 405, "MLC_AGENT_METHOD_NOT_ALLOWED");
    if (!request.is("application/json")) return sendJsonError(response, 415, "MLC_AGENT_CONTENT_TYPE_INVALID");
    return parseConfigJson(request, response, next);
  }, async (request, response) => {
    if (!isAllowedBootstrap(request.body)) {
      return sendJsonError(response, 400, "MLC_AGENT_ENROLLMENT_CODE_INVALID");
    }
    if (typeof bootstrapInstaller?.installBootstrap !== "function"
      || typeof getActor !== "function"
      || typeof audit?.record !== "function") {
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
    const actor = getActor(request);
    if (typeof actor !== "string" || actor.length === 0 || actor.length > 128) {
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
    try {
      const result = await bootstrapInstaller.installBootstrap({
        host: request.body.host,
        port: request.body.port,
        code: request.body.code,
        confirm: request.body.confirm === true,
        ...(Object.prototype.hasOwnProperty.call(request.body, "rebootUrl") ? { rebootUrl: request.body.rebootUrl } : {}),
      });
      // Compatibilité : un installateur peut renvoyer directement la projection
      // ou l'enveloppe { projection, replaced }.
      const projection = result?.projection ?? result;
      const replaced = Array.isArray(result?.replaced) ? result.replaced : [];
      const rebootChannelRequested = typeof result?.rebootChannelRequested === "boolean"
        ? result.rebootChannelRequested
        : undefined;
      try {
        // Aucun jeton, aucune CA et aucun contenu de code ne sont journalisés.
        // Le remplacement journalise la liste des éléments détruits.
        await audit.record(replaced.length > 0
          ? {
            event: "mlc_agent.enrollment.bootstrap_replaced",
            actor,
            revision: projection.revision,
            replaced,
            fields: ["central.baseUrl", "enabled"],
            result: "success",
          }
          : {
            event: "mlc_agent.enrollment.bootstrap_installed",
            actor,
            revision: projection.revision,
            fields: ["central.baseUrl", "enabled"],
            result: "success",
          });
      } catch {
        // Le dépôt est déjà atomiquement publié : l'erreur d'émission reste expurgée.
      }
      return response.status(201).json({
        ok: true,
        projection,
        replaced,
        ...(rebootChannelRequested === undefined ? {} : { rebootChannelRequested }),
      });
    } catch (error) {
      if (error?.code === "MLC_AGENT_BOOTSTRAP_PRESENT"
        || error?.code === "MLC_AGENT_ALREADY_ENROLLED"
        || error?.code === "MLC_AGENT_ENROLLMENT_URL_MISMATCH") {
        try {
          await audit.record({
            event: "mlc_agent.enrollment.bootstrap_refused",
            actor,
            reason: error.code,
            result: "refused",
          });
        } catch {
          // L'erreur d'audit ne transforme pas le refus.
        }
        const status = error.code === "MLC_AGENT_ENROLLMENT_URL_MISMATCH" ? 400 : 409;
        return sendJsonError(response, status, error.code);
      }
      if (error?.code === "MLC_AGENT_CONFIG_CONFLICT") {
        return sendJsonError(response, 409, "MLC_AGENT_CONFIG_CONFLICT");
      }
      if (error?.code === "MLC_AGENT_ENROLLMENT_CODE_INVALID") {
        return sendJsonError(response, 400, "MLC_AGENT_ENROLLMENT_CODE_INVALID");
      }
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
  });

  app.all("/agent/restart", (request, response, next) => {
    if (request.method !== "POST") return sendJsonError(response, 405, "MLC_AGENT_METHOD_NOT_ALLOWED");
    return next();
  }, async (request, response) => {
    if (typeof bootstrapInstaller?.restartAgent !== "function") {
      return sendJsonError(response, 503, "MLC_AGENT_CONFIG_UNAVAILABLE");
    }
    const actor = getActor(request);
    try {
      await bootstrapInstaller.restartAgent();
      try {
        await audit?.record?.({ event: "mlc_agent.service.restarted", actor, result: "success" });
      } catch {
        // Le redémarrage est déjà effectif : l'erreur d'audit reste expurgée.
      }
      return response.status(200).json({ ok: true, restarted: true });
    } catch {
      return sendJsonError(response, 503, "MLC_AGENT_SERVICE_RESTART_UNAVAILABLE");
    }
  });

  app.use((_request, response) => sendJsonError(response, 404, "MLC_AGENT_ROUTE_NOT_FOUND"));
  return app;
}

function createMlcAgentManagerLoopbackApp({ authMiddleware, agentConfigStore, bootstrapInstaller, getActor, audit } = {}) {
  if (typeof authMiddleware !== "function") {
    throw new TypeError("authMiddleware requis");
  }
  const app = express();
  app.disable("x-powered-by");
  app.use(authMiddleware);
  app.use(express.static(path.join(__dirname, "public")));
  app.use(createMlcAgentManagerApp({
    authorize: () => true,
    agentConfigStore,
    bootstrapInstaller,
    getActor,
    audit,
  }));
  return app;
}

module.exports = {
  createMlcAgentManagerApp,
  createMlcAgentManagerLoopbackApp,
  createMlcAgentConfigProjectionStore,
  createMlcAgentConfigProjectionClient,
  createMlcAgentConfigPrivilegedHelper,
  createMlcAgentConfigurationAudit,
  isAllowedBootstrap,
  isAllowedMutation,
  isCanonicalCentralUrl,
};

"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

const MODULE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

function statusForError(code) {
  if (["MODULE_EXISTS", "MUTATION_IN_PROGRESS"].includes(code)) return 409;
  if (["MODULE_NOT_FOUND"].includes(code)) return 404;
  if (["MODULE_ROOT_UNAVAILABLE", "HELPER_UNAVAILABLE"].includes(code)) return 503;
  if (
    [
      "ARCHIVE_INVALID",
      "ARCHIVE_LAYOUT_INVALID",
      "ARCHIVE_TOO_LARGE",
      "ARCHIVE_UNSAFE",
      "MODULE_ID_INVALID",
      "MODULE_INVALID",
      "TOKEN_INVALID",
      "UPLOAD_INVALID",
    ].includes(code)
  ) {
    return 400;
  }
  if (code === "NOT_IMPLEMENTED") return 501;
  return 500;
}

function sendProviderError(res, error) {
  const code = error?.code || "MODULE_OPERATION_FAILED";
  res.status(statusForError(code)).json({
    ok: false,
    error: { code, message: error?.message || "Opération modules impossible" },
  });
}

async function removeTemporaryFile(filePath, label) {
  if (!filePath) return;
  try {
    await fs.promises.rm(filePath, { force: true });
  } catch (error) {
    console.error(`[companion-module-manager] nettoyage ${label} impossible: ${error.message}`);
  }
}

function createApp({
  listProvider,
  importProvider,
  exportProvider,
  quarantineProvider,
  stateRoot = "/var/lib/servercom/companion-module-manager",
  authMiddleware = null,
}) {
  if (typeof listProvider !== "function") throw new TypeError("listProvider requis");

  const app = express();
  let mutationInProgress = false;
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));
  if (authMiddleware) app.use(authMiddleware);

  app.get("/api/modules", async (_req, res) => {
    try {
      res.json(await listProvider());
    } catch (error) {
      sendProviderError(res, error);
    }
  });

  app.get("/api/modules/status", async (_req, res) => {
    try {
      const result = await listProvider();
      res.json({ ok: true, roots: result.roots, summary: result.summary, readOnly: false });
    } catch (error) {
      sendProviderError(res, error);
    }
  });

  app.post(
    "/api/modules/import",
    express.raw({ type: "application/zip", limit: "100mb" }),
    async (req, res) => {
      if (typeof importProvider !== "function") {
        sendProviderError(res, Object.assign(new Error("Import non disponible"), { code: "NOT_IMPLEMENTED" }));
        return;
      }
      const filename = req.get("x-module-filename") || "";
      if (!filename.toLowerCase().endsWith(".zip") || !Buffer.isBuffer(req.body) || req.body.length === 0) {
        sendProviderError(res, Object.assign(new Error("Une archive ZIP est requise"), { code: "UPLOAD_INVALID" }));
        return;
      }
      if (mutationInProgress) {
        sendProviderError(res, Object.assign(new Error("Une autre opération est en cours"), { code: "MUTATION_IN_PROGRESS" }));
        return;
      }

      mutationInProgress = true;
      const token = crypto.randomBytes(16).toString("hex");
      const uploadsRoot = path.join(stateRoot, "uploads");
      const archivePath = path.join(uploadsRoot, `${token}.zip`);
      try {
        await fs.promises.mkdir(uploadsRoot, { recursive: true, mode: 0o750 });
        await fs.promises.writeFile(archivePath, req.body, { flag: "wx", mode: 0o600 });
        res.status(201).json(await importProvider(token));
      } catch (error) {
        sendProviderError(res, error);
      } finally {
        mutationInProgress = false;
        await removeTemporaryFile(archivePath, "upload temporaire");
      }
    }
  );

  app.get("/api/modules/:moduleId/export", async (req, res) => {
    if (typeof exportProvider !== "function") {
      sendProviderError(res, Object.assign(new Error("Export non disponible"), { code: "NOT_IMPLEMENTED" }));
      return;
    }
    const { moduleId } = req.params;
    if (!MODULE_ID_PATTERN.test(moduleId)) {
      sendProviderError(res, Object.assign(new Error("Identifiant de module invalide"), { code: "MODULE_ID_INVALID" }));
      return;
    }
    if (mutationInProgress) {
      sendProviderError(res, Object.assign(new Error("Une autre opération est en cours"), { code: "MUTATION_IN_PROGRESS" }));
      return;
    }

    mutationInProgress = true;
    let archivePath;
    try {
      const result = await exportProvider(moduleId);
      if (!/^[a-f0-9]{32}$/.test(result.downloadToken || "") || result.filename !== `${moduleId}.zip`) {
        const error = new Error("Réponse d'export invalide");
        error.code = "EXPORT_INVALID";
        throw error;
      }
      archivePath = path.join(stateRoot, "exports", `${result.downloadToken}.zip`);
      const archiveStat = await fs.promises.lstat(archivePath);
      if (!archiveStat.isFile() || archiveStat.isSymbolicLink()) {
        const error = new Error("Archive d'export introuvable");
        error.code = "EXPORT_INVALID";
        throw error;
      }
      res.type("application/zip");
      res.download(archivePath, result.filename, async (error) => {
        mutationInProgress = false;
        await removeTemporaryFile(archivePath, "export temporaire");
        if (error && !res.headersSent) sendProviderError(res, error);
      });
    } catch (error) {
      mutationInProgress = false;
      await removeTemporaryFile(archivePath, "export temporaire");
      sendProviderError(res, error);
    }
  });

  app.delete("/api/modules/:moduleId", async (req, res) => {
    if (typeof quarantineProvider !== "function") {
      sendProviderError(res, Object.assign(new Error("Suppression non disponible"), { code: "NOT_IMPLEMENTED" }));
      return;
    }
    const { moduleId } = req.params;
    if (!MODULE_ID_PATTERN.test(moduleId)) {
      sendProviderError(res, Object.assign(new Error("Identifiant de module invalide"), { code: "MODULE_ID_INVALID" }));
      return;
    }
    if (mutationInProgress) {
      sendProviderError(res, Object.assign(new Error("Une autre opération est en cours"), { code: "MUTATION_IN_PROGRESS" }));
      return;
    }

    mutationInProgress = true;
    try {
      res.json(await quarantineProvider(moduleId));
    } catch (error) {
      sendProviderError(res, error);
    } finally {
      mutationInProgress = false;
    }
  });

  app.use(express.static(path.join(__dirname, "public")));
  app.use((error, _req, res, _next) => {
    if (error?.type === "entity.too.large") {
      res.status(413).json({ ok: false, error: { code: "ARCHIVE_TOO_LARGE", message: "Archive supérieure à 100 Mo" } });
      return;
    }
    sendProviderError(res, error);
  });

  return app;
}

module.exports = { createApp };
const fs = require("fs");
const path = require("path");
const { writeFileAtomicSync, writeJsonAtomicSync } = require("../lib/atomic-write");

function registerEditorAndAssetsRoutes(app, baseDir, deps) {
  const { loadProject, validateProject, onProjectReloaded } = deps;
  const projectPath = deps.projectPath || path.join(baseDir, "project.json");
  const assetsDir = deps.assetsDir || path.join(baseDir, "public", "img");

  // /editor statique
  app.use(
    "/editor",
    require("express").static(path.join(baseDir, "tools", "editor"))
  );

  app.get("/editor", (req, res) => res.redirect("/editor/"));

  app.get("/editor/project.json", (req, res) => {
    res.sendFile(projectPath);
  });

  app.get("/project.json", (req, res) => {
    res.sendFile(projectPath);
  });

  // Upload asset
  app.post("/editor/upload-asset", (req, res) => {
    try {
      const { filename, dataUrl } = req.body || {};
      if (!filename || !dataUrl) {
        return res
          .status(400)
          .json({ ok: false, error: "filename/dataUrl requis" });
      }

      const lower = String(filename).toLowerCase();
      const allowed = [".png", ".jpg", ".jpeg"];
      if (!allowed.some((ext) => lower.endsWith(ext))) {
        return res.status(400).json({
          ok: false,
          error: "Extension non supportée (png/jpg/jpeg)",
        });
      }

      const m = String(dataUrl).match(
        /^data:(image\/png|image\/jpeg);base64,(.+)$/
      );
      if (!m)
        return res.status(400).json({ ok: false, error: "dataUrl invalide" });

      const buf = Buffer.from(m[2], "base64");
      if (buf.length > 8 * 1024 * 1024) {
        return res
          .status(400)
          .json({ ok: false, error: "Fichier trop gros (>8MB)" });
      }

      const safeName = String(filename)
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .replace(/_+/g, "_");

      const outDir = assetsDir;
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

      const outPath = path.join(outDir, safeName);
      fs.writeFileSync(outPath, buf);

      return res.json({ ok: true, path: `/img/${safeName}` });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // list images
  app.get("/editor/list-img", (req, res) => {
    try {
      const dir = assetsDir;
      if (!fs.existsSync(dir)) return res.json({ ok: true, files: [] });

      const files = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile())
        .map((d) => d.name)
        .filter((n) => /\.(png|jpg|jpeg)$/i.test(n))
        .sort((a, b) => a.localeCompare(b));

      return res.json({
        ok: true,
        files: files.map((n) => ({ name: n, url: `/img/${n}` })),
      });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // delete asset
  app.post("/editor/delete-asset", (req, res) => {
    try {
      const { name } = req.body || {};
      if (!name)
        return res.status(400).json({ ok: false, error: "name requis" });

      const safe = String(name).replace(/\\/g, "/");
      if (safe.includes("..") || safe.includes("/")) {
        return res.status(400).json({ ok: false, error: "Nom invalide" });
      }
      if (!/\.(png|jpg|jpeg)$/i.test(safe)) {
        return res
          .status(400)
          .json({ ok: false, error: "Extension non supportée" });
      }

      const filePath = path.join(assetsDir, safe);
      if (!fs.existsSync(filePath)) {
        return res
          .status(404)
          .json({ ok: false, error: "Fichier introuvable" });
      }

      fs.unlinkSync(filePath);
      return res.json({ ok: true });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // save project
  app.post("/editor/save-project", (req, res) => {
    try {
      const obj = req.body;
      validateProject(obj);

      const previousProject = fs.existsSync(projectPath)
        ? fs.readFileSync(projectPath)
        : null;
      writeJsonAtomicSync(projectPath, obj);

      const ok = loadProject();
      if (ok) {
        onProjectReloaded?.();
        return res.json({ ok: true });
      }
      if (previousProject === null) fs.unlinkSync(projectPath);
      else writeFileAtomicSync(projectPath, previousProject, null);
      loadProject();
      return res.status(400).json({ ok: false, error: "Reload failed" });
    } catch (e) {
      return res.status(400).json({ ok: false, error: e.message });
    }
  });
}

module.exports = { registerEditorAndAssetsRoutes };

const fs = require("fs");
const { validateProject } = require("./validateProject");
const { getKeysTotal, getSurfaceConfig } = require("./projectUtils");

function loadProjectIntoState(state, projectPath = "./project.json") {
  const raw = fs.readFileSync(projectPath, "utf8");
  const obj = JSON.parse(raw);

  validateProject(obj);

  state.project = obj;

  const surface = getSurfaceConfig(obj);
  const surfaceTotal = surface.cols * surface.rows;

  state.keysTotal = Math.max(getKeysTotal(obj), surfaceTotal);

  const firstPage = obj.pages?.[0] || obj.page;
  console.log(
    "[PROJECT] Projet chargé:",
    firstPage?.name || firstPage?.id || "sans nom"
  );
  console.log("[PROJECT] KEYS_TOTAL =", state.keysTotal);

  return true;
}

module.exports = { loadProjectIntoState };

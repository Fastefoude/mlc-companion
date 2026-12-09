"use strict";

const TOUCH_ROTATION_MATRICES = new Map([
  [0, "1 0 0 0 1 0"],
  [90, "0 -1 1 1 0 0"],
  [180, "-1 0 1 0 -1 1"],
  [270, "0 1 0 -1 0 1"],
]);

const TOUCH_BLOCK_START = "  <!-- display-manager-touch:start -->";
const TOUCH_BLOCK_END = "  <!-- display-manager-touch:end -->";
const TOUCH_DEVICE_CATEGORY = "touch";
const LEGACY_GOODIX_TOUCH_BLOCK = /(?:^|\n)[ \t]{2}<libinput>\n[ \t]{4}<device category="Goodix Capacitive TouchScreen">\n[ \t]{6}<calibrationMatrix>[^<]+<\/calibrationMatrix>\n[ \t]{4}<\/device>\n[ \t]{2}<\/libinput>/g;

function getTouchCalibrationMatrix(rotation) {
  const matrix = TOUCH_ROTATION_MATRICES.get(rotation);
  if (!matrix) {
    const error = new Error("Rotation tactile invalide");
    error.code = "DISPLAY_ROTATION_INVALID";
    throw error;
  }
  return matrix;
}

function buildTouchConfig({ rotation }) {
  const matrix = getTouchCalibrationMatrix(rotation);
  return [
    TOUCH_BLOCK_START,
    "  <libinput>",
    `    <device category="${TOUCH_DEVICE_CATEGORY}">`,
    `      <calibrationMatrix>${matrix}</calibrationMatrix>`,
    "    </device>",
    "  </libinput>",
    TOUCH_BLOCK_END,
  ].join("\n");
}

function updateRcXmlContent(rcXmlText, { rotation }) {
  const xml = String(rcXmlText ?? "").replace(/\r\n/g, "\n");
  const touchBlock = buildTouchConfig({ rotation });
  let updated;

  if (xml.includes(TOUCH_BLOCK_START) && xml.includes(TOUCH_BLOCK_END)) {
    updated = xml.replace(
      new RegExp(`${escapeRegExp(TOUCH_BLOCK_START)}[\\s\\S]*?${escapeRegExp(TOUCH_BLOCK_END)}`),
      touchBlock
    );
  } else {
    if (!xml.includes("</labwc_config>")) {
      const error = new Error("Structure rc.xml non reconnue");
      error.code = "DISPLAY_CONFIG_INVALID";
      throw error;
    }
    updated = xml.replace("</labwc_config>", `${touchBlock}\n</labwc_config>`);
  }

  return updated.replace(LEGACY_GOODIX_TOUCH_BLOCK, "");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

module.exports = {
  TOUCH_ROTATION_MATRICES,
  TOUCH_BLOCK_START,
  TOUCH_BLOCK_END,
  TOUCH_DEVICE_CATEGORY,
  getTouchCalibrationMatrix,
  buildTouchConfig,
  updateRcXmlContent,
};

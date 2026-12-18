const SUPPORTED_DENOMINATORS = new Set([2, 3, 4]);
const ALIGNMENT_MODES = new Set([
  "top",
  "bottom",
  "center-vertical",
  "left",
  "right",
  "center-horizontal",
]);

export function alignElements(elements, ids, mode) {
  if (!ALIGNMENT_MODES.has(mode)) return false;
  const selectedIds = new Set(ids || []);
  const targets = (elements || []).filter((element) => selectedIds.has(element.id));
  if (targets.length < 2) return false;

  if (mode === "top") {
    const reference = Math.min(...targets.map((element) => element.y || 0));
    targets.forEach((element) => { element.y = reference; });
  } else if (mode === "bottom") {
    const reference = Math.max(...targets.map((element) => (element.y || 0) + (element.height || 0)));
    targets.forEach((element) => { element.y = reference - (element.height || 0); });
  } else if (mode === "center-vertical") {
    const reference = targets.reduce((sum, element) => sum + (element.y || 0) + (element.height || 0) / 2, 0) / targets.length;
    targets.forEach((element) => { element.y = Math.round(reference - (element.height || 0) / 2); });
  } else if (mode === "left") {
    const reference = Math.min(...targets.map((element) => element.x || 0));
    targets.forEach((element) => { element.x = reference; });
  } else if (mode === "right") {
    const reference = Math.max(...targets.map((element) => (element.x || 0) + (element.width || 0)));
    targets.forEach((element) => { element.x = reference - (element.width || 0); });
  } else if (mode === "center-horizontal") {
    const reference = targets.reduce((sum, element) => sum + (element.x || 0) + (element.width || 0) / 2, 0) / targets.length;
    targets.forEach((element) => { element.x = Math.round(reference - (element.width || 0) / 2); });
  }
  return true;
}

export function placeElementCenterAtFraction(element, page, axis, numerator, denominator) {
  if (!element || !page || (axis !== "x" && axis !== "y")) return false;
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || denominator < 2 || numerator < 1 || numerator >= denominator) return false;
  if (!SUPPORTED_DENOMINATORS.has(denominator)) return false;

  const canvasSize = axis === "x" ? page.baseWidth : page.baseHeight;
  const elementSize = axis === "x" ? element.width : element.height;
  if (!Number.isFinite(canvasSize) || !Number.isFinite(elementSize)) return false;

  element[axis] = Math.round(canvasSize * numerator / denominator - elementSize / 2);
  return true;
}

export function createFractionShortcutHandler({
  getSelectedElement,
  getCurrentPage,
  pushHistory,
  markProjectChanged,
  renderAll,
}) {
  return ({ axis, fraction }) => {
    const element = getSelectedElement();
    if (!element) return false;
    const [numerator, denominator] = (fraction || "").split("/").map(Number);

    pushHistory();
    if (!placeElementCenterAtFraction(element, getCurrentPage(), axis, numerator, denominator)) return false;
    markProjectChanged();
    renderAll();
    return true;
  };
}

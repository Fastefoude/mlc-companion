const SUPPORTED_DENOMINATORS = new Set([2, 3, 4]);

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

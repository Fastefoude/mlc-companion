const SUPPORTED_DENOMINATORS = new Set([2, 3, 4]);
const ALIGNMENT_MODES = new Set([
  "top",
  "bottom",
  "center-vertical",
  "left",
  "right",
  "center-horizontal",
]);

export const SPACING_MIN = 0;
export const SPACING_MAX = 200;

function coordinate(element, axis) {
  return element[axis] || 0;
}

function size(element, axis) {
  return axis === "x" ? (element.width || 0) : (element.height || 0);
}

function alignmentAxis(mode) {
  return ["top", "bottom", "center-vertical"].includes(mode) ? "y" : "x";
}

function compareSpatially(axis) {
  const otherAxis = axis === "x" ? "y" : "x";
  return (a, b) => (
    coordinate(a, axis) - coordinate(b, axis)
    || coordinate(a, otherAxis) - coordinate(b, otherAxis)
    || String(a.id).localeCompare(String(b.id))
  );
}

function validSpacingOptions(options) {
  if (!options?.enabled) return true;
  return Number.isInteger(options.distance)
    && options.distance >= SPACING_MIN
    && options.distance <= SPACING_MAX
    && Number.isFinite(options.page?.baseWidth)
    && options.page.baseWidth > 0
    && Number.isFinite(options.page?.baseHeight)
    && options.page.baseHeight > 0;
}

function planAlignment(elements, ids, mode, options = {}) {
  if (!ALIGNMENT_MODES.has(mode) || !validSpacingOptions(options)) return null;
  const selectedIds = new Set(ids || []);
  const targets = (elements || []).filter((element) => selectedIds.has(element.id));
  if (targets.length < 2) return null;

  const axis = alignmentAxis(mode);
  const distributionAxis = axis === "x" ? "y" : "x";
  const positions = new Map();
  const setAxis = (element, value) => {
    const prior = positions.get(element) || {};
    positions.set(element, { ...prior, [axis]: value });
  };

  if (mode === "top") {
    const reference = Math.min(...targets.map((element) => coordinate(element, "y")));
    targets.forEach((element) => setAxis(element, reference));
  } else if (mode === "bottom") {
    const reference = Math.max(...targets.map((element) => coordinate(element, "y") + size(element, "y")));
    targets.forEach((element) => setAxis(element, reference - size(element, "y")));
  } else if (mode === "center-vertical") {
    const reference = targets.reduce((sum, element) => sum + coordinate(element, "y") + size(element, "y") / 2, 0) / targets.length;
    targets.forEach((element) => setAxis(element, Math.round(reference - size(element, "y") / 2)));
  } else if (mode === "left") {
    const reference = Math.min(...targets.map((element) => coordinate(element, "x")));
    targets.forEach((element) => setAxis(element, reference));
  } else if (mode === "right") {
    const reference = Math.max(...targets.map((element) => coordinate(element, "x") + size(element, "x")));
    targets.forEach((element) => setAxis(element, reference - size(element, "x")));
  } else if (mode === "center-horizontal") {
    const reference = targets.reduce((sum, element) => sum + coordinate(element, "x") + size(element, "x") / 2, 0) / targets.length;
    targets.forEach((element) => setAxis(element, Math.round(reference - size(element, "x") / 2)));
  }

  if (options.enabled) {
    const ordered = [...targets].sort(compareSpatially(distributionAxis));
    let next = coordinate(ordered[0], distributionAxis);
    ordered.forEach((element) => {
      const prior = positions.get(element);
      positions.set(element, { ...prior, [distributionAxis]: next });
      next += size(element, distributionAxis) + options.distance;
    });

    const canvasSize = distributionAxis === "x" ? options.page.baseWidth : options.page.baseHeight;
    if (ordered.some((element) => {
      const position = positions.get(element)[distributionAxis];
      return position < 0 || position + size(element, distributionAxis) > canvasSize;
    })) return null;
  }

  return positions;
}

export function canAlignElements(elements, ids, mode, options = {}) {
  return planAlignment(elements, ids, mode, options) !== null;
}

export function alignElements(elements, ids, mode, options = {}) {
  const positions = planAlignment(elements, ids, mode, options);
  if (!positions) return false;
  positions.forEach((position, element) => {
    Object.assign(element, position);
  });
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

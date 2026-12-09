export function isCompanionViewportEnabled(element) {
  return element?.companionViewport?.enabled === true;
}

export function setCompanionViewportEnabled(element, enabled) {
  if (enabled) {
    element.companionViewport = { enabled: true };
  } else {
    delete element.companionViewport;
  }
}

export function normalizeCompanionViewport(element) {
  return isCompanionViewportEnabled(element) ? { enabled: true } : undefined;
}

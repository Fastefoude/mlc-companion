"use strict";

function withRole(candidate, role, detection) {
  if (!candidate) return null;
  return {
    ...candidate,
    role,
    detected: true,
    confidence: "high",
    detection,
  };
}

function resolveWiredRoles(interfaces = []) {
  const physical = interfaces.filter(
    (item) => item && item.ifname && item.ifname !== "lo"
  );
  const usb = physical.filter((item) => item.bus === "usb");
  const platform = physical.filter(
    (item) =>
      item.bus !== "usb" &&
      (item.bus === "platform" || String(item.path || "").startsWith("platform-"))
  );

  if (usb.length > 1 || platform.length > 1) {
    return {
      mappingState: "ambiguous",
      controlLan: null,
      externalAccess: null,
      diagnostics: [
        {
          code: "WIRED_MAPPING_AMBIGUOUS",
          severity: "error",
          message: "Plusieurs interfaces correspondent au même rôle réseau",
        },
      ],
    };
  }

  const controlLan = withRole(platform[0], "controlLan", [
    "platform-ethernet",
    "non-usb",
  ]);
  const externalAccess = withRole(usb[0], "externalAccess", [
    "usb-ethernet",
    ...(usb[0]?.defaultRoute ? ["default-route"] : []),
  ]);

  const count = Number(Boolean(controlLan)) + Number(Boolean(externalAccess));
  return {
    mappingState: count === 2 ? "resolved" : count === 1 ? "partial" : "unavailable",
    controlLan,
    externalAccess,
    diagnostics: [],
  };
}

module.exports = { resolveWiredRoles };

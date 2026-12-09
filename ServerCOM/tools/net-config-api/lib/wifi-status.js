"use strict";

function enabledState(services) {
  const enabled = [services.hostapd, services.dnsmasq].map(
    (service) => service?.enabled
  );
  if (enabled.every((value) => value === true)) return "enabled";
  if (enabled.every((value) => value === false)) return "disabled";
  if (enabled.some((value) => typeof value !== "boolean")) return "unknown";
  return "inconsistent";
}

function calculateWifiStatus(input) {
  const diagnostics = [];
  const services = input.services || {};
  const runtime = input.runtime || {};
  const ownership = input.ownership || {};
  const desiredState = enabledState(services);
  const servicesFailed = [services.networkd, services.hostapd, services.dnsmasq].some(
    (service) => service?.failed
  );
  const servicesActive = [services.networkd, services.hostapd, services.dnsmasq].every(
    (service) => service?.active
  );
  const apAddressPresent = (runtime.addresses || []).includes(input.apAddress);
  // L'ownership de wlan0 n'est un défaut que si le Wi-Fi local doit être actif : sur une
  // image neuve (Wi-Fi désactivé à l'installation), wlan0 encore géré par NetworkManager
  // est l'état attendu et ne doit pas produire un diagnostic d'erreur.
  const wifiExpectedActive = input.configured === true || desiredState === "enabled";

  if (
    wifiExpectedActive &&
    (ownership.networkManagerManaged || !ownership.unmanagedRulePresent)
  ) {
    diagnostics.push({
      code: "WIFI_NETWORKMANAGER_OWNS_WLAN0",
      severity: "error",
      message: "wlan0 n'est pas correctement exclu de NetworkManager",
    });
  }
  if (servicesFailed) {
    diagnostics.push({
      code: "WIFI_SERVICE_FAILED",
      severity: "error",
      message: "Un service Wi-Fi local est en échec",
    });
  }
  if (servicesActive && !apAddressPresent) {
    diagnostics.push({
      code: "WIFI_AP_ADDRESS_MISSING",
      severity: "error",
      message: "L'adresse du point d'accès est absente de wlan0",
    });
  }
  if (
    desiredState === "inconsistent" ||
    (desiredState === "enabled" && services.networkd?.enabled !== true)
  ) {
    diagnostics.push({
      code: "WIFI_SERVICE_STATE_INCONSISTENT",
      severity: "error",
      message: "Les services Wi-Fi n'ont pas le même état d'activation",
    });
  }

  let state;
  if (diagnostics.length > 0) {
    state = "DEGRADED";
  } else if (
    input.configured &&
    servicesActive &&
    runtime.exists &&
    runtime.up &&
    apAddressPresent
  ) {
    state = "ON";
  } else if (
    desiredState === "disabled" &&
    !services.hostapd?.active &&
    !services.dnsmasq?.active
  ) {
    state = "OFF";
  } else {
    state = "CONFIGURED_INACTIVE";
  }

  return { state, desiredState, diagnostics, apAddressPresent };
}

module.exports = { calculateWifiStatus };

"use strict";

/**
 * Code d'enrôlement MLC — décodage côté Pi (ServerCOM).
 *
 * Format normatif, partagé avec MLC Centrale (`src/enrollment-code.mjs`) :
 *
 *     mlc1.<base64url(JSON {"v":1,"u":<url>,"t":<token>,"c":<pem>})>
 *
 * Le code contient le jeton d'invitation, l'origine HTTPS du Central et la CA
 * publique d'enrôlement : le bootstrap peut donc être écrit sans aucun premier
 * contact TLS non vérifié.
 *
 * Le jeton est un secret à usage unique : il ne doit jamais être journalisé,
 * renvoyé dans une erreur ni conservé en dehors du fichier 0600 de l'agent.
 */

const PREFIX = "mlc1.";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/;
const MAX_CODE_LENGTH = 8 * 1024;

function invalid() {
  const error = new Error("MLC_AGENT_ENROLLMENT_CODE_INVALID");
  error.code = "MLC_AGENT_ENROLLMENT_CODE_INVALID";
  return error;
}

function normalizeCentralUrl(value) {
  if (typeof value !== "string" || value.length === 0) throw invalid();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  if (url.protocol !== "https:"
    || url.hostname.length === 0
    || url.username !== ""
    || url.password !== ""
    || url.pathname !== "/"
    || url.search !== ""
    || url.hash !== "") {
    throw invalid();
  }
  return url.origin;
}

function parseEnrollmentCode(code) {
  if (typeof code !== "string" || !code.startsWith(PREFIX) || code.length > MAX_CODE_LENGTH) throw invalid();
  const encoded = code.slice(PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw invalid();
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || Object.keys(payload).sort().join(",") !== "c,t,u,v"
    || payload.v !== 1
    || typeof payload.t !== "string" || !TOKEN.test(payload.t)
    || typeof payload.c !== "string" || !CERTIFICATE.test(payload.c)) {
    throw invalid();
  }
  // Encodage canonique exigé : tout caractère ajouté ou toute variante de
  // représentation est refusé, y compris un suffixe ignoré par le décodeur.
  const normalizedUrl = normalizeCentralUrl(payload.u);
  const canonical = Buffer.from(JSON.stringify({
    v: 1,
    u: normalizedUrl,
    t: payload.t,
    c: payload.c,
  }), "utf8").toString("base64url");
  if (canonical !== encoded) throw invalid();
  return Object.freeze({
    centralBaseUrl: normalizedUrl,
    token: payload.t,
    caCertificatePem: payload.c,
  });
}
/** Forme exacte du fichier lu par src/bootstrap.mjs de l'agent. */
function toBootstrapDocument(code) {
  const parsed = parseEnrollmentCode(code);
  return Object.freeze({
    formatVersion: 1,
    token: parsed.token,
    central: Object.freeze({ baseUrl: parsed.centralBaseUrl }),
    enrollmentCa: Object.freeze({ certificatePem: parsed.caCertificatePem }),
  });
}

module.exports = { parseEnrollmentCode, toBootstrapDocument };

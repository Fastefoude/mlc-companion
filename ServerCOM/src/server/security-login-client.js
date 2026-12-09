"use strict";

const DEFAULT_LOGIN_URL = "http://127.0.0.1:3150/api/auth/login";

function createSecurityLoginClient({
  fetchFn = globalThis.fetch,
  loginUrl = process.env.MLC_SECURITY_AUTH_LOGIN_URL || DEFAULT_LOGIN_URL,
} = {}) {
  if (typeof fetchFn !== "function") throw new TypeError("fetchFn requis");

  return async function login(credentials, { clientIp } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (clientIp) headers["X-MLC-Client-IP"] = String(clientIp);
    const response = await fetchFn(loginUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(credentials),
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.json();
    const cookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
    return { status: response.status, body, cookies };
  };
}

module.exports = { DEFAULT_LOGIN_URL, createSecurityLoginClient };

"use strict";

const http = require("node:http");
const WebSocket = require("ws");

function findTarget(targets, requestPath) {
  return Object.entries(targets || {})
    .sort(([left], [right]) => right.length - left.length)
    .map(([prefix, target]) => ({ prefix, target }))
    .find(({ prefix }) => requestPath === prefix || requestPath.startsWith(`${prefix}/`));
}

function createToolProxy({ targets, authorize = null } = {}) {
  return async (req, res, next) => {
    if (authorize && !(await authorize(req))) {
      res.statusCode = 401;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: false, error: { code: "AUTH_REQUIRED" } }));
      return;
    }

    const requestUrl = new URL(req.url, "http://servercom.local");
    const match = findTarget(targets, requestUrl.pathname);
    if (!match) {
      return next?.();
    }

    const rewrittenPath = requestUrl.pathname.slice(match.prefix.length) || "/";
    const headers = { ...req.headers };
    const parsedJsonBody = req.body !== undefined;
    const serializedBody = parsedJsonBody ? Buffer.from(JSON.stringify(req.body)) : null;
    if (serializedBody) {
      headers["content-length"] = String(serializedBody.length);
      delete headers["transfer-encoding"];
    }
    const upstream = http.request(
      {
        host: match.target.host,
        port: match.target.port,
        method: req.method,
        path: `${rewrittenPath}${requestUrl.search}`,
        headers,
      },
      (upstreamResponse) => {
        res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
        upstreamResponse.pipe(res);
      }
    );
    upstream.once("error", () => {
      if (res.headersSent) return res.destroy();
      res.statusCode = 503;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: false, error: { code: "TOOL_UNAVAILABLE" } }));
    });
    if (serializedBody) {
      upstream.end(serializedBody);
    } else {
      req.pipe(upstream);
    }
  };
}

function attachToolWebSocketProxy(server, { path, target }) {
  const upgradeHandler = (request, socket, head) => {
    const requestUrl = new URL(request.url, "http://servercom.local");
    if (requestUrl.pathname !== path) return;

    const upstreamPath = target.path || "/";
    const upstream = new WebSocket(`ws://${target.host}:${target.port}${upstreamPath}${requestUrl.search}`, {
      headers: request.headers.cookie ? { cookie: request.headers.cookie } : undefined,
    });
    const bridge = new WebSocket.Server({ noServer: true });
    bridge.handleUpgrade(request, socket, head, (client) => {
      bridge.emit("connection", client, request);
      client.once("close", () => upstream.close());
      client.once("error", () => upstream.close());
      upstream.once("close", () => client.close());
      upstream.once("error", () => client.close(1011, "Upstream Server Log indisponible"));
      upstream.on("message", (message, isBinary) => {
        if (client.readyState === WebSocket.OPEN) client.send(message, { binary: isBinary });
      });
      client.on("message", (message, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(message, { binary: isBinary });
      });
    });
  };
  server.on("upgrade", upgradeHandler);
  return () => server.removeListener("upgrade", upgradeHandler);
}

module.exports = { attachToolWebSocketProxy, createToolProxy, findTarget };

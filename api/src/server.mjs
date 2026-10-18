// EDOPro web accounts API: sign-in with Google or Discord, and cloud decks.
//
// Runs next to the WebSocket proxy (../proxy) as its own service, behind the same Caddy:
// Caddy sends /api/auth/* and /api/decks* here and everything else to the proxy. The
// accounts database (SQLite) lives on this server's disk and only this service opens it.

import http from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAccounts } from "./accounts.mjs";
import { openDatabase } from "./db.mjs";
import { createOAuth } from "./oauth.mjs";

const DEFAULTS = {
  host: "127.0.0.1",
  port: 7001,
  allowedOrigins: [],
  trustProxy: false,
  // This API's own address as the browser sees it (e.g. "https://api.example.org"); the
  // providers send the browser back to <publicUrl>/api/auth/<provider>/callback.
  publicUrl: "",
  dbPath: "data/accounts.db",
  backupDir: null,
  // { google: { clientId, clientSecret }, discord: { clientId, clientSecret } }
  oauth: {},
};

export function loadConfig(path) {
  const file = resolve(path ?? process.env.API_CONFIG ?? "config.json");
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`Cannot read config ${file}: ${e.message}`);
  }
  cfg = { ...DEFAULTS, ...cfg };
  if (process.env.PORT) cfg.port = Number(process.env.PORT);
  return cfg;
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

/** Origin rules: exact origins, "*", or "*" as a wildcard (e.g. "http://localhost:*"). */
export function originMatcher(allowed) {
  const patterns = allowed.map((o) => new RegExp("^" + o.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
  return (origin) => allowed.includes("*") || (!!origin && patterns.some((re) => re.test(origin)));
}

/** Creates the HTTP server around an accounts API (createAccounts). */
export function createApiServer(cfg, accounts) {
  const originAllowed = originMatcher(cfg.allowedOrigins);

  function clientIp(req) {
    if (cfg.trustProxy) {
      const xf = req.headers["x-forwarded-for"];
      // The last entry is the one our own reverse proxy (Caddy) added; earlier entries
      // come from the client and can be forged, which would dodge per-IP rate limits.
      if (typeof xf === "string" && xf.length) return xf.split(",").pop().trim();
    }
    return req.socket.remoteAddress ?? "unknown";
  }

  function corsHeaders(req) {
    const origin = req.headers.origin;
    if (cfg.allowedOrigins.includes("*")) return { "Access-Control-Allow-Origin": "*" };
    if (origin && originAllowed(origin)) return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
    return {};
  }

  function send(req, res, status, body, headers = {}) {
    if (body === null) {
      res.writeHead(status, { "Cache-Control": "no-store", ...corsHeaders(req), ...headers });
      return res.end();
    }
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders(req),
      ...headers,
    });
    res.end(JSON.stringify(body));
  }

  const server = http.createServer(async (req, res) => {
    try {
      let url;
      try {
        url = new URL(req.url ?? "/", "http://x");
      } catch {
        return send(req, res, 400, { error: "Bad request" });
      }
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          ...corsHeaders(req),
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Max-Age": "600",
        });
        return res.end();
      }
      if (url.pathname === "/healthz" && req.method === "GET") return send(req, res, 200, { ok: true });
      if (!accounts.owns(url.pathname)) return send(req, res, 404, { error: "Not found" });
      return await accounts.handle(req, res, url, { ip: clientIp(req), send: (status, body, headers) => send(req, res, status, body, headers) });
    } catch (e) {
      // Never let one bad request take the process down.
      log("request error:", e?.code ?? e?.name ?? "error", e?.message);
      if (!res.headersSent) send(req, res, 500, { error: "Internal error" });
      else res.destroy();
    }
  });
  // Bound slow uploads (Node's default is 5 minutes).
  server.requestTimeout = 30_000;
  server.headersTimeout = 20_000;
  return server;
}

/** Everything the service needs from a config: database, sign-in providers, accounts API. */
export async function createApi(cfg, { fetch, now } = {}) {
  const db = await openDatabase(cfg.dbPath === ":memory:" ? ":memory:" : resolve(cfg.dbPath));
  const oauth = createOAuth({ publicUrl: cfg.publicUrl, ...cfg.oauth }, { fetch, now });
  const originAllowed = originMatcher(cfg.allowedOrigins);
  const accounts = createAccounts(db, { oauth, returnAllowed: (u) => originAllowed(u.origin), now, limits: cfg.limits });
  return { db, oauth, accounts, server: createApiServer(cfg, accounts) };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const cfg = loadConfig(process.argv[2]);
  const { server, oauth } = await createApi(cfg);
  // Startup failures (port in use, ...) stop the process so systemd reports them.
  server.on("error", (e) => {
    log("server error:", e?.code ?? e?.message);
    process.exit(1);
  });
  server.listen(cfg.port, cfg.host, () => {
    log(`EDOPro accounts API listening on ${cfg.host}:${cfg.port}; sign-in with: ${oauth.enabled.join(", ") || "nothing (no providers configured)"}`);
    process.on("unhandledRejection", (e) => log("unhandled rejection:", e?.code ?? e?.name ?? "error", e?.message));
    process.on("uncaughtException", (e) => log("uncaught exception:", e?.code ?? e?.name ?? "error", e?.message, e?.stack));
  });
}

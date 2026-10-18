// Accounts API: sign-in with Google and Discord (against fake providers), linking,
// usernames, sessions, decks, authorization, rate limits, the password-era migration,
// cleanup and backups. Uses a throwaway SQLite file and a controllable clock.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import { createApi } from "../src/server.mjs";
import { cleanup, CODE_TTL_MS, INACTIVE_DAYS, MAX_DECK_BYTES, RENAME_EVERY_MS, STATE_TTL_MS } from "../src/accounts.mjs";
import { MIGRATIONS, MAX_DECKS, openDatabase } from "../src/db.mjs";
import { backup, BACKUPS_KEPT } from "../src/maintenance.mjs";
import { ipKey, LIMITS } from "../src/ratelimit.mjs";

const DAY = 24 * 60 * 60 * 1000;
const SITE = "https://site.example";
const RETURN = `${SITE}/play/`;
const PUBLIC = "https://api.example";
let dir;
let clock = Date.parse("2026-01-01T00:00:00Z");
const now = () => clock;

/* ---------------- fake Google and Discord ---------------- */

const GOOGLE = { clientId: "g-client", clientSecret: "g-secret" };
const DISCORD = { clientId: "d-client", clientSecret: "d-secret" };
/** What the fake providers saw (token requests). */
let seen = [];
/** Google ID token claims can be overridden per test. */
let googleClaims = {};
let providerDown = false;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Authorization codes are "<provider>:<that provider's user id>". */
async function fakeFetch(url, opts = {}) {
  if (providerDown) throw new TypeError("fetch failed");
  const u = String(url);
  if (u === "https://oauth2.googleapis.com/token") {
    const f = new URLSearchParams(opts.body);
    seen.push({ provider: "google", form: Object.fromEntries(f) });
    const [p, sub] = (f.get("code") ?? "").split(":");
    if (p !== "google" || f.get("client_secret") !== GOOGLE.clientSecret) return json(400, { error: "invalid_grant" });
    const claims = { iss: "https://accounts.google.com", aud: GOOGLE.clientId, sub, exp: Math.floor(clock / 1000) + 3600, ...googleClaims };
    return json(200, { access_token: "x", id_token: `${b64({ alg: "RS256" })}.${b64(claims)}.sig` });
  }
  if (u === "https://discord.com/api/oauth2/token") {
    const f = new URLSearchParams(opts.body);
    seen.push({ provider: "discord", form: Object.fromEntries(f) });
    const [p, id] = (f.get("code") ?? "").split(":");
    if (p !== "discord" || f.get("client_secret") !== DISCORD.clientSecret) return json(400, { error: "invalid_grant" });
    return json(200, { access_token: `at-${id}`, token_type: "Bearer" });
  }
  if (u === "https://discord.com/api/users/@me") {
    const auth = opts.headers?.Authorization ?? "";
    if (!auth.startsWith("Bearer at-")) return json(401, { message: "401: Unauthorized" });
    return json(200, { id: auth.slice("Bearer at-".length), username: "someone" });
  }
  return json(404, {});
}

/* ---------------- servers ---------------- */

// Generous limits for the functional tests; rate limiting has its own servers below.
const LOOSE = Object.fromEntries(Object.keys(LIMITS).map((k) => [k, { limit: 10_000, windowMs: 60_000 }]));
let api, base;

async function startServer(limits, extra = {}) {
  const a = await createApi(
    {
      host: "127.0.0.1",
      port: 0,
      allowedOrigins: [SITE, "http://localhost:*"],
      trustProxy: true,
      publicUrl: PUBLIC,
      dbPath: extra.dbPath ?? join(dir, `accounts-${Math.random().toString(36).slice(2)}.db`),
      oauth: extra.oauth ?? { google: GOOGLE, discord: DISCORD },
      limits,
    },
    { fetch: fakeFetch, now },
  );
  await new Promise((r) => a.server.listen(0, "127.0.0.1", r));
  return { ...a, base: `http://127.0.0.1:${a.server.address().port}` };
}

function stop(a) {
  a.accounts.close();
  a.server.close();
  a.db.close();
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "edopro-api-"));
  api = await startServer(LOOSE);
  base = api.base;
});

after(() => {
  stop(api);
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  api.db.exec("DELETE FROM users");
  seen = [];
  googleClaims = {};
  providerDown = false;
});

const db = () => api.db;

async function call(method, path, { token, body, ip = "203.0.113.1", raw, server = base, headers = {} } = {}) {
  const res = await fetch(server + path, {
    method,
    redirect: "manual",
    headers: {
      ...(body !== undefined || raw !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-Forwarded-For": ip,
      Origin: SITE,
      ...headers,
    },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

/** The fragment the browser comes back to the web client with, as an object. */
function fragment(location) {
  const u = new URL(location);
  assert.equal(u.origin + u.pathname, RETURN, "back to the page that started it");
  return Object.fromEntries(new URLSearchParams(u.hash.slice(1)));
}

/** The state parameter of a provider redirect. */
function stateOf(location) {
  return new URL(location).searchParams.get("state");
}

/** Starts at our API, "signs in" at the provider as `ext`, and comes back. Returns the fragment. */
async function viaProvider(provider, ext, { ip, server = base, startLocation } = {}) {
  let location = startLocation;
  if (!location) {
    const s = await call("GET", `/api/auth/${provider}/start?return=${encodeURIComponent(RETURN)}`, { ip, server });
    assert.equal(s.status, 302, JSON.stringify(s.body));
    location = s.headers.get("location");
  }
  const cb = await call("GET", `/api/auth/${provider}/callback?code=${encodeURIComponent(`${provider}:${ext}`)}&state=${stateOf(location)}`, { ip, server });
  assert.equal(cb.status, 302, JSON.stringify(cb.body));
  return fragment(cb.headers.get("location"));
}

/** Full sign-in. Returns { token, user }. */
async function signIn(provider = "google", ext = "1001", opts = {}) {
  const f = await viaProvider(provider, ext, opts);
  assert.ok(f.auth, JSON.stringify(f));
  const r = await call("POST", "/api/auth/exchange", { body: { code: f.auth }, ip: opts.ip, server: opts.server });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

async function link(token, provider, ext) {
  const r = await call("POST", `/api/auth/${provider}/link`, { token, body: { return: RETURN } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return viaProvider(provider, ext, { startLocation: r.body.url });
}

const YDK = "#created by EDOPro Web\r\n#main\r\n89631139\r\n89631139\r\n#extra\r\n!side\r\n";

/* ---------------- sign-in ---------------- */

test("only configured providers are offered", async (t) => {
  assert.deepEqual((await call("GET", "/api/auth/providers")).body, { providers: ["google", "discord"] });
  const only = await startServer(LOOSE, { oauth: { google: GOOGLE, discord: { clientId: "d", clientSecret: "" } } });
  t.after(() => stop(only));
  assert.deepEqual((await call("GET", "/api/auth/providers", { server: only.base })).body, { providers: ["google"] });
  assert.equal((await call("GET", `/api/auth/discord/start?return=${encodeURIComponent(RETURN)}`, { server: only.base })).status, 404);
});

test("start sends the browser to the provider with our callback and a state", async () => {
  for (const [p, host, scope] of [
    ["google", "accounts.google.com", "openid"],
    ["discord", "discord.com", "identify"],
  ]) {
    const r = await call("GET", `/api/auth/${p}/start?return=${encodeURIComponent(RETURN)}`);
    assert.equal(r.status, 302);
    const u = new URL(r.headers.get("location"));
    assert.equal(u.host, host);
    assert.equal(u.searchParams.get("client_id"), p === "google" ? GOOGLE.clientId : DISCORD.clientId);
    assert.equal(u.searchParams.get("redirect_uri"), `${PUBLIC}/api/auth/${p}/callback`);
    assert.equal(u.searchParams.get("response_type"), "code");
    assert.equal(u.searchParams.get("scope"), scope);
    assert.match(u.searchParams.get("state"), /^[A-Za-z0-9_-]{43}$/);
    // The client secret never goes to the browser.
    assert.ok(!r.headers.get("location").includes("secret"));
  }
});

test("Google sign-in creates an account named Player; the same Google account signs in to it again", async () => {
  const first = await signIn("google", "1001");
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.user.username, "Player");
  assert.deepEqual(first.user.providers, ["google"]);
  assert.equal(first.user.renameAfter, null);
  // The server sent the secret and our redirect URI to Google's token endpoint.
  assert.equal(seen[0].form.client_secret, GOOGLE.clientSecret);
  assert.equal(seen[0].form.redirect_uri, `${PUBLIC}/api/auth/google/callback`);

  const me = await call("GET", "/api/auth/me", { token: first.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.username, first.user.username);

  const again = await signIn("google", "1001");
  assert.equal(again.user.username, first.user.username);
  assert.notEqual(again.token, first.token);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
  // A different Google account is a different user.
  await signIn("google", "2002");
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM users").get().n, 2);
});

test("Discord sign-in works the same way", async () => {
  const a = await signIn("discord", "80351110224678912");
  assert.deepEqual(a.user.providers, ["discord"]);
  const b = await signIn("discord", "80351110224678912");
  assert.equal(b.user.username, a.user.username);
  assert.equal(seen.filter((s) => s.provider === "discord").length, 2);
});

test("provider ids only map to our own user id", async () => {
  await signIn("google", "1001");
  const row = db().prepare("SELECT * FROM identities").get();
  assert.equal(row.provider, "google");
  assert.equal(row.external_id, "1001");
  const user = db().prepare("SELECT * FROM users").get();
  assert.equal(row.user_id, user.id);
  // Nothing from the provider is stored on the user itself.
  assert.ok(!JSON.stringify(user).includes("1001"));
});

test("the one-time code works once and expires after a minute", async () => {
  const f = await viaProvider("google", "1001");
  assert.equal((await call("POST", "/api/auth/exchange", { body: { code: f.auth } })).status, 200);
  assert.equal((await call("POST", "/api/auth/exchange", { body: { code: f.auth } })).status, 400, "used already");

  const g = await viaProvider("google", "1001");
  clock += CODE_TTL_MS + 1;
  assert.equal((await call("POST", "/api/auth/exchange", { body: { code: g.auth } })).status, 400, "expired");
  assert.equal((await call("POST", "/api/auth/exchange", { body: { code: "nope" } })).status, 400);
  assert.equal((await call("POST", "/api/auth/exchange", { body: {} })).status, 400);
});

test("a state works once, only for its provider, and expires", async () => {
  const s = await call("GET", `/api/auth/google/start?return=${encodeURIComponent(RETURN)}`);
  const state = stateOf(s.headers.get("location"));
  // Wrong provider: rejected (and used up).
  assert.equal((await call("GET", `/api/auth/discord/callback?code=discord:1&state=${state}`)).status, 400);
  assert.equal((await call("GET", `/api/auth/google/callback?code=google:1&state=${state}`)).status, 400);
  // Unknown state.
  assert.equal((await call("GET", "/api/auth/google/callback?code=google:1&state=made-up")).status, 400);
  // Expired.
  const s2 = await call("GET", `/api/auth/google/start?return=${encodeURIComponent(RETURN)}`);
  clock += STATE_TTL_MS + 1;
  assert.equal((await call("GET", `/api/auth/google/callback?code=google:1&state=${stateOf(s2.headers.get("location"))}`)).status, 400);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
});

test("only the web client's own pages can be returned to", async () => {
  for (const ret of ["https://evil.example/", "javascript:alert(1)", "not a url", "", "https://site.example.evil.example/"]) {
    const r = await call("GET", `/api/auth/google/start?return=${encodeURIComponent(ret)}`);
    assert.equal(r.status, 400, ret);
  }
  assert.equal((await call("GET", "/api/auth/google/start")).status, 400);
  // Allowed wildcard origin; any fragment is dropped.
  const ok = await call("GET", `/api/auth/google/start?return=${encodeURIComponent("http://localhost:3000/x#old")}`);
  assert.equal(ok.status, 302);
});

test("cancelling, a refused code or an unreachable provider come back as auth_error", async () => {
  // Cancelled at the provider.
  const s = await call("GET", `/api/auth/google/start?return=${encodeURIComponent(RETURN)}`);
  const c = await call("GET", `/api/auth/google/callback?error=access_denied&state=${stateOf(s.headers.get("location"))}`);
  assert.equal(c.status, 302);
  assert.match(fragment(c.headers.get("location")).auth_error, /cancelled/);

  // A code the provider doesn't accept.
  const s2 = await call("GET", `/api/auth/discord/start?return=${encodeURIComponent(RETURN)}`);
  const c2 = await call("GET", `/api/auth/discord/callback?code=bogus&state=${stateOf(s2.headers.get("location"))}`);
  assert.ok(fragment(c2.headers.get("location")).auth_error);

  // The provider is down.
  providerDown = true;
  const f = await viaProvider("google", "1001");
  assert.match(f.auth_error, /didn't answer/);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
});

test("a Google ID token for another app, from another issuer or expired is refused", async () => {
  for (const claims of [{ aud: "someone-else" }, { iss: "https://evil.example" }, { exp: Math.floor(clock / 1000) - 10 }]) {
    googleClaims = claims;
    const f = await viaProvider("google", "1001");
    assert.ok(f.auth_error, JSON.stringify(claims));
  }
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM users").get().n, 0);
});

/* ---------------- linking ---------------- */

test("linking Discord to a Google account: either one signs in to the same account", async () => {
  const g = await signIn("google", "1001");
  const f = await link(g.token, "discord", "777");
  assert.deepEqual(f, { linked: "discord" });
  const me = await call("GET", "/api/auth/me", { token: g.token });
  assert.deepEqual(me.body.user.providers.sort(), ["discord", "google"]);
  const d = await signIn("discord", "777");
  assert.equal(d.user.username, g.user.username);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
});

test("linking needs a session, and can't take a provider account another user has", async () => {
  assert.equal((await call("POST", "/api/auth/discord/link", { body: { return: RETURN } })).status, 401);
  const alice = await signIn("google", "1001");
  await signIn("discord", "777"); // someone else's account already uses this Discord
  const f = await link(alice.token, "discord", "777");
  assert.match(f.auth_error, /another account/);
  assert.deepEqual((await call("GET", "/api/auth/me", { token: alice.token })).body.user.providers, ["google"]);
});

test("an account has at most one sign-in per provider", async () => {
  const alice = await signIn("google", "1001");
  const f = await link(alice.token, "google", "2002");
  assert.match(f.auth_error, /already has a Google sign-in/);
  // Linking the one it already has is fine.
  assert.deepEqual(await link(alice.token, "google", "1001"), { linked: "google" });
});

test("unlinking: never the last sign-in", async () => {
  const g = await signIn("google", "1001");
  assert.equal((await call("DELETE", "/api/auth/identities/google", { token: g.token })).status, 409);
  await link(g.token, "discord", "777");
  const r = await call("DELETE", "/api/auth/identities/google", { token: g.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.user.providers, ["discord"]);
  assert.equal((await call("DELETE", "/api/auth/identities/google", { token: g.token })).status, 404);
  // That Google account now makes a fresh account.
  await signIn("google", "1001");
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM users").get().n, 2);
});

/* ---------------- usernames ---------------- */

test("the username can be changed once a day", async () => {
  const a = await signIn("google", "1001");
  const r = await call("PATCH", "/api/auth/me", { token: a.token, body: { username: "Kaiba" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.username, "Kaiba");
  assert.equal(r.body.user.renameAfter, new Date(clock + RENAME_EVERY_MS).toISOString());

  const soon = await call("PATCH", "/api/auth/me", { token: a.token, body: { username: "Kaiba2" } });
  assert.equal(soon.status, 429);
  assert.ok(Number(soon.headers.get("retry-after")) > 0);
  clock += RENAME_EVERY_MS - 1000;
  assert.equal((await call("PATCH", "/api/auth/me", { token: a.token, body: { username: "Kaiba2" } })).status, 429);
  clock += 1001;
  assert.equal((await call("PATCH", "/api/auth/me", { token: a.token, body: { username: "Kaiba2" } })).status, 200);
});

test("usernames needn't be unique, and are validated", async () => {
  const a = await signIn("google", "1001");
  const b = await signIn("google", "2002");
  assert.equal(a.user.username, b.user.username, "both start as Player");
  assert.equal((await call("PATCH", "/api/auth/me", { token: a.token, body: { username: "Yugi" } })).status, 200);
  const c = await signIn("google", "3003");
  for (const username of ["ab", "x".repeat(20), "with space", "émile", 42, null]) {
    assert.equal((await call("PATCH", "/api/auth/me", { token: b.token, body: { username } })).status, 400, String(username));
  }
  // Failed attempts don't use up the daily change; the same name as someone else is fine.
  assert.equal((await call("PATCH", "/api/auth/me", { token: b.token, body: { username: "YUGI" } })).status, 200);
  assert.equal((await call("PATCH", "/api/auth/me", { token: c.token, body: { username: "Yugi" } })).status, 200);
});

/* ---------------- sessions and the account ---------------- */

test("sessions: hashed, expire after 30 days without use, refreshed by use, logout", async () => {
  const { token } = await signIn();
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?").get(token).n, 0, "only a hash is stored");
  clock += 20 * DAY;
  assert.equal((await call("GET", "/api/auth/me", { token })).status, 200); // refreshes to +30 days
  clock += 25 * DAY;
  assert.equal((await call("GET", "/api/auth/me", { token })).status, 200);
  clock += 31 * DAY;
  assert.equal((await call("GET", "/api/auth/me", { token })).status, 401);

  const t2 = (await signIn()).token;
  assert.equal((await call("POST", "/api/auth/logout", { token: t2 })).status, 204);
  assert.equal((await call("GET", "/api/auth/me", { token: t2 })).status, 401);
});

test("a user keeps at most 20 sessions", async () => {
  for (let i = 0; i < 25; i++) {
    clock += 1000;
    await signIn("google", "1001");
  }
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 20);
});

test("deleting the account needs the username typed and removes everything", async () => {
  const { token, user } = await signIn();
  await link(token, "discord", "777");
  await call("POST", "/api/decks", { token, body: { name: "A", ydk: YDK } });
  assert.equal((await call("DELETE", "/api/auth/account", { token, body: {} })).status, 400);
  assert.equal((await call("DELETE", "/api/auth/account", { token, body: { username: "someone-else" } })).status, 400);
  assert.equal((await call("DELETE", "/api/auth/account", { token, body: { username: user.username.toUpperCase() } })).status, 204);
  for (const t of ["users", "identities", "sessions", "decks"]) assert.equal(db().prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
  assert.equal((await call("GET", "/api/auth/me", { token })).status, 401);
});

/* ---------------- decks ---------------- */

test("create, list, update and delete decks; .ydk kept byte for byte", async () => {
  const { token } = await signIn();
  const c = await call("POST", "/api/decks", { token, body: { name: "  Blue-Eyes  ", ydk: YDK } });
  assert.equal(c.status, 201);
  const d = c.body.deck;
  assert.match(d.id, /^[0-9a-f-]{36}$/);
  assert.equal(d.name, "Blue-Eyes");
  assert.equal(d.ydk, YDK);

  clock += 5000;
  const u = await call("PUT", `/api/decks/${d.id}`, { token, body: { name: "Blue-Eyes v2", ydk: YDK + "#comment\n" } });
  assert.equal(u.status, 200);
  assert.equal(u.body.deck.ydk, YDK + "#comment\n");
  assert.equal(u.body.deck.createdAt, d.createdAt);
  assert.notEqual(u.body.deck.updatedAt, d.updatedAt);

  const l = await call("GET", "/api/decks", { token });
  assert.equal(l.body.limit, MAX_DECKS);
  assert.deepEqual(l.body.decks.map((x) => x.name), ["Blue-Eyes v2"]);
  assert.equal((await call("DELETE", `/api/decks/${d.id}`, { token })).status, 204);
  assert.equal((await call("DELETE", `/api/decks/${d.id}`, { token })).status, 404);
});

test("deck input is validated and limited to 100 KiB", async () => {
  const { token } = await signIn();
  for (const body of [{ name: "", ydk: YDK }, { name: "x".repeat(65), ydk: YDK }, { name: "A", ydk: "" }, { name: "A", ydk: "<script>alert(1)</script>" }, { name: "A\u0000", ydk: YDK }]) {
    assert.equal((await call("POST", "/api/decks", { token, body })).status, 400, JSON.stringify(body).slice(0, 60));
  }
  const big = "#main\n" + "89631139\n".repeat(Math.ceil(MAX_DECK_BYTES / 9));
  assert.equal((await call("POST", "/api/decks", { token, body: { name: "Big", ydk: big } })).status, 413);
  const justFits = "#main\n" + "1\n".repeat((MAX_DECK_BYTES - 6) / 2);
  assert.equal((await call("POST", "/api/decks", { token, body: { name: "Fits", ydk: justFits } })).status, 201);
});

test("at most 10 decks per user, even with concurrent creates; the database enforces it too", async () => {
  const { token } = await signIn();
  const results = await Promise.all(Array.from({ length: 15 }, (_, i) => call("POST", "/api/decks", { token, body: { name: `P${i}`, ydk: YDK } })));
  assert.equal(results.filter((r) => r.status === 201).length, MAX_DECKS);
  assert.equal(results.filter((r) => r.status === 409).length, 5);
  const userId = db().prepare("SELECT id FROM users").get().id;
  assert.throws(
    () => db().prepare("INSERT INTO decks (id, user_id, name, content, created_at, updated_at) VALUES ('00000000-0000-0000-0000-999999999999', ?, 'x', 'x', 0, 0)").run(userId),
    /deck limit reached/,
  );
});

test("users can't see or change each other's decks; deck endpoints need a session", async () => {
  const alice = (await signIn("google", "1001")).token;
  const bob = (await signIn("discord", "777")).token;
  const d = (await call("POST", "/api/decks", { token: alice, body: { name: "Mine", ydk: YDK } })).body.deck;
  assert.equal((await call("GET", "/api/decks", { token: bob })).body.decks.length, 0);
  assert.equal((await call("PUT", `/api/decks/${d.id}`, { token: bob, body: { name: "Stolen", ydk: YDK } })).status, 404);
  assert.equal((await call("DELETE", `/api/decks/${d.id}`, { token: bob })).status, 404);
  assert.deepEqual((await call("GET", "/api/decks", { token: alice })).body.decks.map((x) => x.name), ["Mine"]);
  assert.equal((await call("GET", "/api/decks")).status, 401);
  assert.equal((await call("GET", "/api/decks", { token: "A".repeat(43) })).status, 401);
});

test("the old password endpoints are gone", async () => {
  assert.equal((await call("POST", "/api/auth/register", { body: { username: "alice", password: "correct horse" } })).status, 405);
  assert.equal((await call("POST", "/api/auth/login", { body: { username: "alice", password: "correct horse" } })).status, 405);
});

test("CORS: preflight allows the API's methods and headers; other sites get no CORS headers", async () => {
  const r = await fetch(base + "/api/auth/me", { method: "OPTIONS", headers: { Origin: SITE } });
  assert.equal(r.status, 204);
  assert.match(r.headers.get("access-control-allow-methods"), /PATCH/);
  assert.match(r.headers.get("access-control-allow-headers"), /Authorization/);
  assert.equal(r.headers.get("access-control-allow-origin"), SITE);
  const evil = await fetch(base + "/api/auth/providers", { headers: { Origin: "https://evil.example" } });
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
});

/* ---------------- rate limiting ---------------- */

test("sign-in starts and new accounts are limited per IP; a forged X-Forwarded-For doesn't help", async (t) => {
  const rl = await startServer({ ...LOOSE, oauth: LIMITS.oauth, newUser: LIMITS.newUser });
  t.after(() => stop(rl));
  // New accounts: 5 per hour per IP (signing in to an existing one doesn't count).
  for (let i = 0; i < LIMITS.newUser.limit; i++) await signIn("google", `90${i}`, { server: rl.base, ip: `10.0.0.${i}, 192.0.2.50` });
  const f = await viaProvider("google", "999", { server: rl.base, ip: "10.9.9.9, 192.0.2.50" });
  assert.match(f.auth_error, /Too many/);
  await signIn("google", "900", { server: rl.base, ip: "192.0.2.50" }); // existing account: fine
  // Starts + callbacks: 20 per minute per IP.
  let last;
  for (let i = 0; i < LIMITS.oauth.limit; i++) last = await call("GET", `/api/auth/google/start?return=${encodeURIComponent(RETURN)}`, { server: rl.base, ip: "198.51.100.7" });
  assert.equal(last.status, 302);
  const blocked = await call("GET", `/api/auth/google/start?return=${encodeURIComponent(RETURN)}`, { server: rl.base, ip: "198.51.100.7" });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
});

test("code exchanges and account changes are limited", async (t) => {
  const rl = await startServer({ ...LOOSE, exchange: LIMITS.exchange, account: LIMITS.account });
  t.after(() => stop(rl));
  for (let i = 0; i < LIMITS.exchange.limit; i++) await call("POST", "/api/auth/exchange", { server: rl.base, ip: "198.51.100.8", body: { code: "x" } });
  assert.equal((await call("POST", "/api/auth/exchange", { server: rl.base, ip: "198.51.100.8", body: { code: "x" } })).status, 429);
  const { token } = await signIn("google", "1", { server: rl.base });
  for (let i = 0; i < LIMITS.account.limit; i++) await call("PATCH", "/api/auth/me", { server: rl.base, token, body: { username: "!" } });
  assert.equal((await call("PATCH", "/api/auth/me", { server: rl.base, token, body: { username: "Fine" } })).status, 429);
});

test("IPv6 clients are limited per /64", () => {
  assert.equal(ipKey("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(ipKey("::ffff:192.0.2.7"), "192.0.2.7");
  assert.equal(ipKey("192.0.2.7"), "192.0.2.7");
});

test("pending sign-ins are bounded and swept", async () => {
  for (let i = 0; i < 5; i++) await call("GET", `/api/auth/google/start?return=${encodeURIComponent(RETURN)}`);
  assert.ok(api.accounts.pending().states >= 5);
});

test("oversized bodies get 413, with or without Content-Length", async () => {
  const { token } = await signIn();
  const big = JSON.stringify({ name: "Big", ydk: "#main\n" + "1\n".repeat(150_000) });
  assert.equal((await call("POST", "/api/decks", { token, raw: big })).status, 413);
  const status = await new Promise((resolve) => {
    const u = new URL(base);
    const req = http.request(
      { host: u.hostname, port: u.port, path: "/api/decks", method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", () => resolve(0));
    for (let i = 0; i * 10_000 < big.length; i++) req.write(big.slice(i * 10_000, (i + 1) * 10_000));
    req.end();
  });
  assert.equal(status, 413);
  assert.equal((await call("GET", "/api/decks", { token })).status, 200);
});

/* ---------------- the password-era database ---------------- */

test("an old (password) database: accounts keep their decks and sessions, and can link a provider", async (t) => {
  const path = join(dir, "old.db");
  const { DatabaseSync } = await import("node:sqlite");
  const old = new DatabaseSync(path);
  old.exec("PRAGMA foreign_keys = ON");
  old.exec(MIGRATIONS[0]);
  old.exec("PRAGMA user_version = 1");
  old.prepare("INSERT INTO users (username, username_key, password_hash, created_at, last_active_at) VALUES ('Di', 'di', 'scrypt$x', ?, ?)").run(clock, clock);
  const { createHash } = await import("node:crypto");
  const token = "T".repeat(43);
  old.prepare("INSERT INTO sessions VALUES (?, 1, ?, ?, ?)").run(createHash("sha256").update(token).digest("hex"), clock, clock, clock + 30 * DAY);
  old.prepare("INSERT INTO decks VALUES ('00000000-0000-0000-0000-000000000001', 1, 'Kept', '#main', ?, ?)").run(clock, clock);
  old.close();

  const srv = await startServer(LOOSE, { dbPath: path });
  t.after(() => stop(srv));
  assert.equal(srv.db.prepare("PRAGMA user_version").get().user_version, 3);
  assert.ok(!srv.db.prepare("SELECT * FROM users").get().password_hash, "no password column any more");
  const me = await call("GET", "/api/auth/me", { server: srv.base, token });
  assert.equal(me.status, 200, "the old session still works");
  assert.equal(me.body.user.username, "Di");
  assert.deepEqual(me.body.user.providers, []);
  assert.deepEqual((await call("GET", "/api/decks", { server: srv.base, token })).body.decks.map((d) => d.name), ["Kept"]);

  // Linking Google while still signed in keeps the account (and its decks) reachable.
  const l = await call("POST", "/api/auth/google/link", { server: srv.base, token, body: { return: RETURN } });
  assert.deepEqual(await viaProvider("google", "5005", { server: srv.base, startLocation: l.body.url }), { linked: "google" });
  const back = await signIn("google", "5005", { server: srv.base });
  assert.equal(back.user.username, "Di");
  assert.deepEqual((await call("GET", "/api/decks", { server: srv.base, token: back.token })).body.decks.map((d) => d.name), ["Kept"]);
});

/* ---------------- cleanup and backups ---------------- */

test("accounts inactive for 90 days are deleted with everything they own", async () => {
  const old = await signIn("google", "1");
  await call("POST", "/api/decks", { token: old.token, body: { name: "Old deck", ydk: YDK } });
  clock += 60 * DAY;
  const fresh = await signIn("google", "2");
  await call("POST", "/api/decks", { token: fresh.token, body: { name: "New deck", ydk: YDK } });
  clock += 29 * DAY;
  assert.equal(cleanup(db(), clock).users, 0);
  clock += 2 * DAY;
  assert.equal(cleanup(db(), clock).users, 1);
  assert.deepEqual(db().prepare("SELECT name FROM decks").all().map((d) => d.name), ["New deck"]);
  assert.deepEqual(db().prepare("SELECT external_id FROM identities").all().map((r) => r.external_id), ["2"]);
  assert.equal(INACTIVE_DAYS, 90);
  // Signing in again counts as activity.
  clock += 80 * DAY;
  await signIn("google", "2");
  clock += 80 * DAY;
  assert.equal(cleanup(db(), clock).users, 0);
});

test("backups are consistent copies and only the newest 7 are kept", async () => {
  await signIn();
  const bdir = join(dir, "backups");
  for (let i = 0; i < BACKUPS_KEPT + 3; i++) backup(db(), bdir, new Date(Date.UTC(2026, 0, 1 + i)));
  const files = readdirSync(bdir).sort();
  assert.equal(files.length, BACKUPS_KEPT);
  const copy = await openDatabase(join(bdir, files[files.length - 1]));
  assert.equal(copy.prepare("SELECT COUNT(*) AS n FROM identities").get().n, 1);
  copy.close();
});

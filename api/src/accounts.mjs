// Accounts and cloud decks: sign-in with Google or Discord, sessions, usernames and up to
// MAX_DECKS .ydk decks per user, stored in SQLite (see db.mjs).
//
// Sign-in: the browser goes to /api/auth/<provider>/start, the provider sends it back to
// /api/auth/<provider>/callback, and this server asks the provider who it is (oauth.mjs).
// That provider id is only used to find our own user (table "identities"); everything else
// works with our user id. An account can have both a Google and a Discord sign-in.
// The browser then returns to the web client with a one-time code in the URL fragment,
// which the client trades for a session (POST /api/auth/exchange). So the session token
// itself never appears in a URL.
//
// Sessions are bearer tokens (the web client lives on another site than this API, and
// browsers block cross-site cookies). Only a SHA-256 hash of each token is stored.
// Every query is a prepared statement.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { MAX_DECKS, transaction } from "./db.mjs";
import { OAuthError, PROVIDER_IDS } from "./oauth.mjs";
import { ipKey, LIMITS, RateLimiter } from "./ratelimit.mjs";

export const SESSION_DAYS = 30;
export const MAX_SESSIONS_PER_USER = 20;
export const INACTIVE_DAYS = 90;
export const MAX_DECK_BYTES = 100 * 1024;
/** A username can be changed once per this long. */
export const RENAME_EVERY_MS = 24 * 60 * 60 * 1000;
/** How long a sign-in may take at the provider, and how long its one-time code lasts. */
export const STATE_TTL_MS = 10 * 60 * 1000;
export const CODE_TTL_MS = 60 * 1000;
/** At most this many sign-ins in progress (and unused codes); the oldest go first. */
const MAX_PENDING = 10_000;
const MAX_SMALL_BODY = 4 * 1024;
const MAX_DECK_BODY = MAX_DECK_BYTES * 2 + 4 * 1024; // JSON escaping can double the size
const DAY = 24 * 60 * 60 * 1000;
/** Activity / session refresh is written at most this often per user / session. */
const TOUCH_EVERY = 60 * 60 * 1000;

// The username is also the duelist name, and EDOPro names are at most 19 characters.
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,19}$/;
const DECK_LINE_RE = /^(?:\s*|[#!].*|\d{1,10}\s*)$/;
const PROVIDER_NAMES = { google: "Google", discord: "Discord" };

// New accounts are called this until their owner picks a name (names needn't be unique).
export const DEFAULT_USERNAME = "Player";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const token32 = () => randomBytes(32).toString("base64url");

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

/** Reads a JSON body of at most `max` bytes. */
function readJson(req, max) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers["content-type"] ?? "");
    if (!type.toLowerCase().startsWith("application/json")) return reject(new HttpError(415, "Expected application/json"));
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > max) return reject(new HttpError(413, "Request too large", { Connection: "close" }));
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (c) => {
      if (tooLarge) return; // keep reading (and discarding) so the 413 can be delivered
      size += c.length;
      if (size > max) {
        tooLarge = true;
        chunks.length = 0;
        // Answer now; "Connection: close" ends the connection once the reply is sent.
        reject(new HttpError(413, "Request too large", { Connection: "close" }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooLarge) return;
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
        resolve(v);
      } catch {
        reject(new HttpError(400, "Invalid JSON"));
      }
    });
    req.on("error", () => reject(new HttpError(400, "Request failed")));
  });
}

function validUsername(u) {
  if (typeof u !== "string" || !USERNAME_RE.test(u)) {
    throw new HttpError(400, "Username must be 3-19 characters: letters, digits, '_', '.' or '-'.");
  }
  return u;
}

function validDeckName(n) {
  if (typeof n !== "string") throw new HttpError(400, "Deck name is required.");
  const name = n.trim();
  // No control characters (U+0000-U+001F, U+007F).
  if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, "Deck name must be 1-64 characters.");
  return name;
}

function validYdk(y) {
  if (typeof y !== "string" || !y.length) throw new HttpError(400, "Deck contents (.ydk) are required.");
  if (Buffer.byteLength(y, "utf8") > MAX_DECK_BYTES) throw new HttpError(413, "Deck is larger than 100 KiB.");
  // A .ydk is lines of card passcodes, section markers (#main, #extra, !side) and comments.
  if (!y.split(/\r?\n/).every((line) => DECK_LINE_RE.test(line))) throw new HttpError(400, "That is not a .ydk deck.");
  return y;
}

const publicDeck = (d) => ({
  id: d.id,
  name: d.name,
  ydk: d.content,
  createdAt: new Date(d.created_at).toISOString(),
  updatedAt: new Date(d.updated_at).toISOString(),
});

/** Bounded map in insertion order: past `max` entries, the oldest are dropped. */
function pendingMap(max) {
  const m = new Map();
  return {
    set(k, v) {
      m.set(k, v);
      while (m.size > max) m.delete(m.keys().next().value);
    },
    /** Takes (and removes) an entry if it is younger than `ttl`. */
    take(k, ttl, t) {
      const v = m.get(k);
      if (v === undefined) return undefined;
      m.delete(k);
      return t - v.at < ttl ? v : undefined;
    },
    sweep(ttl, t) {
      for (const [k, v] of m) if (t - v.at >= ttl) m.delete(k);
    },
    get size() {
      return m.size;
    },
  };
}

/**
 * Creates the accounts API. `handle(req, res, url, ctx)` answers paths under /api/auth and
 * /api/decks. `ctx` gives the client IP and how to send JSON (CORS headers included).
 * `oauth` is createOAuth(...); `returnAllowed(url)` says whether the web client may be
 * sent back to that URL after signing in (its origin is one of the allowed ones).
 */
export function createAccounts(db, { oauth, returnAllowed, now = Date.now, limits = LIMITS }) {
  const limiter = Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, new RateLimiter(v.limit, v.windowMs, now)]));
  /** Sign-ins in progress: state -> { provider, returnTo, linkUserId, at }. */
  const states = pendingMap(MAX_PENDING);
  /** One-time codes for finished sign-ins: SHA-256 of the code -> { userId, at }. */
  const codes = pendingMap(MAX_PENDING);
  const sweeper = setInterval(() => {
    Object.values(limiter).forEach((l) => l.sweep());
    states.sweep(STATE_TTL_MS, now());
    codes.sweep(CODE_TTL_MS, now());
  }, 60_000);
  sweeper.unref?.();

  const q = {
    userById: db.prepare("SELECT * FROM users WHERE id = ?"),
    insertUser: db.prepare("INSERT INTO users (username, username_key, username_changed_at, created_at, last_active_at) VALUES (?, ?, NULL, ?, ?)"),
    rename: db.prepare("UPDATE users SET username = ?, username_key = ?, username_changed_at = ? WHERE id = ?"),
    touchUser: db.prepare("UPDATE users SET last_active_at = ? WHERE id = ?"),
    deleteUser: db.prepare("DELETE FROM users WHERE id = ?"),
    identity: db.prepare("SELECT user_id FROM identities WHERE provider = ? AND external_id = ?"),
    identitiesOf: db.prepare("SELECT provider FROM identities WHERE user_id = ? ORDER BY created_at, provider"),
    insertIdentity: db.prepare("INSERT INTO identities (provider, external_id, user_id, created_at) VALUES (?, ?, ?, ?)"),
    deleteIdentity: db.prepare("DELETE FROM identities WHERE user_id = ? AND provider = ?"),
    session: db.prepare(
      `SELECT s.token_hash, s.last_used_at, s.expires_at, u.id AS user_id, u.username, u.username_changed_at, u.created_at, u.last_active_at
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
    ),
    insertSession: db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?)"),
    touchSession: db.prepare("UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?"),
    deleteSession: db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
    trimSessions: db.prepare(
      `DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
         (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY last_used_at DESC LIMIT ?)`,
    ),
    decks: db.prepare("SELECT * FROM decks WHERE user_id = ? ORDER BY created_at, id"),
    deck: db.prepare("SELECT * FROM decks WHERE id = ? AND user_id = ?"),
    countDecks: db.prepare("SELECT COUNT(*) AS n FROM decks WHERE user_id = ?"),
    insertDeck: db.prepare("INSERT INTO decks (id, user_id, name, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"),
    updateDeck: db.prepare("UPDATE decks SET name = ?, content = ?, updated_at = ? WHERE id = ? AND user_id = ?"),
    deleteDeck: db.prepare("DELETE FROM decks WHERE id = ? AND user_id = ?"),
  };

  function limit(name, key) {
    const r = limiter[name].hit(key);
    if (!r.ok) throw new HttpError(429, "Too many requests. Please wait a moment.", { "Retry-After": String(r.retryAfter) });
  }

  /** When the user may rename next (ms), or 0 if now. */
  const renameAt = (u) => (u.username_changed_at && u.username_changed_at + RENAME_EVERY_MS > now() ? u.username_changed_at + RENAME_EVERY_MS : 0);

  const publicUser = (u) => {
    const next = renameAt(u);
    return {
      username: u.username,
      createdAt: new Date(u.created_at).toISOString(),
      // When the username can be changed again; null = it can be changed now.
      renameAfter: next ? new Date(next).toISOString() : null,
      providers: q.identitiesOf.all(u.id).map((r) => r.provider),
    };
  };

  /** The signed-in user for this request, or null. Refreshes the session and activity. */
  function authenticate(req) {
    const h = req.headers.authorization;
    if (typeof h !== "string" || !h.startsWith("Bearer ")) return null;
    const token = h.slice(7).trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const hash = sha256(token);
    const s = q.session.get(hash);
    const t = now();
    if (!s) return null;
    if (s.expires_at <= t) {
      q.deleteSession.run(hash);
      return null;
    }
    if (t - s.last_used_at > TOUCH_EVERY) q.touchSession.run(t, t + SESSION_DAYS * DAY, hash);
    if (t - s.last_active_at > TOUCH_EVERY) q.touchUser.run(t, s.user_id);
    return { id: s.user_id, username: s.username, username_changed_at: s.username_changed_at, created_at: s.created_at, tokenHash: hash };
  }

  function newSession(userId) {
    const token = token32();
    const t = now();
    transaction(db, () => {
      q.insertSession.run(sha256(token), userId, t, t, t + SESSION_DAYS * DAY);
      // At most MAX_SESSIONS_PER_USER sessions: the least recently used go first.
      q.trimSessions.run(userId, userId, MAX_SESSIONS_PER_USER);
    });
    return token;
  }

  function requireUser(user) {
    if (!user) throw new HttpError(401, "Please sign in.");
    return user;
  }

  function provider(p) {
    if (!PROVIDER_IDS.includes(p) || !oauth.isEnabled(p)) throw new HttpError(404, "That sign-in method isn't available.");
    return p;
  }

  /** The web client page to come back to after signing in (no fragment). */
  function returnUrl(raw) {
    let u;
    try {
      u = new URL(String(raw ?? ""));
    } catch {
      throw new HttpError(400, "Missing or invalid return address.");
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || !returnAllowed(u)) throw new HttpError(400, "That return address isn't allowed.");
    u.hash = "";
    return u.toString();
  }

  /** Starts a sign-in (or, with `linkUserId`, adding a provider to that account). */
  function begin(p, returnTo, linkUserId = null) {
    const state = token32();
    states.set(state, { provider: p, returnTo, linkUserId, at: now() });
    return oauth.authorizeUrl(p, state);
  }

  /** Back to the web client with the result in the URL fragment (never sent to a server). */
  const back = (returnTo, params) => {
    const u = new URL(returnTo);
    u.hash = new URLSearchParams(params).toString();
    return [302, null, { Location: u.toString(), "Referrer-Policy": "no-referrer" }];
  };

  async function callback(p, url, ip) {
    const state = url.searchParams.get("state") ?? "";
    const pending = states.take(state, STATE_TTL_MS, now());
    // Without a known state there's nowhere safe to send the browser back to.
    if (!pending || pending.provider !== p) throw new HttpError(400, "This sign-in has expired or was already used. Please go back and sign in again.");
    const { returnTo, linkUserId } = pending;
    const name = PROVIDER_NAMES[p];
    const refused = url.searchParams.get("error");
    if (refused) {
      // access_denied = the person pressed Cancel; anything else is a setup problem worth seeing.
      console.error(new Date().toISOString(), `sign-in: ${p} sent back error=${refused.slice(0, 64)}`, (url.searchParams.get("error_description") ?? "").slice(0, 200));
      return back(returnTo, { auth_error: refused === "access_denied" ? `${name} sign-in was cancelled.` : `${name} refused the sign-in (${refused.slice(0, 64)}).` });
    }
    try {
      const ext = await oauth.externalId(p, url.searchParams.get("code"));
      const t = now();
      if (linkUserId !== null) {
        transaction(db, () => {
          if (!q.userById.get(linkUserId)) throw new HttpError(401, "Your session ended. Please sign in again.");
          const owner = q.identity.get(p, ext)?.user_id;
          if (owner === linkUserId) return; // already linked
          if (owner !== undefined) throw new HttpError(409, `That ${name} account already signs in to another account here.`);
          if (q.identitiesOf.all(linkUserId).some((r) => r.provider === p)) {
            throw new HttpError(409, `This account already has a ${name} sign-in. Unlink it first.`);
          }
          q.insertIdentity.run(p, ext, linkUserId, t);
        });
        return back(returnTo, { linked: p });
      }
      const userId = transaction(db, () => {
        const known = q.identity.get(p, ext);
        if (known) return known.user_id;
        // A new account: our own id, the default name, and this provider as its sign-in.
        limit("newUser", ip);
        const id = Number(q.insertUser.run(DEFAULT_USERNAME, DEFAULT_USERNAME.toLowerCase(), t, t).lastInsertRowid);
        q.insertIdentity.run(p, ext, id, t);
        return id;
      });
      q.touchUser.run(t, userId);
      const code = token32();
      codes.set(sha256(code), { userId, at: t });
      return back(returnTo, { auth: code });
    } catch (e) {
      if (e instanceof HttpError || e instanceof OAuthError) return back(returnTo, { auth_error: e.message });
      throw e;
    }
  }

  async function exchange(req, ip) {
    limit("exchange", ip);
    const body = await readJson(req, MAX_SMALL_BODY);
    const code = typeof body.code === "string" && /^[A-Za-z0-9_-]{43}$/.test(body.code) ? body.code : "";
    const entry = code ? codes.take(sha256(code), CODE_TTL_MS, now()) : undefined;
    const user = entry && q.userById.get(entry.userId);
    if (!user) throw new HttpError(400, "That sign-in has expired. Please sign in again.");
    return [200, { token: newSession(user.id), user: publicUser(user) }];
  }

  async function rename(req, user) {
    limit("account", user.id);
    const body = await readJson(req, MAX_SMALL_BODY);
    const username = validUsername(body.username);
    const next = renameAt(user);
    if (next) {
      const wait = Math.ceil((next - now()) / 1000);
      throw new HttpError(429, "You can change your username once a day.", { "Retry-After": String(wait) });
    }
    // Names don't have to be unique.
    q.rename.run(username, username.toLowerCase(), now(), user.id);
    return [200, { user: publicUser(q.userById.get(user.id)) }];
  }

  function unlink(user, p) {
    limit("account", user.id);
    if (!PROVIDER_IDS.includes(p)) throw new HttpError(404, "Not found");
    const result = transaction(db, () => {
      const list = q.identitiesOf.all(user.id).map((r) => r.provider);
      if (!list.includes(p)) return null;
      if (list.length === 1) throw new HttpError(409, "That's your only way to sign in. Link another one first.");
      q.deleteIdentity.run(user.id, p);
      return true;
    });
    if (!result) throw new HttpError(404, `No ${PROVIDER_NAMES[p]} sign-in on this account.`);
    return [200, { user: publicUser(q.userById.get(user.id)) }];
  }

  async function deleteAccount(req, user) {
    limit("account", user.id);
    const body = await readJson(req, MAX_SMALL_BODY);
    // No password any more: typing the username confirms it.
    if (typeof body.username !== "string" || body.username.toLowerCase() !== user.username.toLowerCase()) {
      throw new HttpError(400, "Type your username to confirm.");
    }
    q.deleteUser.run(user.id); // identities, sessions and decks go with it (ON DELETE CASCADE)
    return [204, null];
  }

  function listDecks(user) {
    limit("list", user.id);
    return [200, { decks: q.decks.all(user.id).map(publicDeck), limit: MAX_DECKS }];
  }

  async function createDeck(req, user) {
    limit("write", user.id);
    const body = await readJson(req, MAX_DECK_BODY);
    const name = validDeckName(body.name);
    const ydk = validYdk(body.ydk);
    const t = now();
    const id = randomUUID();
    try {
      transaction(db, () => {
        if (q.countDecks.get(user.id).n >= MAX_DECKS) throw new HttpError(409, `You can store up to ${MAX_DECKS} decks.`);
        q.insertDeck.run(id, user.id, name, ydk, t, t);
      });
    } catch (e) {
      // The database trigger is the last line of defence for the limit.
      if (String(e.message).includes("deck limit reached")) throw new HttpError(409, `You can store up to ${MAX_DECKS} decks.`);
      throw e;
    }
    return [201, { deck: publicDeck(q.deck.get(id, user.id)) }];
  }

  async function updateDeck(req, user, id) {
    limit("write", user.id);
    const body = await readJson(req, MAX_DECK_BODY);
    const name = validDeckName(body.name);
    const ydk = validYdk(body.ydk);
    // Someone else's deck looks exactly like a missing one.
    const changed = q.updateDeck.run(name, ydk, now(), id, user.id).changes;
    if (!changed) throw new HttpError(404, "Deck not found.");
    return [200, { deck: publicDeck(q.deck.get(id, user.id)) }];
  }

  function deleteDeck(user, id) {
    limit("write", user.id);
    if (!q.deleteDeck.run(id, user.id).changes) throw new HttpError(404, "Deck not found.");
    return [204, null];
  }

  async function route(req, url, ip) {
    const path = url.pathname;
    const m = req.method;
    const user = authenticate(req);
    // General limits: per signed-in user, otherwise per IP.
    if (user) limit("user", user.id);
    else limit("ip", ip);

    if (path === "/api/auth/providers" && m === "GET") return [200, { providers: oauth.enabled }];
    const o = path.match(/^\/api\/auth\/([a-z]+)\/(start|callback|link)$/);
    if (o) {
      const p = provider(o[1]);
      if (o[2] === "start" && m === "GET") {
        limit("oauth", ip);
        return [302, null, { Location: begin(p, returnUrl(url.searchParams.get("return"))), "Referrer-Policy": "no-referrer" }];
      }
      if (o[2] === "callback" && m === "GET") {
        limit("oauth", ip);
        return callback(p, url, ip);
      }
      if (o[2] === "link" && m === "POST") {
        const u = requireUser(user);
        limit("oauth", ip);
        const body = await readJson(req, MAX_SMALL_BODY);
        return [200, { url: begin(p, returnUrl(body.return), u.id) }];
      }
    }
    if (path === "/api/auth/exchange" && m === "POST") return exchange(req, ip);
    if (path === "/api/auth/logout" && m === "POST") {
      if (user) q.deleteSession.run(user.tokenHash);
      return [204, null];
    }
    if (path === "/api/auth/me") {
      if (m === "GET") return [200, { user: publicUser(requireUser(user)) }];
      if (m === "PATCH") return rename(req, requireUser(user));
    }
    const i = path.match(/^\/api\/auth\/identities\/([a-z]+)$/);
    if (i && m === "DELETE") return unlink(requireUser(user), i[1]);
    if (path === "/api/auth/account" && m === "DELETE") return deleteAccount(req, requireUser(user));
    if (path === "/api/decks") {
      if (m === "GET") return listDecks(requireUser(user));
      if (m === "POST") return createDeck(req, requireUser(user));
    }
    const d = path.match(/^\/api\/decks\/([0-9a-f-]{36})$/);
    if (d) {
      if (m === "PUT") return updateDeck(req, requireUser(user), d[1]);
      if (m === "DELETE") return deleteDeck(requireUser(user), d[1]);
    }
    throw new HttpError(path.startsWith("/api/decks") || path.startsWith("/api/auth") ? 405 : 404, "Not found");
  }

  return {
    /** True for paths this API answers. */
    owns(pathname) {
      return pathname.startsWith("/api/auth/") || pathname === "/api/decks" || pathname.startsWith("/api/decks/");
    },
    async handle(req, res, url, { ip, send }) {
      try {
        const [status, body, headers] = await route(req, url, ipKey(ip));
        send(status, body, headers);
      } catch (e) {
        if (e instanceof HttpError) return send(e.status, { error: e.message }, e.headers);
        // Unexpected: log the kind of failure only (never request bodies, codes or tokens).
        console.error(new Date().toISOString(), "accounts API error:", e?.code ?? e?.name ?? "error", e?.message);
        send(500, { error: "Something went wrong." });
      }
    },
    /** Sign-ins in progress and unused codes (for tests). */
    pending: () => ({ states: states.size, codes: codes.size }),
    close() {
      clearInterval(sweeper);
    },
  };
}

/**
 * Deletes accounts inactive for INACTIVE_DAYS (with their identities, sessions and decks)
 * and expired sessions. Returns what was deleted. Run daily (see maintenance.mjs).
 */
export function cleanup(db, now = Date.now()) {
  return transaction(db, () => {
    const users = db.prepare("DELETE FROM users WHERE last_active_at < ?").run(now - INACTIVE_DAYS * DAY).changes;
    const sessions = db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now).changes;
    return { users, sessions };
  });
}

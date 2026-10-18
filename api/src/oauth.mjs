// Sign-in with Google and Discord (OAuth 2.0 authorization code flow, run entirely on
// this server: the browser is only redirected, and the client secrets never leave here).
//
// All this module does is turn a provider's one-time `code` into that provider's user id
// (Google's "sub", Discord's user id). Mapping it to our own user is accounts.mjs's job.

export const PROVIDER_IDS = ["google", "discord"];

const PROVIDERS = {
  google: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // Only "who is this": no e-mail, no profile.
    scope: "openid",
    extra: { prompt: "select_account" },
  },
  discord: {
    authorizeUrl: "https://discord.com/oauth2/authorize",
    tokenUrl: "https://discord.com/api/oauth2/token",
    meUrl: "https://discord.com/api/users/@me",
    scope: "identify",
    extra: { prompt: "none" },
  },
};

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const TIMEOUT_MS = 10_000;

export class OAuthError extends Error {}

/**
 * Logs why a provider refused or failed, so it shows in `journalctl -u edopro-api`. Only the
 * provider's own error code and description (e.g. "invalid_client", "invalid_grant"): never
 * codes, tokens or secrets.
 */
function logFailure(what, url, detail) {
  const where = (() => {
    try {
      const u = new URL(url);
      return u.host + u.pathname;
    } catch {
      return "?";
    }
  })();
  const text = Object.entries(detail)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${String(v).replace(/\s+/g, " ").slice(0, 200)}`)
    .join(" ");
  console.error(new Date().toISOString(), `sign-in: ${what} (${where})`, text);
}

/**
 * `cfg`: { publicUrl, google?: { clientId, clientSecret }, discord?: { ... } }. A provider
 * without both values is off. `fetch` and `now` can be replaced in tests.
 */
export function createOAuth(cfg, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const base = String(cfg.publicUrl ?? "").replace(/\/+$/, "");
  const creds = (p) => {
    const c = cfg[p];
    return base && c && typeof c.clientId === "string" && c.clientId && typeof c.clientSecret === "string" && c.clientSecret ? c : null;
  };
  const enabled = PROVIDER_IDS.filter((p) => creds(p));
  const redirectUri = (p) => `${base}/api/auth/${p}/callback`;

  async function post(url, form) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      logFailure("token request failed", url, { error: e?.cause?.code ?? e?.name, message: e?.cause?.message ?? e?.message });
      throw new OAuthError("The sign-in provider didn't answer. Please try again.");
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !body) {
      logFailure("token request refused", url, { status: res.status, error: body?.error, error_description: body?.error_description ?? body?.message });
      throw new OAuthError("The sign-in provider refused the sign-in. Please try again.");
    }
    return body;
  }

  /** Google: the token response's ID token, read straight from Google over TLS. */
  async function google(code, c) {
    const t = await post(PROVIDERS.google.tokenUrl, {
      code,
      client_id: c.clientId,
      client_secret: c.clientSecret,
      redirect_uri: redirectUri("google"),
      grant_type: "authorization_code",
    });
    // Received directly from Google's token endpoint over HTTPS, so (per OpenID Connect)
    // its signature needn't be checked; its issuer, audience and expiry still are.
    let claims;
    try {
      claims = JSON.parse(Buffer.from(String(t.id_token).split(".")[1], "base64url").toString("utf8"));
    } catch {
      throw new OAuthError("Google sent an unreadable sign-in.");
    }
    if (!GOOGLE_ISSUERS.has(claims.iss) || claims.aud !== c.clientId || !(claims.exp * 1000 > now())) {
      logFailure("ID token rejected", PROVIDERS.google.tokenUrl, { iss: claims.iss, audMatches: claims.aud === c.clientId, expired: !(claims.exp * 1000 > now()) });
      throw new OAuthError("Google sent a sign-in that isn't for this site.");
    }
    return claims.sub;
  }

  /** Discord: the access token, then "who am I". */
  async function discord(code, c) {
    const t = await post(PROVIDERS.discord.tokenUrl, {
      code,
      client_id: c.clientId,
      client_secret: c.clientSecret,
      redirect_uri: redirectUri("discord"),
      grant_type: "authorization_code",
    });
    if (typeof t.access_token !== "string") {
      logFailure("no access token", PROVIDERS.discord.tokenUrl, { keys: Object.keys(t).join(",") });
      throw new OAuthError("Discord refused the sign-in.");
    }
    let res;
    try {
      res = await fetch(PROVIDERS.discord.meUrl, {
        headers: { Authorization: `Bearer ${t.access_token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      logFailure("user request failed", PROVIDERS.discord.meUrl, { error: e?.cause?.code ?? e?.name, message: e?.cause?.message ?? e?.message });
      throw new OAuthError("Discord didn't answer. Please try again.");
    }
    const me = await res.json().catch(() => null);
    if (!res.ok || !me) {
      logFailure("user request refused", PROVIDERS.discord.meUrl, { status: res.status, error: me?.code, message: me?.message });
      throw new OAuthError("Discord refused the sign-in.");
    }
    return me.id;
  }

  return {
    /** Providers that are configured. */
    enabled,
    isEnabled: (p) => enabled.includes(p),
    redirectUri,
    /** Where to send the browser to sign in; `state` comes back to the callback. */
    authorizeUrl(p, state) {
      const c = creds(p);
      if (!c) throw new OAuthError("That sign-in method isn't available.");
      const d = PROVIDERS[p];
      const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: redirectUri(p), response_type: "code", scope: d.scope, state, ...d.extra });
      return `${d.authorizeUrl}?${q}`;
    },
    /** The provider's user id for a callback's `code`. Throws OAuthError. */
    async externalId(p, code) {
      const c = creds(p);
      if (!c) throw new OAuthError("That sign-in method isn't available.");
      if (typeof code !== "string" || !code || code.length > 2048) throw new OAuthError("The sign-in was incomplete.");
      const id = p === "google" ? await google(code, c) : await discord(code, c);
      // Discord ids and Google "sub"s are short ASCII strings (Google: at most 255 characters).
      if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,255}$/.test(id)) throw new OAuthError("The provider sent an unexpected account id.");
      return id;
    },
  };
}

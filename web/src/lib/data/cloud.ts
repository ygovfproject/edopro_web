// Client for the accounts / cloud-deck API (api/src/accounts.mjs).
// Sign-in goes through Google or Discord: the browser is sent to the API's /start, comes
// back to this page with a one-time code in the URL fragment (#auth=...), and the code is
// traded for a session. The session token is kept in this browser's localStorage and sent
// as a bearer token.

const TOKEN_KEY = "edopro_session";

export type Provider = "google" | "discord";
export const PROVIDER_NAMES: Record<Provider, string> = { google: "Google", discord: "Discord" };

export interface CloudUser {
  username: string;
  createdAt: string;
  /** When the username can be changed again; null = now. */
  renameAfter: string | null;
  /** How this account can sign in. */
  providers: Provider[];
}

/** What a sign-in brought back in the URL fragment (see takeAuthResult). */
export type AuthResult = { code: string } | { linked: Provider } | { error: string } | null;

/**
 * Reads (and removes from the address bar) the result of a sign-in the API sent the
 * browser back with: "#auth=<one-time code>", "#linked=<provider>" or "#auth_error=<text>".
 */
export function takeAuthResult(): AuthResult {
  if (typeof window === "undefined" || !window.location.hash) return null;
  const p = new URLSearchParams(window.location.hash.slice(1));
  const code = p.get("auth");
  const linked = p.get("linked");
  const error = p.get("auth_error");
  if (!code && !linked && !error) return null;
  // The code is single-use, but it shouldn't stay in the address bar or history either.
  try {
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  } catch {
    /* ignore */
  }
  if (code) return { code };
  if (linked === "google" || linked === "discord") return { linked };
  return { error: error || "Sign-in failed." };
}

/** This page without its fragment: where a sign-in comes back to. */
function here() {
  return window.location.href.split("#")[0];
}

export interface CloudDeck {
  id: string;
  name: string;
  /** The .ydk exactly as it was saved. */
  ydk: string;
  createdAt: string;
  updatedAt: string;
}

export class CloudError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: the session lasts until the page closes */
  }
}

export class CloudApi {
  private token: string | null = readToken();

  constructor(private base: string) {
    this.base = base.replace(/\/+$/, "");
  }

  get signedIn() {
    return !!this.token;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: {
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new CloudError(0, "Can't reach the server. Please try again later.");
    }
    if (res.status === 401 && this.token) {
      // The session expired or was signed out elsewhere.
      this.token = null;
      writeToken(null);
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const msg = (data as { error?: string } | null)?.error;
      if (res.status === 429) throw new CloudError(429, msg ?? "Too many requests. Please wait a moment.");
      if (res.status === 404 && !msg) throw new CloudError(404, "Cloud decks aren't available on this server.");
      throw new CloudError(res.status, msg ?? `Request failed (${res.status}).`);
    }
    return data as T;
  }

  private signIn(r: { token: string; user: CloudUser }) {
    this.token = r.token;
    writeToken(r.token);
    return r.user;
  }

  /** The sign-in methods this server offers. */
  async providers() {
    return (await this.call<{ providers: Provider[] }>("GET", "/api/auth/providers")).providers;
  }

  /** Leaves this page to sign in with `provider`; it comes back here (see takeAuthResult). */
  startSignIn(provider: Provider) {
    window.location.assign(`${this.base}/api/auth/${provider}/start?return=${encodeURIComponent(here())}`);
  }

  /** Leaves this page to add `provider` to the signed-in account. */
  async startLink(provider: Provider) {
    const { url } = await this.call<{ url: string }>("POST", `/api/auth/${provider}/link`, { return: here() });
    window.location.assign(url);
  }

  /** Trades the one-time code from the sign-in for a session. */
  async exchange(code: string) {
    return this.signIn(await this.call("POST", "/api/auth/exchange", { code }));
  }

  async rename(username: string) {
    return (await this.call<{ user: CloudUser }>("PATCH", "/api/auth/me", { username })).user;
  }

  async unlink(provider: Provider) {
    return (await this.call<{ user: CloudUser }>("DELETE", `/api/auth/identities/${provider}`)).user;
  }

  async logout() {
    try {
      await this.call("POST", "/api/auth/logout");
    } finally {
      this.token = null;
      writeToken(null);
    }
  }

  async me() {
    return (await this.call<{ user: CloudUser }>("GET", "/api/auth/me")).user;
  }

  /** Deletes the account; `username` (typed by the user) confirms it. */
  async deleteAccount(username: string) {
    await this.call("DELETE", "/api/auth/account", { username });
    this.token = null;
    writeToken(null);
  }

  async listDecks() {
    return this.call<{ decks: CloudDeck[]; limit: number }>("GET", "/api/decks");
  }

  async createDeck(name: string, ydk: string) {
    return (await this.call<{ deck: CloudDeck }>("POST", "/api/decks", { name, ydk })).deck;
  }

  async updateDeck(id: string, name: string, ydk: string) {
    return (await this.call<{ deck: CloudDeck }>("PUT", `/api/decks/${id}`, { name, ydk })).deck;
  }

  async deleteDeck(id: string) {
    await this.call("DELETE", `/api/decks/${id}`);
  }
}

// Reference client for game/patcher integration (JS; port the same steps to
// Kotlin/Java for Android — canonical string and headers are the contract).
//
// - Device keypair: generate once, keep private key in Android Keystore /
//   app-private storage, register only the public key. Never send/log it.
// - Manifest offline cache: pass a `cache` adapter {get(key), set(key, value)}
//   (e.g. file/AsyncStorage). Online: conditional GET (ETag) refreshes cache.
//   Offline/failure: last cached manifest is returned with stale=true.
import { sha256Hex, canonicalRequest, hmacSignB64url, b64url, newToken } from "./crypto.js";

export async function generateDeviceKeyPair() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rawPublic = await crypto.subtle.exportKey("raw", pair.publicKey);
  return { keyPair: pair, publicKeyB64url: b64url(rawPublic) };
}

export class SocialClient {
  /** session: {session_id, session_secret} from register/login.
   *  devicePrivateKey: CryptoKey (Ed25519) if the account registered one. */
  constructor({ baseUrl, session = null, devicePrivateKey = null, fetchFn = fetch }) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.session = session;
    this.devicePrivateKey = devicePrivateKey;
    this.fetchFn = fetchFn;
  }

  async #sign(method, path, rawBody) {
    const timestamp = Date.now();
    const nonce = newToken().slice(0, 32);
    const canonical = canonicalRequest({
      method, path, timestamp, nonce, bodyHash: await sha256Hex(rawBody),
    });
    let signature;
    if (this.devicePrivateKey) {
      signature = b64url(await crypto.subtle.sign(
        { name: "Ed25519" }, this.devicePrivateKey, new TextEncoder().encode(canonical)));
    } else {
      const keyHex = await sha256Hex(`ff22lan-sign:${this.session.session_secret}`);
      const keyBytes = Uint8Array.from(keyHex.match(/../g).map((h) => parseInt(h, 16)));
      signature = await hmacSignB64url(keyBytes, canonical);
    }
    return {
      "x-session-id": this.session.session_id,
      "x-timestamp": String(timestamp),
      "x-nonce": nonce,
      "x-signature": signature,
    };
  }

  async request(method, path, body = undefined) {
    const rawBody = body === undefined ? "" : JSON.stringify(body);
    const headers = { ...(rawBody ? { "content-type": "application/json" } : {}) };
    if (this.session) Object.assign(headers, await this.#sign(method, path, rawBody));
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method, headers, body: rawBody || undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? `HTTP ${res.status}`),
      { status: res.status, code: data?.error?.code });
    return data;
  }

  register = (username, password, displayName, devicePublicKey) =>
    this.request("POST", "/v1/auth/register",
      { username, password, display_name: displayName, device_public_key: devicePublicKey });
  login = (username, password) => this.request("POST", "/v1/auth/login", { username, password });
  myProfile = () => this.request("GET", "/v1/me/profile");
  updateProfile = (fields) => this.request("PUT", "/v1/me/profile", fields);
  friends = () => this.request("GET", "/v1/friends");
  sendGlobal = (body) => this.request("POST", "/v1/global/messages", { body });
  friendLeaderboard = () => this.request("GET", "/v1/leaderboard/friends");

  /** Download-cache manifest with offline fallback.
   *  Assets inside events[] carry {url, sha256, size}: download each to the
   *  app cache dir, verify SHA-256 before use, keep until version changes. */
  async fetchManifest(cache) {
    const cachedRaw = cache ? await cache.get("event-manifest") : null;
    const cached = cachedRaw ? JSON.parse(cachedRaw) : null;
    try {
      const res = await this.fetchFn(`${this.baseUrl}/v1/events/manifest`, {
        headers: cached?.etag ? { "if-none-match": cached.etag } : {},
      });
      if (res.status === 304 && cached) return { ...cached, stale: false, fromCache: true };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const manifest = { version: data.version, etag: data.etag, events: data.events, fetched_at: Date.now() };
      if (cache) await cache.set("event-manifest", JSON.stringify(manifest));
      return { ...manifest, stale: false, fromCache: false };
    } catch (e) {
      if (cached) return { ...cached, stale: true, fromCache: true }; // offline: pakai cache
      throw e;
    }
  }
}

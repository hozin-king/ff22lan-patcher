// WebCrypto helpers — works in Workers and Node >= 19 (globalThis.crypto).
const enc = new TextEncoder();

export const now = () => Date.now();
export const uuid = () => crypto.randomUUID();

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const PBKDF2_ITER = 100_000;

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITER }, key, 256);
  return `pbkdf2$${PBKDF2_ITER}$${b64(salt.buffer)}$${b64(bits)}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iter, saltB64, hashB64] = String(stored).split("$");
  if (scheme !== "pbkdf2") return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: unb64(saltB64), iterations: Number(iter) }, key, 256);
  const a = new Uint8Array(bits), b = unb64(hashB64);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export const unb64url = (s) => {
  const b64s = s.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  return Uint8Array.from(atob(b64s), (c) => c.charCodeAt(0));
};

export function timingSafeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Canonical string every signed request / signed profile is computed over. */
export const canonicalRequest = ({ method, path, timestamp, nonce, bodyHash }) =>
  [method.toUpperCase(), path, String(timestamp), nonce, bodyHash].join("\n");

export async function hmacSignB64url(keyBytes, text) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}
export async function hmacVerifyB64url(keyBytes, text, sigB64url) {
  try {
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    return await crypto.subtle.verify("HMAC", key, unb64url(sigB64url), enc.encode(text));
  } catch { return false; }
}

/** Verify an Ed25519 signature. publicKeyRawB64url = raw 32-byte key. */
export async function ed25519Verify(publicKeyRawB64url, text, sigB64url) {
  try {
    const raw = unb64url(publicKeyRawB64url);
    if (raw.length !== 32) return false;
    const key = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, unb64url(sigB64url), enc.encode(text));
  } catch { return false; }
}

/** Sign with server Ed25519 private key (PKCS#8 DER, base64url) from env secret. */
export async function ed25519SignPkcs8(privateKeyPkcs8B64url, text) {
  const key = await crypto.subtle.importKey("pkcs8", unb64url(privateKeyPkcs8B64url),
    { name: "Ed25519" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign({ name: "Ed25519" }, key, enc.encode(text)));
}

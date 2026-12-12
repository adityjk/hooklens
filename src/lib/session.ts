/**
 * Cookie session for the management UI/API. Off unless ADMIN_PASSWORD is set, so a
 * fresh checkout, the tests and the gate behave exactly as they did before.
 * Web Crypto, not node:crypto, so the same code runs in the proxy.
 */
export const SESSION_COOKIE = "hooklens_session";
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

const encoder = new TextEncoder();
const payload = (expiresAt: number) => encoder.encode(`session:${expiresAt}`);

function key(password: string) {
  return crypto.subtle.importKey("raw", encoder.encode(password), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export function authEnabled() {
  return Boolean(process.env.ADMIN_PASSWORD);
}

/** `expiresAtMillis.hexHmac` — the expiry is signed, so editing it only breaks the signature. */
export async function sessionValue(password: string, now = Date.now()) {
  const expiresAt = now + SESSION_TTL_MS;
  const sig = await crypto.subtle.sign("HMAC", await key(password), payload(expiresAt));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${expiresAt}.${hex}`;
}

export async function sessionValid(value: string | undefined, now = Date.now()) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return true;
  const [rawExpires, hex = ""] = (value ?? "").split(".");
  const expiresAt = Number(rawExpires);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || !/^[0-9a-f]{64}$/.test(hex)) return false;
  const sig = Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  return crypto.subtle.verify("HMAC", await key(password), sig, payload(expiresAt));
}

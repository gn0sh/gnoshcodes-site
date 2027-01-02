// One call to the desk backend (architecture §6). Never throws: always resolves to the §6 envelope,
// { ok: true, data } or { ok: false, error: { code, message, ...extra } }.
// Client-only error codes: NETWORK (no usable answer), NOT_CONFIGURED (API_URL still the placeholder).
import { API_URL, isConfigured } from "./config.js";

// Actions safe to resend after a lost answer: the server makes each one idempotent (§6.1) or it only reads.
// gate.unlock is not (a resent wrong PIN would count twice toward the lockout); upload.start is not (a resend
// opens a second upload and spends the session's caps).
export const NETWORK_RETRY = new Set(["health", "ticket.get", "ticket.reply", "submit", "upload.chunk", "proof.pick", "proof.change", "proof.person"]);
export const NETWORK_DELAYS_MS = [1000, 3000];
export const BUSY_DELAY_MS = 2000;

const MESSAGES = {
  NETWORK: "We couldn't reach the print desk. Check your connection and try again.",
  NOT_CONFIGURED: "The print desk isn't set up yet.",
  BAD_REQUEST: "Something went wrong. Please try again.",
};

export function clientError(code, extra) {
  return { ok: false, error: Object.assign({ code, message: MESSAGES[code] || MESSAGES.BAD_REQUEST }, extra || {}) };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Parses a response body into the envelope, or null if it isn't one.
export function parseEnvelope(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object") return null;
  if (j.ok === true && j.data && typeof j.data === "object") return j;
  if (j.ok === false && j.error && typeof j.error.code === "string") {
    if (typeof j.error.message !== "string") j.error.message = MESSAGES.BAD_REQUEST;
    return j;
  }
  return null;
}

async function once(url, body, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body,
      redirect: "follow",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  } catch {
    return null;
  }
  if (!res || !res.ok) return null;
  let text;
  try {
    text = await res.text();
  } catch {
    return null;
  }
  return parseEnvelope(text);
}

export async function call(action, fields, opts = {}) {
  const url = opts.url || API_URL;
  const fetchImpl = opts.fetch || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const sleep = opts.sleep || defaultSleep;
  if (!isConfigured(url)) return clientError("NOT_CONFIGURED");
  if (!fetchImpl) return clientError("NETWORK");

  const body = JSON.stringify(Object.assign({ v: 1, action }, fields || {}));
  const netDelays = NETWORK_RETRY.has(action) ? NETWORK_DELAYS_MS : [];
  let netTry = 0;
  let busyRetried = false;

  for (;;) {
    const env = await once(url, body, fetchImpl);
    if (env === null) {
      if (netTry < netDelays.length) {
        await sleep(netDelays[netTry++]);
        continue;
      }
      return clientError("NETWORK");
    }
    if (!env.ok && env.error.code === "BUSY" && !busyRetried) {
      busyRetried = true;
      await sleep(BUSY_DELAY_MS);
      continue;
    }
    return env;
  }
}

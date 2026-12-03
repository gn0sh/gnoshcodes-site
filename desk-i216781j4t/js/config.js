// Loaded first on both pages. Frame-buster (architecture §13): a meta CSP can't set frame-ancestors, so the page
// stays hidden (html{display:none} in desk.css) unless it is the top window; framed, it tries to break out.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (window.top === window.self) {
    document.documentElement.classList.add("unframed");
  } else {
    try {
      window.top.location = window.self.location.href;
    } catch {
      /* cross-origin parent blocked it: the page simply stays hidden */
    }
  }
}

// Where the desk's backend lives. Task D2 puts the real /exec URL here at release.
export const API_URL_PLACEHOLDER = "https://script.google.com/macros/s/REPLACE_WITH_DEPLOYMENT_ID/exec";
export const API_URL_DEFAULT = "https://script.google.com/macros/s/AKfycbywUstlJz7cEMJ3pqtyLNvmawb3rru-hlEmDvB8eXSHS5zwIA26J3Xmt35U6FXBdRhVBQ/exec";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// `?api=` lets a developer point the page at a local stub or dev server. It is honoured only when the page itself
// is served from this machine AND the override also points at this machine, so a crafted link can never send a PIN
// from gnoshcodes.com to someone else's server (architecture §13).
export function resolveApiUrl(loc, fallback = API_URL_DEFAULT) {
  if (!loc || !LOCAL_HOSTS.has(loc.hostname)) return fallback;
  let override;
  try {
    override = new URLSearchParams(loc.search || "").get("api");
  } catch {
    return fallback;
  }
  if (!override) return fallback;
  let u;
  try {
    u = new URL(override);
  } catch {
    return fallback;
  }
  if ((u.protocol === "http:" || u.protocol === "https:") && LOCAL_HOSTS.has(u.hostname)) return u.href;
  return fallback;
}

export function isConfigured(url) {
  return url !== API_URL_PLACEHOLDER;
}

export const API_URL = resolveApiUrl(typeof location === "undefined" ? null : location);

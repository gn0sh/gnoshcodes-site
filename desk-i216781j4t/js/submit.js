// Submit and success screen (task F5; architecture §6.1 submit, §10). Uploads every file, then sends the request.
// Replay-safe: submit is idempotent per session, so pressing Send again after a lost answer (or a reload) gets the
// same ticket back, and files already uploaded in this session are not sent twice.
import { call } from "./api.js";
import { uploadFile, fileErrorText } from "./upload.js";
import { SESSION_CODES } from "./gate.js";

export const DONE_KEY = "printDesk.done";
export const MIN_FILL_MS = 15000;

export function minFillWait(unlockedAt, now = Date.now()) {
  if (!unlockedAt) return 0;
  return Math.max(0, unlockedAt + MIN_FILL_MS - now);
}

// Is this a ticket link we are willing to show as a link? Only this page's own origin and its ticket.html
// (resolved against the current location), with the §10 fragment.
export function safeTicketUrl(url, loc = globalThis.location) {
  try {
    if (!loc || !loc.href) return null;
    const u = new URL(url);
    const here = new URL(loc.href);
    if (u.origin !== here.origin || u.origin === "null") return null;
    if (u.pathname !== new URL("ticket.html", here).pathname) return null;
    if (!/^#\d{4,7}\.[A-Za-z0-9_-]{22}$/.test(u.hash)) return null;
    return u.href;
  } catch {
    return null;
  }
}

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

// files: the page's file entries, mutated in place:
//   { role, blob, name, uploadId, uploadedWith, resume, error }
// Returns the §6 envelope from submit, or { ok:false, error:{ code:"FILES" } } when a file needs attention
// (its `error` holds the words), or a session error for the page to re-ask the PIN.
export async function sendRequest({ req, session, hp, files, callImpl = call, uploadImpl = uploadFile, sleep = sleepDefault, now = () => Date.now(), onStatus = () => {} }) {
  for (let round = 0; round < 2; round++) {
    // 1. uploads
    const list = files.filter(Boolean);
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (f.uploadId && f.uploadedWith === session.session) continue;
      if (f.dayLimited) {
        // the desk said "no more uploads today": no start, no chunk; the form state stays as it is
        f.error = fileErrorText(f.dayLimited, f.role);
        return { ok: false, error: { code: "FILES", message: f.error, file: f } };
      }
      f.uploadId = null;
      f.error = null;
      const label = f.role === "model" ? "model file" : `photo ${list.slice(0, i + 1).filter((x) => x.role === "photo").length}`;
      onStatus(`Uploading ${label} (${i + 1} of ${list.length})…`, f, 0);
      const res = await uploadImpl({
        blob: f.blob,
        name: f.name,
        role: f.role,
        session: session.session,
        // an upload belongs to the session that started it; after a re-PIN it starts over
        resume: f.resume && f.resume.session === session.session ? f.resume : null,
        onProgress: (sent, size) => onStatus(null, f, size ? sent / size : 1),
        callImpl,
      });
      if (res.ok) {
        f.uploadId = res.uploadId;
        f.uploadedWith = session.session;
        f.resume = null;
        onStatus(null, f, 1);
        continue;
      }
      if (SESSION_CODES.has(res.error.code)) return { ok: false, error: res.error };
      if (res.dayLimited) f.dayLimited = res.error;
      f.resume = res.resume ?{ ...res.resume, session: session.session } : null;
      f.error = fileErrorText(res.error, f.role);
      return { ok: false, error: { code: "FILES", message: f.error, file: f } };
    }

    // 2. the server refuses a submit sooner than 15 s after the PIN (§7); wait it out instead of failing.
    const wait = minFillWait(session.unlockedAt, now());
    if (wait > 0) {
      onStatus("Sending…");
      await sleep(wait);
    }

    // 3. submit
    onStatus("Sending your request…");
    const res = await callImpl("submit", {
      session: session.session,
      hp: hp || "",
      request: req,
      uploads: list.map((f) => f.uploadId),
    });
    if (res.ok || res.error.code !== "UPLOAD_INCOMPLETE" || round > 0) return res;
    // Some uploads aren't complete on the server: send those again, once.
    const bad = new Set(res.error.uploadIds || list.map((f) => f.uploadId));
    for (const f of list) if (bad.has(f.uploadId)) f.uploadId = null;
  }
  return { ok: false, error: { code: "UPLOAD_INCOMPLETE", message: "" } };
}

// Words for the success screen's email line.
export function emailedText(emailed, email, replayed = false) {
  return emailed
    ? `We've emailed this link to ${replayed ? "the address on your request" : email}.`
    : `We couldn't email you the link just now. It will follow, but copy the link now so you have it.`;
}

export function submitErrorText(error) {
  if (!error) return "Something went wrong. Please try again.";
  if (error.code === "RATE_LIMITED") {
    return error.scope === "email"
      ? "You already sent a request today with this email. Please try again tomorrow, or reply on your ticket page."
      : "The desk is busy today. Please try again tomorrow.";
  }
  if (error.code === "UPLOAD_INCOMPLETE") return "Some files didn't finish uploading. Please send again.";
  return null; // the page's general handling applies
}

function h(doc, tag, attrs, text) {
  const n = doc.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

// The success screen body (detached). data: submit's data; email: what the person typed.
export function renderSuccess(data, email, doc, loc = globalThis.location) {
  const root = h(doc, "div", { class: "success" });
  root.append(h(doc, "h2", { id: "success-h", tabindex: "-1" }, `Request sent: ticket #${data.ticket}`));
  root.append(h(doc, "p", null, "Your private link to follow your print:"));
  const url = safeTicketUrl(data.url, loc);
  const linkRow = h(doc, "div", { class: "link-row" });
  const field = h(doc, "input", { id: "ticket-link", type: "text", readonly: "", "aria-label": "Your ticket link", spellcheck: "false" });
  field.value = String(data.url || "");
  linkRow.append(field);
  linkRow.append(h(doc, "button", { id: "copy-link", class: "btn", type: "button" }, "Copy link"));
  root.append(linkRow);
  root.append(h(doc, "p", { id: "copy-msg", class: "status", role: "status", "aria-live": "polite" }));
  if (url) {
    const p = h(doc, "p");
    p.append(h(doc, "a", { href: url, rel: "noopener noreferrer" }, "Open your ticket page"));
    root.append(p);
  }
  root.append(h(doc, "p", { class: data.emailed ? "" : "warn" }, emailedText(!!data.emailed, email, !!data.replayed)));
  if (data.ideas) root.append(h(doc, "p", { class: "ideas-coming" }, "We're drawing three ideas for you. We'll email you when they're ready to look at, usually within an hour or two."));
  root.append(h(doc, "p", { class: "keep-private" }, "Keep this link private: anyone with it can see your ticket."));
  return root;
}

export function saveDone(data, email, session, storage) {
  try {
    storage.setItem(DONE_KEY, JSON.stringify({ ticket: data.ticket, url: data.url, emailed: !!data.emailed, replayed: !!data.replayed, email, session, ...(data.ideas ? { ideas: true } : {}) }));
  } catch {
    /* fine: the success screen is already on the page */
  }
}

export function loadDone(storage) {
  try {
    const d = JSON.parse(storage.getItem(DONE_KEY) || "null");
    return d && Number.isInteger(d.ticket) && typeof d.url === "string" ? d : null;
  } catch {
    return null;
  }
}

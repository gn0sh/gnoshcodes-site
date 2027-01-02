// Ticket page (architecture §6.1 ticket.get / ticket.reply, §10 link format).
// Everything the server sends is rendered with textContent; links only when they are https.
import { call } from "./api.js";
import { STATUS_PATH, STATUS_SIDE, kindLabel, LIMITS, validateReply, clean } from "./validate.js";
import { renderProofs, CHANGE_MAX } from "./proofs.js";

// The filament row text, exactly as AC-10 words it. Do not edit without changing the spec.
export const FILAMENT_TEXT = "for educational purposes only - gnoshcodes doesn't charge for 3D prints";

export const FRAGMENT_RE = /^(\d{4,7})\.([A-Za-z0-9_-]{22})$/;
export const DESK_BODY_MAX = 2000; // §6 S1 item 6: the server never sends more; this is a backstop

export const STATUS_LABELS = {
  new: "Received",
  reviewing: "Brian is looking",
  queued: "In line to print",
  printing: "Printing now",
  ready: "Ready",
  done: "Done",
  waiting: "Waiting on you",
  cancelled: "Closed",
};

export const NOT_FOUND_TEXT = "We couldn't find that ticket. Check the link.";

// "#1101.<key>" (or without the #) → { ticket, key }, or null. No call is made when this is null.
export function parseFragment(hash) {
  let h = typeof hash === "string" ? hash : "";
  if (h.startsWith("#")) h = h.slice(1);
  const m = FRAGMENT_RE.exec(h);
  if (!m) return null;
  return { ticket: Number(m[1]), key: m[2] };
}

// Stepper model: one entry per main-path step with state done | current | todo, plus the side state if any.
export function stepperModel(status) {
  const s = STATUS_PATH.includes(status) || STATUS_SIDE.includes(status) ? status : "reviewing";
  const idx = STATUS_PATH.indexOf(s);
  const steps = STATUS_PATH.map((name, i) => ({
    name,
    label: STATUS_LABELS[name],
    state: idx < 0 ? "todo" : i < idx ? "done" : i === idx ? (name === "done" ? "done-current" : "current") : "todo",
  }));
  return { status: s, side: idx < 0 ? s : null, steps };
}

export function safeHttpsUrl(s) {
  if (typeof s !== "string" || !s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function fmtDate(iso, withTime) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return withTime
    ? d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
}

// need_by is a calendar date, not an instant: show it without shifting time zones.
function fmtYmd(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || "");
  if (!m) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.toLocaleDateString([], { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
}

function h(doc, tag, attrs, text) {
  const n = doc.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function str(v) {
  return typeof v === "string" ? v : v === null || v === undefined ? "" : String(v);
}

export function renderStepper(model, doc) {
  const wrap = h(doc, "div", { class: "stepper-wrap" });
  const ol = h(doc, "ol", { class: "stepper", "aria-label": "Progress" });
  for (const st of model.steps) {
    const li = h(doc, "li", { class: "step step-" + st.state });
    if (st.state === "current" || st.state === "done-current") li.setAttribute("aria-current", "step");
    const dot = h(doc, "span", { class: "dot", "aria-hidden": "true" });
    const label = h(doc, "span", { class: "step-label" }, st.label);
    const sr =
      st.state === "done" ? " (done)" : st.state === "current" || st.state === "done-current" ? " (now)" : "";
    li.append(dot, label);
    if (sr) li.append(h(doc, "span", { class: "sr" }, sr));
    ol.append(li);
  }
  wrap.append(ol);
  if (model.side) {
    const text =
      model.side === "waiting"
        ? "Waiting on you. Check the messages below."
        : "This request is closed.";
    wrap.append(h(doc, "p", { class: "side-state side-" + model.side }, text));
  }
  return wrap;
}

function detail(doc, dl, term, value) {
  if (value === null || value === undefined || value === "") return;
  dl.append(h(doc, "dt", null, term));
  const dd = h(doc, "dd");
  if (typeof value === "string") dd.textContent = value;
  else dd.append(value);
  dl.append(dd);
}

export function renderMessage(m, doc) {
  const desk = m.author === "desk";
  const li = h(doc, "li", { class: "msg " + (desk ? "msg-desk" : "msg-you") });
  if (m.id) li.setAttribute("data-id", str(m.id));
  const head = h(doc, "p", { class: "msg-head" });
  head.append(h(doc, "span", { class: "msg-who" }, desk ? "Print desk" : "You"));
  const when = fmtDate(m.at, true);
  if (when) head.append(h(doc, "span", { class: "msg-when" }, " · " + when));
  let body = str(m.body);
  if (desk && body.length > DESK_BODY_MAX) body = body.slice(0, DESK_BODY_MAX) + "…";
  li.append(head, h(doc, "p", { class: "msg-body" }, body));
  return li;
}

// Builds the ticket view (without the reply box, which is static in the page). Returns a detached element.
// fonts: the fonts.js module, needed only for a ticket with AI ideas.
export function renderTicket(t, doc, fonts = null) {
  const root = h(doc, "div", { class: "ticket" });
  const model = stepperModel(str(t.status).toLowerCase());

  const head = h(doc, "div", { class: "ticket-head" });
  head.append(h(doc, "p", { class: "ticket-title" }, str(t.title)));
  const meta = [kindLabel(t.kind, str(t.title))];
  const created = fmtDate(t.createdAt, false);
  if (created) meta.push("asked " + created);
  head.append(h(doc, "p", { class: "ticket-meta" }, meta.join(" · ")));
  root.append(head);

  if (model.status === "ready") {
    const banner = h(doc, "section", { class: "ready-banner", "aria-labelledby": "ready-h" });
    banner.append(h(doc, "h2", { id: "ready-h" }, "Ready for pickup"));
    if (t.readyNote) banner.append(h(doc, "p", { class: "ready-note" }, str(t.readyNote)));
    root.append(banner);
  }

  const proofs = renderProofs(t.proofs, doc, fonts);
  if (proofs) root.append(proofs);

  const statusSec = h(doc, "section", { class: "card", "aria-labelledby": "status-h" });
  statusSec.append(h(doc, "h2", { id: "status-h" }, "Status: " + STATUS_LABELS[model.status]));
  statusSec.append(renderStepper(model, doc));
  root.append(statusSec);

  if (t.filamentCost) {
    const fil = h(doc, "section", { class: "filament", "aria-label": "Filament" });
    const cost = h(doc, "p", { class: "filament-cost" }, "Filament cost: ");
    cost.append(h(doc, "span", null, str(t.filamentCost)));
    fil.append(cost, h(doc, "p", { class: "filament-row", "data-filament-row": "" }, FILAMENT_TEXT));
    root.append(fil);
  }

  const det = h(doc, "section", { class: "card", "aria-labelledby": "details-h" });
  det.append(h(doc, "h2", { id: "details-h" }, "What you asked for"));
  const dl = h(doc, "dl", { class: "details" });
  detail(doc, dl, "How many", t.quantity != null ? str(t.quantity) : "");
  const colors = Array.isArray(t.colors) ? t.colors.map(str) : [];
  detail(doc, dl, "Colors", colors.length === 1 && colors[0] === "any" ? "Any color" : colors.join(", "));
  detail(doc, dl, "Color note", str(t.colorNote));
  detail(doc, dl, "Size", str(t.size));
  detail(doc, dl, "Need it by", fmtYmd(t.needBy));
  const link = safeHttpsUrl(t.modelLink);
  if (link) {
    const a = h(doc, "a", { href: link, rel: "noopener noreferrer nofollow", referrerpolicy: "no-referrer" }, link);
    detail(doc, dl, "Model link", a);
  } else if (t.modelLink) {
    detail(doc, dl, "Model link", str(t.modelLink));
  }
  detail(doc, dl, "Notes", str(t.notes));
  detail(doc, dl, "Name", str(t.name));
  detail(doc, dl, "Email", str(t.emailMasked));
  det.append(dl);

  det.append(h(doc, "h3", null, "Files"));
  if (t.filesRemoved) {
    det.append(h(doc, "p", { class: "files-removed" }, "files removed"));
  } else if (Array.isArray(t.files) && t.files.length) {
    const ul = h(doc, "ul", { class: "files" });
    for (const f of t.files) {
      const role = f && f.role === "model" ? "Model: " : "Photo: ";
      ul.append(h(doc, "li", null, role + str(f && f.name)));
    }
    det.append(ul);
  } else {
    det.append(h(doc, "p", null, "No files attached."));
  }
  root.append(det);

  const thread = h(doc, "section", { class: "card", "aria-labelledby": "thread-h" });
  thread.append(h(doc, "h2", { id: "thread-h" }, "Messages"));
  const msgs = Array.isArray(t.messages) ? t.messages.filter((m) => m && (m.author === "desk" || m.author === "requester")) : [];
  const ol = h(doc, "ol", { class: "thread", id: "thread-list" });
  for (const m of msgs) ol.append(renderMessage(m, doc));
  thread.append(ol);
  const empty = h(doc, "p", { class: "thread-empty", id: "thread-empty" }, "No messages yet.");
  if (msgs.length) empty.hidden = true;
  thread.append(empty);
  root.append(thread);

  return root;
}

export function replyErrorText(error) {
  switch (error && error.code) {
    case "VALIDATION":
      return "Your reply needs some text, up to 2,000 characters.";
    case "BOT_CHECK":
      return "Please check your reply and try again in a moment.";
    case "RATE_LIMITED":
      return error.scope === "ticket"
        ? "Too many replies on this ticket today. Please try again tomorrow."
        : "Too many replies today. Please try again tomorrow.";
    case "INTERNAL":
      return `Something went wrong${error.ref ? ` (ref ${error.ref})` : ""}. Please try again.`;
    case "NETWORK":
    case "NOT_CONFIGURED":
      return error.message;
    default:
      return "Something went wrong. Please try again.";
  }
}

// Words for a click that changed nothing: the ticket was closed, or another tab was faster. moved: their text went to the reply box.
export function notAppliedText(moved) {
  return "That wasn't sent: this ticket changed in the meantime. Here is how it is now." + (moved ? " Your words are in the reply box below, if you still want to send them." : "");
}

// Words for an error from one of the three idea buttons.
export function proofErrorText(error) {
  const fields = (error && error.code === "VALIDATION" && error.fields) || {};
  if (fields.body === "too_long") return "Keep it to 1,000 characters or fewer.";
  if (fields.body) return "Tell us what should change.";
  if (fields.pick) return "Choose which one is closest.";
  return error && error.code === "VALIDATION" ? "Something went wrong. Please try again." : replyErrorText(error);
}

export function newMsgId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// ---- page wiring (browser only) ----

function init() {
  const $ = (id) => document.getElementById(id);
  const view = $("ticket-view");
  const stateBox = $("state");
  const stateText = $("state-text");
  const retryBtn = $("retry");
  const replySec = $("reply");
  const replyForm = $("reply-form");
  const replyBox = $("f-reply");
  const replyErr = $("e-reply");
  const replyBtn = $("send-reply");
  const closedNote = $("reply-closed");
  const counter = $("reply-count");
  const status = $("status");
  const refreshBtn = $("refresh");
  const title = $("ticket-h");

  let ref = null;
  let draftId = null; // one clientMsgId per draft, kept across retries until the reply lands
  let sending = false;

  function showState(text, { retry = false, busy = false } = {}) {
    stateBox.hidden = false;
    stateBox.setAttribute("aria-busy", busy ? "true" : "false");
    stateText.textContent = text;
    retryBtn.hidden = !retry;
  }

  function notFound() {
    view.textContent = "";
    view.hidden = true;
    replySec.hidden = true;
    refreshBtn.hidden = true;
    title.textContent = "Ticket not found";
    document.title = "Ticket not found · Print desk";
    showState(NOT_FOUND_TEXT);
  }

  function setReplyOpen(open) {
    replySec.hidden = false;
    replyForm.hidden = !open;
    closedNote.hidden = open;
  }

  let loading = false;
  let again = false; // a load asked for while one is in flight (e.g. a new link in this tab) runs once after it
  async function load({ announce = false } = {}) {
    if (loading) { again = true; return; }
    ref = parseFragment(location.hash);
    if (!ref) return notFound();
    if (view.hidden) showState("Loading your ticket…", { busy: true });
    loading = true;
    refreshBtn.setAttribute("aria-disabled", "true");
    const res = await call("ticket.get", { ticket: ref.ticket, key: ref.key });
    loading = false;
    refreshBtn.removeAttribute("aria-disabled");
    if (again) { again = false; return load({ announce }); }
    if (!res.ok) {
      if (res.error.code === "TICKET_NOT_FOUND") return notFound();
      if (view.hidden) return showState(replyErrorText(res.error), { retry: true });
      status.textContent = replyErrorText(res.error);
      return;
    }
    await show(res.data);
    if (announce) status.textContent = "Ticket updated.";
  }

  let fonts = null; // the two desk fonts, fetched only for a ticket with ideas
  async function show(t) {
    if (t.proofs && !fonts) {
      try {
        fonts = await import("./fonts.js");
      } catch {
        fonts = null; // the pictures still show, with plain letters
      }
    }
    const draft = readDraft();
    stateBox.hidden = true;
    view.textContent = "";
    view.append(renderTicket(t, document, fonts));
    view.hidden = false;
    refreshBtn.hidden = false;
    title.textContent = "Ticket #" + t.ticket;
    document.title = "Ticket #" + t.ticket + " · Print desk";
    setReplyOpen(t.canReply !== false);
    writeDraft(draft);
  }

  // ---- AI ideas (§18.5) ----
  let acting = false;
  const actIds = {}; // one clientMsgId per choice, kept until the answer lands, so a resend never counts twice

  // A change someone is typing survives "Check for updates".
  function readDraft() {
    const box = $("f-change");
    if (!box || $("change-form").hidden) return null;
    const base = view.querySelector('input[name="base"]:checked');
    return { text: box.value, base: base ? base.value : "" };
  }
  function writeDraft(d) {
    if (!d || !$("change-form")) return;
    openChange(true);
    $("f-change").value = d.text;
    view.querySelectorAll('input[name="base"]').forEach((r) => {
      r.checked = r.value === d.base;
    });
  }
  function openChange(on) {
    $("change-form").hidden = !on;
    $("change-open").setAttribute("aria-expanded", on ? "true" : "false");
  }
  function proofsError(text) {
    const n = $("proofs-error");
    n.textContent = text;
    n.hidden = !text;
    if (text) n.focus();
  }
  function fieldError(id, text) {
    $(id).textContent = text;
    $(id).hidden = !text;
  }

  async function act(action, fields, done) {
    if (acting || !ref) return;
    acting = true;
    const idKey = action + JSON.stringify(fields);
    if (!actIds[idKey]) actIds[idKey] = newMsgId();
    const buttons = Array.from(view.querySelectorAll("#proofs button"));
    buttons.forEach((b) => b.setAttribute("aria-disabled", "true"));
    proofsError("");
    status.textContent = "Sending…";
    const res = await call(action, { ticket: ref.ticket, key: ref.key, clientMsgId: actIds[idKey], hp: "", ...fields });
    acting = false;
    status.textContent = "";
    if (!res.ok) {
      buttons.forEach((b) => b.removeAttribute("aria-disabled"));
      if (res.error.code === "TICKET_NOT_FOUND") return notFound();
      return proofsError(proofErrorText(res.error));
    }
    delete actIds[idKey];
    // Say "done" only when this click is the reason (the server tells). Otherwise what they typed stays theirs.
    const applied = res.data.applied === true;
    if (applied && $("change-form")) openChange(false);
    await show(res.data);
    if (!applied) {
      const moved = !!fields.body && !$("change-form") && !replyForm.hidden && !replyBox.value;
      if (moved) {
        replyBox.value = fields.body;
        updateCount();
      }
      return proofsError(notAppliedText(moved));
    }
    $("proofs-h").focus();
    status.textContent = done(res.data.proofs);
  }

  view.addEventListener("click", (ev) => {
    const b = ev.target.closest ? ev.target.closest("button[data-act]") : null;
    if (!b || acting) return;
    const box = b.closest("[data-idea], .ask");
    const sure = box && box.querySelector(".sure");
    switch (b.getAttribute("data-act")) {
      case "ask-pick":
      case "ask-person":
        view.querySelectorAll(".sure").forEach((n) => (n.hidden = n !== sure));
        sure.querySelector("button").focus();
        break;
      case "not-yet":
        sure.hidden = true;
        box.querySelector("button").focus();
        break;
      case "pick":
        act("proof.pick", { pick: box.getAttribute("data-idea") }, () => "Done. You picked one.");
        break;
      case "person":
        act("proof.person", {}, () => "Done. Brian will look at it.");
        break;
      case "open-change":
        openChange($("change-form").hidden);
        if (!$("change-form").hidden) view.querySelector('input[name="base"]').focus();
        break;
    }
  });

  view.addEventListener("submit", (ev) => {
    if (ev.target.id !== "change-form") return;
    ev.preventDefault();
    if (acting) return;
    const base = view.querySelector('input[name="base"]:checked');
    const box = $("f-change");
    const body = clean(box.value);
    fieldError("e-base", base ? "" : "Choose which one is closest.");
    fieldError("e-change", !body ? "Tell us what should change." : body.length > CHANGE_MAX ? "Keep it to 1,000 characters or fewer." : "");
    if (!body || body.length > CHANGE_MAX) box.setAttribute("aria-invalid", "true");
    else box.removeAttribute("aria-invalid");
    if (!base) return view.querySelector('input[name="base"]').focus();
    if (!body || body.length > CHANGE_MAX) return box.focus();
    act("proof.change", { pick: base.value, body }, (p) => (p.state === "drawing" ? "Sent. We'll email you when the new ideas are here." : "Your message is with Brian."));
  });

  function updateCount() {
    const n = replyBox.value.length;
    counter.textContent = `${n} of ${LIMITS.reply} characters`;
  }

  replyBox.addEventListener("input", () => {
    updateCount();
    if (!replyErr.hidden) {
      replyErr.hidden = true;
      replyBox.removeAttribute("aria-invalid");
    }
  });

  function replyError(text) {
    replyErr.textContent = text;
    replyErr.hidden = false;
    replyBox.setAttribute("aria-invalid", "true");
    replyBox.focus();
  }

  replyForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (sending || !ref) return;
    const v = validateReply(replyBox.value);
    if (!v.ok) return replyError(replyErrorText({ code: "VALIDATION" }));
    if (!draftId) draftId = newMsgId();
    sending = true;
    replyBtn.setAttribute("aria-disabled", "true");
    replyBtn.setAttribute("aria-busy", "true");
    status.textContent = "Sending your reply…";
    const res = await call("ticket.reply", {
      ticket: ref.ticket,
      key: ref.key,
      body: v.body,
      clientMsgId: draftId,
      hp: $("reply-hp").value,
    });
    sending = false;
    replyBtn.removeAttribute("aria-disabled");
    replyBtn.removeAttribute("aria-busy");
    if (res.ok) {
      draftId = null;
      replyBox.value = "";
      updateCount();
      const list = $("thread-list");
      if (list && !list.querySelector(`[data-id="${CSS.escape(res.data.message.id)}"]`)) {
        list.append(renderMessage(res.data.message, document));
        const empty = $("thread-empty");
        if (empty) empty.hidden = true;
      }
      status.textContent = "Reply sent.";
      return;
    }
    status.textContent = "";
    const code = res.error.code;
    if (code === "TICKET_NOT_FOUND") return notFound();
    if (code === "TICKET_CLOSED") {
      setReplyOpen(false);
      status.textContent = "This ticket is closed for replies.";
      closedNote.focus();
      return;
    }
    replyError(replyErrorText(res.error));
  });

  retryBtn.addEventListener("click", () => load());
  refreshBtn.addEventListener("click", () => load({ announce: true }));
  window.addEventListener("hashchange", () => {
    view.hidden = true;
    load();
  });
  updateCount();
  load();
}

if (typeof document !== "undefined" && document.getElementById("ticket-view")) init();

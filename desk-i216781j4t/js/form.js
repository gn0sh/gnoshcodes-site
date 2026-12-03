// Request form (architecture §6.1 submit request shape, §6.3 rules). Entry module for index.html.
// Renders with textContent and createElement only.
import {
  PALETTE,
  LIMITS,
  normalizeRequest,
  validateRequest,
  messageFor,
  todayInChicago,
  addDays,
} from "./validate.js";
import { createGate, loadSession, SESSION_CODES } from "./gate.js";

// Order the error summary follows: the order of the fields on the page.
export const FIELD_ORDER = [
  "kind",
  "title",
  "modelLink",
  "model",
  "photos",
  "colors",
  "colorNote",
  "quantity",
  "size",
  "needBy",
  "notes",
  "name",
  "email",
];

// The element that takes focus for each field (fieldsets point at their first control).
export const FIELD_TARGET = {
  kind: "f-kind-0",
  colors: "f-color-any",
};

export const MIN_FILL_MS = 15000;

// Server or client `fields` map → ordered list for the summary and inline messages.
// Fields the page doesn't know (a newer server) still get a line, so nothing is silently dropped.
export function collectErrors(fields) {
  const keys = Object.keys(fields || {});
  keys.sort((a, b) => {
    const ia = FIELD_ORDER.indexOf(a), ib = FIELD_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return keys.map((field) => ({
    field,
    known: FIELD_ORDER.includes(field),
    target: FIELD_TARGET[field] || "f-" + field,
    message: messageFor(field, fields[field]),
  }));
}

// Words for non-field errors that can come back from submit (§6.2).
export function formErrorText(error) {
  switch (error && error.code) {
    case "BOT_CHECK":
      return "Please check your request and try again in a moment.";
    case "RATE_LIMITED":
      // scope "email": one ticket per email address per day. Any other or unknown scope reads as "day" (§6).
      return error.scope === "email"
        ? "There's already a request from this email today. Please try again tomorrow, or reply on your ticket page."
        : "The desk is busy today. Please try again tomorrow.";
    case "UPLOAD_INCOMPLETE":
      return "One of your files didn't finish uploading. Please add it again.";
    case "INTERNAL":
      return `Something went wrong${error.ref ? ` (ref ${error.ref})` : ""}. Please try again.`;
    case "NETWORK":
    case "NOT_CONFIGURED":
      return error.message;
    default:
      return "Something went wrong. Please try again.";
  }
}

// How long to hold a submit so it lands at least 15 s after the PIN (the server enforces this; §7).
export function minFillWait(unlockedAt, now = Date.now()) {
  if (!unlockedAt) return 0;
  return Math.max(0, unlockedAt + MIN_FILL_MS - now);
}

// ---- page wiring (browser only) ----

function el(tag, attrs, text) {
  const n = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}

function buildSwatches(container) {
  for (const [name, hex] of PALETTE) {
    const id = "f-color-" + name;
    const wrap = el("div", { class: "swatch" });
    const input = el("input", { type: "checkbox", id, name: "colors", value: name });
    const label = el("label", { for: id });
    const chip = el("span", { class: "chip", "aria-hidden": "true" });
    chip.style.setProperty("--chip", hex);
    if (name === "clear") chip.classList.add("chip-clear");
    label.append(chip, el("span", null, name));
    wrap.append(input, label);
    container.append(wrap);
  }
}

function readRaw(form) {
  const fd = new FormData(form);
  return {
    kind: fd.get("kind") || "",
    title: fd.get("title"),
    modelLink: fd.get("modelLink"),
    colors: fd.getAll("colors"),
    colorNote: fd.get("colorNote"),
    quantity: fd.get("quantity"),
    size: fd.get("size"),
    needBy: fd.get("needBy"),
    notes: fd.get("notes"),
    name: fd.get("name"),
    email: fd.get("email"),
  };
}

// The hook task F5 replaces: send the request, show the ticket. Returns the §6 envelope.
let submitHandler = async function notWiredYet() {
  return { ok: false, error: { code: "NOT_WIRED", message: "" } };
};
export function setSubmitHandler(fn) {
  submitHandler = fn;
}

function init() {
  const $ = (id) => document.getElementById(id);
  const form = $("request-form");
  const status = $("status");
  const summary = $("error-summary");
  const summaryList = $("error-summary-list");
  const sendBtn = $("send");
  const requestSection = $("request");
  let pendingResume = false;
  let sending = false;

  buildSwatches($("swatches"));
  const today = todayInChicago();
  $("f-needBy").min = today;
  $("f-needBy").max = addDays(today, LIMITS.needByDays);

  // "Any color" and the swatches exclude each other.
  const any = $("f-color-any");
  form.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t.name !== "colors") return;
    if (t === any && any.checked) {
      form.querySelectorAll('input[name="colors"]').forEach((c) => {
        if (c !== any) c.checked = false;
      });
    } else if (t !== any && t.checked) {
      any.checked = false;
    }
  });

  function clearErrors() {
    form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
    form.querySelectorAll(".field-error").forEach((n) => {
      n.textContent = "";
      n.hidden = true;
    });
    summary.hidden = true;
    summaryList.textContent = "";
    $("form-error").textContent = "";
    $("form-error").hidden = true;
  }

  function showFieldErrors(fields) {
    const list = collectErrors(fields);
    for (const e of list) {
      const holder = $("e-" + e.field);
      if (holder) {
        holder.textContent = e.message;
        holder.hidden = false;
      }
      const group = $("g-" + e.field);
      const ctl = group || $("f-" + e.field);
      if (ctl) ctl.setAttribute("aria-invalid", "true");
      const li = el("li");
      const a = el("a", { href: "#" + e.target }, e.message);
      a.addEventListener("click", (ev) => {
        const t = $(e.target);
        if (t) {
          ev.preventDefault();
          t.focus();
        }
      });
      li.append(a);
      summaryList.append(li);
    }
    summary.hidden = false;
    summary.focus();
  }

  function showFormError(text) {
    const n = $("form-error");
    n.textContent = text;
    n.hidden = false;
    n.focus();
  }

  const gate = createGate(
    {
      section: $("gate"),
      form: $("gate-form"),
      pin: $("pin"),
      hp: $("gate-hp"),
      button: $("unlock"),
      message: $("gate-msg"),
      intro: $("gate-reason"),
    },
    {
      onUnlock() {
        requestSection.hidden = false;
        if (pendingResume) {
          pendingResume = false;
          status.textContent = "You're back in. Sending your request again…";
          form.requestSubmit ? form.requestSubmit(sendBtn) : sendBtn.click();
        } else {
          $("request-h").focus();
        }
      },
    },
  );

  function askAgain(reason) {
    pendingResume = true;
    gate.ask(reason);
  }

  // What the page does with an error from submit (and, later, uploads). Exported via the hook below.
  function handleError(error) {
    if (SESSION_CODES.has(error.code)) {
      askAgain("Your session ended. Enter the PIN again and we'll carry on. What you typed is kept.");
      return;
    }
    if (error.code === "VALIDATION" && error.fields) {
      showFieldErrors(error.fields);
      return;
    }
    showFormError(formErrorText(error));
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (sending) return;
    clearErrors();
    status.textContent = "";
    const req = normalizeRequest(readRaw(form));
    const check = validateRequest(req, { today: todayInChicago() });
    if (!check.ok) {
      showFieldErrors(check.fields);
      return;
    }
    const session = loadSession();
    if (!session) {
      askAgain("Your session ended. Enter the PIN again and we'll carry on. What you typed is kept.");
      return;
    }
    sending = true;
    sendBtn.disabled = true;
    sendBtn.setAttribute("aria-busy", "true");
    try {
      const wait = minFillWait(session.unlockedAt);
      if (wait > 0) {
        status.textContent = "Sending…";
        await new Promise((r) => setTimeout(r, wait));
      }
      const res = await submitHandler(req, session, { hp: $("form-hp").value });
      if (res && !res.ok) {
        if (res.error.code === "NOT_WIRED") {
          status.textContent = "Your request looks complete. Sending isn't switched on in this build yet.";
        } else {
          handleError(res.error);
        }
      }
    } finally {
      sending = false;
      sendBtn.disabled = false;
      sendBtn.removeAttribute("aria-busy");
    }
  });

  if (loadSession()) {
    $("gate").hidden = true;
    requestSection.hidden = false;
  } else {
    $("gate").hidden = false;
    requestSection.hidden = true;
  }

  Object.assign(page, { handleError, showFieldErrors, askAgain });
}

// Filled by init(); lets the submit and upload code (tasks F4, F5) reuse the page's error handling.
export const page = {};

if (typeof document !== "undefined" && document.getElementById("request-form")) init();

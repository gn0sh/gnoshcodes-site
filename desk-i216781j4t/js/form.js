// Request form (architecture §6.1 submit request shape, §6.3 rules). Entry module for index.html.
// Renders with textContent and createElement only.
import {
  PALETTE,
  LIMITS,
  CUT_KIND,
  forServer,
  normalizeRequest,
  validateRequest,
  messageFor,
  todayInChicago,
  addDays,
} from "./validate.js";
import { createGate, loadSession, clearSession, SESSION_CODES } from "./gate.js";
import { checkModelFile, fileErrorText } from "./upload.js";
import { shrinkPhoto } from "./shrink.js";
import {
  sendRequest,
  submitErrorText,
  renderSuccess,
  saveDone,
  loadDone,
  DONE_KEY,
  minFillWait,
  MIN_FILL_MS,
} from "./submit.js";

export { minFillWait, MIN_FILL_MS };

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
    case "UPLOAD_INCOMPLETE":
      // scope "email": one ticket per email address per day. Any other or unknown scope reads as "day" (§6).
      return submitErrorText(error);
    case "INTERNAL":
      return `Something went wrong${error.ref ? ` (ref ${error.ref})` : ""}. Please try again.`;
    case "NETWORK":
    case "NOT_CONFIGURED":
      return error.message;
    default:
      return "Something went wrong. Please try again.";
  }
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
    craft: fd.get("craft") || "",
    surface: fd.get("surface"),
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

// The words that change when the request is for stickers or vinyl: element id -> [3D print, stickers or vinyl].
// The first of each pair is what index.html already says (test-web checks that).
export const WORDS = {
  "h-title": ['A few words, like "Dishwasher rack clip".', 'A few words, like "Name labels for jars".'],
  "l-modelLink": ["Link to the model", "Link to the design"],
  "l-photos": ["Photos", "Pictures or artwork"],
  "h-photos": [
    "Up to 3, for example of the broken part. We make them smaller on your device before sending.",
    "Up to 3: the picture you want, or something close to it. For words only, type them in Notes exactly as they should look.",
  ],
  "h-colors": ["Pick up to 6, or Any color.", "Pick up to 6, or Any color. Each vinyl color is its own layer, so one or two looks best."],
  "h-size": ['"As designed", or the size you need.', 'How big each one should be, like "2 inches wide". About 8 inches is the most.'],
};

export function formatBytes(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " bytes";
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
  // aria-disabled (not disabled) so keyboard focus stays on the button; clicks are ignored while busy.
  function setBusyBtn(on) {
    if (on) sendBtn.setAttribute("aria-disabled", "true");
    else sendBtn.removeAttribute("aria-disabled");
  }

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

  // Stickers and vinyl need no 3D model: swap the words and show their own questions.
  const linkHint = $("h-modelLink").textContent;
  // AI ideas (§18.1): offered only when the desk can draw them, and only while there is no file and no link. An older page, still in the
  // browser's cache, doesn't have these parts: then the form works as it did before.
  const ideaParts = ["g-ideas", "f-ideas", "l-notes", "r-notes", "h-notes"].every((id) => $(id));
  function ideasOffered() {
    if (!ideaParts) return false;
    const picked = form.querySelector('input[name="kind"]:checked');
    const session = loadSession();
    return !!session && session.ideas === true && !!picked && (picked.value === CUT_KIND || picked.value === "new print") && !model && !$("f-modelLink").value.trim();
  }
  const ideasOn = () => ideasOffered() && $("f-ideas").checked;
  function showIdeas() {
    if (!ideaParts) return;
    $("g-ideas").hidden = !ideasOffered();
    const on = ideasOn();
    $("l-notes").textContent = on ? "Describe what you want" : "Notes";
    $("r-notes").hidden = !on;
    $("h-notes").hidden = !on;
    $("f-notes").setAttribute("aria-describedby", on ? "h-notes e-notes" : "e-notes"); // a hidden hint would still be read aloud
  }
  if (ideaParts) $("f-ideas").addEventListener("change", showIdeas);
  $("f-modelLink").addEventListener("input", showIdeas);

  function showKind() {
    const picked = form.querySelector('input[name="kind"]:checked');
    const cut = !!picked && picked.value === CUT_KIND;
    $("g-cut").hidden = !cut;
    $("g-model").hidden = cut;
    for (const [id, [print, craft]] of Object.entries(WORDS)) $(id).textContent = cut ? craft : print;
    $("h-modelLink").textContent = cut ? "If you found it online. A picture below works too." : linkHint;
    if (cut && model && !sending) {
      model = null;
      renderFiles();
      status.textContent = "Model file removed. Stickers and vinyl don't need one.";
    }
    showIdeas();
  }
  form.addEventListener("change", (ev) => {
    if (ev.target.name === "kind") showKind();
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
        showIdeas();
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

  // What the page does with an error from submit or an upload.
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

  // ---- files (task F4): one model file, up to 3 photos; photos are shrunk as soon as they are picked ----
  let model = null; // { role, blob, name, uploadId, uploadedWith, resume, error, ui }
  const photos = [];
  let preparing = 0;

  function fileItem(entry, onRemove) {
    const li = el("li", { class: "file" });
    const name = el("span", { class: "file-name" }, entry.name);
    const size = el("span", { class: "file-size" }, formatBytes(entry.blob.size));
    const bar = el("progress", { max: "1", value: entry.uploadId ? "1" : "0", "aria-label": "Upload of " + entry.name });
    const remove = el("button", { type: "button", class: "btn btn-quiet btn-small", "aria-label": "Remove " + entry.name }, "Remove");
    remove.addEventListener("click", () => {
      if (sending) return;
      onRemove();
    });
    li.append(name, size, bar, remove);
    entry.ui = { li, bar, remove };
    return li;
  }

  function renderFiles() {
    const ml = $("model-list");
    ml.textContent = "";
    if (model) {
      ml.append(
        fileItem(model, () => {
          model = null;
          renderFiles();
          status.textContent = "Model file removed.";
          $("f-model").focus();
        }),
      );
    }
    const pl = $("photo-list");
    pl.textContent = "";
    photos.forEach((p, i) => {
      pl.append(
        fileItem(p, () => {
          photos.splice(i, 1);
          renderFiles();
          status.textContent = "Photo removed.";
          $("f-photos").focus();
        }),
      );
    });
    showIdeas(); // a model file takes the place of ideas
    $("f-photos").disabled = photos.length >= LIMITS.maxPhotos;
    $("h-photos-left").textContent =
      photos.length >= LIMITS.maxPhotos ? "That's 3 photos, the most one request can take." : "";
  }

  function fileError(field, text) {
    const holder = $("e-" + field);
    holder.textContent = text || "";
    holder.hidden = !text;
    if (text) $("f-" + field).setAttribute("aria-invalid", "true");
    else $("f-" + field).removeAttribute("aria-invalid");
  }

  $("f-model").addEventListener("change", (ev) => {
    const input = ev.target;
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    const code = checkModelFile(file.name, file.size);
    if (code) {
      fileError("model", fileErrorText({ code }, "model"));
      return;
    }
    fileError("model", "");
    model = { role: "model", blob: file, name: file.name };
    renderFiles();
    status.textContent = "Model file added: " + file.name;
  });

  $("f-photos").addEventListener("change", async (ev) => {
    const input = ev.target;
    const picked = Array.from(input.files || []);
    input.value = "";
    if (!picked.length) return;
    fileError("photos", "");
    const room = LIMITS.maxPhotos - photos.length - preparing;
    const take = picked.slice(0, Math.max(0, room));
    const problems = [];
    if (picked.length > take.length) problems.push("Only 3 photos fit, so we kept the first ones.");
    preparing += take.length;
    setBusyBtn(true);
    status.textContent = take.length > 1 ? "Getting your photos ready…" : "Getting your photo ready…";
    for (const file of take) {
      try {
        const out = await shrinkPhoto(file);
        photos.push({ role: "photo", blob: out.blob, name: out.name });
      } catch (e) {
        problems.push(file.name + ": " + fileErrorText({ code: e.code || "PHOTO_DECODE" }, "photo"));
      } finally {
        preparing--;
      }
    }
    setBusyBtn(preparing > 0);
    renderFiles();
    status.textContent = photos.length ? `${photos.length} of 3 photos ready.` : "";
    if (problems.length) fileError("photos", problems.join(" "));
  });

  function setSendingUi(on) {
    sending = on;
    setBusyBtn(on);
    if (on) sendBtn.setAttribute("aria-busy", "true");
    else sendBtn.removeAttribute("aria-busy");
    for (const f of [model, ...photos]) if (f && f.ui) f.ui.remove.disabled = on;
    $("f-model").disabled = on;
    $("f-photos").disabled = on || photos.length >= LIMITS.maxPhotos;
  }

  // ---- success screen (task F5) ----
  function showDone(done) {
    requestSection.hidden = true;
    $("gate").hidden = true;
    const box = $("done");
    box.textContent = "";
    box.append(renderSuccess(done, done.email, document));
    const again = el("button", { type: "button", class: "btn btn-quiet", id: "start-over" }, "Ask for another print");
    again.addEventListener("click", () => {
      try {
        sessionStorage.removeItem(DONE_KEY);
      } catch {
        /* ignore */
      }
      clearSession();
      location.reload();
    });
    const p = el("p");
    p.append(again);
    box.append(p);
    box.hidden = false;
    $("copy-link").addEventListener("click", async () => {
      const field = $("ticket-link");
      const msg = $("copy-msg");
      try {
        await navigator.clipboard.writeText(field.value);
        msg.textContent = "Link copied.";
      } catch {
        field.focus();
        field.select();
        msg.textContent = "Your link is selected. Copy it with your device's copy command.";
      }
    });
    $("success-h").focus();
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (sending || preparing > 0) return;
    clearErrors();
    status.textContent = "";
    // The session first: whether ideas are offered (and so what is required) depends on it.
    const session = loadSession();
    if (!session) {
      askAgain("Your session ended. Enter the PIN again and we'll carry on. What you typed is kept.");
      return;
    }
    const req = normalizeRequest(forServer(readRaw(form)));
    const ideas = ideasOn();
    if (ideas) req.ideas = true;
    const check = validateRequest(req, {
      today: todayInChicago(),
      modelUploads: model ? 1 : 0,
      photoUploads: photos.length,
      ideas,
    });
    if (!check.ok) {
      showFieldErrors(check.fields);
      return;
    }
    setSendingUi(true);
    let res;
    try {
      res = await sendRequest({
        req,
        session,
        hp: $("form-hp").value,
        files: [model, ...photos].filter(Boolean),
        onStatus(text, entry, fraction) {
          if (text) status.textContent = text;
          if (entry && entry.ui && fraction !== undefined) entry.ui.bar.value = fraction;
        },
      });
    } finally {
      setSendingUi(false);
    }
    status.textContent = "";
    if (res.ok) {
      try {
        saveDone(res.data, req.email, session.session, sessionStorage);
      } catch {
        /* ignore */
      }
      showDone({ ...res.data, email: req.email });
      return;
    }
    if (res.error.code === "FILES") {
      const f = res.error.file;
      fileError(f.role === "model" ? "model" : "photos", f.error);
      showFormError(f.error);
      return;
    }
    if (ideas && res.error.code === "VALIDATION" && res.error.fields && res.error.fields.modelLink) {
      // The desk stopped drawing ideas while this form was open.
      $("f-ideas").checked = false;
      showIdeas();
      status.textContent = "The desk can't draw ideas right now, so a new print needs a link or a model file.";
    }
    handleError(res.error);
  });

  let done = null;
  try {
    done = loadDone(sessionStorage);
  } catch {
    done = null;
  }
  if (done) {
    showDone(done);
  } else if (loadSession()) {
    $("gate").hidden = true;
    requestSection.hidden = false;
  } else {
    $("gate").hidden = false;
    requestSection.hidden = true;
  }

  showKind(); // a browser may bring back the last choice on reload
  Object.assign(page, { handleError, showFieldErrors, askAgain });
}

// Filled by init(); lets the submit and upload code (tasks F4, F5) reuse the page's error handling.
export const page = {};

if (typeof document !== "undefined" && document.getElementById("request-form")) init();

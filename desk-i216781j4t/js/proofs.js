// The AI ideas on the ticket page (architecture §18.5). Builds the section and its pictures; ticket.js sends what people choose.
// Text goes in with textContent only. A drawing is never part of the page: it is checked again here, then shown as an image, and
// an image can't run anything or load anything.
import { proofCheck, proofMend, PROOF_SVG_NS } from "./proof-check.js";

export const CHANGE_MAX = 1000;

function h(doc, tag, attrs, text) {
  const n = doc.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

const str = (v) => (typeof v === "string" ? v : "");

function base64(text) {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

// An image address for one drawing, or null when it doesn't pass. fonts: the fonts.js module, or null while it isn't there.
export function pictureUrl(svg, kind, fonts) {
  const mended = proofMend(svg, kind);
  if (proofCheck(mended, kind).bad.length) return null;
  const faces = fonts
    ? Object.entries(fonts.PROOF_FONTS)
        .filter(([name]) => mended.includes(name))
        .map(([name, data]) => `@font-face{font-family:"${name}";src:url(data:${fonts.PROOF_FONT_TYPE};base64,${data})}`)
        .join("")
    : "";
  const open = /^\s*<svg\b[^>]*>/.exec(mended)[0];
  const head = /\sxmlns\s*=/.test(open) ? open : open.replace("<svg", `<svg xmlns="${PROOF_SVG_NS}"`);
  return "data:image/svg+xml;base64," + base64(head + (faces ? `<style>${faces}</style>` : "") + mended.slice(open.length));
}

export const sizeText = (size) => str(size).replace(" x ", " × ") + (size ? " mm" : "");

// The sentence under the heading, for every state.
export function stateText(p) {
  const left = p.changesLeft;
  if (p.closed) return p.state === "approved" ? "This is the one you picked." : "This request is closed.";
  if (p.state === "drawing") {
    return p.round > 1
      ? "We're working on your change. We'll email you when the new ideas are here, usually within an hour or two."
      : "We're drawing three ideas for you. We'll email you when they're here, usually within an hour or two.";
  }
  if (p.state === "approved") {
    return p.kind === "sketch" ? "Great choice. Brian will turn this sketch into a real part." : "Great choice. It's in line to be made.";
  }
  if (p.state === "person" && p.canPick) return "We couldn't draw that change, so Brian is taking it from here. You can still pick any of the ideas below.";
  if (p.state === "person") return "Brian is taking it from here. Anything Brian should know? Write it in the reply box below.";
  if (!p.canPick) return "The pictures can't be shown right now. Please try again later, or ask Brian.";
  if (left < 1) return "These are the last ideas. Pick the one you like, or ask Brian to take it from here.";
  return `Pick the one you like, or tell us what to change. You have ${left} ${left === 1 ? "round" : "rounds"} of changes left.`;
}

const HEADINGS = { drawing: "Your ideas are being drawn", waiting: "Your ideas are here", approved: "You picked one", person: "Brian has this one" };

function ideaCard(doc, idea, n, p, fonts) {
  const li = h(doc, "li", { class: "idea" + (p.pick === idea.id ? " idea-picked" : "") });
  const url = pictureUrl(idea.svg, p.kind, fonts);
  const name = str(idea.name);
  if (url) li.append(h(doc, "img", { src: url, alt: `Idea ${n}: ${name}. ${str(idea.note)}`, class: "idea-pic idea-" + p.kind }));
  else li.append(h(doc, "p", { class: "idea-missing" }, "This picture can't be shown."));
  li.append(h(doc, "p", { class: "idea-name" }, name));
  li.append(h(doc, "p", { class: "idea-note" }, str(idea.note)));
  if (idea.size && p.kind !== "sketch") li.append(h(doc, "p", { class: "idea-size" }, sizeText(idea.size)));
  if (p.canPick && url) {
    const row = h(doc, "div", { class: "idea-do", "data-idea": idea.id });
    row.append(h(doc, "button", { type: "button", class: "btn btn-small", "data-act": "ask-pick", "aria-label": "Make this one: " + name }, "Make this one"));
    // Hidden until "Make this one" is pressed: one wrong tap should never order something.
    const sure = h(doc, "div", { class: "sure", role: "group", "aria-label": "Are you sure?" });
    sure.hidden = true;
    sure.append(h(doc, "p", null, `Make "${name}"? This ends the changes.`));
    sure.append(h(doc, "button", { type: "button", class: "btn btn-small", "data-act": "pick" }, "Yes, make it"));
    sure.append(h(doc, "button", { type: "button", class: "btn btn-quiet btn-small", "data-act": "not-yet" }, "Not yet"));
    row.append(sure);
    li.append(row);
  }
  return li;
}

function ideaList(doc, ideas, p, fonts) {
  const ul = h(doc, "ul", { class: "ideas" });
  ideas.forEach((idea, i) => ul.append(ideaCard(doc, idea, i + 1, p, fonts)));
  return ul;
}

function changeForm(doc, ideas) {
  const wrap = h(doc, "div", { class: "change" });
  wrap.append(h(doc, "button", { type: "button", class: "btn btn-quiet", id: "change-open", "data-act": "open-change", "aria-expanded": "false", "aria-controls": "change-form" }, "Change something"));
  const form = h(doc, "form", { id: "change-form", novalidate: "" });
  form.hidden = true;
  const set = h(doc, "fieldset", { class: "field" });
  set.append(h(doc, "legend", null, "Which one is closest?"));
  const list = h(doc, "div", { class: "choices" });
  ideas.forEach((idea, i) => {
    const id = "f-base-" + i;
    const c = h(doc, "div", { class: "choice" });
    c.append(h(doc, "input", { type: "radio", id, name: "base", value: idea.id, "aria-describedby": "e-base" }), h(doc, "label", { for: id }, str(idea.name)));
    list.append(c);
  });
  set.append(list);
  const eb = h(doc, "p", { id: "e-base", class: "field-error" });
  eb.hidden = true;
  set.append(eb);
  const field = h(doc, "div", { class: "field" });
  field.append(h(doc, "label", { for: "f-change" }, "What should change?"));
  field.append(h(doc, "p", { class: "hint", id: "h-change" }, 'Say what you like and what should be different, like "I love the cat, but make it gray". The AI service reads this too, so please leave out private details.'));
  field.append(h(doc, "textarea", { id: "f-change", name: "body", rows: "4", maxlength: String(CHANGE_MAX), "aria-describedby": "h-change e-change" }));
  const ec = h(doc, "p", { id: "e-change", class: "field-error" });
  ec.hidden = true;
  field.append(ec);
  form.append(set, field, h(doc, "button", { type: "submit", class: "btn", id: "send-change" }, "Send the change"));
  wrap.append(form);
  return wrap;
}

// The whole section, or null for a ticket without ideas.
export function renderProofs(p, doc, fonts = null) {
  if (!p || typeof p !== "object" || !Object.hasOwn(HEADINGS, p.state)) return null;
  const sets = (Array.isArray(p.sets) ? p.sets : []).filter((s) => s && Array.isArray(s.ideas) && s.ideas.length);
  const root = h(doc, "section", { class: "card proofs proofs-" + p.state + (sets.length && p.state !== "approved" ? " proofs-wide" : ""), "aria-labelledby": "proofs-h", id: "proofs" });
  root.append(h(doc, "h2", { id: "proofs-h", tabindex: "-1" }, p.closed && p.state !== "approved" ? "Your ideas" : HEADINGS[p.state]));
  const err = h(doc, "p", { class: "form-error", id: "proofs-error", role: "alert", tabindex: "-1" });
  err.hidden = true;
  root.append(err, h(doc, "p", { class: "proofs-state" }, stateText(p)));
  const all = sets.flatMap((s) => s.ideas);

  if (p.state === "approved") {
    const picked = all.filter((i) => i.id === p.pick);
    if (picked.length) root.append(ideaList(doc, picked, p, fonts));
    return root;
  }
  if (sets.length && p.kind === "sketch") {
    root.append(h(doc, "p", { class: "note" }, "These are sketches of the idea. The real part will look a little different."));
  }
  const newest = sets[sets.length - 1];
  if (newest) root.append(ideaList(doc, newest.ideas, p, fonts));
  const earlier = sets.slice(0, -1).reverse();
  if (earlier.length) {
    const d = h(doc, "details", { class: "earlier" });
    d.append(h(doc, "summary", null, `Earlier ideas (${earlier.reduce((n, s) => n + s.ideas.length, 0)})`));
    for (const s of earlier) d.append(ideaList(doc, s.ideas, p, fonts));
    root.append(d);
  }
  const more = h(doc, "div", { class: "proofs-more" });
  if (p.state === "waiting" && p.canPick && p.changesLeft > 0 && newest) more.append(changeForm(doc, newest.ideas));
  if (!p.closed && (p.state === "waiting" || p.state === "drawing")) {
    const ask = h(doc, "div", { class: "ask" });
    ask.append(h(doc, "button", { type: "button", class: "btn btn-quiet", "data-act": "ask-person" }, "Ask Brian instead"));
    const sure = h(doc, "div", { class: "sure", role: "group", "aria-label": "Are you sure?" });
    sure.hidden = true;
    sure.append(h(doc, "p", null, "Brian takes it from here, and there are no more AI ideas for this ticket."));
    sure.append(h(doc, "button", { type: "button", class: "btn btn-small", "data-act": "person" }, "Yes, ask Brian"));
    sure.append(h(doc, "button", { type: "button", class: "btn btn-quiet btn-small", "data-act": "not-yet" }, "Not yet"));
    ask.append(sure);
    more.append(ask);
  }
  root.append(more);
  return root;
}

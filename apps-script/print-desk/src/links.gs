/**
 * Ticket links (§10). Key = base64url (no padding) of the first 16 bytes of
 * Utilities.computeHmacSha256Signature(value = "<n>:<nonce>", key = LINK_SECRET): value first, key second, both
 * UTF-8 strings, the 64-hex secret used as text. 22 characters, 128 bits. Test vector in test/links.test.mjs.
 * The key is checked before anything else in ticket.get / ticket.reply, and every failure is the same
 * TICKET_NOT_FOUND (S1 finding 13).
 */

const LINK_FRAGMENT_ = /^(\d{4,7})\.([A-Za-z0-9_-]{22})$/;
const NONCE_ = /^[0-9a-f]{32}$/;

function linkKey_(n, nonce) {
  const secret = getProp_(PROP.LINK_SECRET);
  if (!secret) throw new Error('LINK_SECRET missing: run setup');
  const mac = Utilities.computeHmacSha256Signature(String(n) + ':' + String(nonce), secret);
  return base64UrlNoPad_(mac.slice(0, 16));
}

function ticketUrl_(n, nonce) {
  return TICKET_PAGE_URL + '#' + n + '.' + linkKey_(n, nonce);
}

/** The current link of a ticket record, or null if its nonce is blank or malformed (no link can be made). */
function ticketLinkFor_(ticket) {
  const nonce = String(ticket.sys_link_nonce === undefined || ticket.sys_link_nonce === null ? '' : ticket.sys_link_nonce);
  if (!NONCE_.test(nonce)) return null;
  return ticketUrl_(Number(ticket.ticket), nonce);
}

/**
 * Resolves `ticket` + `key` from a request to a ticket record, or throws TICKET_NOT_FOUND for every failure
 * alike: bad format, unknown number, blank or short nonce, wrong or revoked key, closed ≥ 60 days.
 */
function ticketFromLink_(ticketParam, keyParam) {
  if ((typeof ticketParam !== 'number' && typeof ticketParam !== 'string') || typeof keyParam !== 'string') {
    throw deskError_('TICKET_NOT_FOUND');
  }
  const m = LINK_FRAGMENT_.exec(String(ticketParam) + '.' + keyParam);
  if (!m) throw deskError_('TICKET_NOT_FOUND');
  const n = Number(m[1]);
  const ticket = loadTicket_(n);
  if (!ticket) throw deskError_('TICKET_NOT_FOUND');
  const nonce = String(ticket.sys_link_nonce);
  // A blank or short nonce never yields a key (so a cleared cell can't open the ticket with HMAC("<n>:")).
  if (!NONCE_.test(nonce)) throw deskError_('TICKET_NOT_FOUND');
  if (!constantTimeEqual_(linkKey_(n, nonce), m[2])) throw deskError_('TICKET_NOT_FOUND');
  if (closedLongAgo_(ticket)) throw deskError_('TICKET_NOT_FOUND');
  return ticket;
}

/** done/cancelled with sys_closed_at at least 60 days ago (§11.1). Reopening clears sys_closed_at (tick). */
function closedLongAgo_(ticket) {
  const status = normalizeStatus_(ticket.status);
  if (status !== 'done' && status !== 'cancelled') return false;
  const closedAt = cellDate_(ticket.sys_closed_at);
  if (!closedAt) return false;
  return Date.now() - closedAt.getTime() >= LIMITS.linkClosedDays * 24 * 60 * 60 * 1000;
}

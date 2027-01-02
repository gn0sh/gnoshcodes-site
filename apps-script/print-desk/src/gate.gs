/**
 * Gate, lockout, sessions and daily counters (architecture §7, §5.1; S1 findings 2, 5, 7).
 * - health says nothing about the gate (finding 5).
 * - gate.unlock: honeypot, closed/weak PIN, global lockout (Script Properties), constant-time SHA-256 compare.
 * - Sessions are HMAC-signed tokens keyed on HMAC_SECRET and the PIN hash, so a PIN change ends them all. A lock
 *   never ends an issued session: session checks don't read GATE_LOCKED_UNTIL.
 */

function actionHealth_(req) {
  return { service: SERVICE_NAME, v: API_VERSION };
}

function actionGateUnlock_(req) {
  if (typeof req.pin !== 'string' || req.pin.length > 64) throw deskError_('BAD_REQUEST');
  if (req.hp !== undefined && req.hp !== null && typeof req.hp !== 'string') throw deskError_('BAD_REQUEST');
  // Not counted as a wrong PIN (§7 step 1).
  if (req.hp) throw deskError_('BOT_CHECK');

  let lockMailRow = null;
  const result = withScriptLock_(function () {
    const p = scriptProps_();
    const pin = deskPin_();
    if (pin === null) throw deskError_('GATE_CLOSED');

    const now = Date.now();
    const lockedUntil = Number(p.getProperty(PROP.GATE_LOCKED_UNTIL) || 0);
    if (lockedUntil && now < lockedUntil) {
      throw deskError_('GATE_LOCKED', { retryAfter: isoUtc_(new Date(lockedUntil)) });
    }
    if (lockedUntil) p.deleteProperty(PROP.GATE_LOCKED_UNTIL);

    const right = constantTimeEqual_(sha256Hex_(normalizePin_(req.pin)), sha256Hex_(pin));
    if (!right) {
      const fails = recentGateFails_(now);
      fails.push(now);
      if (fails.length >= LIMITS.gateFailsToLock) {
        p.setProperty(PROP.GATE_LOCKED_UNTIL, String(now + LIMITS.gateLockMs));
        p.deleteProperty(PROP.GATE_FAILS);
        const mailedAt = Number(p.getProperty(PROP.GATE_LOCK_MAILED_AT) || 0);
        const mail = !mailedAt || now - mailedAt >= LIMITS.lockMailEveryMs;
        logEvent_({ level: 'warn', action: 'gate.unlock', code: 'GATE_LOCK', detail: mail ? 'owner emailed' : 'repeat lock, not emailed' });
        if (mail) {
          p.setProperty(PROP.GATE_LOCK_MAILED_AT, String(now));
          lockMailRow = queueMail_('lockout', '', '');
        }
      } else {
        p.setProperty(PROP.GATE_FAILS, JSON.stringify(fails));
      }
      return null;
    }
    p.deleteProperty(PROP.GATE_FAILS);
    return issueSession_(pin, now);
  });

  if (result === null) {
    // The lockout email goes out after the lock is released; if it can't, tick sends it from the outbox.
    if (lockMailRow) trySendOutboxRow_(lockMailRow);
    throw deskError_('PIN_WRONG');
  }
  const out = {
    session: result.token,
    expiresAt: isoUtc_(new Date(result.exp * 1000)),
    chunkSize: LIMITS.chunkSize,
    limits: {
      modelMaxBytes: LIMITS.modelMaxBytes,
      photoMaxBytes: LIMITS.photoMaxBytes,
      maxPhotos: LIMITS.maxPhotos,
      noteMax: LIMITS.noteMax,
    },
  };
  // Only a desk that can draw ideas says so (§18.3); the form then offers them.
  if (proofsOn_()) out.ideas = true;
  return out;
}

/** Input and stored PIN are compared after trim and NFC (§7 step 4). */
function normalizePin_(pin) {
  return String(pin).trim().normalize('NFC');
}

/**
 * The usable PIN, or null when the desk is closed: PIN unset, shorter than 6, weak, or DESK_OPEN set to anything but
 * blank or `true` (§7 step 2).
 * The PIN is never logged or returned.
 */
function deskPin_() {
  const p = scriptProps_();
  const open = p.getProperty(PROP.DESK_OPEN);
  // Fail closed (M1 review CR#3): only unset, blank or `true` leave the desk open; a typo like `flase` or `no` closes it.
  if (open !== null && ['', 'true'].indexOf(String(open).trim().toLowerCase()) < 0) return null;
  const raw = p.getProperty(PROP.PIN);
  if (raw === null) return null;
  const pin = normalizePin_(raw);
  if (pin.length < 6 || isWeakPin_(pin)) return null;
  return pin;
}

/**
 * Weak (§7, S1 finding 7), compared lowercased after trim: one repeated character; a run of consecutive
 * ascending or descending digits or letters (digits may wrap 9-0, as in 1234567890); a repeat of a 1-3
 * character block; or in WEAK_PINS.
 */
function isWeakPin_(pin) {
  const s = String(pin).trim().toLowerCase();
  if (s.length === 0) return true;
  if (/^(.)\1*$/.test(s)) return true;
  if (/^(.{1,3})\1+$/.test(s)) return true;
  if (WEAK_PINS.indexOf(s) >= 0) return true;
  return isSequential_(s);
}

function isSequential_(s) {
  if (s.length < 2) return false;
  const digits = /^[0-9]+$/.test(s);
  const letters = /^[a-z]+$/.test(s);
  if (!digits && !letters) return false;
  function step(a, b) {
    let d = b.charCodeAt(0) - a.charCodeAt(0);
    if (digits && a === '9' && b === '0') d = 1;
    if (digits && a === '0' && b === '9') d = -1;
    return d;
  }
  const dir = step(s.charAt(0), s.charAt(1));
  if (dir !== 1 && dir !== -1) return false;
  for (let i = 1; i < s.length; i += 1) {
    if (step(s.charAt(i - 1), s.charAt(i)) !== dir) return false;
  }
  return true;
}

/** Wrong-PIN times within the last 15 minutes (a malformed property counts as none). */
function recentGateFails_(now) {
  let list = [];
  try {
    const parsed = JSON.parse(getProp_(PROP.GATE_FAILS) || '[]');
    if (Array.isArray(parsed)) list = parsed;
  } catch (err) {
    list = [];
  }
  return list
    .map(Number)
    .filter(function (t) {
      return Number.isFinite(t) && t > now - LIMITS.gateFailWindowMs && t <= now;
    });
}

/** Session signing key (§7): HMAC_SECRET + "|" + hex(SHA-256(PIN)). Changing the PIN changes the key. */
function sessionKey_(pin) {
  const secret = getProp_(PROP.HMAC_SECRET);
  if (!secret) throw new Error('HMAC_SECRET missing: run setup');
  return secret + '|' + sha256Hex_(pin);
}

function signSessionPayload_(payload, pin) {
  return base64UrlNoPad_(Utilities.computeHmacSha256Signature(payload, sessionKey_(pin)));
}

/** Issues `v1.<payload>.<sig>` with a fresh 32-hex sid, valid for 2 hours. */
function issueSession_(pin, nowMs) {
  const iat = Math.floor(nowMs / 1000);
  const claims = { sid: randomHex_(32), iat: iat, exp: iat + LIMITS.sessionSeconds };
  const payload = base64UrlNoPad_(Utilities.newBlob(JSON.stringify(claims)).getBytes());
  return { token: 'v1.' + payload + '.' + signSessionPayload_(payload, pin), sid: claims.sid, iat: claims.iat, exp: claims.exp };
}

/**
 * Verifies a session token: signature first (constant time), then expiry. Returns {sid, iat, exp}.
 * SESSION_INVALID: malformed, bad signature, PIN changed, or the desk closed (PIN removed or weak, DESK_OPEN=false).
 * SESSION_EXPIRED: valid signature, past exp. The gate lockout is deliberately not consulted (§7).
 */
function verifySession_(token) {
  if (typeof token !== 'string' || token.length > 512) throw deskError_('SESSION_INVALID');
  const m = /^v1\.([A-Za-z0-9_-]{16,400})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) throw deskError_('SESSION_INVALID');
  const pin = deskPin_();
  if (pin === null) throw deskError_('SESSION_INVALID');
  if (!constantTimeEqual_(signSessionPayload_(m[1], pin), m[2])) throw deskError_('SESSION_INVALID');
  let claims;
  try {
    claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(padBase64_(m[1]))).getDataAsString());
  } catch (err) {
    throw deskError_('SESSION_INVALID');
  }
  if (
    !claims ||
    typeof claims.sid !== 'string' ||
    !/^[0-9a-f]{32}$/.test(claims.sid) ||
    !Number.isInteger(claims.iat) ||
    !Number.isInteger(claims.exp)
  ) {
    throw deskError_('SESSION_INVALID');
  }
  if (claims.exp <= Math.floor(Date.now() / 1000)) throw deskError_('SESSION_EXPIRED');
  return { sid: claims.sid, iat: claims.iat, exp: claims.exp };
}

function padBase64_(s) {
  const r = s.length % 4;
  return r === 0 ? s : s + '===='.slice(r);
}

/**
 * Today's counters (§5.1 DAY_COUNTERS, script time zone). A new day or an unreadable value starts from zero.
 * Callers that change a counter hold the script lock.
 */
function dayCounters_() {
  const today = todayLocal_();
  const fresh = { day: today, tickets: 0, uploadBytes: 0, uploadStarts: 0, replies: 0, ownerMails: 0 };
  let c = null;
  try {
    c = JSON.parse(getProp_(PROP.DAY_COUNTERS) || 'null');
  } catch (err) {
    c = null;
  }
  if (!c || typeof c !== 'object' || c.day !== today) return fresh;
  Object.keys(fresh).forEach(function (k) {
    if (k !== 'day' && !(Number.isFinite(Number(c[k])) && Number(c[k]) >= 0)) c[k] = 0;
    else if (k !== 'day') c[k] = Number(c[k]);
  });
  return c;
}

/**
 * Adds `by` (default 1; negative for a refund, §8.1.1 R2) to one of today's counters, never below 0. The caller
 * holds the script lock. A failed write throws (callers rely on that: no Drive PUT without a durable reservation).
 * Returns the new value.
 */
function bumpDayCounter_(field, by) {
  const c = dayCounters_();
  c[field] = Math.max(0, (Number(c[field]) || 0) + (by === undefined ? 1 : by));
  setProp_(PROP.DAY_COUNTERS, JSON.stringify(c));
  return c[field];
}

/** Optional Script Property limit (§5.1) with its default. */
function limit_(name) {
  return intProp_(name, LIMIT_DEFAULTS[name]);
}

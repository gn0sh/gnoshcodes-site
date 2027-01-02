/**
 * doPost router (§6): parses the envelope, checks size and version, dispatches the action, and maps
 * exceptions to error codes. Always answers HTTP 200 with {ok, data} or {ok:false, error}.
 */

function doGet(e) {
  return jsonOutput_(routeRequest_({ v: API_VERSION, action: 'health' }));
}

function doPost(e) {
  const body = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : null;
  return jsonOutput_(handleBody_(body));
}

function handleBody_(body) {
  if (body === null || body.length === 0 || body.length > MAX_BODY_CHARS) return errorEnvelope_('BAD_REQUEST');
  let req;
  try {
    req = JSON.parse(body);
  } catch (err) {
    return errorEnvelope_('BAD_REQUEST');
  }
  return routeRequest_(req);
}

function routeRequest_(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return errorEnvelope_('BAD_REQUEST');
  // The proof actions (§18.3) exist only for a desk that has the proof columns; otherwise they are unknown, as before.
  const known = typeof req.action === 'string' && (ACTIONS.indexOf(req.action) >= 0 || PROOF_ACTIONS.indexOf(req.action) >= 0);
  if (req.v !== API_VERSION || !known) {
    return errorEnvelope_('BAD_REQUEST');
  }
  try {
    const handler = actionHandler_(req.action);
    if (!handler) throw new Error('action not implemented yet: ' + req.action);
    if (PROOF_ACTIONS.indexOf(req.action) >= 0 && !proofTickets_()) return errorEnvelope_('BAD_REQUEST');
    return { ok: true, data: handler(req) };
  } catch (err) {
    if (isDeskError_(err)) return errorEnvelope_(err.deskCode, err.extra);
    const ref = randomHex_(8);
    reportInternal_(req.action, ref, err);
    return errorEnvelope_('INTERNAL', { ref: ref });
  }
}

/**
 * Action name -> handler. Handlers land task by task (B3-B6); until then an action answers INTERNAL.
 * `typeof` keeps a not-yet-written handler from being a ReferenceError.
 */
function actionHandler_(action) {
  switch (action) {
    case 'health':
      return typeof actionHealth_ === 'function' ? actionHealth_ : null;
    case 'gate.unlock':
      return typeof actionGateUnlock_ === 'function' ? actionGateUnlock_ : null;
    case 'upload.start':
      return typeof actionUploadStart_ === 'function' ? actionUploadStart_ : null;
    case 'upload.chunk':
      return typeof actionUploadChunk_ === 'function' ? actionUploadChunk_ : null;
    case 'submit':
      return typeof actionSubmit_ === 'function' ? actionSubmit_ : null;
    case 'ticket.get':
      return typeof actionTicketGet_ === 'function' ? actionTicketGet_ : null;
    case 'ticket.reply':
      return typeof actionTicketReply_ === 'function' ? actionTicketReply_ : null;
    case 'proof.pick':
      return actionProofPick_;
    case 'proof.change':
      return actionProofChange_;
    case 'proof.person':
      return actionProofPerson_;
    default:
      return null;
  }
}

/** {ok:false, error:{code, message, ...extra}}; extra can't override code or message. */
function errorEnvelope_(code, extra) {
  const error = {};
  if (extra) {
    Object.keys(extra).forEach(function (k) {
      error[k] = extra[k];
    });
  }
  error.code = code;
  error.message = ERROR_MESSAGES[code] || ERROR_MESSAGES.INTERNAL;
  return { ok: false, error: error };
}

/**
 * Logs an unexpected exception with its ref (the ref is shown to the user so the two can be matched).
 * Only the ref and the error's type name: never the message or stack, which can carry URIs, addresses or
 * input (§5.2).
 */
function reportInternal_(action, ref, err) {
  const name = err && /^[A-Za-z]{1,40}$/.test(String(err.name)) ? String(err.name) : 'Error';
  logEvent_({ level: 'error', action: action, code: 'INTERNAL', detail: 'ref ' + ref + ' ' + name });
}

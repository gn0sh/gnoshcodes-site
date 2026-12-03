/**
 * Drive v3 REST through UrlFetchApp with the script's own OAuth token (drive.file scope; no DriveApp, §12.1).
 * Errors carry the operation and HTTP status only, never a URL or response body (§5.2).
 */

function driveQuery_(params) {
  const parts = [];
  Object.keys(params || {}).forEach(function (k) {
    if (params[k] !== undefined && params[k] !== null) parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
  });
  return parts.length ? '?' + parts.join('&') : '';
}

/** One authorized call to the Drive files API. Returns {code, body (parsed JSON or null), headers}. */
function driveRequest_(method, url, json) {
  const params = {
    method: method,
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
  };
  if (json !== undefined) {
    params.contentType = 'application/json; charset=UTF-8';
    params.payload = JSON.stringify(json);
  }
  const res = UrlFetchApp.fetch(url, params);
  const text = res.getContentText();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch (err) {
      body = null;
    }
  }
  return { code: res.getResponseCode(), body: body, headers: res.getHeaders() };
}

function driveFailure_(operation, code) {
  const err = new Error('Drive ' + operation + ' failed: HTTP ' + code);
  err.name = 'DriveError';
  err.httpStatus = code;
  return err;
}

/** File metadata, or null if Drive says 404 (deleted, or not visible to this app under drive.file). */
function driveGetFile_(id, fields) {
  const r = driveRequest_('get', DRIVE_FILES_URL + '/' + encodeURIComponent(id) + driveQuery_({ fields: fields }));
  if (r.code === 404) return null;
  if (r.code !== 200 || !r.body) throw driveFailure_('get', r.code);
  return r.body;
}

/** Creates a private folder (optionally inside parentId). Returns {id, webViewLink}. */
function driveCreateFolder_(name, parentId) {
  const meta = { name: name, mimeType: DRIVE_FOLDER_MIME };
  if (parentId) meta.parents = [parentId];
  const r = driveRequest_('post', DRIVE_FILES_URL + driveQuery_({ fields: 'id,webViewLink' }), meta);
  if (r.code !== 200 || !r.body || !r.body.id) throw driveFailure_('create folder', r.code);
  return r.body;
}

/** True if `id` is a live (not trashed) folder, inside `parentId` when one is given. */
function driveFolderUsable_(id, parentId) {
  if (!id) return false;
  const f = driveGetFile_(id, 'id,mimeType,trashed,parents');
  if (!f || f.trashed || f.mimeType !== DRIVE_FOLDER_MIME) return false;
  return !parentId || (f.parents || []).indexOf(parentId) >= 0;
}

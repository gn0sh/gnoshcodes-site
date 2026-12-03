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

/**
 * One authorized call to the Drive API. Returns {code, body (parsed JSON or null), headers}.
 * `extraHeaders` are added to the Authorization header (e.g. X-Upload-Content-Length).
 */
function driveRequest_(method, url, json, extraHeaders) {
  const headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  Object.keys(extraHeaders || {}).forEach(function (k) {
    headers[k] = extraHeaders[k];
  });
  const params = {
    method: method,
    muteHttpExceptions: true,
    followRedirects: false,
    headers: headers,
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

/** A response header by name, case-insensitively ('' if absent). UrlFetchApp's header casing isn't fixed. */
function headerValue_(headers, name) {
  const want = name.toLowerCase();
  const keys = Object.keys(headers || {});
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === want) {
      const v = headers[keys[i]];
      return Array.isArray(v) ? String(v[0]) : String(v);
    }
  }
  return '';
}

/**
 * The only session URIs the app will ever PUT bytes to (§8.1, S1 finding 6): Drive's own upload endpoint with an
 * upload_id. Checked when Drive hands the URI over and again before every PUT.
 */
function isDriveSessionUri_(uri) {
  return (
    typeof uri === 'string' &&
    uri.length <= 2000 &&
    uri.indexOf(DRIVE_UPLOAD_URL + '?') === 0 &&
    /[?&]upload_id=[^&]+/.test(uri) &&
    !/[\s#]/.test(uri)
  );
}

/**
 * Starts a resumable upload session (F7) for a file in `parentId`. Returns {uri, status}: uri is null when Drive
 * refuses or hands back a URI that fails the prefix check. The URI is a credential: callers keep it in Script
 * Properties only and never log it.
 */
function driveStartResumable_(name, mime, size, parentId) {
  const r = driveRequest_(
    'post',
    DRIVE_UPLOAD_URL + driveQuery_({ uploadType: 'resumable', fields: 'id' }),
    { name: name, mimeType: mime, parents: [parentId] },
    { 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) },
  );
  if (r.code !== 200) return { uri: null, status: r.code };
  const uri = headerValue_(r.headers, 'Location');
  return isDriveSessionUri_(uri) ? { uri: uri, status: 200 } : { uri: null, status: 'bad-uri' };
}

/**
 * PUTs one chunk to a session URI. **No Authorization header**: the session URI is its own credential, so a bad
 * URI never receives Brian's token (§8.1). Never follows redirects (a 308 is Drive's "resume incomplete").
 * Returns {code, headers, body}; a URI failing the prefix check is never fetched, and a thrown fetch error
 * (network, timeout) is code 0.
 */
function drivePutChunk_(uri, bytes, offset, total, mime) {
  if (!isDriveSessionUri_(uri)) return { code: 0, headers: {}, body: null };
  let res;
  try {
    res = UrlFetchApp.fetch(uri, {
      method: 'put',
      contentType: mime,
      payload: bytes,
      headers: { 'Content-Range': 'bytes ' + offset + '-' + (offset + bytes.length - 1) + '/' + total },
      followRedirects: false,
      muteHttpExceptions: true,
    });
  } catch (err) {
    return { code: 0, headers: {}, body: null };
  }
  const code = res.getResponseCode();
  let body = null;
  if (code === 200 || code === 201) {
    try {
      body = JSON.parse(res.getContentText());
    } catch (err) {
      body = null;
    }
  }
  return { code: code, headers: res.getHeaders(), body: body };
}

/** Bytes Drive holds after a 308: end of `Range: bytes=0-<last>` + 1; no Range header = 0 (§8.1). -1 if unreadable. */
function driveReceivedFromRange_(headers) {
  const range = headerValue_(headers, 'Range').trim();
  if (!range) return 0;
  const m = /^bytes=0-(\d{1,12})$/.exec(range);
  return m ? Number(m[1]) + 1 : -1;
}

/** Moves a file between folders and renames it (§8.1 step 3). Throws a DriveError on failure. */
function driveMoveFile_(id, addParent, removeParent, name) {
  const r = driveRequest_(
    'patch',
    DRIVE_FILES_URL + '/' + encodeURIComponent(id) + driveQuery_({ addParents: addParent, removeParents: removeParent, fields: 'id' }),
    { name: name },
  );
  if (r.code !== 200) throw driveFailure_('move', r.code);
}

/**
 * Hard-deletes an app-made file: allowed under drive.file and skips the trash (§11.1 staging). A 404 counts as
 * done. Throws a DriveError on any other failure.
 */
function driveDeleteFile_(id) {
  const r = driveRequest_('delete', DRIVE_FILES_URL + '/' + encodeURIComponent(id));
  if (r.code !== 204 && r.code !== 200 && r.code !== 404) throw driveFailure_('delete', r.code);
}

/**
 * Moves a file or folder to the trash (`PATCH {trashed:true}`, §11.1 closed-ticket purge: recoverable for 30 days,
 * because a ticket folder may hold files Brian added). A 404 counts as done. Throws a DriveError otherwise.
 */
function driveTrashFile_(id) {
  const r = driveRequest_('patch', DRIVE_FILES_URL + '/' + encodeURIComponent(id) + driveQuery_({ fields: 'id,trashed' }), {
    trashed: true,
  });
  if (r.code !== 200 && r.code !== 404) throw driveFailure_('trash', r.code);
}

/**
 * Every non-trashed child of a folder, from Drive's own listing (P2 in §8.1.1): [{id, createdTime}], all pages.
 * Under drive.file Drive lists only files this app made. Throws a DriveError on failure.
 */
function driveListChildren_(folderId) {
  const out = [];
  let pageToken = null;
  for (let page = 0; page < 50; page += 1) {
    const r = driveRequest_(
      'get',
      DRIVE_FILES_URL +
        driveQuery_({
          q: "'" + String(folderId).replace(/['\\]/g, '') + "' in parents and trashed = false",
          fields: 'nextPageToken,files(id,createdTime)',
          pageSize: 1000,
          pageToken: pageToken,
        }),
    );
    if (r.code !== 200 || !r.body || !Array.isArray(r.body.files)) throw driveFailure_('list', r.code);
    r.body.files.forEach(function (f) {
      if (f && typeof f.id === 'string') out.push({ id: f.id, createdTime: f.createdTime || '' });
    });
    pageToken = r.body.nextPageToken || null;
    if (!pageToken) return out;
  }
  return out;
}

/** The permissions list of a file or folder (`daily` sharing check, §11). Throws a DriveError on failure. */
function driveListPermissions_(id) {
  const r = driveRequest_(
    'get',
    DRIVE_FILES_URL + '/' + encodeURIComponent(id) + '/permissions' + driveQuery_({ fields: 'permissions(id,type,role,emailAddress)' }),
  );
  if (r.code !== 200 || !r.body || !Array.isArray(r.body.permissions)) throw driveFailure_('permissions', r.code);
  return r.body.permissions;
}

/**
 * Drive storage (F12, `about.get` under drive.file): {limit, usage} in bytes; limit is null when Drive reports
 * none (unlimited plan or a missing field). Throws a DriveError on failure.
 */
function driveStorageQuota_() {
  const r = driveRequest_('get', DRIVE_ABOUT_URL + driveQuery_({ fields: 'storageQuota' }));
  if (r.code !== 200 || !r.body || !r.body.storageQuota) throw driveFailure_('about', r.code);
  const q = r.body.storageQuota;
  const limit = q.limit === undefined || q.limit === null || q.limit === '' ? null : Number(q.limit);
  const usage = Number(q.usage);
  return { limit: Number.isFinite(limit) ? limit : null, usage: Number.isFinite(usage) ? usage : null };
}

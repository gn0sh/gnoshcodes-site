// Static serving of the desk pages for the dev servers (dev/stub.mjs, later dev/server.mjs), from the same
// origin as /exec. The published pages' CSP lists only the Google hosts in connect-src, which drops the 'self'
// fallback, so in DEV ONLY the HTML is served with 'self' added to connect-src. The files on disk (what
// gh-pages publishes) are never changed; test/stub.test.mjs checks both.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The one desk-<slug> folder at the repo root (null if the frontend hasn't created it). */
export function findDeskName(root = REPO_ROOT) {
  const dirs = readdirSync(root).filter((d) => /^desk-[a-z0-9]{10}$/.test(d) && statSync(join(root, d)).isDirectory());
  return dirs.length === 1 ? dirs[0] : null;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Site-root files the desk pages link to with ../ (nothing else outside the desk folder is served). */
const ROOT_FILES = new Set(['/tokens.css', '/favicon.ico']);

/** Adds 'self' to connect-src in every CSP meta of an HTML document. Dev servers only. */
export function injectDevCsp(html) {
  return html.replace(
    /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/gi,
    (_, open, policy, close) => {
      const fixed = policy
        .split(';')
        .map((d) => {
          const t = d.trim();
          if (!/^connect-src\b/i.test(t) || /'self'/.test(t)) return d;
          return d.replace(/connect-src/i, "connect-src 'self'");
        })
        .join(';');
      return open + fixed + close;
    },
  );
}

/**
 * Serves GET /<desk>/... (and the two site-root files) if the path matches; returns false otherwise.
 * `/` redirects to the desk's index.html.
 */
export function serveDesk(req, res, url, { root = REPO_ROOT } = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const desk = findDeskName(root);
  if (!desk) return false;
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  if (path === '/') {
    res.writeHead(302, { Location: `/${desk}/${url.search}` });
    res.end();
    return true;
  }
  if (!ROOT_FILES.has(path) && !path.startsWith(`/${desk}/`)) return false;
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(root, path));
  const allowedBase = ROOT_FILES.has(path) ? root : join(root, desk);
  if (!file.startsWith(allowedBase + sep) && file !== allowedBase) return false;
  let body;
  try {
    body = readFileSync(file);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return true;
  }
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  if (type.startsWith('text/html')) body = Buffer.from(injectDevCsp(body.toString('utf8')));
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

# Print Desk: release and rollback plan (task D2)

Status: prepared 2026-12-03, nothing published. Publishing to `gh-pages` is hard stop 1: only after Brian types yes.
Desk folder: `<desk folder>/` (the unlisted slug is the only thing keeping it private; see the curl link check in section 2).

## 1. Order of go-live
1. **Brian sets up the Apps Script** (15 steps, `apps-script/print-desk/README.md`, "Brian: set it up"). He ends by
   sending the Web app URL (`.../exec`) into the thread. It is not a secret. The PIN stays with him.
2. **We set the URL** (on a branch, no push):
   `scripts/set-desk-exec-url.sh 'https://script.google.com/macros/s/<ID>/exec'`
   It checks the URL against `^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$`, rewrites `API_URL_DEFAULT`
   in `<desk folder>/js/config.js`, and runs `npm run test:all`. Then `git diff`, commit, review.
   Validator only: `scripts/set-desk-exec-url.sh --check '<url>'` (tested in `test/exec-url-script.test.mjs`).
   **CSP: no pin.** The pages' CSP is host-level, `connect-src https://script.google.com https://script.googleusercontent.com`
   (architecture §13), and §12.2 does not ask for a pin. A path pin would not tighten much: the `/exec` call is answered
   through a redirect to `script.googleusercontent.com`, so that host must stay open anyway. The tests
   (`test-web/pages.test.mjs`) assert the exact CSP string, so the script leaves it alone.
3. **Preflight** (section 2), then ask Brian: "Publish the desk to gnoshcodes.com? yes/no". Wait for a typed yes.
4. **Reviewed publish** (only after the yes):
   ```
   scripts/publish-pages.sh --out /tmp/site-publish          # empty or new dir; never pushes
   git fetch origin gh-pages
   git worktree add --detach /tmp/gh-pages-wt origin/gh-pages
   cd /tmp/gh-pages-wt && cp -a /tmp/site-publish/<desk folder> . && git add -A && git status --short
   git commit -m "Publish desk" && git push origin HEAD:gh-pages
   ```
   This release adds only the desk folder; it doesn't replace the rest of gh-pages (a full `git rm -rq .` publish
   would also delete gh-pages' README.md and docs/quick-invoice-page-research.md, which is not this release's job).
   Read the `git status --short` list before committing: only new `<desk folder>/` files. Nothing under `apps-script/`, `docs/`, `scripts/`.
5. **Post-publish check** (section 2), then **R1**: Brian's phone test (~25 MB STL plus a photo, a status change to
   `printing` in the Sheet, a reply typed in his phone's Sheets app and one from a computer, 5 wrong PINs from a laptop).
   Any failure: fallback in architecture §16, or stop (section 4).
6. **Brian runs `Update AI Lake bridge.cmd`**, last, once R1 passes.

## 2. Preflight and post-publish checks
Before publish (all must pass):
```
cd apps-script/print-desk && npm ci
npm run test:all        # 0 fail (2026-12-03: 400 tests, 399 pass, 1 skipped)
npm run test:e2e        # 0 fail (2026-12-03: 5 pass)
npm run build && git diff --exit-code dist/    # dist/Code.gs (what Brian pastes) has no drift
cd ../.. && scripts/publish-pages.sh --dry-run
```
The dry-run must show: the 17 `<desk folder>/` files (13, and the four for AI proofs: `proofs.js`, `proof-check.js`, `fonts.js`, `fonts-license.txt`), `apps-script/ entries: 0`, `sitemap files: 0`, and no `package*.json`,
tests, `dist`, or dotfiles other than `.nojekyll`. Also `grep API_URL_DEFAULT <desk folder>/js/config.js` must show
the real `/exec` URL, not `REPLACE_WITH_DEPLOYMENT_ID`.

After publish (wait 1-2 minutes; `S=https://gnoshcodes.com D=<desk folder>`):
```
curl -sI http://gnoshcodes.com/ | head -3                                    # 301 to https (section 3)
curl -s -o /dev/null -w '%{http_code}\n' $S/$D/                              # 200
curl -s -o /dev/null -w '%{http_code}\n' $S/$D/ticket.html                   # 200
curl -s $S/$D/ | grep -c 'name="robots" content="noindex, nofollow"'         # 1 (same for ticket.html)
curl -s $S/$D/js/config.js | grep API_URL_DEFAULT                            # the real /exec URL
for p in / /makers/ /daylight/ /quick-invoice/ /robots.txt; do curl -s $S$p; done | grep -c 'desk-'   # 0: no links, not in robots.txt
```
GitHub Pages cannot send response headers, so noindex is the meta tag. There is no sitemap.

## 3. HTTPS check
- **`https_enforced`: unknown from this environment.** `gh api repos/gn0sh/gnoshcodes-site/pages` returns HTTP 403 from the
  agent proxy, and `gnoshcodes.com` is blocked too. The repo does have Pages on (`has_pages: true`). Someone with a normal login runs:
  `gh api repos/gn0sh/gnoshcodes-site/pages --jq .https_enforced` (or `curl -sI http://gnoshcodes.com/`: expect `301` to `https://`).
- If `false`, turn it on **before publishing**, since the PIN is typed on this site: repo **Settings > Pages > Enforce HTTPS**
  (checkbox under "GitHub Pages"; GitHub docs, "Securing your GitHub Pages site with HTTPS"). Free and reversible; it
  changes what real visitors get, so Brian ticks it or says yes first. If the box is greyed out, the certificate is still
  being issued: wait and retry.

## 4. Rollback (none of these is run now)
| Level | Effect | How |
|---|---|---|
| Pause | Submits stop, new visitors see "closed", ticket links keep working. Sessions under 2 h old resume on reopen | Script Properties > `DESK_OPEN` = `false` > Save. Reopen with `true` or delete it. Change the PIN to end sessions for good |
| Full stop | The `/exec` URL stops answering, tickets included | Apps Script > Deploy > Manage deployments > the web app > Archive |
| Page removal | The desk pages leave gnoshcodes.com | Hard stop 1: needs Brian's go-ahead. Commands below |

Page removal (shown, not run):
```
git fetch origin gh-pages
git worktree add --detach /tmp/gh-pages-wt origin/gh-pages
cd /tmp/gh-pages-wt
git rm -r <desk folder> && git commit -m "Remove desk pages" && git push origin HEAD:gh-pages
```
It is a normal commit, so `git revert` restores it. None of the three levels touches the Sheet or Drive data;
deleting those is a separate, irreversible decision.

## 5. Uptime monitoring: skipped
`gn0sh/gnosh-uptime` is **public** (`gh api repos/gn0sh/gnosh-uptime --jq .visibility` returned `public` on 2026-12-03).
Adding the desk page or its `/exec` health `GET` to `monitor.config.json` would put the unlisted slug and the script URL in a
public file, which defeats the unlisted address. D2 says to skip in that case. Instead: the owner digest and lockout
emails go to Brian (`OWNER_EMAIL`), and the post-publish curl check is the team's check after each release. Revisit if that repo goes private.

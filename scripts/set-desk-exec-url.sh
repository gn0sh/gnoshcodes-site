#!/usr/bin/env bash
# Put Brian's Apps Script /exec URL into the desk's js/config.js, then run the tests.
#   scripts/set-desk-exec-url.sh <url>        validate, write, run tests
#   scripts/set-desk-exec-url.sh --check URL  validate only (exit 0 valid, 1 invalid); no files touched
# The CSP is NOT changed: connect-src stays host-level (script.google.com + script.googleusercontent.com),
# because the /exec call redirects to script.googleusercontent.com (docs/ops/print-desk-release.md section 2).
# Never pushes or publishes.
set -euo pipefail

URL_RE='^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$'
valid() { [[ "${1:-}" =~ $URL_RE ]]; }

if [ "${1:-}" = "--check" ]; then
  if valid "${2:-}"; then echo "valid"; exit 0; else echo "invalid" >&2; exit 1; fi
fi

cd "$(git rev-parse --show-toplevel)"
url="${1:-}"
[ $# -eq 1 ] || { echo "usage: $0 <https://script.google.com/macros/s/ID/exec> | --check URL" >&2; exit 2; }
valid "$url" || { echo "not a script.google.com /exec URL: refusing" >&2; exit 1; }
[ "$url" != "https://script.google.com/macros/s/REPLACE_WITH_DEPLOYMENT_ID/exec" ] || { echo "that is the placeholder" >&2; exit 1; }

cfgs=(desk-[a-z0-9]*/js/config.js)
{ [ ${#cfgs[@]} -eq 1 ] && [ -f "${cfgs[0]}" ]; } || { echo "expected exactly one desk-*/js/config.js" >&2; exit 1; }
cfg="${cfgs[0]}"
grep -q '^export const API_URL_DEFAULT = ' "$cfg" || { echo "API_URL_DEFAULT line not found in $cfg" >&2; exit 1; }

# The URL passed the allowlist regex, so it holds no sed-special characters other than / (handled by the | delimiter).
sed -i "s|^export const API_URL_DEFAULT = .*;\$|export const API_URL_DEFAULT = \"$url\";|" "$cfg"
grep -n '^export const API_URL_DEFAULT' "$cfg"

( cd apps-script/print-desk && npm run test:all )
echo "Set in $cfg. Review with: git diff -- $cfg. Not committed, not published."

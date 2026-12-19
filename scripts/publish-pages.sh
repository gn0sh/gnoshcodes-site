#!/usr/bin/env bash
# Build the gh-pages tree from the current checkout using an allowlist.
#   scripts/publish-pages.sh --dry-run        list what would publish
#   scripts/publish-pages.sh --out DIR        copy the allowlisted tree into DIR (empty or new)
# This script never pushes. Deploying gh-pages is a hard stop: get Brian's go-ahead, then commit
# DIR's contents to gh-pages by hand (see README "Publishing").
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

# Top-level files and directories that may publish. Anything else (apps-script/, docs/, scripts/,
# README.md, .claude, .github, node_modules, package*.json, other dotfiles) is excluded.
# desk-<slug>/ and bella-<slug>/ are matched by pattern. .nojekyll and CNAME are the only dotfiles allowed at top level.
ALLOW_FILES=(.nojekyll CNAME index.html favicon.ico robots.txt tokens.css)
ALLOW_DIRS=(daylight makers quick-invoice 'desk-[a-z0-9]*' 'bella-[a-z0-9]*')
# Even inside allowed dirs: never publish Node, test or hidden files.
EXCLUDE_RE='(^|/)(\.[^/]+|node_modules|package(-lock)?\.json|[^/]*\.(test|spec)\.[cm]?[jt]s|test|tests|test-web|dist)(/|$)'

mode=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) mode=dry ;;
    --out) mode=copy; out="${2:?--out needs a directory}"; shift ;;
    *) echo "usage: $0 --dry-run | --out DIR" >&2; exit 2 ;;
  esac; shift
done
[ -n "$mode" ] || { echo "usage: $0 --dry-run | --out DIR" >&2; exit 2; }

list() {
  git ls-files -z | while IFS= read -r -d '' f; do
    top="${f%%/*}"; ok=0
    if [ "$top" = "$f" ]; then
      for a in "${ALLOW_FILES[@]}"; do [ "$f" = "$a" ] && ok=1; done
    else
      for d in "${ALLOW_DIRS[@]}"; do [[ "$top" == $d ]] && ok=1; done
      [[ "$f" =~ $EXCLUDE_RE ]] && ok=0
    fi
    if [ $ok = 1 ]; then printf '%s\n' "$f"; fi
  done | LC_ALL=C sort
}

files=$(list)
if [ "$mode" = dry ]; then
  echo "$files"
  echo "--- $(echo "$files" | wc -l) files would publish"
  echo "--- apps-script/ entries: $(echo "$files" | grep -c '^apps-script/' || true)"
  echo "--- sitemap files: $(echo "$files" | grep -ci 'sitemap' || true)"
  exit 0
fi
[ -z "$(ls -A "$out" 2>/dev/null)" ] || { echo "$out must be empty or new" >&2; exit 1; }
mkdir -p "$out"
echo "$files" | while IFS= read -r f; do mkdir -p "$out/$(dirname "$f")"; cp -p "$f" "$out/$f"; done
echo "Built $(echo "$files" | wc -l) files in $out. Not pushed."

# gnoshcodes-site

The gnoshcodes home page, served at https://gnoshcodes.com by GitHub Pages from the `gh-pages` branch.
Source of truth for the brand: `gn0sh/gnoshcodes` `docs/company/`.

Colors, fonts and other design tokens live in one file, `tokens.css` at the site root, which every page loads
before its own CSS. It holds the house layer of the gnoshcodes design system (`gn0sh/gnoshcodes`
`docs/design-system/`); page CSS reads its role names (`--ink`, `--ground`, `--accent-ink`, ...).

## Publishing

`main` is not served; the live site is the `gh-pages` branch. `scripts/publish-pages.sh` builds the publish tree
from an allowlist (home page, `daylight/`, `makers/`, `quick-invoice/`, `desk-<slug>/`, `tokens.css`, `robots.txt`,
`favicon.ico`, `CNAME`, `.nojekyll`). `apps-script/`, `docs/`, `scripts/`, `README.md`, Node files, tests, `dist/`
and other dotfiles never publish. There is no sitemap and `robots.txt` stays as is.

    scripts/publish-pages.sh --dry-run        # list what would publish
    scripts/publish-pages.sh --out /tmp/site  # copy that tree into an empty directory; never pushes

Deploying to `gh-pages` needs Brian's go-ahead. Then replace the branch contents with the `--out` directory and push.

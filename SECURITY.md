# Security policy

Private Link Cards is built so that it never edits your notes and never sends data anywhere except to the site a link points to. Security and privacy bugs are treated as the most important kind.

## Reporting a problem

Please report a vulnerability privately with GitHub's **Report a vulnerability** button on this repository's **Security** tab (private vulnerability reporting). Don't open a public issue for it.

A report is most useful with the plugin version, Obsidian version and platform (desktop or mobile), and a sample link or note that shows the problem. Please don't send real private links, notes or cache files: a made-up example is enough.

Only the latest release is supported. Fixes are released as a new version.

## What counts

Anything that breaks one of these promises:

- The plugin never writes to a note or any file outside its own `cache.json` and `thumbnails/` folder.
- No request goes anywhere except the linked site (and, with thumbnails on, the image's server). No telemetry, analytics, update checks or third-party services.
- No request reaches `localhost`, a private network or a cloud metadata address on desktop, including through redirects or DNS.
- Links that look private (tokens, signed links, password resets, unsubscribe and login links) are not fetched.
- No cookies, Referer or credentials are sent.
- Fetched pages and a tampered cache can't inject HTML, scripts or remote content into Obsidian.

Known limits are listed in the README under "Known limits, stated plainly". The mobile redirect and DNS gap is one of them.

## What the plugin stores

Everything is in the plugin's own folder, `<vault>/.obsidian/plugins/private-link-cards/` (or your configured config folder):

- `data.json`: your settings.
- `cache.json`: for each link, its address, title, description, site name, the thumbnail's file name and when it was fetched.
- `thumbnails/`: small WebP pictures, named by a hash of the link, with hidden metadata stripped.

Nothing is stored beside your notes, and nothing leaves your device except the page requests described in the README.

## Releases

Releases are built by `.github/workflows/release.yml` on GitHub's runners, from the tagged commit. The build job has a read-only token and installs with `--ignore-scripts`; the job that publishes runs no project code. `main.js` and `styles.css` carry a build provenance attestation, and `SHA256SUMS.txt` lists checksums of all three files. Every action is pinned to a full commit SHA.

# Private Link Cards

An Obsidian plugin that shows external links as cards, built around two promises:

1. **Your notes are never changed.** Cards are drawn on screen only, in reading view and live preview. The plugin never writes to a Markdown file, so if you turn it off or uninstall it, your notes are exactly as you wrote them.
2. **Each link is fetched once, and only from the site you linked.** No third-party services, no tracking, and a single switch turns all network access off.

## What becomes a card

A link that sits alone on its line:

```
https://example.com/some-article
<https://example.com>
[My label](https://example.com)
```

Links inside a sentence, list items, tables, quotes, callouts, images, front matter (properties), fenced code blocks (``` and ~~~), indented code blocks, `inline code`, $$math$$ blocks and %%comments%% are left alone. In live preview this is checked twice: by a plain-text scan of the note and by the editor's own parser. Internal `[[wikilinks]]` are never touched.

In live preview, click a card to open the link in your browser. To edit the raw link, hover the card and click the </> button in its top-right corner, as with callouts, or move onto the line with the arrow keys.

## How previews are fetched

There is nothing to choose. The first time a card for a link appears, old link or newly pasted, the plugin fetches that one page, saves the preview and shows it from then on. Opening a note again, or restarting Obsidian, never fetches again: there is no expiry and no automatic refresh. A saved preview is final: there is no refresh button. A link whose fetch failed (offline, site down) isn't retried while Obsidian is running; failures are kept in memory only, so it is tried once more the next time Obsidian starts. To fetch everything again from scratch, run the command "Clear saved link previews".

A card shows only the title, description, site and thumbnail: no status text. If a preview could not be loaded (the site refused, a private link, offline), the card falls back to a title made from the address; hover the site name to see why. Clicking anywhere on a card opens the link. Cards have no other buttons; the </> edit button appears only in live preview.

While you type a link, nothing is fetched until you leave the line, so half-typed addresses are never requested.

Settings → Private Link Cards → **Fetch link previews** is the one network switch. Off means zero requests; cards then show a title made from the address and the domain, and previews saved earlier still show.

**Cleanup of removed links (manual).** Nothing is cleaned up on its own. When you press **Remove unused** in Settings → Private Link Cards (or run the command "Remove unused link previews"), the plugin reads your notes and the text cards of your canvases with Obsidian's read-only cached reads, collects the links shown as cards (same rules as the cards: alone on a line, outside front matter and code), and deletes the saved preview and thumbnail of every link that no longer appears anywhere. It tells you how many it removed. It never writes to a note.

**Thumbnails** are on by default: the image a page advertises is downloaded once (often from a second server, such as a CDN), checked, shrunk to card size (at most 400 × 300 px, usually 5–40 KB) and re-encoded as WebP, which also strips hidden metadata such as camera or GPS details. Each one is saved as its own file in `.obsidian/plugins/private-link-cards/thumbnails/`, named by a hash of the link, and shown from that local file only. Thumbnails are capped at 50 MB in total; past that the oldest pictures are deleted (their text previews stay). Turn "Thumbnails" off to skip that second request.

## Security design

- **One gate.** Every address is checked by one function (`src/policy.ts`) before any request, and again after every redirect.
- **One network path.** Desktop uses Node's own `http`/`https` (`src/net.ts`). Mobile uses Obsidian's `requestUrl`. There is no `fetch`, XHR, WebSocket, telemetry, analytics or update check, and the tests fail if any appears.
- **No third-party services.** No favicon service (many plugins use Google's), no proxy, no metadata API. Only the site you linked is contacted, plus the image's server if you turn images on.
- **Private networks are unreachable.** It refuses `localhost`, private, link-local, carrier-NAT and reserved IPv4 ranges, cloud metadata addresses (169.254.169.254, `metadata.google.internal`), and IPv6 loopback, unique-local, link-local, multicast, IPv4-mapped, NAT64, 6to4 and Teredo addresses. Decimal, hex and octal IP spellings (`2130706433`, `0x7f.1`) and full-width letters are normalised first, so they can't sneak past. Names such as `router`, `*.local`, `*.lan`, `*.internal`, `*.onion` are refused too, as are non-standard ports and URLs with a username or password.
- **DNS rebinding is blocked on desktop.** Every address DNS returns is checked inside the same lookup the connection uses, so a name can't pass the check with a public address and then connect to a private one.
- **Redirects are checked on desktop.** Each hop is re-checked (at most 5), so a public page can't bounce the request to your network or to `file:`.
- **Private-looking links are skipped.** Links with secret query parameters (`token`, `api_key`, `signature`, `X-Amz-Signature`, …), login callbacks (`?code=…&state=…`), and links whose path has a whole segment that performs an action (`/unsubscribe/`, `/reset-password`, `/confirm`, `/invite/`, `/callback`, …) are never fetched: that could leak a secret into someone's logs or even trigger the action. Public ID-style addresses, such as YouTube channels and videos, Google Docs, Notion, Spotify and Figma, are fetched normally: their ID only goes to the site that issued it.
- **YouTube** videos, shorts, live streams and playlists are read through YouTube's own oEmbed endpoint on youtube.com, because the normal page can be hidden behind a cookie-consent wall for visitors without cookies. Channels use their page; if a consent wall comes back instead, it is not shown as the title.
- **https only** unless you allow http. Images are always https only. Optional allow list and block list.
- **Tracking parameters** (`utm_*`, `fbclid`, `gclid`, …) are removed from the address that is fetched. The link in your note is not changed.
- **No identity sent.** Desktop requests use a fresh connection with no cookie jar: no cookies, no Referer, no credentials, a generic User-Agent and only `Accept` headers. The tests check the exact headers sent.
- **Inert parsing.** Pages are parsed with `DOMParser`, which runs no scripts and loads nothing. Only title, description and site name are kept, as plain text with control and bidi characters removed and length capped.
- **No HTML injection.** Cards are built with DOM APIs and `textContent`. Links open only for `http(s)` addresses, with `noopener noreferrer`.
- **Images** are downloaded once (at most 3 MB), checked by their actual bytes (PNG, JPEG, GIF or WebP; SVG is never loaded), refused if the header claims more than 40 megapixels (so a tiny file can't explode in memory), then shrunk and re-encoded, which drops all hidden metadata. They're shown from the local file, so viewing a card later contacts nobody.
- **Resource limits.** 10 s timeout, 2 MB of HTML read (counted after decompression, so a compressed "bomb" can't fill memory), 3 requests at a time.
- **The cache is untrusted on load.** It lives in `.obsidian/plugins/private-link-cards/cache.json`, never beside your notes. It holds the link, title, description, site name, the thumbnail's file name and the time it was fetched. A thumbnail name must be a hash the plugin made, so an edited cache can't point at any other file. It does not hold the image's address. When loaded, every field is re-checked, so an edited or synced cache file can't inject content. Clear it, and the thumbnails folder, from settings or with the command "Clear saved link previews". Thumbnails saved inside `cache.json` by versions before 1.8.0 are moved into files automatically the first time 1.8.0 starts.
- **Notes are never written.** The plugin writes only its `cache.json` and its `thumbnails/` folder. A test scans the source and the built `main.js` and fails on any other vault, file manager or editor write.

### Tests that guard this

`npm test` runs 64 tests, including:
- each link is fetched once, never again on reopening or after a restart; a failure is retried only after a restart; cards have no refresh or retry button
- with previews switched off, rendering cards and clicking everything makes zero requests (fetch, XHR, WebSocket, Node http/https and the plugin's own transport are all watched)
- editing in live preview never changes the note
- the IP and hostname bypass list above, and the DNS rebinding check
- redirect to a private address or `file:` is refused, redirect loops stop, compressed bombs are capped
- no cookies, Referer or credentials are sent
- a tampered cache can't inject an SVG, a remote image, or a thumbnail path outside the thumbnails folder
- thumbnails are saved as small files named by hash, cache.json keeps text only, old inline thumbnails are moved, the size cap and clearing work
- the built bundle's only hard-coded addresses are YouTube's oEmbed and video links, it has no `eval`, `innerHTML` or hidden network APIs, and loads only Obsidian, CodeMirror and Node's `http`, `https`, `dns` and `zlib`

### Known limits, stated plainly

- **On mobile**, Node isn't available, so the plugin uses `requestUrl`, which follows redirects and resolves DNS on its own. The address check runs on the link itself, but a redirect or DNS answer pointing to a private address can't be caught there. If that matters to you, switch previews off on mobile, or use the allow list.
- **When fetching is on**, each site you fetch from sees your IP address and the time. That is true of any link preview. The allow list keeps it to sites you choose.
- **The cache is plain text** in your `.obsidian` folder. If you sync or back up `.obsidian`, it travels with it. It holds nothing that isn't already in your notes or public on the linked page.
- **The private-link rule is a heuristic.** It may skip harmless links (the card still shows, offline) and can't recognise every secret link.
- On desktop, Node uses its own list of trusted certificate authorities. A network that inspects TLS with a company certificate will make fetches fail rather than succeed insecurely.

## Install

The plugin is not in the community directory, so install it with [BRAT](https://community.obsidian.md/plugins/obsidian42-brat), which also keeps it up to date:

1. In Obsidian, open **Settings → Community plugins → Browse**, install **BRAT** and enable it.
2. Open the command palette and run **BRAT: Add a beta plugin for testing**.
3. Enter `ivanbachev/obsidian-link-cards` and select **Add plugin**.
4. Enable **Private Link Cards** under **Settings → Community plugins**.

To update, run **BRAT: Check for updates to all beta plugins**.

Or install by hand: download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/ivanbachev/obsidian-link-cards/releases/latest) into `<your vault>/.obsidian/plugins/private-link-cards/`, then enable the plugin.

### Check what you downloaded

Each release's `main.js` and `styles.css` carry a build provenance attestation, made by the release workflow in this repository. To check that a file you downloaded was built here, from the tagged source, run this with the [GitHub CLI](https://cli.github.com/):

```bash
gh attestation verify main.js -R ivanbachev/obsidian-link-cards
```

Each release also lists SHA-256 checksums in `SHA256SUMS.txt`:

```bash
sha256sum -c SHA256SUMS.txt
```

## Development

```bash
npm install
npm run dev     # rebuild main.js on every change
npm test        # 64 unit, DOM and security tests
npm run lint
npm run build   # type-check and production build
```

To try it, put `main.js`, `manifest.json` and `styles.css` in `<your vault>/.obsidian/plugins/private-link-cards/`, then enable **Private Link Cards** under Settings → Community plugins.

The bundle contains only this plugin's code. It has no runtime dependencies besides what Obsidian ships; everything in `package.json` is a build or test tool.

To release: `npm version patch` (updates `manifest.json` and `versions.json`), then push the tag. The release workflow builds, attests and publishes.

## Layout

| File | What it does |
| --- | --- |
| `src/main.ts` | Plugin entry: settings, commands, cache and thumbnail files, manual cleanup |
| `src/policy.ts` | The one gate every address passes before any request |
| `src/net.ts` | The only network code: Node `https` on desktop (redirect and DNS checks), `requestUrl` on mobile |
| `src/store.ts` | Fetch-once cache, preview fetching, thumbnails budget |
| `src/metadata.ts` | Inert page parsing and image type checks |
| `src/thumbs.ts` | Shrinks thumbnails and names them by hash |
| `src/oembed.ts` | YouTube oEmbed and consent-wall detection |
| `src/urls.ts` | Which lines are cards, skipped code and front matter, private-address and private-link checks |
| `src/card.ts` | Builds a card with DOM APIs and `textContent` only |
| `src/readingView.ts`, `src/livePreview.ts` | Draw cards on screen; the note is never written |

## Reporting a security problem

See [SECURITY.md](SECURITY.md).

## License

[0BSD](LICENSE)

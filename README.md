# jamesirwin.net

Static portfolio site for James Irwin, hosted on GitHub Pages.
Plain HTML, one stylesheet and a little vanilla JavaScript. There is no framework and nothing to install.

## Preview locally

```sh
python -m http.server 8000 --directory site
```

Then open <http://localhost:8000>. The home grid shows placeholder posts until the site is deployed.

## How it works

| Path | What it is |
|---|---|
| `site/` | The website: `index.html`, `about.html`, `contact.html`, `thanks.html`, `style.css`, `js/`, `assets/` |
| `site/posts.json`, `site/ig/placeholder-*.svg` | Placeholder feed data for local preview. Replaced on every deploy. |
| `site/js/drip.js` | The "melting grid" WebGL effect on the home page: each post's bottom edge drips down into the gaps. It falls back to the plain grid when WebGL isn't available or the visitor's device asks for reduced motion; the browser console says why. |
| `scripts/fetch-instagram.mjs` | Run by the deploy workflow. Fetches every Instagram post on the account, with all its images and videos, into the build (`ig/` for the grid, `media/` for the post pages). Videos are published exactly as Instagram serves them (re-encoding them only made them bigger or worse). Downloads are kept in a cache between deploys, so only new posts are downloaded. Uses the Instagram API with Facebook Login: `IG_TOKEN` is a non-expiring Facebook Page token, and the feed shows the Instagram account linked to that Page (@surfacecollider). |
| `scripts/build-pages.mjs`, `templates/post.html` | Run by the deploy workflow after the fetch. Builds one page per post at `/p/<code>/` (the code from the post's Instagram address) from the template, plus `sitemap.xml`. Grid squares link to these pages. To change the layout of every post page, edit the template; its look is in the "Post page" section of `style.css`. |
| `site/js/post.js` | On post pages: keeps the text column in place while the images scroll. |
| `.github/workflows/deploy.yml` | Builds and deploys on every push to `main`, every 6 hours, and on demand. |
| `SETUP.md` | One-off setup steps: Instagram, GitHub, Formspree, domain. |
| `design-notes.md`, `capture/` | Notes and screenshots of the original Squarespace site. |

The header and footer are repeated in each of the four HTML pages and in `templates/post.html`. If you change one,
change them all.

## Preview the post pages locally

Post pages are built from the real feed, so this needs the Instagram token (the same Page token as `IG_TOKEN` in
GitHub). `IG_LIMIT=6` fetches only the six latest posts, so it's quick; leave it out for everything. In PowerShell:

```powershell
$env:IG_TOKEN = Read-Host "Token"   # paste the token; it is only kept in this terminal window
$env:IG_LIMIT = 6
Remove-Item _site -Recurse -Force -ErrorAction SilentlyContinue; Copy-Item site _site -Recurse
node --experimental-fetch scripts/fetch-instagram.mjs _site
node scripts/build-pages.mjs _site
python -m http.server 8000 --directory _site
```

Then open <http://localhost:8000> and click a square. (`--experimental-fetch` is only needed on Node 16.)
Downloads are kept in `.media-cache/`, which is never committed.

Instagram images are never committed. They are downloaded at build time into the deployed copy only.
If Instagram can't be reached, the build re-uses the posts (and their pages' images and videos) from the last
deploy. If those aren't available either, the home page shows a link to Instagram instead of a grid.
A video Instagram doesn't provide the file for (usually a reel with licensed music) shows its cover image, linked
to the post on Instagram.

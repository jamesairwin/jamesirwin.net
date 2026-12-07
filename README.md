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
| `scripts/fetch-instagram.mjs` | Run by the deploy workflow. Fetches every Instagram post on the account and saves their images into the build. Uses the Instagram API with Facebook Login: `IG_TOKEN` is a non-expiring Facebook Page token, and the feed shows the Instagram account linked to that Page (@surfacecollider). |
| `.github/workflows/deploy.yml` | Builds and deploys on every push to `main`, every 6 hours, and on demand. |
| `SETUP.md` | One-off setup steps: Instagram, GitHub, Formspree, domain. |
| `design-notes.md`, `capture/` | Notes and screenshots of the original Squarespace site. |

The header and footer are repeated in each of the four HTML pages. If you change one, change all four.

Instagram images are never committed. They are downloaded at build time into the deployed copy only.
If Instagram can't be reached, the build re-uses the posts from the last deploy. If those aren't available either,
the home page shows a link to Instagram instead of a grid.

#!/usr/bin/env node
// Fetches every Instagram post and copies its images and videos into the build output.
//
//   IG_TOKEN=...  SITE_URL=https://www.jamesirwin.net  node scripts/fetch-instagram.mjs _site
//
// Writes  <out>/posts.json,  <out>/ig/  (one square-grid image per post) and  <out>/media/  (every image and
// video of every post, for the post pages that scripts/build-pages.mjs makes). Needs Node 18+ (global fetch),
// no dependencies. ffmpeg is used, when installed, to shrink large videos.
//
// Uses the Instagram API with Facebook Login. IG_TOKEN is a Facebook *Page* access token for the Page that
// @surfacecollider is linked to (see SETUP.md). The Instagram account is looked up from that Page, so the
// feed shows whichever Instagram account is linked to the Page.
//
// Media cache: downloaded (and shrunk) files are kept in MEDIA_CACHE (default .media-cache/), which the deploy
// workflow saves between runs. Instagram never changes a post's media, so each file is downloaded once; after
// that a deploy only downloads new posts.
//
// It never fails the build. In order of preference it publishes:
//   1. fresh posts from the Instagram API,
//   2. the last good data, copied back from the currently deployed site (SITE_URL),
//   3. an empty grid (the home page then shows a link to Instagram instead).
// The token is never printed: every log line passes through redact().

import { mkdir, rm, rename, writeFile, readdir, copyFile, stat, unlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";

const OUT_DIR = path.resolve(process.argv[2] ?? "_site");
const IMG_DIR = "ig";       // grid images
const MEDIA_DIR = "media";  // everything shown on the post pages
// Every post on the account. Set a number (e.g. 50) to show only the latest ones. IG_LIMIT overrides it,
// for quick local previews (see README).
const LIMIT = Number(process.env.IG_LIMIT) > 0 ? Number(process.env.IG_LIMIT) : Infinity;
const PAGE_SIZE = 100;      // posts per API request (the most Instagram allows)
const MAX_PAGES = 50;       // safety stop: 5,000 posts
const POSTS_AT_ONCE = 4;    // posts downloaded in parallel
// children{...} returns a carousel's items in the same request, so no extra calls are needed.
const FIELDS = "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,children{id,media_type,media_url,thumbnail_url}";
const GRAPH_VERSION = "v27.0";
const TIMEOUT_MS = 20_000;
const VIDEO_TIMEOUT_MS = 180_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_DOWNLOAD = 400 * 1024 * 1024;
const SHRINK_VIDEOS_OVER = 10 * 1024 * 1024; // re-encode videos bigger than this
const MAX_VIDEO_BYTES = 95 * 1024 * 1024;    // GitHub Pages refuses files over 100 MB: link to Instagram instead
const CAPTION_MAX = 5000;

const TOKEN = (process.env.IG_TOKEN ?? "").trim();
const SITE_URL = (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");
const CACHE_DIR = path.resolve(process.env.MEDIA_CACHE ?? ".media-cache");
// Only for local testing against a mock server. Leave unset in CI.
const API_BASE = (process.env.IG_API_BASE ?? `https://graph.facebook.com/${GRAPH_VERSION}`).replace(/\/+$/, "");
const IN_ACTIONS = process.env.GITHUB_ACTIONS === "true";

const postsFile = path.join(OUT_DIR, "posts.json");

// ---------- logging (token-safe) ----------

function redact(value) {
  let s = String(value ?? "");
  if (TOKEN) s = s.split(TOKEN).join("***");
  return s.replace(/(access_token=)[^&\s"']+/gi, "$1***");
}
const log = (msg) => console.log(redact(msg));
const warn = (msg) => console.log(IN_ACTIONS ? `::warning::${redact(msg)}` : `WARNING: ${redact(msg)}`);

// ---------- helpers ----------

async function request(url, timeout = TIMEOUT_MS) {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "follow" });
  } catch (err) {
    // Never include the URL: it may carry the token.
    throw new Error(`network error (${err?.cause?.code ?? err?.name ?? "unknown"})`);
  }
}

async function getJson(url) {
  const res = await request(url);
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status}, response was not JSON`);
  }
  if (!res.ok || body?.error) {
    const e = body?.error;
    const detail = e ? `${e.type ?? "error"} ${e.code ?? ""}: ${e.message ?? ""}`.trim() : "";
    throw new Error(`HTTP ${res.status}${detail ? ` (${detail})` : ""}`);
  }
  return body;
}

function apiUrl(pathname, params) {
  const url = new URL(API_BASE + pathname);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("access_token", TOKEN);
  return url;
}

const IMAGE_EXT = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp" };
const VIDEO_EXT = { "video/mp4": "mp4", "video/quicktime": "mp4" };
const mb = (b) => (b / 1024 / 1024).toFixed(1) + " MB";
const safeName = (s) => String(s).replace(/[^\w-]/g, "");

function cleanCaption(caption) {
  let text = String(caption ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
  if (text.length > CAPTION_MAX) text = text.slice(0, CAPTION_MAX).replace(/\s+\S*$/, "") + "…";
  return text;
}

const isInstagramPermalink = (u) => typeof u === "string" && /^https:\/\/(www\.)?instagram\.com\//.test(u);

// The post's code from its Instagram address (instagram.com/p/CODE/ or /reel/CODE/), used for its page address.
function shortcode(post) {
  const m = /instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/.exec(post.permalink ?? "");
  return safeName(m ? m[1] : post.id);
}

// ---------- media cache ----------

// Cache file names are "<media id>.<ext>" (or "<id>-grid.<ext>", "<id>-poster.<ext>"); this maps the part
// before the extension to the file name.
const cache = new Map();
const used = new Set();
let ffmpegOk = false;

async function loadCache() {
  await mkdir(CACHE_DIR, { recursive: true });
  for (const f of await readdir(CACHE_DIR)) {
    if (f.endsWith(".part")) { await unlink(path.join(CACHE_DIR, f)).catch(() => {}); continue; }
    cache.set(path.parse(f).name, f);
  }
}

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err) => (err ? reject(err) : resolve()));
  });
}

// Re-encodes a large video to H.264 at up to 1080px wide. Keeps the original if the new one isn't smaller.
async function shrinkVideo(file) {
  const tmp = file + ".small.mp4";
  try {
    await run("ffmpeg", [
      "-y", "-loglevel", "error", "-i", file,
      "-map", "0:v:0", "-map", "0:a:0?",
      "-c:v", "libx264", "-preset", "medium", "-crf", "24", "-pix_fmt", "yuv420p",
      "-vf", "scale='min(1080,iw)':-2",
      "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
      tmp,
    ], 15 * 60_000);
    const [before, after] = [(await stat(file)).size, (await stat(tmp)).size];
    if (after > 0 && after < before) {
      await rename(tmp, file);
      return { before, after };
    }
  } catch (err) {
    warn(`Could not shrink a video: ${err.message.split("\n")[0]}`);
  }
  await rm(tmp, { force: true });
  return null;
}

const stats = { downloaded: 0, cached: 0, shrunk: 0, saved: 0, linked: 0 };

// Returns the cache file name for `key`, downloading `src` into the cache first if needed.
async function cacheFile(key, src, kind) {
  key = safeName(key);
  if (cache.has(key)) { stats.cached++; return cache.get(key); }
  if (!src) throw new Error("no address for this file");
  const res = await request(src, kind === "video" ? VIDEO_TIMEOUT_MS : TIMEOUT_MS);
  if (!res.ok) throw new Error(`${kind} HTTP ${res.status}`);
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const ext = (kind === "video" ? VIDEO_EXT : IMAGE_EXT)[type];
  if (!ext) throw new Error(`not a supported ${kind} (${type || "no content-type"})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error(`empty ${kind}`);
  if (buf.length > (kind === "video" ? MAX_VIDEO_DOWNLOAD : MAX_IMAGE_BYTES)) throw new Error(`${kind} too large (${mb(buf.length)})`);
  const name = `${key}.${ext}`;
  const part = path.join(CACHE_DIR, name + ".part");
  await writeFile(part, buf);
  if (kind === "video" && ffmpegOk && buf.length > SHRINK_VIDEOS_OVER) {
    const r = await shrinkVideo(part);
    if (r) { stats.shrunk++; stats.saved += r.before - r.after; log(`Shrank a video: ${mb(r.before)} → ${mb(r.after)}`); }
  }
  await rename(part, path.join(CACHE_DIR, name));
  cache.set(key, name);
  stats.downloaded++;
  return name;
}

// Copies a cached file into the site and returns its path there (e.g. "media/123.jpg").
async function publish(name, dir) {
  used.add(name);
  await copyFile(path.join(CACHE_DIR, name), path.join(OUT_DIR, dir, name));
  return `${dir}/${name}`;
}

// ---------- one post: its grid image and everything for its page ----------

// The image for the grid square: the photo, a video's cover, or a carousel's first item.
function gridSource(item) {
  switch (item.media_type) {
    case "IMAGE":
      return item.media_url;
    case "VIDEO": // Reels are returned as VIDEO too
      return item.thumbnail_url ?? item.media_url;
    case "CAROUSEL_ALBUM": {
      const first = item.children?.data?.[0];
      if (first) return first.media_type === "VIDEO" ? first.thumbnail_url : first.media_url;
      return item.media_url ?? item.thumbnail_url;
    }
    default:
      return undefined;
  }
}

async function videoItem(part, permalink, cover) {
  const poster = cover ?? (part.thumbnail_url ? await publish(await cacheFile(`${part.id}-poster`, part.thumbnail_url, "image"), MEDIA_DIR) : null);
  try {
    const name = await cacheFile(part.id, part.media_url, "video");
    const size = (await stat(path.join(CACHE_DIR, name))).size;
    if (size > MAX_VIDEO_BYTES) throw new Error(`still ${mb(size)} after shrinking`);
    return { type: "video", src: await publish(name, MEDIA_DIR), poster };
  } catch (err) {
    // No file from Instagram (often reels with licensed music), or too big: show the cover, linked to Instagram.
    if (part.media_url) warn(`Video ${part.id} will link to Instagram: ${err.message}`);
    stats.linked++;
    if (!poster) throw new Error("video with no file and no cover image");
    return { type: "video-link", poster, href: permalink };
  }
}

async function postFromApi(item) {
  if (!isInstagramPermalink(item.permalink)) throw new Error("missing permalink");
  const image = await publish(await cacheFile(`${item.id}-grid`, gridSource(item), "image"), IMG_DIR);

  const parts = item.media_type === "CAROUSEL_ALBUM" ? (item.children?.data ?? []) : [item];
  const media = [];
  for (const [i, part] of parts.entries()) {
    try {
      if (part.media_type === "VIDEO") media.push(await videoItem(part, item.permalink, item.media_type === "VIDEO" ? image : null));
      else if (item.media_type === "IMAGE" || (i === 0 && part.media_url === gridSource(item))) media.push({ type: "image", src: image }); // same file as the grid image
      else media.push({ type: "image", src: await publish(await cacheFile(part.id, part.media_url, "image"), MEDIA_DIR) });
    } catch (err) {
      warn(`Post ${item.id}, item ${i + 1}: ${err.message}`);
    }
  }
  if (!media.length) media.push({ type: "image", src: image });

  const code = shortcode(item);
  return {
    id: String(item.id),
    code,
    page: `p/${code}/`,
    type: item.media_type,
    caption: cleanCaption(item.caption),
    permalink: item.permalink,
    timestamp: item.timestamp ?? null,
    image,
    media,
  };
}

async function inParallel(items, fn) {
  const results = new Array(items.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        warn(`Skipping post ${items[i]?.id ?? "?"}: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(POSTS_AT_ONCE, items.length) }, worker));
  return results.filter(Boolean);
}

// ---------- source 1: Instagram API ----------

// The token belongs to the Facebook Page; ask the Page which Instagram account is linked to it.
async function instagramAccount() {
  const page = await getJson(apiUrl("/me", { fields: "name,instagram_business_account{id,username}" }));
  const account = page?.instagram_business_account;
  if (!account?.id) {
    throw new Error(
      "no Instagram account found for this token. IG_TOKEN must be a Page access token " +
      "for a Facebook Page that @surfacecollider is linked to (see SETUP.md step 2)",
    );
  }
  log(`Instagram account: @${account.username ?? "?"} (via Facebook Page "${page.name ?? "?"}")`);
  return String(account.id);
}

async function fromInstagram() {
  if (!TOKEN) throw new Error("IG_TOKEN is not set");
  const igId = await instagramAccount();
  // The API returns posts a page at a time, so follow the "after" cursor until LIMIT or the last page is reached.
  const items = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES && items.length < LIMIT; page++) {
    const params = { fields: FIELDS, limit: String(Math.min(PAGE_SIZE, LIMIT - items.length)) };
    if (after) params.after = after;
    const body = await getJson(apiUrl(`/${encodeURIComponent(igId)}/media`, params));
    if (!Array.isArray(body?.data)) throw new Error("unexpected response shape (no data array)");
    items.push(...body.data);
    after = body.paging?.next ? body.paging?.cursors?.after : null;
    if (!after || body.data.length === 0) break;
  }
  items.splice(LIMIT);
  log(`${items.length} post(s) listed. ${cache.size} file(s) already in the media cache.`);
  const posts = await inParallel(items, postFromApi);
  if (items.length > 0 && posts.length === 0) throw new Error("the API answered but no images could be downloaded");
  return posts;
}

// ---------- source 2: last good data from the live site ----------

const SAFE_PATH = /^(ig|media)\/[\w-]+\.(jpg|png|webp|mp4)$/;

// A file the live site already has: from the cache if possible, otherwise copied back from the live site.
async function restore(p) {
  if (typeof p !== "string" || !SAFE_PATH.test(p)) throw new Error("bad file path");
  const [dir, file] = p.split("/");
  const key = path.parse(file).name;
  const name = await cacheFile(key, `${SITE_URL}/${p}`, file.endsWith(".mp4") ? "video" : "image");
  return publish(name, dir);
}

async function fromLiveSite() {
  if (!SITE_URL) throw new Error("SITE_URL is not set");
  const body = await getJson(`${SITE_URL}/posts.json`);
  const list = Array.isArray(body) ? body : body?.posts;
  if (!Array.isArray(list)) throw new Error("live posts.json has no posts array");

  const posts = await inParallel(list.slice(0, LIMIT), async (p) => {
    if (!isInstagramPermalink(p?.permalink)) throw new Error("bad permalink");
    const image = await restore(p.image);
    const media = [];
    for (const m of Array.isArray(p.media) ? p.media : []) {
      try {
        if (m.type === "image") media.push({ type: "image", src: await restore(m.src) });
        else if (m.type === "video") media.push({ type: "video", src: await restore(m.src), poster: m.poster ? await restore(m.poster) : null });
        else if (m.type === "video-link") media.push({ type: "video-link", poster: await restore(m.poster), href: p.permalink });
      } catch (err) {
        warn(`Previous post ${p.id}: a file was not restored (${err.message})`);
      }
    }
    if (!media.length) media.push({ type: "image", src: image });
    const code = shortcode(p);
    return { ...p, code, page: `p/${code}/`, caption: cleanCaption(p.caption), image, media };
  });
  if (list.length > 0 && posts.length === 0) throw new Error("none of the live images could be copied");
  return posts;
}

// ---------- main ----------

async function writePosts(posts, source) {
  const data = { generated: new Date().toISOString(), source, posts };
  const tmpFile = `${postsFile}.tmp`;
  await writeFile(tmpFile, JSON.stringify(data, null, 2) + "\n");
  await rename(tmpFile, postsFile);
}

async function resetOutput() {
  for (const dir of [IMG_DIR, MEDIA_DIR]) {
    await rm(path.join(OUT_DIR, dir), { recursive: true, force: true });
    await mkdir(path.join(OUT_DIR, dir), { recursive: true });
  }
  used.clear();
}

// Removes cached files no post uses any more (deleted posts), so the cache doesn't grow forever.
async function pruneCache() {
  let removed = 0;
  for (const [key, name] of cache) {
    if (!used.has(name)) { await rm(path.join(CACHE_DIR, name), { force: true }); cache.delete(key); removed++; }
  }
  if (removed) log(`Removed ${removed} unused file(s) from the media cache.`);
}

async function folderSize(dir) {
  let total = 0;
  for (const f of await readdir(dir).catch(() => [])) total += (await stat(path.join(dir, f))).size;
  return total;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  await loadCache();
  ffmpegOk = await run("ffmpeg", ["-version"], 10_000).then(() => true, () => false);
  if (!ffmpegOk) warn("ffmpeg is not installed: large videos will be published at full size.");

  // Safe default first: whatever happens next, the site deploys with a valid (empty) grid
  // and no leftover placeholder images.
  await resetOutput();
  await writePosts([], "none");

  let posts = [];
  let source = "none";

  try {
    posts = await fromInstagram();
    source = "instagram-api";
  } catch (err) {
    warn(`Instagram API unavailable: ${err.message}. Falling back to the last deployed posts.`);
    try {
      await resetOutput();
      posts = await fromLiveSite();
      source = "previous-deploy";
    } catch (err2) {
      warn(`Could not reuse the last deployed posts: ${err2.message}. Publishing an empty grid.`);
      await resetOutput();
      posts = [];
      source = "none";
    }
  }

  if (source === "instagram-api") await pruneCache();
  await writePosts(posts, source);
  const size = (await folderSize(path.join(OUT_DIR, IMG_DIR))) + (await folderSize(path.join(OUT_DIR, MEDIA_DIR)));
  log(`Media: ${stats.downloaded} downloaded, ${stats.cached} from the cache, ${stats.shrunk} video(s) shrunk ` +
    `(saving ${mb(stats.saved)}), ${stats.linked} video(s) linked to Instagram. Images and videos total ${mb(size)}.`);
  log(`posts.json: ${posts.length} post(s) from ${source}.`);
}

main().catch(async (err) => {
  warn(`Unexpected error: ${err?.message ?? err}. Publishing an empty grid.`);
  try {
    await writePosts([], "none");
  } catch {
    /* the workflow wrote an empty posts.json before running this script */
  }
}).finally(() => {
  process.exitCode = 0;
});
